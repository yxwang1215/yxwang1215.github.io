/**
 * Colour sampling and formula cropping on a rendered page.
 *
 * Works on a plain pixel buffer so the browser (canvas ImageData) and the
 * Node tests (a PPM render) share the same logic. Sampling is what lets a
 * patch match a coloured table row or a shaded box instead of always being
 * white, and what tells us a text run sits on top of a figure, where patching
 * would do more harm than leaving the English in place.
 */

const BUCKET = 12;
const key = (r, g, b) => ((r / BUCKET | 0) << 16) | ((g / BUCKET | 0) << 8) | (b / BUCKET | 0);

export function createPainter({ pixels, width, height, channels = 4, toPixel, encodePng }) {
  const at = (px, py) => {
    const o = (py * width + px) * channels;
    return [pixels[o], pixels[o + 1], pixels[o + 2]];
  };

  const box = (rect) => {
    const a = toPixel(rect.x0, rect.top);
    const b = toPixel(rect.x1, rect.bottom);
    const x0 = Math.max(0, Math.min(width - 1, Math.floor(Math.min(a[0], b[0]))));
    const x1 = Math.max(0, Math.min(width, Math.ceil(Math.max(a[0], b[0]))));
    const y0 = Math.max(0, Math.min(height - 1, Math.floor(Math.min(a[1], b[1]))));
    const y1 = Math.max(0, Math.min(height, Math.ceil(Math.max(a[1], b[1]))));
    return { x0, y0, x1: Math.max(x1, x0 + 1), y1: Math.max(y1, y0 + 1) };
  };

  const inspect = (rect) => {
      const r = box(rect);
      const w = r.x1 - r.x0;
      const h = r.y1 - r.y0;
      const step = Math.max(1, Math.floor(Math.sqrt((w * h) / 2500)));
      const hist = new Map();
      const samples = [];
      let total = 0;
      for (let y = r.y0; y < r.y1; y += step) {
        for (let x = r.x0; x < r.x1; x += step) {
          const c = at(x, y);
          samples.push([x, y, c[0], c[1], c[2]]);
          const k = key(c[0], c[1], c[2]);
          let e = hist.get(k);
          if (!e) hist.set(k, (e = { n: 0, r: 0, g: 0, b: 0 }));
          e.n++; e.r += c[0]; e.g += c[1]; e.b += c[2];
          total++;
        }
      }
      if (!total) return {
        bg: [255, 255, 255], fg: [0, 0, 0], uniform: true,
        coverage: 1, inkShare: 0, vividShare: 0, structure: 0, complexity: 0
      };
      let top = null;
      for (const e of hist.values()) if (!top || e.n > top.n) top = e;
      const bg = [top.r / top.n, top.g / top.n, top.b / top.n];
      const coverage = top.n / total;

      let ink = null;
      let vivid = 0;
      for (const e of hist.values()) {
        const c = [e.r / e.n, e.g / e.n, e.b / e.n];
        const d = Math.hypot(c[0] - bg[0], c[1] - bg[1], c[2] - bg[2]);
        if (Math.max(...c) - Math.min(...c) > 28 && d > 28) vivid += e.n;
        if (d < 70) continue;
        if (!ink || e.n > ink.n) ink = { n: e.n, c };
      }
      const inkShare = ink ? ink.n / total : 0;
      const vividShare = vivid / total;
      // Long horizontal or vertical runs are a strong signal for a diagram,
      // even when the figure is monochrome and occupies little ink overall.
      // Ordinary text has short strokes, so its maximum row/column occupancy
      // stays low in the padded neighborhood.
      const darkRows = new Map();
      const darkCols = new Map();
      for (const [x, y, r0, g0, b0] of samples) {
        if (Math.hypot(r0 - bg[0], g0 - bg[1], b0 - bg[2]) < 70) continue;
        if (!darkRows.has(y)) darkRows.set(y, []);
        if (!darkCols.has(x)) darkCols.set(x, []);
        darkRows.get(y).push(x);
        darkCols.get(x).push(y);
      }
      const sampleRows = Math.max(1, new Set(samples.map((sample) => sample[1])).size);
      const sampleCols = Math.max(1, new Set(samples.map((sample) => sample[0])).size);
      const longestRun = (values) => {
        values.sort((a, b) => a - b);
        let best = 0, run = 0;
        for (let i = 0; i < values.length; i++) {
          run = i && values[i] - values[i - 1] <= step * 1.5 ? run + 1 : 1;
          best = Math.max(best, run);
        }
        return best;
      };
      const rowStructure = Math.max(0, ...[...darkRows.values()].map(longestRun)) / sampleCols;
      const colStructure = Math.max(0, ...[...darkCols.values()].map(longestRun)) / sampleRows;
      const structure = Math.max(rowStructure, colStructure);
      // A second vivid colour or a broad spread of non-background pixels is
      // usually a chart, diagram, table rule, or screenshot. Text on a flat
      // page remains dominated by one background bucket and a small amount of
      // dark ink. The stricter threshold prevents patches from destroying
      // vector figures that happen to have a lot of white space.
      const uniform = coverage >= 0.62 && vividShare < 0.12 && inkShare < 0.38;
      return {
        bg: bg.map(Math.round), fg: (ink ? ink.c : [0, 0, 0]).map(Math.round),
        uniform, coverage, inkShare, vividShare, structure, complexity: 1 - coverage
      };
  };

  return {
    /** Background colour, ink colour, and whether the area is flat enough to patch. */
    sample(rect) {
      return inspect(rect);
    },

    /** Score nearby graphics independently of the text pixels in a single line. */
    graphicRisk(rect) {
      const widthPt = Math.max(1, rect.x1 - rect.x0);
      const heightPt = Math.max(1, rect.top - rect.bottom);
      const padded = {
        x0: rect.x0 - Math.max(8, widthPt * 0.22),
        x1: rect.x1 + Math.max(8, widthPt * 0.22),
        top: rect.top + Math.max(7, heightPt * 1.8),
        bottom: rect.bottom - Math.max(7, heightPt * 1.8)
      };
      const info = inspect(padded);
      const spread = Math.max(0, info.complexity - info.inkShare * 0.6);
      const lineStructure = Math.max(0, info.structure - 0.18);
      const score = Math.min(1, spread * 1.8 + info.vividShare * 2.8 + lineStructure * 0.65);
      return { score, ...info };
    },

    /** PNG of the rectangle, used to put inline formulas back. */
    async crop(rect) {
      const r = box(rect);
      const w = r.x1 - r.x0;
      const h = r.y1 - r.y0;
      if (w < 2 || h < 2 || w > 4000 || h > 4000) return null;
      const rgba = new Uint8Array(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const c = at(r.x0 + x, r.y0 + y);
          const o = (y * w + x) * 4;
          rgba[o] = c[0]; rgba[o + 1] = c[1]; rgba[o + 2] = c[2]; rgba[o + 3] = 255;
        }
      }
      return encodePng(rgba, w, h);
    }
  };
}
