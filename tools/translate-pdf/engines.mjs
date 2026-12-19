/**
 * Translation back ends.
 *
 * Everything runs in the visitor's browser: the PDF itself never leaves the
 * machine, only the extracted text goes to the service the visitor picked.
 *
 *  - `google`   keyless, free, CORS-open machine translation
 *  - `mymemory` keyless fallback
 *  - `openai`   any OpenAI-compatible chat endpoint, key supplied by the user
 *  - `gemini`   Google AI Studio REST, key supplied by the user
 */

export const PROVIDERS = {
  google: { label: '免费 · 免 key（Google 机器翻译）', needsKey: false, kind: 'mt' },
  mymemory: { label: '免费 · 免 key（MyMemory，备用）', needsKey: false, kind: 'mt' },
  deepseek: { label: 'DeepSeek（自带 key）', needsKey: true, kind: 'llm', base: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  siliconflow: { label: '硅基流动（自带 key）', needsKey: true, kind: 'llm', base: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen3-8B' },
  dashscope: { label: '阿里云百炼 / 通义（自带 key）', needsKey: true, kind: 'llm', base: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  openai: { label: 'OpenAI（自带 key）', needsKey: true, kind: 'llm', base: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  gemini: { label: 'Gemini（自带 key）', needsKey: true, kind: 'gemini', base: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.0-flash' },
  custom: { label: '自定义 OpenAI 兼容接口', needsKey: true, kind: 'llm', base: '', model: '' }
};

export const LANGS = {
  'zh-CN': '简体中文', 'zh-TW': '繁體中文', en: 'English', ja: '日本語',
  ko: '한국어', fr: 'Français', de: 'Deutsch', es: 'Español', ru: 'Русский'
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PH = /\{([vg])(\d+)\}/g;

class HttpError extends Error {
  constructor(status, body) {
    super(`HTTP ${status}: ${String(body).slice(0, 300)}`);
    this.status = status;
  }
}

async function request(url, init, timeout = 60000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  const signal = init.signal
    ? AbortSignal.any ? AbortSignal.any([init.signal, ctl.signal]) : ctl.signal
    : ctl.signal;
  try {
    const res = await fetch(url, { ...init, signal });
    const text = await res.text();
    if (!res.ok) throw new HttpError(res.status, text);
    return text;
  } finally { clearTimeout(timer); }
}

/* ---------------------------------------------------------------- engines */

/** Chrome's dictionary endpoint: no key, CORS-open, several `q` per request. */
async function googleBatch(texts, cfg, signal) {
  const params = new URLSearchParams({ client: 'dict-chrome-ex', sl: cfg.sourceLang || 'en', tl: cfg.targetLang });
  const qs = texts.map((t) => 'q=' + encodeURIComponent(t)).join('&');
  const body = await request(`https://clients5.google.com/translate_a/t?${params}&${qs}`, { signal }, 45000);
  let data;
  try { data = JSON.parse(body); } catch { throw new Error('翻译服务返回了无法解析的内容'); }
  // One text  -> ["译文"] or [["译文","en"]]; several -> ["译1","译2", ...]
  const flat = (v) => Array.isArray(v) ? flat(v[0]) : String(v ?? '');
  if (texts.length === 1) return [flat(data)];
  if (!Array.isArray(data) || data.length !== texts.length) throw new Error('翻译服务返回的条数不符');
  return data.map(flat);
}

async function mymemoryOne(text, cfg, signal) {
  const pair = `${cfg.sourceLang || 'en'}|${cfg.targetLang}`;
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=${encodeURIComponent(pair)}`;
  const body = await request(url, { signal }, 45000);
  const data = JSON.parse(body);
  const out = data?.responseData?.translatedText;
  if (!out) throw new Error(data?.responseDetails || 'MyMemory 无返回');
  return out;
}

function llmPrompt(cfg, count) {
  const lang = LANGS[cfg.targetLang] || cfg.targetLang;
  const glossary = cfg.glossary?.length
    ? `\n术语表（务必严格使用）：\n${cfg.glossary.map(([a, b]) => `- ${a} => ${b}`).join('\n')}`
    : '';
  return `你是学术论文翻译引擎。把用户给出的 ${count} 个片段翻译成${lang}。

规则：
1. 逐条翻译，保持顺序，输出一个 JSON 数组，长度必须正好是 ${count}，元素为字符串，不要任何额外说明或 Markdown 代码块。
2. 原样保留 {v1} {v2} 这类占位符，它们代表公式，位置要符合译文语序。
3. 保留数字、变量名、引用标记（如 [12]）、专有名词与英文缩写（如 Transformer、BLEU）。
4. 译文要通顺自然，符合${lang}学术写作习惯，不要逐词硬译，不要添加原文没有的内容。
5. 片段可能是从 PDF 中截取的半句，照常翻译即可，不要补全。${glossary}`;
}

function parseJsonArray(raw, count) {
  let s = String(raw).trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/, '').trim();
  const start = s.indexOf('[');
  const end = s.lastIndexOf(']');
  if (start >= 0 && end > start) s = s.slice(start, end + 1);
  const arr = JSON.parse(s);
  if (!Array.isArray(arr) || arr.length !== count) throw new Error(`模型返回 ${Array.isArray(arr) ? arr.length : '?'} 条，期望 ${count} 条`);
  return arr.map((v) => String(v ?? ''));
}

async function openaiBatch(texts, cfg, signal) {
  const base = (cfg.baseUrl || PROVIDERS[cfg.provider]?.base || '').replace(/\/+$/, '');
  const url = /\/chat\/completions$/.test(base) ? base : `${base}/chat/completions`;
  const payload = {
    model: cfg.model,
    temperature: 0.2,
    messages: [
      { role: 'system', content: llmPrompt(cfg, texts.length) },
      { role: 'user', content: JSON.stringify(texts) }
    ]
  };
  if (cfg.jsonMode) payload.response_format = { type: 'json_object' };
  const body = await request(url, {
    method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
    body: JSON.stringify(payload)
  }, 180000);
  const data = JSON.parse(body);
  const content = data?.choices?.[0]?.message?.content;
  if (!content) throw new Error('模型没有返回内容');
  return parseJsonArray(content, texts.length);
}

async function geminiBatch(texts, cfg, signal) {
  const base = (cfg.baseUrl || PROVIDERS.gemini.base).replace(/\/+$/, '');
  const url = `${base}/models/${encodeURIComponent(cfg.model)}:generateContent?key=${encodeURIComponent(cfg.apiKey)}`;
  const body = await request(url, {
    method: 'POST', signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: llmPrompt(cfg, texts.length) }] },
      contents: [{ role: 'user', parts: [{ text: JSON.stringify(texts) }] }],
      generationConfig: { temperature: 0.2, responseMimeType: 'application/json' }
    })
  }, 180000);
  const data = JSON.parse(body);
  const content = data?.candidates?.[0]?.content?.parts?.map((p) => p.text).join('') || '';
  if (!content) throw new Error('模型没有返回内容');
  return parseJsonArray(content, texts.length);
}

/* --------------------------------------------------------------- batching */

/**
 * Group segments so each request stays inside the engine's comfortable size.
 *
 * The free endpoints are asked for one segment at a time: given several `q`
 * parameters they sometimes answer with an empty string, or with another
 * query's translation, and a silently mismatched answer is worse than a few
 * more requests.
 */
function makeBatches(texts, cfg) {
  const kind = PROVIDERS[cfg.provider]?.kind || 'mt';
  const maxChars = kind === 'mt' ? 1800 : 3200;
  const maxItems = kind === 'mt' ? 1 : 18;
  const batches = [];
  let cur = [];
  let chars = 0;
  for (let i = 0; i < texts.length; i++) {
    const len = texts[i].length + 8;
    if (cur.length && (cur.length >= maxItems || chars + len > maxChars)) { batches.push(cur); cur = []; chars = 0; }
    cur.push(i);
    chars += len;
  }
  if (cur.length) batches.push(cur);
  return batches;
}

function placeholderIds(text) {
  const ids = [];
  let m;
  PH.lastIndex = 0;
  while ((m = PH.exec(text))) ids.push(m[1] + m[2]);
  return ids.sort().join(',');
}

/**
 * Did the engine actually translate, or hand back something degenerate?
 * A long paragraph that comes back as a couple of characters plus the
 * placeholders means the request was throttled or mis-served.
 */
function implausible(src, out) {
  const strip = (t) => String(t).replace(/\{[vg]\d+\}/g, '').replace(/\s+/g, '');
  const a = strip(src);
  const b = strip(out);
  if (!a) return false;
  if (!b) return a.length > 2;
  return a.length >= 24 && b.length < Math.max(6, a.length * 0.18);
}

/** Tidy spacing the MT engines add around placeholders and CJK text. */
function normalize(out, src) {
  let s = String(out).replace(/\{\s*([vg])\s*(\d+)\s*\}/gi, (m, k, n) => `{${k.toLowerCase()}${n}}`).trim();
  s = s.replace(/\s*(\{[vg]\d+\})\s*/g, (m, ph, off, str) => {
    const before = str[off - 1] || '';
    const after = str[off + m.length] || '';
    const pad = (c) => c && /[A-Za-z0-9]/.test(c);
    return (pad(before) ? ' ' : '') + ph + (pad(after) ? ' ' : '');
  });
  s = s.replace(/([\u4E00-\u9FFF])\s+([\u4E00-\u9FFF])/g, '$1$2');
  if (placeholderIds(s) !== placeholderIds(src)) {
    // Lost or duplicated placeholders: restore the missing ones at the end so
    // no formula silently disappears from the page.
    const want = new Set(placeholderIds(src).split(',').filter(Boolean));
    for (const id of placeholderIds(s).split(',').filter(Boolean)) want.delete(id);
    for (const id of want) s += ` {${id}}`;
  }
  return s.trim();
}

/**
 * Translate `texts`, preserving order. Calls `onProgress(done, total)` and
 * returns an array the same length as the input (an entry falls back to the
 * source text when that segment could not be translated).
 */
export async function translateAll(texts, cfg, { signal, onProgress, onError } = {}) {
  const results = new Array(texts.length).fill(null);
  const cache = cfg.cache || new Map();
  const pending = [];
  texts.forEach((t, i) => {
    const hit = cache.get(t);
    if (hit !== undefined) results[i] = hit;
    else pending.push(i);
  });
  let done = texts.length - pending.length;
  onProgress?.(done, texts.length);

  const kind = PROVIDERS[cfg.provider]?.kind || 'mt';
  const batches = makeBatches(pending.map((i) => texts[i]), cfg).map((g) => g.map((k) => pending[k]));
  const concurrency = Math.max(1, Math.min(cfg.concurrency || (kind === 'mt' ? 4 : 3), 8));
  let cursor = 0;
  let fatal = null;

  const runBatch = async (idx) => {
    const items = idx.map((i) => texts[i]);
    const call = async (chunk) => {
      if (cfg.provider === 'google') return googleBatch(chunk, cfg, signal);
      if (cfg.provider === 'mymemory') return Promise.all(chunk.map((t) => mymemoryOne(t, cfg, signal)));
      if (cfg.provider === 'gemini') return geminiBatch(chunk, cfg, signal);
      return openaiBatch(chunk, cfg, signal);
    };
    let delay = 900;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const out = await call(items);
        const broken = idx.filter((i, k) => implausible(texts[i], out[k] || ''));
        if (broken.length) throw new Error('翻译服务返回了不完整的结果');
        idx.forEach((i, k) => {
          const value = normalize(out[k] || '', texts[i]) || texts[i];
          results[i] = value;
          cache.set(texts[i], value);
        });
        done += idx.length;
        onProgress?.(done, texts.length);
        return;
      } catch (err) {
        if (signal?.aborted) throw err;
        const status = err.status || 0;
        if (status === 401 || status === 403) { fatal = err; throw err; }
        if (attempt === 3 || (idx.length === 1 && attempt === 2)) {
          if (idx.length > 1) { // split and retry the halves individually
            const mid = idx.length >> 1;
            await runBatch(idx.slice(0, mid));
            await runBatch(idx.slice(mid));
            return;
          }
          onError?.(err, texts[idx[0]]);
          idx.forEach((i) => { results[i] = texts[i]; });
          done += idx.length;
          onProgress?.(done, texts.length);
          return;
        }
        await sleep(delay + Math.random() * 400);
        delay *= status === 429 ? 3 : 2;
      }
    }
  };

  const worker = async () => {
    while (cursor < batches.length && !fatal) {
      const mine = batches[cursor++];
      if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
      await runBatch(mine);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  return results.map((v, i) => v ?? texts[i]);
}

/** Protect glossary terms before translation, restore them afterwards. */
export function applyGlossary(text, glossary, slot) {
  if (!glossary?.length) return text;
  let out = text;
  for (const [src, dst] of glossary) {
    if (!src) continue;
    const re = new RegExp(`(?<![A-Za-z0-9])${src.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`, 'gi');
    out = out.replace(re, () => slot(dst));
  }
  return out;
}

export async function probe(cfg, signal) {
  const [out] = await translateAll(['This is a connection test.'], { ...cfg, cache: new Map() }, { signal });
  return out;
}
