/**
 * Write the translation back onto the original pages.
 *
 * The original page objects are kept untouched, so vectors, figures, images
 * and display equations stay exactly as they were. Only the lines that were
 * translated get covered with a patch in their own background colour, and the
 * translated text is drawn on the original baselines. Inline formulas are
 * re-inserted as bitmaps cropped from a high-resolution render of the page.
 */

import { fitBlock } from './layout.mjs?v=20261220-layout2';

const clamp01 = (v) => Math.max(0, Math.min(1, v));

/**
 * @param {Object}   job
 * @param {Uint8Array} job.srcBytes       the original PDF
 * @param {Array}    job.pages            page models, blocks carry `.translation`
 * @param {Function} job.painter          async (pageIndex) => painter for that page
 * @param {Object}   job.fontPack         FontPack instance, already loaded
 * @param {Object}   job.lib              { PDFDocument, rgb, degrees } from pdf-lib
 * @param {Object}   job.fontkit          @pdf-lib/fontkit
 * @param {'mono'|'dual'} job.mode
 */
export async function compose(job) {
  const { srcBytes, pages, painter, fontPack, lib, fontkit, mode = 'mono', onProgress, onStatus, options = {} } = job;
  const { PDFDocument, rgb } = lib;
  const src = await PDFDocument.load(srcBytes, { ignoreEncryption: true, updateMetadata: false });
  const out = await PDFDocument.create();
  out.registerFontkit(fontkit);

  // Match the original body face: a paper set in Times gets a Chinese serif,
  // everything else a sans. Only the faces a document needs are embedded.
  const faceMode = options.faceMode || 'auto';
  const faceOf = (block) => faceMode === 'auto' ? (block.face === 'serif' ? 'serif' : 'sans') : faceMode;
  const textByFace = new Map();
  for (const page of pages) {
    for (const block of page.blocks || []) {
      if (!block.translation) continue;
      const face = faceOf(block);
      textByFace.set(face, (textByFace.get(face) || '') + block.translation);
    }
  }
  const fonts = new Map();
  for (const [face, text] of textByFace) {
    const name = await fontPack.ensure(face, onStatus);
    fonts.set(face, await out.embedFont(fontPack.subsetFor(text, name), { subset: false }));
  }
  const fallback = fonts.values().next().value;
  const fontFor = (block) => fonts.get(faceOf(block)) || fallback;
  const measureWith = (font) => (text, size) => {
    try { return font.widthOfTextAtSize(text, size); } catch { return size * 0.6 * text.length; }
  };

  const indices = src.getPageIndices();
  const originals = mode === 'dual' ? await out.copyPages(src, indices) : null;
  const targets = await out.copyPages(src, indices);

  const stats = { blocks: 0, drawn: 0, skipped: 0, collisions: 0, images: 0, shrunk: 0 };

  for (let i = 0; i < indices.length; i++) {
    if (mode === 'dual') out.addPage(originals[i]);
    const page = out.addPage(targets[i]);
    const model = pages[i];
    const todo = model.blocks.filter((b) => b.translation && b.translation !== b.source);
    const redactions = model.blocks.filter((b) => b.kind === 'line-number');
    if (todo.length || redactions.length) {
      const paint = await painter(i);
      await drawPage({ page, model, todo, redactions, paint, fontFor, measureWith, rgb, out, options, stats });
      paint.release?.();
    }
    onProgress?.(i + 1, indices.length);
  }

  const bytes = await out.save({ useObjectStreams: true });
  return { bytes, stats };
}

async function drawPage({ page, model, todo, redactions = [], paint, fontFor, measureWith, rgb, out, options, stats }) {
  const plans = [];
  for (const block of redactions) {
    const patches = block.lines.map((line) => {
      const rect = expand(line, 1.15);
      const local = paint.sample(rect);
      return { rect, color: local.bg };
    });
    plans.push({ block, patches, redaction: true, fg: [0, 0, 0] });
  }
  for (const block of todo) {
    stats.blocks++;
    const probe = paint.sample(expand(block, 1.5));
    const risk = paint.graphicRisk?.(block);
    if (options.protectImages !== false && ((risk && risk.score > 0.28) || !probe.uniform)) {
      stats.skipped++; block.skipped = '疑似位于图表上，保留原文'; continue;
    }
    const fg = probe.fg;
    const font = fontFor(block);
    const measure = measureWith(font);
    const frags = new Map(block.mathSegments.map((f) => [f.id, f]));
    const phWidth = (id, size) => {
      const f = frags.get(id);
      if (!f) return 0;
      const scale = size / (f.size || block.size);
      return Math.max(2, (f.x1 - f.x0) * scale) + size * 0.12;
    };

    // Leave a small breathing room before the next source block. This turns
    // an otherwise harmless extra Chinese line into a safe fit decision,
    // instead of allowing it to overwrite the next paragraph.
    const next = model.blocks
      .filter((candidate) => candidate !== block && candidate.top < block.bottom + 0.5)
      .filter((candidate) => candidate.column === block.column || candidate.column < 0 || block.column < 0)
      .sort((a, b) => b.top - a.top)[0];
    const maxBottom = next
      ? next.top + Math.max(1.2, block.size * 0.26)
      : (options.pageMargin ?? 16);
    const fit = fitBlock(block, block.translation, measure, phWidth, {
      minScale: block.kind === 'heading' ? 0.62 : 0.46,
      maxLineBonus: options.layoutMode === 'compact' ? 1 : 0,
      maxX: page.getWidth() - (options.pageMargin ?? 16),
      boxX0: block.boxX0,
      boxX1: block.boxX1,
      maxBottom
    });
    const budget = block.lines.length + (options.layoutMode === 'compact' && block.lines.length > 1 ? 1 : 0);
    if (fit.overflow > 0.1 || fit.lines.length > budget) {
      stats.skipped++; stats.collisions++; block.skipped = '排版空间不足，保留原文';
      continue;
    }
    if (fit.size < block.size * 0.8) stats.shrunk++;
    // Cover both the original source rows and any extra whitespace used by a
    // continuation row. Every rectangle is sampled independently so shaded
    // boxes keep their local background colour.
    const rows = [...block.lines, ...fit.lines];
    const patches = rows.map((line) => {
      const lineX0 = Number.isFinite(line.x0) ? line.x0 : line.x;
      const lineX1 = Number.isFinite(line.x1)
        ? line.x1
        : line.x + line.width + (line.extra || 0) * Math.max(0, line.tokens.length - 1);
      const rect = expand({
        ...line,
        x0: lineX0,
        x1: lineX1
      }, 0.9);
      const local = paint.sample(rect);
      return { rect, color: local.uniform ? local.bg : probe.bg };
    });
    plans.push({ block, patches, fg, fit, font, measure, frags });
  }

  // Patches first, so a patch can never cover text drawn for a neighbour.
  for (const plan of plans) {
    for (const patch of plan.patches) {
      const [r, g, b] = patch.color;
      page.drawRectangle({
        x: patch.rect.x0,
        y: patch.rect.bottom,
        width: Math.max(0, patch.rect.x1 - patch.rect.x0),
        height: Math.max(0, patch.rect.top - patch.rect.bottom),
        color: rgb(clamp01(r / 255), clamp01(g / 255), clamp01(b / 255))
      });
    }
  }

  for (const plan of plans) {
    if (plan.redaction) continue;
    const { block, fg } = plan;
    const { fit, font, measure, frags } = plan;
    const color = rgb(clamp01(fg[0] / 255), clamp01(fg[1] / 255), clamp01(fg[2] / 255));
    const bold = block.bold || block.kind === 'heading';
    for (const line of fit.lines) {
      let x = line.x;
      let buffer = '';
      // A justified line is drawn token by token with the slack shared out
      // between them; otherwise whole runs go down in one operation.
      const write = (text, extra = 0) => {
        const opts = { x, y: line.y, size: fit.size, font, color };
        page.drawText(text, opts);
        if (bold) page.drawText(text, { ...opts, x: x + fit.size * 0.028 });
        x += measure(text, fit.size) + extra;
      };
      const flush = (extra = 0) => { if (buffer) { write(buffer, extra); buffer = ''; } };
      for (let tokenIndex = 0; tokenIndex < line.tokens.length; tokenIndex++) {
        const token = line.tokens[tokenIndex];
        const extra = token.kind !== 'space' && tokenIndex < line.tokens.length - 1 ? line.extra || 0 : 0;
        if (token.kind === 'ph') {
          flush(extra);
          const frag = frags.get(token.id);
          if (frag) {
            const drawn = await drawFragment({ page, frag, paint, out, size: fit.size, x, baseline: line.y, block });
            x += drawn;
            if (drawn) stats.images++;
          }
          x += extra;
        } else if (line.extra) {
          flush();
          write(token.text, extra);
        } else buffer += token.text;
      }
      flush();
    }
    stats.drawn++;
    block.layout = { size: fit.size, lines: fit.lines.length, overflow: fit.overflow };
  }
}

/** Put an inline formula back as a bitmap cropped from the rendered page. */
async function drawFragment({ page, frag, paint, out, size, x, baseline, block }) {
  const scale = size / (frag.size || block.size);
  const pad = Math.max(0.4, frag.size * 0.06);
  const rect = { x0: frag.x0 - pad, x1: frag.x1 + pad, top: frag.top + pad, bottom: frag.bottom - pad };
  const png = await paint.crop(rect);
  const width = (rect.x1 - rect.x0) * scale;
  const height = (rect.top - rect.bottom) * scale;
  const gap = size * 0.06;
  if (!png) return width + gap;
  const image = await out.embedPng(png);
  const dy = (frag.bottom - frag.y - pad) * scale; // keep the formula on the baseline
  page.drawImage(image, { x: x + gap / 2, y: baseline + dy, width, height });
  return width + gap;
}

function expand(box, factor) {
  const pad = Math.min(1.6, 0.1 * (box.size || 10)) * factor;
  return {
    x0: box.x0 - pad,
    x1: box.x1 + pad,
    top: (box.top ?? box.y) + pad * 0.5,
    bottom: (box.bottom ?? box.y) - pad * 0.5,
    size: box.size
  };
}
