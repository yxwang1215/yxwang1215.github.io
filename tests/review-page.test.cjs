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

const key = (page, k) => page.doc.handlers.keydown.forEach((fn) => fn({ key: k, target: {}, preventDefault() {} }));

test('page boots and shows a question with three ratings, no answer box', { skip }, () => {
  const page = boot();
  const { $, data } = page;
  const total = data.dirs.reduce((n, d) => n + d.cards.length, 0);
  assert.ok(total >= 150, `cards: ${total}`);
  assert.match($('[data-rv-scope]').textContent, new RegExp(`范围内 ${total} 张`));
  assert.equal($('[data-rv-stat="new"]').textContent, 15);
  assert.equal($('[data-rv-list]').innerHTML.split('<li').length - 1, total, 'card bank lists every card');
  assert.match($('[data-rv-group="co"]').innerHTML, /智谱/);
  assert.match($('[data-rv-group="co"]').innerHTML, /MiniMax/);

  $('[data-rv-start]').fire('click');
  assert.equal($('[data-rv-study]').hidden, false);
  assert.ok($('[data-rv-q]').innerHTML.length > 3, 'question shown');
  assert.match($('[data-rv-meta]').innerHTML, /新卡/);
  assert.equal($('[data-rv-review]').hidden, true, 'answer hidden until rated or revealed');
  assert.equal($('[data-rv-next]').hidden, true);

  key(page, ' ');                                   // space = 先看答案
  assert.equal($('[data-rv-review]').hidden, false);
  assert.ok($('[data-rv-ref]').innerHTML.length > 20, 'reference answer shown');
  assert.match($('[data-rv-keys]').innerHTML, /<li>/);
  assert.match($('[data-rv-learn]').innerHTML, /手册/);
  assert.match($('[data-rv-source]').innerHTML, /出处/);
});

test('rating schedules in days, can be changed, and persists across reloads', { skip }, () => {
  const storage = {};
  let page = boot(storage);
  page.$('[data-rv-start]').fire('click');
  const firstQ = page.$('[data-rv-q]').innerHTML;

  key(page, '1');                                   // 不会
  let st = JSON.parse(storage['yx-iv-cards-v1']);
  const id = Object.keys(st)[0];
  assert.equal(Object.keys(st).length, 1);
  assert.equal(st[id].ivl, 1);
  const RC = require('../assets/js/review-core.js');
  assert.notEqual(RC.dayKey(st[id].due), RC.dayKey(Date.now()), 'not due again within the same study day');
  assert.equal(new Date(st[id].due).getHours(), 4, 'due from 04:00 of the next study day');
  assert.match(page.$('[data-rv-tip]').innerHTML, /不会/);
  assert.equal(page.$('[data-rv-review]').hidden, false, 'answer shown after rating');
  assert.equal(page.$('[data-rv-next]').hidden, false);
  assert.equal(page.$('[data-rv-q]').innerHTML, firstQ, 'stays on the card until 下一张');

  key(page, '3');                                   // changed my mind: 已掌握
  st = JSON.parse(storage['yx-iv-cards-v1']);
  assert.equal(st[id].ivl, 4);
  assert.equal(st[id].n, 1, 're-rating replaces the rating, not a second review');
  const log = JSON.parse(storage['yx-iv-cards-log-v1']);
  assert.deepEqual(Object.values(log)[0], { r: 1, n: 1 });

  key(page, ' ');                                   // space = 下一张
  assert.notEqual(page.$('[data-rv-q]').innerHTML, firstQ, 'moved on to the next card');

  page = boot(storage);
  assert.equal(page.$('[data-rv-stat="seen"]').textContent, 1);
  assert.equal(page.$('[data-rv-stat="new"]').textContent, 14);
  assert.equal(page.$('[data-rv-stat="due"]').textContent, 0);
  for (const k of Object.keys(storage)) assert.match(k, /^yx-(iv|oj)-/, 'keys covered by the handbook backup');
});
