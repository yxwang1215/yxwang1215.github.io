// The backtick terminal must open on every page, including the anonymous /interview/
// ones — and those pages must still not say who runs the site. The two pull against
// each other: site-extras.js carries the terminal AND the identity commands, so it was
// once gated off there entirely, which killed the terminal with it.
// Run: node tests/terminal-global.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const scripts = read('_includes/scripts.html');
const js = read('assets/js/site-extras.js');

test('site-extras.js loads on every page, not only the ones with an identity', () => {
  const tag = scripts.match(/<script src="\{\{ '\/assets\/js\/site-extras\.js'[^>]*>/);
  assert.ok(tag, 'site-extras.js must be included');
  const before = scripts.slice(0, scripts.indexOf(tag[0]));
  const opened = (before.match(/\{%-? unless anon_page/g) || []).length;
  const closed = (before.match(/\{%-? endunless/g) || []).length;
  assert.equal(opened, closed, 'the script tag must not sit inside an anon_page guard');
});

test('anonymous pages get the flag and no identity payload', () => {
  assert.match(scripts, /\{% if anon_page %\}[\s\S]*window\.YX_ANON = true[\s\S]*\{% else %\}[\s\S]*window\.YX_SITE[\s\S]*\{% endif %\}/,
    'YX_ANON on anonymous pages, YX_SITE everywhere else');
});

test('the backtick opens the terminal regardless of the mode', () => {
  const branch = js.match(/if \(isBacktick\(e\)\) \{[^}]*\}/);
  assert.ok(branch, 'the backtick handler must exist');
  assert.doesNotMatch(branch[0], /ANON/, 'the terminal must not be gated by the anonymous mode');
  assert.match(branch[0], /openTerminal\(\)/);
});

test('anonymous mode removes the commands that name the owner', () => {
  const block = js.match(/if \(ANON\) \{[\s\S]*?\n    \}/);
  assert.ok(block, 'site-extras.js must have an anonymous-mode block');
  for (const cmd of ['contact', 'email', 'cv', 'resume', 'github', 'scholar', 'whoami', 'cat', 'journal', 'ls', 'cd', 'search']) {
    assert.match(block[0], new RegExp(`'${cmd}'`), `${cmd} must be dropped on anonymous pages`);
  }
  assert.match(block[0], /delete commands\[name\]/);
  assert.match(block[0], /delete MAN\[name\]/);
});

test('the palette, which indexes the personal pages, stays off there', () => {
  assert.match(js, /if \(!ANON && \(e\.metaKey \|\| e\.ctrlKey\)/, 'Cmd/Ctrl+K must be gated');
  assert.match(js, /\} else if \(!ANON && e\.key === '\/'/, 'the / shortcut must be gated');
});

test('no identity is hard-coded in the script those pages download', () => {
  for (const needle of ['Yuxuan', 'Xidian', 'Peking', '王宇轩', 'yxwang1215@', 'UQgYoZ4AAAAJ', '_pdf/yxwang']) {
    assert.ok(!js.includes(needle), `site-extras.js must not hard-code ${needle}; pass it through YX_SITE`);
  }
  // The shell's own prompt names the owner too.
  const prompts = js.match(/guest@yxwang/g) || [];
  assert.equal(prompts.length, 1, 'the prompt must come from SHELL_PROMPT, chosen by the mode');
});

// Pages that skip the default layout (layout: null, or no front matter at all) never
// see _includes/scripts.html, so each must load the terminal itself.
test('standalone pages load the terminal too', () => {
  const { execFileSync } = require('node:child_process');
  const files = execFileSync('git', ['ls-files', '*.html'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n').filter(Boolean)
    .filter((f) => !/^(_|\.|tests\/|scripts\/)/.test(f));
  const missing = [];
  for (const f of files) {
    const src = read(f);
    if (!/<\/body>/i.test(src) && !/hogwarts-explorer\.html/.test(src)) continue;  // fragments
    const hasFm = src.startsWith('---');
    const layoutNull = hasFm && /^layout:\s*null\s*$/m.test(src.split('---')[1] || '');
    if (hasFm && !layoutNull) continue;            // goes through the default layout
    const via = src.includes('site-extras.js') || src.includes('{% include terminal.html %}')
      || (src.includes('hogwarts-explorer.html') && read('_includes/hogwarts-explorer.html').includes('{% include terminal.html %}'));
    if (!via) missing.push(f);
    if (!hasFm && src.includes('site-extras.js')) {
      assert.ok(src.indexOf('site-identity.js') < src.indexOf('site-extras.js'), `${f}: identity must load before site-extras.js`);
    }
  }
  assert.deepEqual(missing, [], 'pages without the terminal');
});

test('the terminal include and the identity file share one payload', () => {
  const inc = read('_includes/terminal.html');
  assert.match(inc, /site-extras\.css/);
  assert.ok(inc.indexOf('site-identity.js') < inc.indexOf('site-extras.js'));
  assert.match(read('assets/js/site-identity.js'), /^---[\s\S]*---[\s\S]*\{% include yx-site-payload\.js %\}/);
  assert.match(scripts, /window\.YX_SITE = \{% include yx-site-payload\.js %\}/);
});
