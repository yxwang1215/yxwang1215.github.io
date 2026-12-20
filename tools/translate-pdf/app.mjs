/**
 * Paper translator — the page controller.
 *
 * Parsing, translation and composition live in their own modules; this file
 * only wires them to the DOM: it reads the form, drives pdf.js for rendering,
 * reports progress, and hands the result to the previews.
 */

import { extractPage, markReferences } from './extract.mjs?v=20261220-layout4';
import { collectJobs, runTranslation, summarize } from './pipeline.mjs?v=20261220-layout4';
import { compose } from './compose.mjs?v=20261220-layout4';
import { createPainter } from './painter.mjs?v=20261220-layout4';
import { FontPack } from './fontpack.mjs?v=20261220-layout4';
import { PROVIDERS, LANGS, probe } from './engines.mjs?v=20261220-layout4';

const CDN = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/';
const RASTER = 3;             // render scale used for colour sampling and formula crops
const STORE_KEY = 'yx-pdf-translate';

const $ = (id) => document.getElementById(id);
const els = {};
for (const id of ['file', 'drop', 'pick', 'filecard', 'filename', 'filemeta', 'clear', 'provider', 'providerHint',
  'keyFields', 'apiKey', 'model', 'baseField', 'baseUrl', 'rememberKey', 'targetLang', 'test', 'testResult',
  'faceMode', 'range', 'concurrency', 'skipRefs', 'keepFurniture', 'protectImages', 'glossary', 'run', 'cancel',
  'layoutMode',
  'progress', 'bar', 'stage', 'error', 'done', 'download', 'stats', 'prev', 'next', 'pageLabel',
  'canvasSrc', 'canvasOut', 'outPlaceholder', 'segments', 'segCount', 'recompose']) els[id] = $(id);

const state = {
  file: null, bytes: null, srcDoc: null, outDoc: null, outUrl: null,
  pages: [], jobs: [], pageNo: 1, busy: false, abort: null, fontPack: null, composeStats: null, lastMode: 'mono'
};

let pdfjs = null;
let pdfjsOptions = {};
/**
 * pdf.js ships with the site; the CDN is only a fallback, so a blocked or
 * slow jsdelivr cannot stop the tool from opening a file.
 */
const loadPdfjs = async () => {
  if (pdfjs) return pdfjs;
  try {
    pdfjs = await import('./lib/pdfjs/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('./lib/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
    pdfjsOptions = { standardFontDataUrl: new URL('./lib/pdfjs/standard_fonts/', import.meta.url).href };
  } catch (err) {
    console.warn('本地 pdf.js 加载失败，改用 CDN', err);
    pdfjs = await import(`${CDN}pdf.min.mjs`);
    pdfjs.GlobalWorkerOptions.workerSrc = `${CDN}pdf.worker.min.mjs`;
    pdfjsOptions = { standardFontDataUrl: `${CDN.replace('/build/', '/')}standard_fonts/` };
  }
  return pdfjs;
};

const openDocument = (lib, bytes) =>
  lib.getDocument({ data: bytes, isEvalSupported: false, ...pdfjsOptions }).promise;

/* ------------------------------------------------------------ settings */

function fillSelects() {
  els.provider.innerHTML = '';
  for (const [key, p] of Object.entries(PROVIDERS)) {
    els.provider.append(new Option(p.label, key));
  }
  els.targetLang.innerHTML = '';
  for (const [key, name] of Object.entries(LANGS)) els.targetLang.append(new Option(name, key));
  els.targetLang.value = 'zh-CN';
}

function readSettings() {
  const provider = els.provider.value;
  const preset = PROVIDERS[provider];
  return {
    provider,
    apiKey: els.apiKey.value.trim(),
    model: els.model.value.trim() || preset.model,
    baseUrl: els.baseUrl.value.trim() || preset.base,
    targetLang: els.targetLang.value,
    sourceLang: 'en',
    concurrency: Math.min(8, Math.max(1, Number(els.concurrency.value) || 4)),
    mode: document.querySelector('input[name=mode]:checked').value,
    faceMode: els.faceMode.value,
    layoutMode: els.layoutMode.value,
    range: els.range.value.trim(),
    skipReferences: els.skipRefs.checked,
    keepFurniture: els.keepFurniture.checked,
    protectImages: els.protectImages.checked,
    glossary: els.glossary.value.split('\n').map((line) => {
      const m = line.split(/[=＝:：]/);
      return m.length >= 2 ? [m[0].trim(), m.slice(1).join(':').trim()] : null;
    }).filter((p) => p && p[0] && p[1])
  };
}

function saveSettings() {
  const s = readSettings();
  const keep = els.rememberKey.checked;
  localStorage.setItem(STORE_KEY, JSON.stringify({
    provider: s.provider, model: els.model.value.trim(), baseUrl: els.baseUrl.value.trim(),
    targetLang: s.targetLang, mode: s.mode, concurrency: s.concurrency,
    skipReferences: s.skipReferences, keepFurniture: s.keepFurniture, protectImages: s.protectImages,
    glossary: els.glossary.value, faceMode: s.faceMode, layoutMode: s.layoutMode, layoutVersion: 2,
    rememberKey: keep, apiKey: keep ? s.apiKey : ''
  }));
}

function restoreSettings() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(STORE_KEY) || '{}'); } catch { /* ignore */ }
  if (saved.provider && PROVIDERS[saved.provider]) els.provider.value = saved.provider;
  if (saved.targetLang && LANGS[saved.targetLang]) els.targetLang.value = saved.targetLang;
  els.model.value = saved.model || '';
  els.baseUrl.value = saved.baseUrl || '';
  els.rememberKey.checked = !!saved.rememberKey;
  els.apiKey.value = saved.apiKey || '';
  els.concurrency.value = saved.concurrency || 4;
  if (saved.faceMode) els.faceMode.value = saved.faceMode;
  if (saved.layoutVersion === 2 && (saved.layoutMode === 'fixed' || saved.layoutMode === 'adaptive')) {
    els.layoutMode.value = saved.layoutMode;
  } else {
    // Earlier releases called the original behavior "adaptive". Existing
    // users are migrated to strict in-place layout so a stale preference
    // cannot silently re-enable reflow.
    els.layoutMode.value = 'fixed';
  }
  els.glossary.value = saved.glossary || '';
  if (typeof saved.skipReferences === 'boolean') els.skipRefs.checked = saved.skipReferences;
  if (typeof saved.keepFurniture === 'boolean') els.keepFurniture.checked = saved.keepFurniture;
  if (typeof saved.protectImages === 'boolean') els.protectImages.checked = saved.protectImages;
  const mode = document.querySelector(`input[name=mode][value="${saved.mode}"]`);
  if (mode) mode.checked = true;
  syncProvider();
}

function syncProvider() {
  const preset = PROVIDERS[els.provider.value];
  els.keyFields.hidden = !preset.needsKey;
  els.baseField.hidden = !(els.provider.value === 'custom' || preset.kind === 'llm');
  els.model.placeholder = preset.model || 'model-name';
  if (!els.model.value) els.model.value = preset.model || '';
  els.providerHint.textContent = preset.needsKey
    ? 'key 只保存在这台机器上，请求从你的浏览器直接发往该厂商。'
    : '不需要注册，也不需要 key；长文建议配合较低并发，避免被限流。';
  els.testResult.hidden = true;
}

/* ------------------------------------------------------------ plumbing */

const setStage = (text, ratio) => {
  els.progress.hidden = false;
  els.stage.textContent = text;
  if (typeof ratio === 'number') els.bar.style.width = `${Math.round(ratio * 100)}%`;
};

const fail = (err) => {
  console.error(err);
  els.error.hidden = false;
  els.error.textContent = err?.name === 'AbortError' ? '已取消。' : `出错了：${err?.message || err}`;
};

function parseRange(text, total) {
  if (!text) return null;
  const keep = new Set();
  for (const part of text.split(/[,，]/)) {
    const m = part.trim().match(/^(\d+)\s*(?:[-–~]\s*(\d+))?$/);
    if (!m) continue;
    const a = Math.max(1, Number(m[1]));
    const b = Math.min(total, Number(m[2] || m[1]));
    for (let i = a; i <= b; i++) keep.add(i);
  }
  return keep.size ? keep : null;
}

const fmtSize = (n) => n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`;

/* --------------------------------------------------------------- file */

async function openFile(file) {
  if (!file) return;
  if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') { fail(new Error('请选择 PDF 文件')); return; }
  els.error.hidden = true;
  els.done.hidden = true;
  // Show the file before any slow step, so a stalled parse never looks like
  // a dropped file that the page simply ignored.
  state.file = file;
  els.filecard.hidden = false;
  els.drop.hidden = true;
  els.filename.textContent = file.name;
  els.filemeta.textContent = `${fmtSize(file.size)} · 正在读取…`;
  els.run.disabled = true;

  try {
    state.bytes = new Uint8Array(await file.arrayBuffer());
    state.pages = [];
    state.jobs = [];
    state.outDoc = null;
    if (state.outUrl) { URL.revokeObjectURL(state.outUrl); state.outUrl = null; }
    els.canvasOut.getContext('2d').clearRect(0, 0, els.canvasOut.width, els.canvasOut.height);
    els.outPlaceholder.hidden = false;
    els.segments.innerHTML = '';
    els.recompose.disabled = true;

    const lib = await loadPdfjs();
    state.srcDoc = await openDocument(lib, state.bytes.slice());
    state.pageNo = 1;
    els.filemeta.textContent = `${state.srcDoc.numPages} 页 · ${fmtSize(file.size)}`;
    els.run.disabled = false;
    await showPages();
  } catch (err) {
    state.srcDoc = null;
    els.filemeta.textContent = `${fmtSize(file.size)} · 打开失败`;
    fail(err?.name === 'PasswordException'
      ? new Error('这个 PDF 有密码保护，请先解除加密')
      : new Error(`打不开这个 PDF：${err?.message || err}`));
  }
}

async function renderInto(canvas, doc, pageNo) {
  if (!doc || pageNo < 1 || pageNo > doc.numPages) return;
  const page = await doc.getPage(pageNo);
  const width = canvas.parentElement.clientWidth || 420;
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(2.2, Math.max(0.6, width / base.width)) * (window.devicePixelRatio > 1 ? 1.4 : 1);
  const viewport = page.getViewport({ scale });
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
}

async function showPages() {
  const total = state.srcDoc?.numPages || 0;
  const outTotal = state.outDoc?.numPages || 0;
  els.pageLabel.textContent = total ? `第 ${state.pageNo} / ${total} 页` : '未载入';
  await renderInto(els.canvasSrc, state.srcDoc, state.pageNo);
  if (state.outDoc) {
    const target = state.lastMode === 'dual' ? state.pageNo * 2 : state.pageNo;
    await renderInto(els.canvasOut, state.outDoc, Math.min(target, outTotal));
    els.outPlaceholder.hidden = true;
  }
}

/* ----------------------------------------------------------- rendering */

async function encodePngFromRgba(rgba, w, h) {
  const data = new ImageData(new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength), w, h);
  const canvas = typeof OffscreenCanvas === 'function'
    ? new OffscreenCanvas(w, h)
    : Object.assign(document.createElement('canvas'), { width: w, height: h });
  canvas.getContext('2d').putImageData(data, 0, 0);
  const blob = canvas.convertToBlob
    ? await canvas.convertToBlob({ type: 'image/png' })
    : await new Promise((res) => canvas.toBlob(res, 'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}

/** Render one page at RASTER scale and wrap it in a painter for `compose`. */
async function makePainter(index) {
  const page = await state.srcDoc.getPage(index + 1);
  const viewport = page.getViewport({ scale: RASTER, rotation: 0 });
  const canvas = document.createElement('canvas');
  canvas.width = Math.min(6000, Math.ceil(viewport.width));
  canvas.height = Math.min(6000, Math.ceil(viewport.height));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const [vx0, , , vy1] = page.view;
  const painter = createPainter({
    pixels: image.data, width: canvas.width, height: canvas.height, channels: 4,
    toPixel: (x, y) => [(x - vx0) * RASTER, (vy1 - y) * RASTER],
    encodePng: encodePngFromRgba
  });
  painter.release = () => { canvas.width = canvas.height = 0; page.cleanup(); };
  return painter;
}

/* ---------------------------------------------------------------- run */

async function translateDocument() {
  if (state.busy || !state.srcDoc) return;
  const settings = readSettings();
  if (PROVIDERS[settings.provider].needsKey && !settings.apiKey) { fail(new Error('这个服务需要 API key')); return; }
  saveSettings();

  state.busy = true;
  state.abort = new AbortController();
  els.run.disabled = true;
  els.cancel.hidden = false;
  els.error.hidden = true;
  els.done.hidden = true;
  const started = performance.now();

  try {
    const total = state.srcDoc.numPages;
    const wanted = parseRange(settings.range, total);

    // 1. Parse the pages we are going to touch.
    const pages = [];
    for (let i = 1; i <= total; i++) {
      if (wanted && !wanted.has(i)) { pages.push({ number: i, blocks: [] }); continue; }
      setStage(`解析第 ${i}/${total} 页…`, (i / total) * 0.18);
      const page = await state.srcDoc.getPage(i);
      await page.getOperatorList();          // resolves the real font names
      const text = await page.getTextContent();
      const [x0, y0, x1, y1] = page.view;
      pages.push(extractPage(text, {
        number: i, width: x1 - x0, height: y1 - y0,
        fontName: (id) => { try { return page.commonObjs.get(id)?.name || ''; } catch { return ''; } }
      }));
      page.cleanup();
      if (state.abort.signal.aborted) throw new DOMException('aborted', 'AbortError');
    }
    markReferences(pages);
    state.pages = pages;

    // 2. Translate.
    const { blocks, pending } = collectJobs(pages, settings);
    state.jobs = blocks;
    if (!blocks.length) throw new Error('没有找到可翻译的文字。扫描版 PDF 需要先做 OCR。');
    setStage(`翻译 0/${pending.length} 段…`, 0.2);
    let errors = 0;
    await runTranslation(pending, { ...settings, cache: new Map() }, {
      signal: state.abort.signal,
      onProgress: (done, count) => setStage(`翻译 ${done}/${count} 段…`, 0.2 + 0.55 * (done / Math.max(1, count))),
      onError: () => { errors++; }
    });

    // 3. Compose.
    setStage('加载中文字体…', 0.78);
    state.fontPack = state.fontPack || new FontPack({
      faces: { serif: './assets/NotoSerifSC-sub.ttf.gz', sans: './assets/NotoSansSC-sub.ttf.gz' },
      wasmUrl: './lib/hb-subset.wasm'
    });
    await buildOutput(settings, 0.82);

    const spent = ((performance.now() - started) / 1000).toFixed(0);
    const sum = summarize(pages);
    const layout = state.composeStats || {};
    els.stats.textContent = `${sum.translated} 段译文 · ${sum.formulas} 处行内公式保留 · ` +
      `${sum.skipped} 段按原样保留${layout.collisions ? ` · ${layout.collisions} 段空间不足而保留原文` : ''}` +
      `${errors ? ` · ${errors} 段翻译失败` : ''} · ${layout.shrunk || 0} 段自动缩小 · 用时 ${spent}s`;
    els.done.hidden = false;
    setStage('完成', 1);
    renderSegments();
  } catch (err) {
    fail(err);
  } finally {
    state.busy = false;
    state.abort = null;
    els.run.disabled = false;
    els.cancel.hidden = true;
  }
}

/** Compose (or re-compose after edits) and refresh the preview and download. */
async function buildOutput(settings, base = 0.1) {
  setStage('排版译文…', base);
  const result = await compose({
    srcBytes: state.bytes,
    pages: state.pages,
    mode: settings.mode,
    lib: window.PDFLib,
    fontkit: window.fontkit,
    fontPack: state.fontPack,
    options: {
      protectImages: settings.protectImages,
      faceMode: settings.faceMode,
      layoutMode: settings.layoutMode
    },
    painter: makePainter,
    onStatus: (msg) => setStage(msg, base),
    onProgress: (done, count) => setStage(`排版第 ${done}/${count} 页…`, base + (1 - base) * (done / count))
  });

  state.composeStats = result.stats;
  if (state.outUrl) URL.revokeObjectURL(state.outUrl);
  const { bytes } = result;
  const blob = new Blob([bytes], { type: 'application/pdf' });
  state.outUrl = URL.createObjectURL(blob);
  state.lastMode = settings.mode;
  const stem = (state.file?.name || 'paper').replace(/\.pdf$/i, '');
  els.download.href = state.outUrl;
  els.download.download = `${stem}-${settings.mode === 'dual' ? '双语' : '中文'}.pdf`;
  els.download.textContent = `下载译文 PDF（${fmtSize(blob.size)}）`;

  const lib = await loadPdfjs();
  state.outDoc = await openDocument(lib, bytes.slice());
  await showPages();
}

/* ------------------------------------------------------------ segments */

function renderSegments() {
  const list = state.jobs.filter((b) => b.translation);
  els.segCount.textContent = `${list.length} 段`;
  els.segments.innerHTML = '';
  const frag = document.createDocumentFragment();
  list.slice(0, 400).forEach((block, i) => {
    const row = document.createElement('div');
    row.className = 'seg';
    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.innerHTML = `<span class="tag">${block.kind}</span><span>第 ${block.page || ''} 段 ${i + 1}</span>` +
      (block.skipped ? `<span>${block.skipped}</span>` : '');
    const src = document.createElement('p');
    src.textContent = block.source;
    const out = document.createElement('textarea');
    out.value = block.translation;
    out.addEventListener('input', () => {
      block.translation = out.value;
      els.recompose.disabled = false;
    });
    row.append(meta, src, out);
    frag.append(row);
  });
  els.segments.append(frag);
  if (list.length > 400) {
    const note = document.createElement('p');
    note.className = 'hint';
    note.textContent = `只列出前 400 段（共 ${list.length} 段）。`;
    els.segments.append(note);
  }
}

/* --------------------------------------------------------------- events */

fillSelects();
restoreSettings();

els.provider.addEventListener('change', () => { els.model.value = PROVIDERS[els.provider.value].model || ''; syncProvider(); });
els.file.addEventListener('change', () => openFile(els.file.files[0]));
const pickFile = () => els.file.click();
els.pick.addEventListener('click', (e) => { e.stopPropagation(); pickFile(); });
els.drop.addEventListener('click', pickFile);
els.drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pickFile(); } });
els.clear.addEventListener('click', () => {
  if (state.outUrl) URL.revokeObjectURL(state.outUrl);
  state.file = null; state.bytes = null; state.srcDoc = null; state.outDoc = null;
  state.pages = []; state.jobs = []; state.composeStats = null; state.outUrl = null;
  els.drop.hidden = false; els.filecard.hidden = true; els.run.disabled = true;
  els.pageLabel.textContent = '未载入'; els.done.hidden = true; els.progress.hidden = true;
  els.segments.replaceChildren(); els.segCount.textContent = '';
  els.outPlaceholder.hidden = false;
  els.canvasOut.width = 1; els.canvasOut.height = 1;
  els.file.value = '';
});
for (const type of ['dragenter', 'dragover']) {
  els.drop.addEventListener(type, (e) => { e.preventDefault(); els.drop.classList.add('over'); });
}
for (const type of ['dragleave', 'drop']) {
  els.drop.addEventListener(type, (e) => { e.preventDefault(); els.drop.classList.remove('over'); });
}
els.drop.addEventListener('drop', (e) => openFile(e.dataTransfer?.files?.[0]));
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => { if (!state.busy && e.dataTransfer?.files?.length) { e.preventDefault(); openFile(e.dataTransfer.files[0]); } });

els.run.addEventListener('click', translateDocument);
els.cancel.addEventListener('click', () => state.abort?.abort());
els.prev.addEventListener('click', () => { if (state.pageNo > 1) { state.pageNo--; showPages(); } });
els.next.addEventListener('click', () => { if (state.pageNo < (state.srcDoc?.numPages || 1)) { state.pageNo++; showPages(); } });
els.recompose.addEventListener('click', async () => {
  els.recompose.disabled = true;
  try { await buildOutput(readSettings(), 0.1); setStage('已按修改重新生成', 1); }
  catch (err) { fail(err); els.recompose.disabled = false; }
});

els.test.addEventListener('click', async () => {
  const settings = readSettings();
  els.testResult.hidden = false;
  els.testResult.textContent = '正在测试…';
  try {
    const out = await probe({ ...settings, cache: new Map() });
    els.testResult.textContent = `连接正常，返回：${out.slice(0, 60)}`;
  } catch (err) {
    els.testResult.textContent = `连接失败：${err.message}`;
  }
});

for (const tab of document.querySelectorAll('.tabs button')) {
  tab.addEventListener('click', () => {
    for (const other of document.querySelectorAll('.tabs button')) other.classList.toggle('active', other === tab);
    for (const pane of document.querySelectorAll('.tabpane')) pane.classList.toggle('active', pane.dataset.pane === tab.dataset.tab);
    if (tab.dataset.tab === 'preview') showPages();
  });
}

for (const el of [els.targetLang, els.faceMode, els.layoutMode, els.concurrency, els.skipRefs, els.keepFurniture, els.protectImages, els.glossary, els.rememberKey]) {
  el.addEventListener('change', saveSettings);
}

window.addEventListener('unhandledrejection', (e) => { if (!state.busy) fail(e.reason); });
window.addEventListener('beforeunload', (e) => { if (state.busy) { e.preventDefault(); e.returnValue = ''; } });
