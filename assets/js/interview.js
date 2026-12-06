/* LLM interview handbook: collapsible knowledge trees, search, filters, progress and a random quiz. */
(function () {
  'use strict';
  var root = document.querySelector('.iv-layout');
  if (!root) return;

  var STORE = 'yx-iv-done-v1';
  var done = {};
  try { done = JSON.parse(localStorage.getItem(STORE) || '{}') || {}; } catch (e) { done = {}; }
  function save() { try { localStorage.setItem(STORE, JSON.stringify(done)); } catch (e) { /* ignore */ } }

  var $$ = function (sel, el) { return Array.prototype.slice.call((el || document).querySelectorAll(sel)); };
  var questions = $$('[data-iv-q]');
  var state = { level: 'all', query: '', undone: false };

  /* ---------------- Knowledge trees ---------------- */

  function buildTree(tree) {
    $$('li', tree).forEach(function (li) {
      var sub = null;
      for (var i = 0; i < li.children.length; i++) if (li.children[i].tagName === 'UL') sub = li.children[i];
      var depth = 0, p = li.parentElement;
      while (p && p !== tree) { if (p.tagName === 'UL') depth++; p = p.parentElement; }
      li.setAttribute('data-depth', depth);
      if (!sub) { li.classList.add('is-leaf'); return; }
      li.classList.add('has-children');
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'iv-twisty';
      btn.setAttribute('aria-label', '展开或折叠');
      li.insertBefore(btn, li.firstChild);
      var count = $$('li', sub).filter(function (x) { return !x.querySelector('ul'); }).length;
      var badge = document.createElement('span');
      badge.className = 'iv-tree-count';
      badge.textContent = count;
      sub.parentNode.insertBefore(badge, sub);
      setOpen(li, depth < 1);
      btn.addEventListener('click', function () { setOpen(li, !li.classList.contains('is-open')); });
    });
  }
  function setOpen(li, open) {
    li.classList.toggle('is-open', open);
    var btn = li.querySelector(':scope > .iv-twisty');
    if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  function expandTree(tree, maxDepth) {
    $$('li.has-children', tree).forEach(function (li) { setOpen(li, +li.getAttribute('data-depth') < maxDepth); });
  }
  $$('[data-iv-tree]').forEach(buildTree);

  document.addEventListener('click', function (e) {
    var t = e.target.closest('[data-iv-tree-expand],[data-iv-tree-collapse],[data-iv-expand]');
    if (!t) return;
    if (t.hasAttribute('data-iv-expand')) {
      var all = t.getAttribute('data-iv-expand') === 'all';
      $$('[data-iv-tree]').forEach(function (tree) { expandTree(tree, all ? 99 : 1); });
      return;
    }
    var id = t.getAttribute('data-iv-tree-expand') || t.getAttribute('data-iv-tree-collapse');
    var tree = document.querySelector('[data-iv-tree="' + id + '"]');
    expandTree(tree, t.hasAttribute('data-iv-tree-expand') ? 99 : 1);
  });

  /* ---------------- Progress ---------------- */

  function refreshProgress() {
    var perDir = {}, total = 0;
    questions.forEach(function (q) {
      var id = q.getAttribute('data-iv-q'), dir = q.getAttribute('data-dir');
      var cb = q.querySelector('[data-iv-done]');
      cb.checked = !!done[id];
      q.classList.toggle('is-done', !!done[id]);
      perDir[dir] = perDir[dir] || { n: 0, d: 0 };
      perDir[dir].n++;
      if (done[id]) { perDir[dir].d++; total++; }
    });
    Object.keys(perDir).forEach(function (dir) {
      var bar = document.querySelector('[data-iv-bar="' + dir + '"]');
      if (bar) bar.style.width = (100 * perDir[dir].d / perDir[dir].n) + '%';
      var c = document.querySelector('[data-iv-count="' + dir + '"]');
      if (c) c.textContent = perDir[dir].d + '/' + perDir[dir].n;
    });
    $$('[data-iv-done-total]').forEach(function (el) { el.textContent = total; });
  }

  document.addEventListener('click', function (e) {
    var label = e.target.closest('.iv-q__done');
    if (!label) return;
    e.preventDefault();                       // keep the <details> from toggling
    var cb = label.querySelector('input');
    var id = cb.getAttribute('data-iv-done');
    if (done[id]) delete done[id]; else done[id] = 1;
    save();
    refreshProgress();
    applyFilters();
  });

  /* ---------------- Search and filters ---------------- */

  function norm(s) { return (s || '').toLowerCase(); }

  function clearMarks(el) {
    $$('mark.iv-hit', el).forEach(function (m) {
      var parent = m.parentNode;
      parent.replaceChild(document.createTextNode(m.textContent), m);
      parent.normalize();
    });
  }
  function markText(el, q) {
    if (!q) return;
    var walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null);
    var nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    nodes.forEach(function (node) {
      if (node.parentNode.closest('pre, script, .iv-twisty')) return;
      var text = node.nodeValue, low = text.toLowerCase(), at = low.indexOf(q);
      if (at < 0) return;
      var frag = document.createDocumentFragment(), last = 0;
      while (at >= 0) {
        frag.appendChild(document.createTextNode(text.slice(last, at)));
        var m = document.createElement('mark');
        m.className = 'iv-hit';
        m.textContent = text.slice(at, at + q.length);
        frag.appendChild(m);
        last = at + q.length;
        at = low.indexOf(q, last);
      }
      frag.appendChild(document.createTextNode(text.slice(last)));
      node.parentNode.replaceChild(frag, node);
    });
  }

  function applyFilters() {
    var q = norm(state.query.trim());
    var shownQ = 0, treeHits = 0;
    clearMarks(document.querySelector('.iv-main'));

    questions.forEach(function (el) {
      var okLevel = state.level === 'all' || el.getAttribute('data-level') === state.level;
      var okDone = !state.undone || !done[el.getAttribute('data-iv-q')];
      var okText = !q || norm(el.textContent).indexOf(q) >= 0;
      var show = okLevel && okDone && okText;
      el.hidden = !show;
      if (show) shownQ++;
      if (show && q) { markText(el, q); if (norm(el.querySelector('.iv-q__answer').textContent).indexOf(q) >= 0) el.open = true; }
    });

    $$('[data-iv-tree]').forEach(function (tree) {
      var items = $$('li', tree);
      if (!q) { items.forEach(function (li) { li.hidden = false; li.classList.remove('is-match'); }); return; }
      items.forEach(function (li) { li.hidden = true; li.classList.remove('is-match'); });
      items.forEach(function (li) {
        var own = '';
        for (var i = 0; i < li.childNodes.length; i++) {
          var c = li.childNodes[i];
          if (c.nodeType === 3 || (c.nodeType === 1 && c.tagName !== 'UL')) own += c.textContent;
        }
        if (norm(own).indexOf(q) < 0) return;
        treeHits++;
        li.classList.add('is-match');
        $$('li', li).forEach(function (d) { d.hidden = false; });   // keep its subtree visible
        var p = li;
        while (p && p !== tree) {
          if (p.tagName === 'LI') { p.hidden = false; if (p !== li && p.classList.contains('has-children')) setOpen(p, true); }
          p = p.parentElement;
        }
      });
      markText(tree, q);
    });

    // Topics and directions with nothing visible collapse away while filtering.
    var filtering = q || state.level !== 'all' || state.undone;
    $$('[data-iv-topic]').forEach(function (t) {
      var anyQ = $$('[data-iv-q]', t).some(function (x) { return !x.hidden; });
      var textHit = q && norm(t.querySelector('h3').textContent + ' ' + ((t.querySelector('.iv-points') || {}).textContent || '')).indexOf(q) >= 0;
      if (textHit) markText(t.querySelector('.iv-points') || t, q);
      t.hidden = filtering && !anyQ && !textHit;
    });
    $$('[data-iv-dir]').forEach(function (dir) {
      var treeWrap = dir.querySelector('.iv-tree-wrap');
      var treeVisible = treeWrap && (!q || $$('li.is-match', treeWrap).length > 0);
      if (treeWrap) treeWrap.hidden = !treeVisible || (filtering && !q);
      var anyTopic = $$('[data-iv-topic]', dir).some(function (t) { return !t.hidden; });
      dir.hidden = filtering && !anyTopic && !treeVisible;
    });

    var status = document.querySelector('[data-iv-status]');
    if (filtering) {
      status.hidden = false;
      status.textContent = (q ? '“' + state.query.trim() + '”：' : '') + '显示 ' + shownQ + ' 道题' + (q ? '，知识树命中 ' + treeHits + ' 个节点' : '') + '。';
    } else {
      status.hidden = true;
    }
  }

  var timer = 0;
  var search = document.querySelector('[data-iv-search]');
  search.addEventListener('input', function () {
    clearTimeout(timer);
    timer = setTimeout(function () { state.query = search.value; applyFilters(); }, 160);
  });
  $$('[data-iv-level]').forEach(function (b) {
    b.addEventListener('click', function () {
      state.level = b.getAttribute('data-iv-level');
      $$('[data-iv-level]').forEach(function (x) { x.classList.toggle('is-on', x === b); });
      applyFilters();
    });
  });
  document.querySelector('[data-iv-undone]').addEventListener('change', function (e) { state.undone = e.target.checked; applyFilters(); });

  /* ---------------- Quiz with spaced repetition ---------------- */
  // Each question keeps {ivl: days, due: ms, n: reviews}. "忘了" → 10 min, "模糊" → 1 day,
  // "记得" → 1, 3, 7, 16, 35, … days. Reaching a 7-day interval also marks it mastered.

  var REVIEW = 'yx-iv-review-v1';
  var review = {};
  try { review = JSON.parse(localStorage.getItem(REVIEW) || '{}') || {}; } catch (e) { review = {}; }
  function saveReview() { try { localStorage.setItem(REVIEW, JSON.stringify(review)); } catch (e) { /* ignore */ } }
  var DAY = 864e5;
  function nextGood(r) { var i = r ? r.ivl : 0; return i < 1 ? 1 : i < 3 ? 3 : Math.round(i * 2.2); }
  function dueCount() {
    var now = Date.now();
    return questions.filter(function (q) { var r = review[q.getAttribute('data-iv-q')]; return r && r.due <= now; }).length;
  }
  function refreshDue() { $$('[data-iv-due]').forEach(function (el) { el.textContent = dueCount(); }); }

  var modal = document.querySelector('[data-iv-quiz-modal]');
  var cur = null, lastId = null;
  function pick() {
    var now = Date.now();
    var okLevel = function (q) { return state.level === 'all' || q.getAttribute('data-level') === state.level; };
    var pool = questions.filter(okLevel).filter(function (q) { return q.getAttribute('data-iv-q') !== lastId; });
    if (!pool.length) pool = questions.slice();
    var due = pool.filter(function (q) { var r = review[q.getAttribute('data-iv-q')]; return r && r.due <= now; });
    if (due.length) {
      due.sort(function (x, y) { return review[x.getAttribute('data-iv-q')].due - review[y.getAttribute('data-iv-q')].due; });
      return { q: due[0], why: '到期复习' };
    }
    var fresh = pool.filter(function (q) { var id = q.getAttribute('data-iv-q'); return !review[id] && !done[id]; });
    if (fresh.length) return { q: fresh[Math.floor(Math.random() * fresh.length)], why: '新题' };
    var rest = pool.slice().sort(function (x, y) {
      var rx = review[x.getAttribute('data-iv-q')], ry = review[y.getAttribute('data-iv-q')];
      return (rx ? rx.due : 0) - (ry ? ry.due : 0);
    });
    return { q: rest[0], why: '提前复习' };
  }
  function showQuiz() {
    var p = pick();
    cur = p.q;
    lastId = cur.getAttribute('data-iv-q');
    var dir = document.querySelector('[data-iv-dir="' + cur.getAttribute('data-dir') + '"] h2').textContent;
    var topic = cur.closest('[data-iv-topic]').querySelector('h3').textContent;
    var r = review[lastId];
    modal.querySelector('[data-iv-quiz-meta]').textContent = p.why + ' · ' + dir + ' · ' + topic + ' · ' + cur.getAttribute('data-level') +
      (r ? ' · 已复习 ' + r.n + ' 次' : '') + ' · 今天还剩 ' + dueCount() + ' 道到期';
    modal.querySelector('[data-iv-quiz-q]').textContent = cur.querySelector('.iv-q__text').textContent;
    var a = modal.querySelector('[data-iv-quiz-a]');
    a.innerHTML = cur.querySelector('.iv-q__answer').innerHTML;
    clearMarks(a);
    a.hidden = true;
    modal.querySelector('[data-iv-quiz-hint]').hidden = false;
    modal.querySelector('[data-iv-quiz-grades]').hidden = true;
    modal.querySelector('[data-iv-quiz-reveal]').hidden = false;
    var g = nextGood(r);
    modal.querySelector('[data-iv-grade-good]').textContent = g + ' 天后';
    modal.hidden = false;
    document.documentElement.classList.add('yx-overlay-open');
    modal.querySelector('[data-iv-quiz-reveal]').focus();
  }
  function grade(kind) {
    var id = cur.getAttribute('data-iv-q');
    var r = review[id] || { ivl: 0, n: 0 };
    if (kind === 'again') { r.ivl = 0; r.due = Date.now() + 10 * 6e4; delete done[id]; }
    else if (kind === 'hard') { r.ivl = 1; r.due = Date.now() + DAY; }
    else { r.ivl = nextGood(review[id]); r.due = Date.now() + r.ivl * DAY; if (r.ivl >= 7) done[id] = 1; }
    r.n = (r.n || 0) + 1;
    review[id] = r;
    saveReview(); save(); refreshProgress(); refreshDue();
    showQuiz();
  }
  function closeQuiz() { modal.hidden = true; document.documentElement.classList.remove('yx-overlay-open'); }
  document.querySelector('[data-iv-quiz]').addEventListener('click', showQuiz);
  modal.querySelector('[data-iv-quiz-close]').addEventListener('click', closeQuiz);
  modal.querySelector('[data-iv-quiz-next]').addEventListener('click', showQuiz);
  modal.querySelector('[data-iv-quiz-reveal]').addEventListener('click', function () {
    modal.querySelector('[data-iv-quiz-a]').hidden = false;
    modal.querySelector('[data-iv-quiz-hint]').hidden = true;
    modal.querySelector('[data-iv-quiz-reveal]').hidden = true;
    modal.querySelector('[data-iv-quiz-grades]').hidden = false;
  });
  $$('[data-iv-grade]').forEach(function (b) { b.addEventListener('click', function () { grade(b.getAttribute('data-iv-grade')); }); });
  modal.addEventListener('mousedown', function (e) { if (e.target === modal) closeQuiz(); });
  document.addEventListener('keydown', function (e) {
    if (modal.hidden) return;
    if (e.key === 'Escape') closeQuiz();
    var grades = !modal.querySelector('[data-iv-quiz-grades]').hidden;
    if (!grades && (e.key === ' ' || e.key === 'Enter') && document.activeElement === modal.querySelector('[data-iv-quiz-reveal]')) return;
    if (grades && (e.key === '1' || e.key === '2' || e.key === '3')) grade(['again', 'hard', 'good'][+e.key - 1]);
  });

  /* ---------------- Backup: export / import all handbook + OJ progress ---------------- */

  var BACKUP_KEYS = /^yx-(iv|oj)-/;
  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-iv-backup]');
    if (!b) return;
    if (b.getAttribute('data-iv-backup') === 'export') {
      var data = { app: 'yx-interview', version: 1, exported: new Date().toISOString(), store: {} };
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (BACKUP_KEYS.test(k)) data.store[k] = localStorage.getItem(k);
      }
      var blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'llm-interview-progress-' + new Date().toISOString().slice(0, 10) + '.json';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    } else {
      document.querySelector('[data-iv-backup-file]').click();
    }
  });
  document.querySelector('[data-iv-backup-file]').addEventListener('change', function (e) {
    var file = e.target.files && e.target.files[0];
    if (!file) return;
    file.text().then(function (txt) {
      var data = JSON.parse(txt);
      if (!data || data.app !== 'yx-interview' || !data.store) throw new Error('不是本站导出的进度文件');
      var keys = Object.keys(data.store).filter(function (k) { return BACKUP_KEYS.test(k); });
      if (!confirm('导入 ' + keys.length + ' 项记录（导出于 ' + (data.exported || '未知时间').slice(0, 10) + '），会覆盖当前浏览器里的进度。继续？')) return;
      keys.forEach(function (k) { localStorage.setItem(k, data.store[k]); });
      location.reload();
    }).catch(function (err) { alert('导入失败：' + err.message); });
    e.target.value = '';
  });

  /* ---------------- Side nav: automatic (follows scroll) plus manual open/close ---------------- */

  var NAV_KEY = 'yx-iv-nav-v1';
  var navState = {};
  try { navState = JSON.parse(localStorage.getItem(NAV_KEY) || '{}') || {}; } catch (e) { navState = {}; }
  function syncNav() {
    $$('[data-iv-nav-li]').forEach(function (li) {
      var id = li.getAttribute('data-iv-nav-li'), st = navState[id];
      li.classList.toggle('is-manual-open', st === 'open');
      li.classList.toggle('is-manual-closed', st === 'closed');
      var sub = li.querySelector(':scope > ol');
      var shown = sub && getComputedStyle(sub).display !== 'none';
      li.querySelector('[data-iv-nav-toggle]').setAttribute('aria-expanded', shown ? 'true' : 'false');
    });
    try { localStorage.setItem(NAV_KEY, JSON.stringify(navState)); } catch (e) { /* ignore */ }
  }
  document.addEventListener('click', function (e) {
    var t = e.target.closest('[data-iv-nav-toggle]');
    if (t) {
      var id = t.getAttribute('data-iv-nav-toggle');
      navState[id] = t.getAttribute('aria-expanded') === 'true' ? 'closed' : 'open';
      syncNav();
      return;
    }
    var all = e.target.closest('[data-iv-nav-all]');
    if (all) {
      var mode = all.getAttribute('data-iv-nav-all');
      $$('[data-iv-nav-li]').forEach(function (li) {
        var id = li.getAttribute('data-iv-nav-li');
        if (mode === 'auto') delete navState[id]; else navState[id] = mode === 'open' ? 'open' : 'closed';
      });
      syncNav();
    }
  });

  /* ---------------- Active section in the side nav ---------------- */

  if ('IntersectionObserver' in window) {
    var links = {};
    $$('[data-iv-nav]').forEach(function (a) { links[a.getAttribute('data-iv-nav')] = a; });
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (!en.isIntersecting) return;
        Object.keys(links).forEach(function (k) { links[k].classList.toggle('is-active', k === en.target.id); });
        syncNav();
      });
    }, { rootMargin: '-30% 0px -60% 0px' });
    $$('[data-iv-dir]').forEach(function (s) { io.observe(s); });
  }

  // Opening a #hash inside a collapsed tree or question reveals it.
  function reveal() {
    var id = decodeURIComponent(location.hash.slice(1));
    if (!id) return;
    var el = document.getElementById(id);
    if (el && el.tagName === 'DETAILS') el.open = true;
  }
  window.addEventListener('hashchange', reveal);

  /* ---------------- PDF export (browser print → Save as PDF) ---------------- */

  function resetFilters() {
    state = { level: 'all', query: '', undone: false };
    search.value = '';
    $$('[data-iv-level]').forEach(function (x) { x.classList.toggle('is-on', x.getAttribute('data-iv-level') === 'all'); });
    document.querySelector('[data-iv-undone]').checked = false;
    applyFilters();
  }
  function exportPdf(scope) {
    resetFilters();
    var html = document.documentElement;
    var opened = questions.filter(function (q) { return !q.open; });
    var treeState = $$('[data-iv-tree] li.has-children').map(function (li) { return [li, li.classList.contains('is-open')]; });
    opened.forEach(function (q) { q.open = true; });
    $$('[data-iv-tree]').forEach(function (tree) { expandTree(tree, 99); });
    html.classList.add('iv-printing');
    var target = null;
    if (scope !== 'all') {
      target = document.querySelector('[data-iv-dir="' + scope + '"]');
      html.classList.add('iv-print-one');
      target.classList.add('iv-print-target');
    }
    var oldTitle = document.title;
    document.title = '大模型面试复习手册' + (target ? ' - ' + target.querySelector('h2').textContent.trim() : '');
    var restored = false;
    function restore() {
      if (restored) return;
      restored = true;
      html.classList.remove('iv-printing', 'iv-print-one');
      if (target) target.classList.remove('iv-print-target');
      opened.forEach(function (q) { q.open = false; });
      treeState.forEach(function (x) { setOpen(x[0], x[1]); });
      document.title = oldTitle;
    }
    window.addEventListener('afterprint', restore, { once: true });
    setTimeout(function () { window.print(); setTimeout(restore, 1000); }, 50);
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-iv-print]');
    if (b) exportPdf(b.getAttribute('data-iv-print'));
  });

  syncNav();
  refreshProgress();
  refreshDue();
  reveal();
})();
