import test from 'node:test';
import assert from 'node:assert/strict';
import { fitBlock } from '../tools/translate-pdf/layout.mjs';
import { extractPage, _internals as extractInternals } from '../tools/translate-pdf/extract.mjs';
import { createPainter } from '../tools/translate-pdf/painter.mjs';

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

test('strict in-place layout keeps the original baselines and line budget', () => {
  const fit = fitBlock(
    baseBlock(),
    '这是一个短译文。',
    measure,
    () => 10,
    { fixedBaselines: true, maxBottom: 70, maxLineBonus: 0 }
  );
  assert.deepEqual(fit.lines.map((line) => line.y), [100]);
  assert.ok(fit.lines.length <= 2);
});

test('layout reports a collision instead of silently placing text over the next block', () => {
  const fit = fitBlock(
    baseBlock({ lines: [{ x0: 10, x1: 190, y: 100, size: 10 }], bottom: 86 }),
    '这是一个非常非常长的中文段落，用来验证当原来的段落只有一行而翻译需要多行时，布局会报告空间不足。'.repeat(3),
    measure,
    () => 10,
    { maxBottom: 90, minScale: 0.46 }
  );
  assert.ok(fit.overflow > 0, 'the caller must have a signal that this one-line box is unsafe');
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

test('sequential line-number rails do not become part of the text column', () => {
  const lines = Array.from({ length: 12 }, (_, i) => ({
    text: String(i).padStart(3, '0'), x0: 18, x1: 33, y: 700 - i * 12
  }));
  const marked = extractInternals.markLineNumberRail(lines, 600);
  assert.equal(marked.length, 12);
  assert.ok(lines.every((line) => line.lineNumber));
});

test('painter marks colored diagram neighborhoods as unsafe to patch', () => {
  const width = 120, height = 80;
  const pixels = new Uint8Array(width * height * 4);
  pixels.fill(255);
  for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
  for (let y = 18; y < 58; y++) for (let x = 42; x < 100; x++) {
    const o = (y * width + x) * 4;
    pixels[o] = 58; pixels[o + 1] = 125; pixels[o + 2] = 188;
  }
  const painter = createPainter({
    pixels, width, height, channels: 4,
    toPixel: (x, y) => [x, height - y],
    encodePng: async () => new Uint8Array()
  });
  const risk = painter.graphicRisk({ x0: 42, x1: 100, top: 62, bottom: 16 });
  assert.ok(risk.score > 0.28);
});

test('painter marks sparse monochrome diagram lines as unsafe to patch', () => {
  const width = 140, height = 100;
  const pixels = new Uint8Array(width * height * 4);
  pixels.fill(255);
  for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
  for (let y = 20; y < 80; y += 8) for (let x = 30; x < 115; x++) {
    const o = (y * width + x) * 4;
    pixels[o] = 20; pixels[o + 1] = 20; pixels[o + 2] = 20;
  }
  for (let x = 30; x < 115; x += 10) for (let y = 20; y < 80; y++) {
    const o = (y * width + x) * 4;
    pixels[o] = 20; pixels[o + 1] = 20; pixels[o + 2] = 20;
  }
  const painter = createPainter({
    pixels, width, height, channels: 4,
    toPixel: (x, y) => [x, height - y],
    encodePng: async () => new Uint8Array()
  });
  const risk = painter.graphicRisk({ x0: 45, x1: 100, top: 70, bottom: 30 });
  assert.ok(risk.structure > 0.6);
  assert.ok(risk.score > 0.28);
});

test('painter does not mistake ordinary short text strokes for diagram lines', () => {
  const width = 140, height = 100;
  const pixels = new Uint8Array(width * height * 4);
  pixels.fill(255);
  for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
  for (let y = 35; y < 70; y += 8) for (let x = 30; x < 115; x += 5) {
    for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 3; dx++) {
      const o = ((y + dy) * width + x + dx) * 4;
      pixels[o] = 20; pixels[o + 1] = 20; pixels[o + 2] = 20;
    }
  }
  const painter = createPainter({
    pixels, width, height, channels: 4,
    toPixel: (x, y) => [x, height - y],
    encodePng: async () => new Uint8Array()
  });
  const risk = painter.graphicRisk({ x0: 45, x1: 100, top: 70, bottom: 30 });
  assert.ok(risk.structure < 0.18);
  assert.ok(risk.score < 0.28);
});
