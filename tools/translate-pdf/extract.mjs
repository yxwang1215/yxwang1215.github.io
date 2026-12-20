/**
 * Turn a pdf.js text layer into translatable blocks.
 *
 * The module is deliberately free of DOM and pdf.js imports: it receives plain
 * item records, so the same code runs in the browser and in the Node tests.
 *
 * Coordinates are PDF user space (origin bottom-left), the same space pdf-lib
 * draws in, so nothing has to be converted later.
 */

const MATH_FONT = /(cmmi|cmsy|cmex|cmbsy|msam|msbm|rsfs|eufm|eusm|esint|stix|mathjax|wasy|bbold|dsrom|lasy|symbol|mathematical|xits|libertinusmath|newtxmath|txmia|rtxmi)/i;
const MATH_CHARS = /[\u2200-\u22FF\u27C0-\u27EF\u2A00-\u2AFF\u0370-\u03FF\u2190-\u21FF\u221E\u2211\u220F\u222B\u00B1\u00D7\u00F7\u2264\u2265\u2260\u2248\u2261\u221A\u2032\u2033]/;
const LETTERS = /[A-Za-z\u00C0-\u024F]/g;

/** A run of glyphs pdf.js reports as one text item. */
function makeRun(item, style, realName) {
  const tr = item.transform;
  const size = Math.hypot(tr[2], tr[3]) || item.height || 0;
  if (!(size > 0.4)) return null;
  const str = item.str;
  if (!str) return null;
  const family = realName || style.fontFamily || '';
  const ascent = Number.isFinite(style.ascent) && style.ascent > 0.2 ? style.ascent : 0.75;
  const descent = Number.isFinite(style.descent) && style.descent < 0 ? style.descent : -0.21;
  return {
    str,
    x: tr[4],
    y: tr[5],
    w: item.width || 0,
    size,
    rot: Math.atan2(tr[1], tr[0]),
    family,
    bold: /bold|-(bd|b)$|medi|black|semib/i.test(family),
    math: MATH_FONT.test(family),
    top: tr[5] + size * ascent,
    bottom: tr[5] + size * descent,
    eol: !!item.hasEOL
  };
}

/** Math fragments are short, letter-poor runs, or runs set in a math font. */
function runIsMath(run) {
  if (run.math) return true;
  const s = run.str.trim();
  if (!s) return false;
  const letters = (s.match(LETTERS) || []).length;
  if (MATH_CHARS.test(s) && letters <= 2) return true;
  return false;
}

/** The most common value, used for the dominant font of a line. */
const dominant = (xs) => {
  const counts = new Map();
  for (const x of xs) counts.set(x, (counts.get(x) || 0) + 1);
  let best = '';
  let top = 0;
  for (const [k, n] of counts) if (n > top) { top = n; best = k; }
  return best;
};

const median = (xs) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[s.length >> 1];
};

/**
 * Find the gutters of a multi-column layout.
 *
 * Without this, two columns that sit 20 pt apart are read as single lines
 * running across the page, and the translation comes out interleaved. The
 * gutter is a vertical band no glyph touches; it has to be wide, away from the
 * margins, and have real text on both sides before it counts.
 */
function detectGutters(lines, width) {
  if (lines.length < 12) return [];
  // Full-width rows (the title, a wide figure, or two columns read as one
  // line) would fill the gutter, so only narrow rows vote.
  const narrow = lines.filter((l) => l.x1 - l.x0 < width * 0.62);
  if (narrow.length < 8) return [];
  const bins = new Uint16Array(Math.ceil(width) + 2);
  for (const line of narrow) {
    const a = Math.max(0, Math.floor(line.x0));
    const b = Math.min(bins.length - 1, Math.ceil(line.x1));
    for (let x = a; x < b; x++) bins[x]++;
  }
  // A few stray rows may cross the gutter, so "empty" is relative to how
  // densely the busiest column is covered.
  let peak = 0;
  for (const n of bins) if (n > peak) peak = n;
  const quiet = Math.max(1, peak * 0.12);
  const bands = [];
  let start = -1;
  for (let x = 0; x < bins.length; x++) {
    if (bins[x] <= quiet) { if (start < 0) start = x; }
    else { if (start >= 0 && x - start >= 8) bands.push([start, x]); start = -1; }
  }
  const inner = bands.filter(([a, b]) => a > width * 0.17 && b < width * 0.83);
  inner.sort((p, q) => (q[1] - q[0]) - (p[1] - p[0]));
  const gutters = [];
  for (const [a, b] of inner.slice(0, 2)) {
    const mid = (a + b) / 2;
    const left = narrow.filter((l) => (l.x0 + l.x1) / 2 < mid).length;
    if (left < narrow.length * 0.22 || narrow.length - left < narrow.length * 0.22) continue;
    gutters.push(mid);
  }
  return gutters.sort((a, b) => a - b);
}

/**
 * Items on one baseline, split where a gap is wide enough to be a column or a
 * table cell boundary. Each piece becomes one `line`.
 */
function buildLines(runs, gutters = [], gapFactor = 2.4) {
  const upright = runs.filter((r) => Math.abs(r.rot) < 0.03);
  upright.sort((a, b) => (Math.abs(a.y - b.y) > 0.6 ? b.y - a.y : a.x - b.x));
  const rows = [];
  for (const run of upright) {
    const row = rows[rows.length - 1];
    // Generous enough to absorb superscripts and the two halves of an inline
    // fraction into the text row they belong to, but well below the leading
    // of a real next line.
    if (row && Math.abs(row.y - run.y) <= Math.max(0.7 * run.size, 0.8)) {
      row.runs.push(run);
      row.y = (row.y * (row.runs.length - 1) + run.y) / row.runs.length;
    } else rows.push({ y: run.y, runs: [run] });
  }

  const lines = [];
  for (const row of rows) {
    row.runs.sort((a, b) => a.x - b.x);
    let group = [];
    const flush = () => { if (group.length) { lines.push(makeLine(group)); group = []; } };
    let prev = null;
    for (const run of row.runs) {
      if (prev) {
        const gap = run.x - (prev.x + prev.w);
        const crossesGutter = gutters.some((g) => prev.x + prev.w <= g && run.x >= g);
        if (crossesGutter || gap > gapFactor * Math.max(prev.size, run.size)) flush();
      }
      group.push(run);
      prev = run;
    }
    flush();
  }
  for (const line of lines) line.column = columnOf(line, gutters);
  // Read one column at a time; full-width lines stay where they belong.
  lines.sort((a, b) => (a.column - b.column) || (b.y - a.y) || (a.x0 - b.x0));
  return lines;
}

/** Column index, or -1 for a line that spans the gutter (title, wide figure). */
function columnOf(line, gutters) {
  if (!gutters.length) return 0;
  if (gutters.some((g) => line.x0 < g - 1 && line.x1 > g + 1)) return -1;
  let idx = 0;
  for (const g of gutters) if ((line.x0 + line.x1) / 2 > g) idx++;
  return idx;
}

/** Join runs into text plus the segment list used for placeholder protection. */
function makeLine(runs) {
  const size = median(runs.map((r) => r.size));
  const segments = [];
  let text = '';
  let prev = null;
  for (const run of runs) {
    const gap = prev ? run.x - (prev.x + prev.w) : 0;
    const needSpace = prev && gap > 0.17 * Math.max(prev.size, run.size) &&
      !/\s$/.test(text) && !/^\s/.test(run.str);
    if (needSpace) {
      text += ' ';
      const tail = segments[segments.length - 1];
      if (tail && tail.type === 'text') tail.str += ' ';
      else segments.push({ type: 'text', str: ' ' });
    }
    const type = runIsMath(run) ? 'math' : 'text';
    const tail = segments[segments.length - 1];
    if (tail && tail.type === type && type === 'text') tail.str += run.str;
    else if (tail && tail.type === type && type === 'math') {
      tail.str += run.str;
      tail.x1 = Math.max(tail.x1, run.x + run.w);
      tail.top = Math.max(tail.top, run.top);
      tail.bottom = Math.min(tail.bottom, run.bottom);
    } else {
      segments.push(type === 'math'
        ? { type, str: run.str, x0: run.x, x1: run.x + run.w, top: run.top, bottom: run.bottom }
        : { type, str: run.str });
    }
    text += run.str;
    prev = run;
  }
  const x0 = Math.min(...runs.map((r) => r.x));
  const x1 = Math.max(...runs.map((r) => r.x + r.w));
  return {
    runs, segments, text,
    y: median(runs.map((r) => r.y)),
    x0, x1, size,
    top: Math.max(...runs.map((r) => r.top)),
    bottom: Math.min(...runs.map((r) => r.bottom)),
    bold: runs.filter((r) => r.bold).length * 2 > runs.length,
    family: dominant(runs.filter((r) => !runIsMath(r)).map((r) => r.family)),
    mathShare: runs.filter((r) => runIsMath(r)).length / runs.length,
    eol: runs[runs.length - 1].eol
  };
}

/**
 * Many review/manuscript PDFs carry a narrow, sequential line-number rail at
 * the left margin. It is furniture, not part of the paragraph. If it is
 * allowed into the column bounds, translated text starts at the rail and
 * numbers such as 055 become part of the Chinese sentence.
 */
function markLineNumberRail(lines, width) {
  const candidates = lines.filter((line) => {
    const text = line.text.trim();
    return line.x0 < width * 0.12 && line.x1 - line.x0 < 32 && /^\d{1,4}$/.test(text);
  });
  if (candidates.length < 8) return [];
  const xs = candidates.map((line) => line.x0);
  const anchor = median(xs);
  const ordered = [...candidates].sort((a, b) => b.y - a.y);
  const values = ordered.map((line) => Number(line.text.trim()));
  let forward = 0;
  for (let i = 1; i < values.length; i++) {
    if (values[i] >= values[i - 1] && values[i] - values[i - 1] <= 8) forward++;
  }
  if (forward < Math.max(6, Math.floor(candidates.length * 0.55))) return [];
  const rail = candidates.filter((line) => Math.abs(line.x0 - anchor) < 7);
  rail.forEach((line) => { line.lineNumber = true; });
  return rail;
}

/** Does `a` overlap `b` horizontally by enough to belong to the same column? */
function overlapRatio(a, b) {
  const span = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  if (span <= 0) return 0;
  return span / Math.min(a.x1 - a.x0, b.x1 - b.x0);
}

const BULLET = /^\s*(?:[•·▪–—-]|\(?\d{1,2}[.)]|\[\d{1,3}\]|[a-z][.)]|[ivx]{1,4}[.)])\s+/i;
const HEADING = /^\s*(?:\d{1,2}(?:\.\d{1,2})*\.?\s+\S|(?:abstract|introduction|related work|background|method|methods|experiments?|results?|discussion|conclusions?|appendix|references|acknowledg)\b)/i;

/** Consecutive lines become one paragraph when geometry and type agree. */
function buildBlocks(lines, page) {
  const blocks = [];
  let cur = null;
  const push = () => { if (cur) { blocks.push(finishBlock(cur, page)); cur = null; } };
  for (const line of lines) {
    if (!cur) { cur = { lines: [line] }; continue; }
    const prev = cur.lines[cur.lines.length - 1];
    const gap = prev.y - line.y;
    const sizeRatio = line.size / prev.size;
    const blockX0 = Math.min(...cur.lines.map((l) => l.x0));
    const blockX1 = Math.max(...cur.lines.map((l) => l.x1));
    const sameColumn = overlapRatio({ x0: blockX0, x1: blockX1 }, line) > 0.45;
    const tightEnough = gap > 0.2 * prev.size && gap < 2.0 * Math.max(prev.size, line.size);
    // A short previous line that does not reach the right edge ends a paragraph.
    const prevShort = prev.x1 < blockX1 - 2.2 * prev.size;
    const startsNew = BULLET.test(line.text) || (prevShort && line.x0 <= blockX0 + 0.6 * line.size);
    const comparable = sizeRatio > 0.82 && sizeRatio < 1.22;
    const sameTrack = line.column === prev.column;
    // A displayed equation is its own block: merged into the paragraph below
    // it, the Chinese would start on the equation's own line and cover it.
    const mathRow = (l) => l.mathShare >= 0.9;
    const sameNature = mathRow(prev) === mathRow(line);
    // A bold run-in heading, or any change of typeface, ends the paragraph:
    // without this, "3.1 Pre-training BERT" is glued to the text below it.
    const faceChanged = prev.family && line.family && prev.family !== line.family;
    const sameStyle = prev.bold === line.bold &&
      !(faceChanged && Math.abs(prev.size - line.size) > 0.05 * prev.size);
    if (tightEnough && sameColumn && sameTrack && sameNature && sameStyle && comparable && !startsNew) cur.lines.push(line);
    else { push(); cur = { lines: [line] }; }
  }
  push();
  return blocks;
}

/** Font names that mean the original body text is a serif face. */
const SERIF_FONT = /(times|roman|serif|minion|garamond|georgia|baskerville|caslon|palatino|charter|libertine|cmr\d|nimbusrom|utopia|stix|kepler|book|cambria|constantia)/i;

const CAPTION = /^\s*(?:figure|fig\.?|table|algorithm|listing|eq\.?|equation)\s*\d/i;
const SKIPPABLE = /^(?:[\s\d.,:;()[\]{}+\-–—*/=<>%$#@~^_|\\'"`]|[A-Za-z]\b)*$/;
const CONTACTS = /[\w.+-]+@[\w.-]+\.\w{2,}|https?:\/\/\S+|www\.[\w.-]+|doi:\s*\S+|arxiv:\s*\S+/gi;
const PERSON = /^\p{Lu}[\p{L}'’.-]*(?:[\s,]+\p{Lu}[\p{L}'’.-]*){1,5}\s*[*†‡§¶,]*$/u;

/** Addresses, URLs and DOIs are left as they are; translating them breaks them. */
function contactShare(text) {
  const dense = text.replace(/\s/g, '').length || 1;
  const hit = (text.match(CONTACTS) || []).join('').replace(/\s/g, '').length;
  return hit / dense;
}

function classify(block, page) {
  const { text, lines } = block;
  const letters = (text.match(LETTERS) || []).length;
  const words = (text.match(/[A-Za-z]{3,}/g) || []).length;
  if (lines.length && lines.every((line) => line.lineNumber)) return 'line-number';
  // A displayed equation is mostly symbols with a couple of roman words in it
  // ("Attention(Q, K, V ) = softmax(...)"). Translating one destroys it, so
  // the test is deliberately eager: wide math runs, stacked glyphs such as
  // fractions and roots, or too few real words all mean "leave it alone".
  const mathWidth = lines.reduce((sum, line) => sum +
    line.segments.filter((seg) => seg.type === 'math').reduce((w, seg) => w + (seg.x1 - seg.x0), 0), 0);
  const textWidth = lines.reduce((sum, line) => sum + (line.x1 - line.x0), 0) || 1;
  const stacked = (block.top - block.bottom) > lines.length * block.size * 2;
  const y = block.top;
  const nearEdge = y > page.height - 0.065 * page.height || block.bottom < 0.055 * page.height;
  if (lines.length === 1 && nearEdge && text.trim().length < 90) return 'furniture';
  if (block.mathShare > 0.55 || letters < 2) return 'math';
  if (SKIPPABLE.test(text)) return 'math';
  if (mathWidth / textWidth > 0.42) return 'math';
  if (stacked && mathWidth > 0) return 'math';
  if (words < 3 && mathWidth > 0) return 'math';
  if (words < 1 && letters < 6) return 'math';
  if (contactShare(text) > 0.4) return 'contact';
  if (/@[\w.-]+\.\w{2,}/.test(text) && text.trim().length < 160) return 'contact';
  // Author lines: Title Case, no digits, and never the largest type on the
  // page, which is the paper's own title and has to be translated.
  if (lines.length === 1 && block.size < (page.maxSize || block.size) * 0.95 &&
      text.trim().length <= 70 && !/\d/.test(text) && PERSON.test(text.trim())) return 'name';
  if (CAPTION.test(text)) return 'caption';
  if (lines.length <= 2 && block.size > page.bodySize * 1.12 && text.trim().length < 120) return 'heading';
  if (lines.length === 1 && block.bold && text.trim().length < 120 && HEADING.test(text)) return 'heading';
  return 'body';
}

function finishBlock(draft, page) {
  const lines = draft.lines;
  const x0 = Math.min(...lines.map((l) => l.x0));
  const x1 = Math.max(...lines.map((l) => l.x1));
  const top = Math.max(...lines.map((l) => l.top));
  const bottom = Math.min(...lines.map((l) => l.bottom));
  const size = median(lines.map((l) => l.size));
  const gaps = [];
  for (let i = 1; i < lines.length; i++) gaps.push(lines[i - 1].y - lines[i].y);
  const leading = gaps.length ? median(gaps) : size * 1.21;
  const text = lines.map((l) => l.text).join(' ').replace(/\s+/g, ' ').replace(/(\w)-\s(?=[a-z])/g, '$1').trim();
  // Papers are usually justified; reproducing that is most of what makes a
  // translated page still look like the original.
  const flush = lines.slice(0, -1).filter((l) => Math.abs(l.x1 - x1) < Math.max(1.6, 0.012 * (x1 - x0)));
  const justified = lines.length >= 3 && flush.length >= Math.ceil((lines.length - 1) * 0.7);
  const centered = lines.length > 1 && lines.every((l) =>
    Math.abs((l.x0 - x0) - (x1 - l.x1)) < Math.max(3, 0.22 * (x1 - x0)) && l.x0 > x0 + 0.5);
  // `x1` is the end of the longest source line, which is usually the right
  // column edge for a paragraph but can be much too narrow for a short
  // caption, heading, or the final line of a block. Keep the source bounds
  // for patching, and carry the inferred column bounds separately for layout.
  const columnBounds = page.columnBounds?.[lines[0].column];
  const boxX0 = columnBounds?.x0 ?? x0;
  const boxX1 = columnBounds?.x1 ?? x1;
  const block = {
    lines, text, x0, x1, top, bottom, size, leading, column: lines[0].column ?? 0,
    boxX0, boxX1,
    align: centered ? 'center' : 'left',
    justified: justified && !centered,
    face: SERIF_FONT.test(dominant(lines.map((l) => l.family))) ? 'serif' : 'sans',
    bold: lines.filter((l) => l.bold).length * 2 > lines.length,
    mathShare: lines.reduce((a, l) => a + l.mathShare, 0) / lines.length,
    mathSegments: []
  };
  block.kind = classify(block, page);
  return block;
}

/** Replace inline math with `{v1}` style placeholders the engines keep intact. */
function protectMath(block) {
  const parts = [];
  const fragments = [];
  for (const line of block.lines) {
    for (const seg of line.segments) {
      if (seg.type === 'math' && seg.str.trim()) {
        fragments.push({
          id: fragments.length + 1,
          text: seg.str,
          x0: seg.x0, x1: seg.x1, top: seg.top, bottom: seg.bottom,
          y: line.y, size: line.size
        });
        parts.push(`{v${fragments.length}}`);
      } else parts.push(seg.str);
    }
    parts.push(' ');
  }
  block.mathSegments = fragments;
  block.source = parts.join('').replace(/\s+/g, ' ').replace(/(\w)-\s(?=[a-z])/g, '$1').trim();
  return block;
}

/**
 * @param {{items:Array, styles:Object}} textContent  pdf.js getTextContent()
 * @param {{width:number,height:number,number:number,fontName?:function}} page
 */
export function extractPage(textContent, page) {
  const runs = [];
  for (const item of textContent.items) {
    if (item.type) continue; // marked-content marker
    const style = (textContent.styles && textContent.styles[item.fontName]) || {};
    const real = page.fontName ? page.fontName(item.fontName) : '';
    const run = makeRun(item, style, real);
    if (run && run.str.trim()) runs.push(run);
  }
  if (!runs.length) return { number: page.number, width: page.width, height: page.height, blocks: [], bodySize: 10 };
  const bodySize = median(runs.map((r) => r.size));
  const maxSize = Math.max(...runs.map((r) => r.size));
  // The probe pass splits on a narrow gap so the columns separate before
  // the gutter is known; the real pass then uses the gutter itself.
  const gutters = detectGutters(buildLines(runs, [], 1.3), page.width);
  const lines = buildLines(runs, gutters);
  markLineNumberRail(lines, page.width);
  // Estimate the usable horizontal box for each detected column. These
  // bounds are intentionally separate from a block's measured text bounds so
  // a short translated line can use the rest of its column without changing
  // which original pixels get covered.
  const columnBounds = {};
  for (const line of lines) {
    if (line.column < 0 || line.lineNumber) continue;
    const current = columnBounds[line.column] || { x0: Infinity, x1: -Infinity };
    current.x0 = Math.min(current.x0, line.x0);
    current.x1 = Math.max(current.x1, line.x1);
    columnBounds[line.column] = current;
  }
  const blocks = buildBlocks(lines, { ...page, bodySize, maxSize, columnBounds }).map(protectMath);
  return { number: page.number, width: page.width, height: page.height, bodySize, gutters, columnBounds, blocks };
}

/** Blocks worth sending to a translator, given the user's switches. */
export function translatable(pageModel, opts = {}) {
  const { keepFurniture = false, skipReferences = true } = opts;
  const out = [];
  const dropped = new Set(['math', 'contact', 'name']);
  for (const block of pageModel.blocks) {
    if (dropped.has(block.kind)) continue;
    if (block.kind === 'furniture' && !keepFurniture) continue;
    if (!block.source || block.source.replace(/\{v\d+\}/g, '').trim().length < 2) continue;
    const letters = (block.source.match(LETTERS) || []).length;
    if (letters < 2) continue;
    if (skipReferences && block.inReferences) continue;
    out.push(block);
  }
  return out;
}

/** Mark everything after a "References" heading so it can be left untouched. */
export function markReferences(pages) {
  let seen = false;
  for (const page of pages) {
    for (const block of page.blocks) {
      if (!seen && /^\s*(?:\d+\.?\s*)?(references|bibliography|参考文献)\s*$/i.test(block.text)) {
        seen = true;
        block.inReferences = true;
        continue;
      }
      if (seen) block.inReferences = true;
    }
  }
  return pages;
}

export const _internals = { buildLines, buildBlocks, runIsMath, makeRun, markLineNumberRail };
