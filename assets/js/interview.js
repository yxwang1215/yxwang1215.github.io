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

  /* ---------------- Quiz ---------------- */

  var modal = document.querySelector('[data-iv-quiz-modal]');
  var cur = null, lastId = null;
  function pick() {
    var pool = questions.filter(function (q) {
      var okLevel = state.level === 'all' || q.getAttribute('data-level') === state.level;
      return okLevel && !done[q.getAttribute('data-iv-q')];
    });
    if (!pool.length) pool = questions.slice();
    if (pool.length > 1) pool = pool.filter(function (q) { return q.getAttribute('data-iv-q') !== lastId; });
    return pool[Math.floor(Math.random() * pool.length)];
  }
  function showQuiz() {
    cur = pick();
    lastId = cur.getAttribute('data-iv-q');
    var dir = document.querySelector('[data-iv-dir="' + cur.getAttribute('data-dir') + '"] h2').textContent;
    var topic = cur.closest('[data-iv-topic]').querySelector('h3').textContent;
    modal.querySelector('[data-iv-quiz-meta]').textContent = dir + ' · ' + topic + ' · ' + cur.getAttribute('data-level');
    modal.querySelector('[data-iv-quiz-q]').textContent = cur.querySelector('.iv-q__text').textContent;
    var a = modal.querySelector('[data-iv-quiz-a]');
    a.innerHTML = cur.querySelector('.iv-q__answer').innerHTML;
    clearMarks(a);
    a.hidden = true;
    modal.querySelector('[data-iv-quiz-hint]').hidden = false;
    modal.hidden = false;
    document.documentElement.classList.add('yx-overlay-open');
    modal.querySelector('[data-iv-quiz-reveal]').focus();
  }
  function closeQuiz() { modal.hidden = true; document.documentElement.classList.remove('yx-overlay-open'); }
  document.querySelector('[data-iv-quiz]').addEventListener('click', showQuiz);
  modal.querySelector('[data-iv-quiz-close]').addEventListener('click', closeQuiz);
  modal.querySelector('[data-iv-quiz-next]').addEventListener('click', showQuiz);
  modal.querySelector('[data-iv-quiz-reveal]').addEventListener('click', function () {
    modal.querySelector('[data-iv-quiz-a]').hidden = false;
    modal.querySelector('[data-iv-quiz-hint]').hidden = true;
  });
  modal.querySelector('[data-iv-quiz-done]').addEventListener('click', function () {
    done[cur.getAttribute('data-iv-q')] = 1; save(); refreshProgress(); showQuiz();
  });
  modal.addEventListener('mousedown', function (e) { if (e.target === modal) closeQuiz(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !modal.hidden) closeQuiz(); });

  /* ---------------- Active section in the side nav ---------------- */

  if ('IntersectionObserver' in window) {
    var links = {};
    $$('[data-iv-nav]').forEach(function (a) { links[a.getAttribute('data-iv-nav')] = a; });
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (!en.isIntersecting) return;
        Object.keys(links).forEach(function (k) { links[k].classList.toggle('is-active', k === en.target.id); });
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

  refreshProgress();
  reveal();
})();
