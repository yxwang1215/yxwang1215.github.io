// The handbook's side nav sits below the sticky toolbar. site-extras.css positions it from
// --yx-masthead-h / --yx-subbar-h; site-extras.js publishes those, but it is NOT loaded on the
// anonymous /interview/ pages, so interview.js has to publish them itself. When that broke, the
// toolbar height read as 0 and the nav's "目录" header hid behind the toolbar while scrolling.
// Run: node tests/interview-nav-sticky.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const css = read('assets/css/interview.css');
const extrasCss = read('assets/css/site-extras.css');
const js = read('assets/js/interview.js');
const layout = read('_layouts/default.html');

test('site-extras.css still drives the nav offset from the two sticky variables', () => {
  assert.match(extrasCss, /body \.iv-nav \{[^}]*top:\s*calc\(var\(--yx-masthead-h[^}]*var\(--yx-subbar-h/,
    'if this moved, interview.css and interview.js must follow');
});

test('interview.js publishes both sticky offsets, since site-extras.js is gated off', () => {
  assert.match(layout, /\{% if anon_page %\}\{% include interview-masthead\.html %\}/,
    'the /interview/ pages use their own masthead');
  assert.match(read('_includes/scripts.html'), /\{% unless anon_page %\}[\s\S]*site-extras\.js[\s\S]*\{% endunless %\}/,
    'site-extras.js is gated off there, so its sticky-offset tracker never runs');
  assert.match(js, /setProperty\('--yx-subbar-h'/, 'interview.js must publish the toolbar height');
  assert.match(js, /setProperty\('--yx-masthead-h'/, 'interview.js must publish the masthead height');
  assert.match(js, /querySelector\('\.iv-toolbar'\)/, 'the sub-bar is the interview toolbar');
});

test('a sticky-positioned element is measured, a static one counts as zero', () => {
  assert.match(js, /function stickyHeight\([\s\S]{0,220}?position[\s\S]{0,120}?'sticky'/,
    'a relative header (the anonymous masthead) must not add an offset');
});

test('the offsets are re-measured on scroll, resize and font load', () => {
  const onScroll = js.match(/function onScroll\(\)[^\n]*/)[0];
  assert.match(onScroll, /syncStickyOffsets\(\)/, 'a stale value only shows while scrolling');
  assert.match(js, /window\.addEventListener\('resize', syncStickyOffsets\)/);
  assert.match(js, /document\.fonts\.ready/, 'a font swap can change the toolbar height');
});

test('without a measurement the nav still clears a one-row toolbar', () => {
  const rule = css.match(/body \.iv-nav \{[^}]*\}/);
  assert.ok(rule, 'interview.css must override the fallback');
  const fallback = rule[0].match(/--yx-subbar-h,\s*([\d.]+)rem\)/);
  assert.ok(fallback && Number(fallback[1]) >= 4, `fallback too small: ${rule[0]}`);
});

test('the pinned nav header and the open direction stay readable', () => {
  assert.match(css, /\.iv-nav__title \{[^}]*position: sticky/);
  assert.match(css, /\.iv-nav__dir > a \{[^}]*position: sticky/);
  assert.match(css, /\.iv-nav__dir\.is-open > a[^{]*\{[^}]*background: var\(--nav-bg\)/,
    'the pinned row needs an opaque background or the list shows through');
});
