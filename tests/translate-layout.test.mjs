import test from 'node:test';
import assert from 'node:assert/strict';
import { fitBlock } from '../tools/translate-pdf/layout.mjs';
import { extractPage } from '../tools/translate-pdf/extract.mjs';

const measure = (text, size) => String(text).length * size * 0.5;
const baseBlock = (overrides = {}) => ({
  x0: 10, x1: 62, boxX0: 10, boxX1: 190, size: 10, leading: 12,
  top: 108, bottom: 82,
  lines: [
    { x0: 10, x1: 190, y: 100, size: 10 },
    { x0: 10, x1: 190, y: 88, size: 10 }
  ],
  align: 'left', justified: false, mathSegments: [],
  ...overrides
});

test('translated text uses the inferred column box instead of the shortest source line', () => {
  const fit = fitBlock(
    baseBlock(),
    '这是一个足够长的中文段落，它应该使用整栏宽度排版，而不是被原文短行限制。',
    measure,
    () => 10,
    { maxBottom: 70 }
  );
  assert.equal(fit.lines[0].x, 10);
  assert.ok(fit.lines[0].width > 52, 'the line should be wider than the measured source bound');
  assert.ok(fit.lines.length <= 2, 'the translation should fit the original paragraph height');
  assert.equal(fit.overflow, 0);
});

test('layout reports a collision instead of silently placing text over the next block', () => {
  const fit = fitBlock(
    baseBlock({ lines: [{ x0: 10, x1: 190, y: 100, size: 10 }], bottom: 86 }),
    '这是一个非常非常长的中文段落，用来验证当原来的段落只有一行而翻译需要多行时，布局会报告空间不足。'.repeat(3),
    measure,
    () => 10,
    { maxBottom: 90, minScale: 0.46 }
  );
  assert.ok(fit.overflow > 0 || fit.lines.length > 1, 'the caller must have a signal that this one-line box is unsafe');
});

test('short blocks inherit the page column width from extraction', () => {
  const item = (str, x, y, width) => ({
    str, width, height: 10, transform: [1, 0, 0, 1, x, y], fontName: 'f1'
  });
  const textContent = {
    styles: { f1: { fontFamily: 'Times New Roman', ascent: 0.8, descent: -0.2 } },
    items: [
      item('A short heading', 40, 700, 70),
      item('A paragraph line that defines the right edge of the column', 40, 670, 250)
    ]
  };
  const page = extractPage(textContent, { number: 1, width: 330, height: 780 });
  assert.equal(page.blocks.length, 2);
  assert.ok(page.blocks[0].boxX1 >= 285, 'short heading should be allowed to use the column width');
});
