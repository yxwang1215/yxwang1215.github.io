/**
 * The steps between "pages parsed" and "pages composed", shared by the web app
 * and the Node tests: pick the blocks worth translating, answer the ones we
 * already know, and send the rest to the chosen engine.
 */

import { translatable } from './extract.mjs?v=20261220-layout3';
import { sectionTitle, DEFAULT_GLOSSARY } from './terms.mjs?v=20261220-layout3';
import { translateAll } from './engines.mjs?v=20261220-layout3';

export function collectJobs(pages, opts = {}) {
  const lang = opts.targetLang || 'zh-CN';
  const blocks = [];
  for (const page of pages) for (const block of translatable(page, opts)) blocks.push(block);
  const pending = [];
  for (const block of blocks) {
    const canned = block.lines.length === 1 ? sectionTitle(block.source, lang) : null;
    if (canned) { block.translation = canned; block.origin = 'preset'; }
    else pending.push(block);
  }
  return { blocks, pending };
}

/**
 * A machine-translation engine has no prompt to read a glossary from, so the
 * terms are swapped for placeholders before the call and put back after:
 * "Transformer" stays Transformer instead of becoming 变压器.
 */
function protectTerms(text, glossary) {
  const terms = [];
  let out = text;
  for (const [src, dst] of glossary) {
    if (!src || !dst) continue;
    const re = new RegExp(`(?<![\\p{L}\\d])${src.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')}(?![\\p{L}\\d])`, 'giu');
    out = out.replace(re, () => {
      terms.push(dst);
      return `{g${terms.length}}`;
    });
  }
  return { text: out, terms };
}

const restoreTerms = (text, terms) =>
  String(text).replace(/\{g(\d+)\}/g, (m, n) => terms[Number(n) - 1] ?? m);

export async function runTranslation(pending, cfg, hooks = {}) {
  if (!pending.length) return [];
  const glossary = [...(cfg.useDefaultGlossary === false ? [] : DEFAULT_GLOSSARY), ...(cfg.glossary || [])];
  const mt = cfg.provider === 'google' || cfg.provider === 'mymemory';
  const prepared = pending.map((b) => (mt ? protectTerms(b.source, glossary) : { text: b.source, terms: [] }));
  const out = await translateAll(prepared.map((p) => p.text), { ...cfg, glossary }, hooks);
  pending.forEach((b, i) => {
    b.translation = restoreTerms(out[i], prepared[i].terms);
    b.origin = b.origin || 'engine';
  });
  return pending.map((b) => b.translation);
}

/** Rough reading of how well a page came out, for the report under the preview. */
export function summarize(pages) {
  let translated = 0;
  let skipped = 0;
  let shrunk = 0;
  let formulas = 0;
  for (const page of pages) {
    for (const block of page.blocks || []) {
      if (block.translation) translated++;
      if (block.skipped) skipped++;
      if (block.layout && block.layout.size < block.size * 0.8) shrunk++;
      formulas += block.mathSegments?.length || 0;
    }
  }
  return { translated, skipped, shrunk, formulas };
}
