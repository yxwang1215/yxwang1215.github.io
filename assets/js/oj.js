/* LLM interview online judge: problem list, a small code editor, and a Pyodide worker that runs the tests. */
(function () {
  'use strict';
  var dataEl = document.getElementById('oj-data');
  if (!dataEl) return;
  var probs = JSON.parse(dataEl.textContent);
  var byId = {};
  probs.forEach(function (p) { byId[p.id] = p; });
  var cfg = window.OJ_CONFIG || {};
  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };

  var CODE_KEY = 'yx-oj-code-v1', SOLVED_KEY = 'yx-oj-solved-v1';
  function load(k) { try { return JSON.parse(localStorage.getItem(k) || '{}') || {}; } catch (e) { return {}; } }
  function store(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* ignore */ } }
  var codes = load(CODE_KEY), solved = load(SOLVED_KEY);

  var ta = $('[data-oj-code]'), gutter = $('[data-oj-gutter]');
  var statusEl = $('[data-oj-status]'), resultsEl = $('[data-oj-results]');
  var cur = null;

  /* ---------------- Problem list ---------------- */

  function refreshList() {
    $$('[data-oj-item]').forEach(function (a) {
      var id = a.getAttribute('data-oj-item');
      a.classList.toggle('is-solved', !!solved[id]);
      a.classList.toggle('is-tried', !solved[id] && !!codes[id]);
      a.classList.toggle('is-current', cur && id === cur.id);
    });
    $('[data-oj-solved]').textContent = probs.filter(function (p) { return solved[p.id]; }).length;
  }
  $$('[data-oj-tag]').forEach(function (b) {
    b.addEventListener('click', function () {
      var tag = b.getAttribute('data-oj-tag');
      $$('[data-oj-tag]').forEach(function (x) { x.classList.toggle('is-on', x === b); });
      $$('[data-oj-item]').forEach(function (a) { a.parentNode.hidden = tag !== 'all' && a.getAttribute('data-tag') !== tag; });
    });
  });

  function open(id) {
    var p = byId[id] || probs[0];
    cur = p;
    $('[data-oj-title]').textContent = p.title;
    var lv = $('[data-oj-level]');
    lv.textContent = p.level;
    lv.className = 'oj-lv oj-lv--' + p.level;
    $('[data-oj-tagname]').textContent = p.tag;
    var tpl = document.getElementById('oj-desc-' + p.id);
    $('[data-oj-desc]').innerHTML = tpl ? tpl.innerHTML : '';
    ta.value = codes[p.id] || p.starter;
    updateGutter();
    resultsEl.innerHTML = solved[p.id] ? '<p class="oj-note is-ok">这道题你已经通过了。</p>' : '';
    $('[data-oj-solution-box]').hidden = true;
    statusEl.textContent = '';
    refreshList();
    document.title = p.title + ' · LLM 手撕 OJ';
  }
  function fromHash() {
    var id = decodeURIComponent(location.hash.slice(1));
    open(byId[id] ? id : (probs.filter(function (p) { return !solved[p.id]; })[0] || probs[0]).id);
  }
  window.addEventListener('hashchange', fromHash);

  /* ---------------- Editor ---------------- */

  function updateGutter() {
    var n = ta.value.split('\n').length, s = '';
    for (var i = 1; i <= n; i++) s += i + '\n';
    gutter.textContent = s;
    gutter.scrollTop = ta.scrollTop;
  }
  var saveTimer = 0;
  ta.addEventListener('input', function () {
    updateGutter();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () { codes[cur.id] = ta.value; store(CODE_KEY, codes); refreshList(); }, 300);
  });
  ta.addEventListener('scroll', function () { gutter.scrollTop = ta.scrollTop; });

  function replaceRange(start, end, text, selStart, selEnd) {
    ta.setRangeText(text, start, end, 'end');
    if (selStart != null) ta.setSelectionRange(selStart, selEnd);
    ta.dispatchEvent(new Event('input'));
  }
  ta.addEventListener('keydown', function (e) {
    var v = ta.value, s = ta.selectionStart, en = ta.selectionEnd;
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); runTests(); return; }
    if (e.key === 'Tab') {
      e.preventDefault();
      var ls = v.lastIndexOf('\n', s - 1) + 1;
      if (s === en && !e.shiftKey) { replaceRange(s, s, '    '); return; }
      var le = v.indexOf('\n', en - (en > s && v[en - 1] === '\n' ? 1 : 0));
      if (le < 0) le = v.length;
      var block = v.slice(ls, le).split('\n');
      var out = block.map(function (line) { return e.shiftKey ? line.replace(/^ {1,4}/, '') : '    ' + line; }).join('\n');
      replaceRange(ls, le, out, ls, ls + out.length);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      var lineStart = v.lastIndexOf('\n', s - 1) + 1;
      var line = v.slice(lineStart, s);
      var indent = (line.match(/^ */) || [''])[0];
      if (/:\s*(#.*)?$/.test(line)) indent += '    ';
      replaceRange(s, en, '\n' + indent);
      return;
    }
    if (e.key === 'Backspace' && s === en && s > 0) {
      var ls2 = v.lastIndexOf('\n', s - 1) + 1, before = v.slice(ls2, s);
      if (before.length && /^ +$/.test(before)) {
        e.preventDefault();
        var cut = before.length % 4 || 4;
        replaceRange(s - cut, s, '');
      }
    }
  });

  /* ---------------- Judge (Pyodide in a worker) ---------------- */

  var worker = null, workerReady = null, pending = {}, seq = 0;
  function startWorker() {
    worker = new Worker(cfg.worker);
    worker.onmessage = function (e) {
      var m = e.data;
      if (m.type === 'ready' && pending.ready) { pending.ready.resolve(); delete pending.ready; return; }
      if (m.type === 'error' && m.id == null && pending.ready) { pending.ready.reject(new Error(m.text)); delete pending.ready; return; }
      var job = pending[m.id];
      if (!job) return;
      delete pending[m.id];
      if (m.type === 'result') job.resolve(m.data); else job.reject(new Error(m.text));
    };
    worker.onerror = function (e) {
      Object.keys(pending).forEach(function (k) { pending[k].reject(new Error(e.message || '运行环境出错')); delete pending[k]; });
    };
    workerReady = new Promise(function (resolve, reject) {
      pending.ready = { resolve: resolve, reject: reject };
      worker.postMessage({ type: 'warmup', harnessUrl: cfg.harness });
    });
    return workerReady;
  }
  function killWorker() {
    if (worker) worker.terminate();
    worker = null; workerReady = null;
    Object.keys(pending).forEach(function (k) { delete pending[k]; });
  }
  function ensureWorker() { return workerReady || startWorker(); }

  var running = false;
  function runTests() {
    if (running) return;
    running = true;
    var p = cur, code = ta.value;
    codes[p.id] = code; store(CODE_KEY, codes);
    var runBtn = $('[data-oj-run]');
    runBtn.disabled = true;
    var t0 = Date.now();
    statusEl.textContent = worker ? '运行中…' : '正在加载 Python 运行环境（首次约 10 MB）…';
    var loadTimer = setTimeout(function () {
      if (!worker) return;
      statusEl.textContent = '仍在加载运行环境，网络较慢时可能需要几十秒…';
    }, 8000);
    ensureWorker().then(function () {
      clearTimeout(loadTimer);
      statusEl.textContent = '运行中…';
      var id = ++seq;
      return new Promise(function (resolve, reject) {
        pending[id] = { resolve: resolve, reject: reject };
        worker.postMessage({ type: 'run', id: id, code: code, tests: p.tests, harnessUrl: cfg.harness });
        setTimeout(function () {
          if (!pending[id]) return;
          killWorker();
          reject(new Error('TIMEOUT'));
        }, 15000);
      });
    }).then(function (res) {
      render(p, res, Date.now() - t0);
    }).catch(function (err) {
      clearTimeout(loadTimer);
      if (err.message === 'TIMEOUT') {
        render(p, { error: '运行超过 15 秒被终止。检查是否有死循环，或复杂度是否过高。', results: [] });
      } else {
        killWorker();
        render(p, { error: '运行环境加载或执行失败：' + err.message + '\n请检查网络（需要访问 cdn.jsdelivr.net）后重试。', results: [] });
      }
    }).then(function () {
      running = false;
      runBtn.disabled = false;
    });
  }

  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function render(p, res, ms) {
    var rs = res.results || [];
    var pass = rs.filter(function (r) { return r.ok; }).length;
    var all = rs.length > 0 && pass === rs.length && !res.error;
    var html = '';
    if (res.error) {
      html += '<div class="oj-verdict is-bad">运行错误</div><pre class="oj-msg">' + esc(res.error) + '</pre>';
    } else {
      html += '<div class="oj-verdict ' + (all ? 'is-ok' : 'is-bad') + '">' + (all ? '通过' : '未通过') +
        ' · ' + pass + ' / ' + rs.length + ' 个测试' + (ms ? '<small>' + (ms / 1000).toFixed(1) + ' s</small>' : '') + '</div>';
      html += '<ul class="oj-tests">' + rs.map(function (r) {
        return '<li class="' + (r.ok ? 'is-ok' : 'is-bad') + '"><span>' + (r.ok ? '✓' : '✗') + '</span><b>' + esc(r.name) + '</b>' +
          (r.ok ? '' : '<pre class="oj-msg">' + esc(r.msg) + '</pre>') + '</li>';
      }).join('') + '</ul>';
    }
    if (res.stdout) html += '<details class="oj-stdout"><summary>print 输出</summary><pre>' + esc(res.stdout) + '</pre></details>';
    resultsEl.innerHTML = html;
    statusEl.textContent = '';
    if (all && !solved[p.id]) { solved[p.id] = 1; store(SOLVED_KEY, solved); }
    refreshList();
  }

  $('[data-oj-run]').addEventListener('click', runTests);
  $('[data-oj-reset]').addEventListener('click', function () {
    if (!confirm('把编辑器恢复为初始代码？当前代码会丢失。')) return;
    ta.value = cur.starter;
    delete codes[cur.id]; store(CODE_KEY, codes);
    updateGutter(); refreshList();
  });
  $('[data-oj-solution]').addEventListener('click', function () {
    var box = $('[data-oj-solution-box]');
    if (box.hidden && !solved[cur.id] && !confirm('还没通过这道题，确定要看参考解吗？')) return;
    $('[data-oj-solution-code]').textContent = cur.solution;
    box.hidden = !box.hidden;
  });
  $('[data-oj-copy]').addEventListener('click', function () {
    ta.value = cur.solution;
    ta.dispatchEvent(new Event('input'));
    ta.focus();
  });

  // Start loading Pyodide as soon as the user starts typing, so the first run is quicker.
  ta.addEventListener('focus', function () { if (!worker) ensureWorker().catch(function () { killWorker(); }); }, { once: true });

  fromHash();
})();
