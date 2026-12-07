// The handbook's side nav must sit below the sticky toolbar, whose height is measured at runtime.
// A stale measurement hides the nav's "目录" header behind the toolbar while scrolling.
// Run: node tests/interview-nav-sticky.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const css = read('assets/css/interview.css');
const js = read('assets/js/interview.js');
const page = read('_pages/interview.html');

test('the nav is offset by the measured toolbar height, not a fixed guess', () => {
  const rule = css.match(/\.iv-nav \{[^}]*\}/g).pop();
  assert.match(rule, /top:\s*calc\(var\(--iv-bar-h/, 'nav top must follow the toolbar');
  assert.match(rule, /max-height:\s*calc\(100vh - var\(--iv-bar-h/, 'nav height must follow the toolbar');
  const fallback = rule.match(/top:\s*calc\(var\(--iv-bar-h,\s*([\d.]+)rem\)/);
  assert.ok(fallback && Number(fallback[1]) >= 5, 'fallback must clear a two-row toolbar');
});

test('the toolbar height is re-measured on scroll, resize and font load', () => {
  assert.match(js, /--iv-bar-h'[^)]*getBoundingClientRect\(\)\.height|setProperty\('--iv-bar-h'/,
    'interview.js must publish --iv-bar-h');
  assert.match(js, /querySelector\('\.iv-toolbar'\)[\s\S]{0,400}?function syncBarHeight/,
    'the measured element must be the sticky toolbar');
  const onScroll = js.match(/function onScroll\(\)[^\n]*/)[0];
  assert.match(onScroll, /syncBarHeight\(\)/, 'a stale value only shows while scrolling, so re-measure there');
  assert.match(js, /window\.addEventListener\('resize', syncBarHeight\)/);
  assert.match(js, /document\.fonts\.ready/, 'a font swap can change the toolbar height');
});

test('the pinned nav header and the open direction stay readable', () => {
  assert.match(css, /\.iv-nav__title \{[^}]*position: sticky/);
  assert.match(css, /\.iv-nav__dir > a \{[^}]*position: sticky/);
  assert.match(css, /\.iv-nav__dir\.is-open > a[^{]*\{[^}]*background: var\(--nav-bg\)/,
    'the pinned row needs an opaque background or the list shows through');
});

test('the page asks for the current css and js', () => {
  for (const asset of ['interview.css', 'interview.js']) {
    const m = page.match(new RegExp(`${asset.replace('.', '\\.')}\\?v=([\\w-]+)`));
    assert.ok(m, `${asset} must be cache-busted`);
  }
});
