/**
 * Chinese line breaking and box fitting.
 *
 * `measure(text, size)` is injected (pdf-lib's font.widthOfTextAtSize in the
 * app, a stub in tests), so this file stays pure and testable.
 */

const CJK = /[\u2E80-\u9FFF\uF900-\uFAFF\u3000-\u303F\uFF00-\uFFEF]/;
/** Must not start a line. */
const NO_START = '。，、；：？！）】》」』”’%…·〉》,.;:?!)]}>%\u2019\u201d';
/** Must not end a line. */
const NO_END = '（【《「『“‘([{<\u2018\u201c';

/** Split translated text into atoms that may each start a line. */
export function tokenize(text) {
  const tokens = [];
  const re = /\{v(\d+)\}|([A-Za-z0-9][A-Za-z0-9._\-+/']*)|(\s+)|([\s\S])/g;
  let m;
  while ((m = re.exec(text))) {
    if (m[1] !== undefined) tokens.push({ kind: 'ph', id: Number(m[1]), text: m[0] });
    else if (m[2] !== undefined) tokens.push({ kind: 'word', text: m[2] });
    else if (m[3] !== undefined) tokens.push({ kind: 'space', text: ' ' });
    else tokens.push({ kind: CJK.test(m[4]) ? 'cjk' : 'other', text: m[4] });
  }
  return tokens;
}

/**
 * Greedy wrap. Placeholder atoms carry their own width so inline formulas keep
 * the horizontal room their bitmap needs.
 */
export function wrap(tokens, maxWidth, size, measure, phWidth) {
  const lines = [];
  let line = [];
  let width = 0;
  const widthOf = (tk) => tk.kind === 'ph' ? phWidth(tk.id, size) : measure(tk.text, size);
  const flush = () => {
    while (line.length && line[line.length - 1].kind === 'space') line.pop();
    if (line.length) lines.push({ tokens: line, width: line.reduce((a, t) => a + widthOf(t), 0) });
    line = [];
    width = 0;
  };
  for (let i = 0; i < tokens.length; i++) {
    const tk = tokens[i];
    const w = widthOf(tk);
    if (tk.kind === 'space' && !line.length) continue;
    const next = tokens[i + 1];
    const breakBefore = line.length && width + w > maxWidth &&
      !(tk.kind !== 'space' && NO_START.includes(tk.text)) &&
      !(line[line.length - 1].kind === 'cjk' && NO_END.includes(line[line.length - 1].text));
    if (breakBefore) {
      // A Latin word that does not fit alone on a line is broken by character.
      if (tk.kind === 'word' && w > maxWidth) {
        for (const ch of tk.text) {
          const cw = measure(ch, size);
          if (width + cw > maxWidth && line.length) flush();
          line.push({ kind: 'other', text: ch });
          width += cw;
        }
        continue;
      }
      flush();
      if (tk.kind === 'space') continue;
    }
    line.push(tk);
    width += w;
    if (next && next.kind !== 'space' && NO_START.includes(next.text) && width + widthOf(next) > maxWidth) {
      // Pull the trailing punctuation onto this line (hanging punctuation).
      line.push(next);
      width += widthOf(next);
      i++;
    }
  }
  flush();
  return lines;
}

/**
 * Pick the largest size at or below the original that keeps the translation
 * inside the block, and lay the lines out on the original baselines.
 *
 * @returns {{size:number, leading:number, lines:Array, overflow:number}}
 */
export function fitBlock(block, text, measure, phWidth, opts = {}) {
  const minScale = opts.minScale ?? 0.62;
  const maxLineBonus = opts.maxLineBonus ?? 1; // extra lines tolerated
  const tokens = tokenize(text);
  // Never let a translated line run past the page edge, even when the block
  // itself was merged too wide during extraction.
  const right = Math.min(block.x1, opts.maxX ?? Infinity);
  const boxWidth = Math.max(right - block.x0 - 0.5, 8);
  const origLines = block.lines.length;
  const budget = origLines + (origLines > 1 ? maxLineBonus : 0);
  let best = null;
  for (let scale = 1; scale >= minScale - 1e-6; scale -= 0.04) {
    const size = block.size * scale;
    const lines = wrap(tokens, boxWidth, size, measure, phWidth);
    if (!best) best = { size, lines, scale };
    if (lines.length <= budget) { best = { size, lines, scale }; break; }
  }
  const size = best.size;
  const count = best.lines.length;

  // Chinese needs fewer lines than English, which would leave a hole at the
  // foot of every paragraph and make the page look nothing like the original.
  // Spread the lines over the space the paragraph occupied instead.
  const first = block.lines[0].y;
  const last = block.lines[block.lines.length - 1].y;
  const span = first - last;
  let leading;
  if (count > 1) {
    const natural = Math.max(block.leading, size * 1.2);
    leading = span > 0 ? span / (count - 1) : natural;
    leading = Math.min(Math.max(leading, size * 1.14), Math.max(natural, size * 1.8));
  } else leading = Math.max(block.leading, size * 1.2);

  const indent = block.lines.length > 1 && block.lines[0].x0 > block.x0 + 0.4 * block.size
    ? block.lines[0].x0 - block.x0 : 0;

  const placed = best.lines.map((line, i) => {
    const lineLeft = block.x0 + (i === 0 ? indent : 0);
    const room = boxWidth - (i === 0 ? indent : 0);
    let x = lineLeft;
    if (block.align === 'center') x = block.x0 + (boxWidth - line.width) / 2;
    // Justify every line but the last, as the original paragraph was set.
    let extra = 0;
    if (block.justified && i < count - 1 && line.tokens.length >= 4) {
      const gaps = line.tokens.length - 1;
      const slack = room - line.width;
      // Stretching a line much further looks worse than a ragged edge.
      if (slack > 0 && slack < room * 0.2 && slack / gaps < size * 0.42) extra = slack / gaps;
    }
    return { ...line, x, y: first - i * leading, extra };
  });
  const bottom = placed.length ? placed[placed.length - 1].y : block.bottom;
  return { size, leading, lines: placed, overflow: Math.max(0, block.bottom - bottom) };
}

export const _internals = { CJK, NO_START, NO_END };
