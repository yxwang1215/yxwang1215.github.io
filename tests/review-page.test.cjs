// Smoke test for assets/js/review.js without a browser: the page data is assembled from the YAML
// the way _pages/interview-review.html does it, and the script runs against a minimal fake DOM.
// Run: node tests/review-page.test.cjs   (needs python3 + pyyaml)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const PYTHON = process.env.REVIEW_PYTHON || 'python3';
// The page data comes from YAML; CI jobs without PyYAML skip this smoke test instead of failing.
let skip = false;
try { execFileSync(PYTHON, ['-c', 'import yaml'], { stdio: 'ignore' }); } catch (e) { skip = `needs ${PYTHON} with PyYAML`; }
const PY = `
import json, re, yaml
from pathlib import Path
D = Path('_data/interview')
meta = yaml.safe_load((D / 'meta.yml').read_text())
learn = []
for p in sorted(Path('_learn').glob('*/*.md')):
    fm = yaml.safe_load(p.read_text().split('---')[1])
    learn.append({'dir': fm.get('dir'), 'order': fm.get('order', 0), 'title': fm['title'], 'topics': fm.get('topics') or [],
                  'url': '/interview/learn/' + p.parent.name + '/' + p.stem + '/'})
dirs = []
for did in meta['order']:
    f = D / 'cards' / f'{did}.yml'
    if not f.exists():
        continue
    d = yaml.safe_load((D / f'{did}.yml').read_text())
    dirs.append({'id': did, 'title': d['title'], 'topics': {t['id']: t['title'] for t in d['topics']},
                 'learn': sorted([l for l in learn if l['dir'] == did], key=lambda l: l['order']),
                 'cards': yaml.safe_load(f.read_text())})
print(json.dumps({'dirs': dirs, 'sources': yaml.safe_load((D / 'cards' / 'sources.yml').read_text()),
                  'handbook': '/interview/', 'oj': '/interview/oj/'}, ensure_ascii=False))
`;

// ---- minimal DOM ----
function makeEl(sel) {
  const handlers = {};
  const classes = new Set();
  return {
    sel, hidden: false, value: '', textContent: '', innerHTML: '', style: {}, handlers,
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c),
      toggle: (c, on) => { if (on === undefined ? !classes.has(c) : on) classes.add(c); else classes.delete(c); } },
    addEventListener(type, fn) { (handlers[type] = handlers[type] || []).push(fn); },
    fire(type, ev) { (handlers[type] || []).forEach((fn) => fn(Object.assign({ preventDefault() {}, target: this }, ev))); },
    focus() {}, scrollIntoView() {}, getAttribute: () => null, closest: () => null,
  };
}

function boot(storage = {}) {
  const data = execFileSync(PYTHON, ['-c', PY], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 << 20 });
  const els = new Map();
  const doc = {
    handlers: {},
    querySelector(sel) { if (!els.has(sel)) els.set(sel, makeEl(sel)); return els.get(sel); },
    querySelectorAll() { return []; },
    getElementById(id) { return id === 'rv-data' ? { textContent: data } : null; },
    addEventListener(type, fn) { (this.handlers[type] = this.handlers[type] || []).push(fn); },
  };
  const localStorage = {
    getItem: (k) => (k in storage ? storage[k] : null),
    setItem: (k, v) => { storage[k] = String(v); },
  };
  const ctx = { document: doc, localStorage, console, Date, Math, JSON, setTimeout, clearTimeout };
  ctx.window = ctx; ctx.self = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'assets/js/review-core.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'assets/js/review.js'), 'utf8'), ctx);
  return { $: (s) => doc.querySelector(s), doc, storage, data: JSON.parse(data) };
}

test('page boots, draws today\'s new cards and records a graded answer', { skip }, () => {
  const { $, storage, data } = boot();
  const total = data.dirs.reduce((n, d) => n + d.cards.length, 0);
  assert.ok(total >= 150, `cards: ${total}`);
  assert.match($('[data-rv-scope]').textContent, new RegExp(`范围内 ${total} 张`));
  assert.equal($('[data-rv-stat="new"]').textContent, 15);
  assert.ok($('[data-rv-list]').innerHTML.split('<li').length - 1 === total, 'card bank lists every card');
  assert.match($('[data-rv-group="co"]').innerHTML, /智谱/);
  assert.match($('[data-rv-group="co"]').innerHTML, /MiniMax/);

  $('[data-rv-start]').fire('click');
  assert.equal($('[data-rv-study]').hidden, false);
  const q = $('[data-rv-q]').innerHTML;
  assert.ok(q.length > 3, 'question shown');
  assert.match($('[data-rv-meta]').innerHTML, /新卡/);

  $('[data-rv-input]').value = '我的回答';
  $('[data-rv-submit]').fire('click');
  assert.equal($('[data-rv-review]').hidden, false);
  assert.match($('[data-rv-mine]').innerHTML, /我的回答/);
  assert.ok($('[data-rv-ref]').innerHTML.length > 20, 'reference answer shown');
  assert.match($('[data-rv-keys]').innerHTML, /type="checkbox"/);
  assert.match($('[data-rv-learn]').innerHTML, /手册/);
  assert.match($('[data-rv-source]').innerHTML, /出处/);

});

test('grading schedules the card and keeps progress across reloads', { skip }, () => {
  const storage = {};
  let page = boot(storage);
  page.$('[data-rv-start]').fire('click');
  const firstQ = page.$('[data-rv-q]').innerHTML;
  page.$('[data-rv-giveup]').fire('click');
  page.doc.handlers.keydown.forEach((fn) => fn({ key: '1', target: {}, preventDefault() {} })); // 忘了
  const st = JSON.parse(storage['yx-iv-cards-v1']);
  const ids = Object.keys(st);
  assert.equal(ids.length, 1);
  assert.equal(st[ids[0]].s, 'learn');
  assert.ok(st[ids[0]].due - Date.now() <= 10 * 60e3 + 1000);
  assert.notEqual(page.$('[data-rv-q]').innerHTML, firstQ, 'moved on to the next card');
  const log = JSON.parse(storage['yx-iv-cards-log-v1']);
  assert.equal(Object.values(log)[0].n, 1);

  page = boot(storage);
  assert.equal(page.$('[data-rv-stat="seen"]').textContent, 1);
  assert.equal(page.$('[data-rv-stat="new"]').textContent, 14);
  assert.match(page.$('[data-rv-dirs]').innerHTML, /1 \/ \d+/);
  assert.ok(ids[0].includes('/'), 'ids are dir/card');
  for (const k of Object.keys(storage)) assert.match(k, /^yx-(iv|oj)-/, 'keys covered by the handbook backup');
});
