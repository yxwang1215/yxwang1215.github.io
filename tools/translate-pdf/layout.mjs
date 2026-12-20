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
 * inside the block and its available vertical space. `boxX0`/`boxX1` are the
 * inferred column edges, while `x0`/`x1` remain the measured source bounds
 * used for patching.
 *
 * @returns {{size:number, leading:number, lines:Array, overflow:number}}
 */
export function fitBlock(block, text, measure, phWidth, opts = {}) {
  const minScale = opts.minScale ?? 0.46;
  const maxLineBonus = opts.maxLineBonus ?? 0;
  const tokens = tokenize(text);
  // Never let a translated line run past the page edge, even when the block
  // itself was merged too wide during extraction. A short source line can use
  // the complete column box, which is important for Chinese text.
  const left = opts.boxX0 ?? block.boxX0 ?? block.x0;
  const right = Math.min(opts.boxX1 ?? block.boxX1 ?? block.x1, opts.maxX ?? Infinity);
  const boxWidth = Math.max(right - left - 0.5, 8);
  const origLines = block.lines.length;
  const budget = origLines + (origLines > 1 ? maxLineBonus : 0);
  const maxBottom = Number.isFinite(opts.maxBottom) ? opts.maxBottom : -Infinity;
  const fixedBaselines = opts.fixedBaselines === true;
  const naturalLeading = Math.max(block.leading || block.size * 1.2, block.size * 1.16);
  const first = block.lines[0]?.y ?? block.top ?? 0;
  const sourceSpan = block.lines.length > 1
    ? Math.max(0, (block.lines[0].y || first) - (block.lines[block.lines.length - 1].y || first))
    : 0;

  const place = (lines, size) => {
    const count = lines.length;
    // A shorter Chinese paragraph should not be stretched to an awkwardly
    // loose line height. We use a modest amount of the source span only when
    // it remains close to the original leading. Longer output is kept at the
    // natural leading and is fitted by reducing the font size instead.
    let leading = naturalLeading;
    if (count > 1 && sourceSpan > 0 && count < origLines) {
      leading = Math.min(naturalLeading * 1.35, Math.max(naturalLeading, sourceSpan / (count - 1)));
    }
    const indent = block.lines.length > 1 && block.lines[0].x0 > left + 0.4 * block.size
      ? Math.min(block.lines[0].x0 - left, boxWidth * 0.22) : 0;
    const placed = lines.map((line, i) => {
      const lineLeft = left + (i === 0 ? indent : 0);
      const room = boxWidth - (i === 0 ? indent : 0);
      let x = lineLeft;
      if (block.align === 'center') x = left + (boxWidth - line.width) / 2;
      let extra = 0;
      if (block.justified && i < count - 1) {
        const visible = line.tokens.filter((token) => token.kind !== 'space');
        const gaps = Math.max(0, visible.length - 1);
        const slack = room - line.width;
        // Avoid the visibly stretched look that occurs when a short line is
        // treated as justified. Formula placeholders still count as atoms.
        if (gaps >= 2 && slack > 0 && slack < room * 0.18 && slack / gaps < size * 0.42) {
          extra = slack / gaps;
        }
      }
      const y = fixedBaselines && block.lines[i] ? block.lines[i].y : first - i * leading;
      return { ...line, x, y, extra };
    });
    const bottom = placed.length ? placed[placed.length - 1].y : block.bottom;
    return { size, leading, lines: placed, bottom, overflow: Math.max(0, maxBottom - bottom) };
  };

  let best = null;
  for (let scale = 1; scale >= minScale - 1e-6; scale -= 0.04) {
    const size = block.size * scale;
    const lines = wrap(tokens, boxWidth, size, measure, phWidth);
    const candidate = place(lines, size);
    if (!best || candidate.overflow < best.overflow ||
      (candidate.overflow === best.overflow && lines.length < best.lines.length)) best = candidate;
    if (lines.length <= budget && candidate.overflow <= 0) return candidate;
  }
  return best || place([], block.size);
}

export const _internals = { CJK, NO_START, NO_END };
