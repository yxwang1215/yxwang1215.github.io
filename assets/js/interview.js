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
      setOpen(li, true);           // every branch starts unfolded; "折叠到二级" folds them back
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

    if (typeof onScroll === 'function') onScroll();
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
  // Same three grades as /interview/review/: 不会 1 day; 模糊 2 days, then ×1.4; 已掌握 4 days,
  // then ×2.5 (4 → 10 → 25 → 63 … days). Reaching a 7-day interval also marks it mastered.

  var REVIEW = 'yx-iv-review-v1';
  var review = {};
  try { review = JSON.parse(localStorage.getItem(REVIEW) || '{}') || {}; } catch (e) { review = {}; }
  function saveReview() { try { localStorage.setItem(REVIEW, JSON.stringify(review)); } catch (e) { /* ignore */ } }
  var DAY = 864e5;
  function nextIvl(r, kind) {
    var i = r && r.ivl ? r.ivl : 0;
    if (kind === 'again') return 1;
    var hard = i ? Math.max(i + 1, Math.round(i * 1.4)) : 2;
    if (kind === 'hard') return hard;
    return i ? Math.max(hard + 1, Math.min(365, Math.round(i * 2.5))) : 4;
  }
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
    ['again', 'hard', 'good'].forEach(function (k) {
      var el = modal.querySelector('[data-iv-grade-ivl="' + k + '"]');
      if (el) el.textContent = nextIvl(r, k) + ' 天后';
    });
    modal.hidden = false;
    document.documentElement.classList.add('yx-overlay-open');
    modal.querySelector('[data-iv-quiz-reveal]').focus();
  }
  function grade(kind) {
    var id = cur.getAttribute('data-iv-q');
    var r = review[id] || { ivl: 0, n: 0 };
    r.ivl = nextIvl(review[id], kind);
    r.due = Date.now() + r.ivl * DAY;
    if (kind === 'again') delete done[id];
    else if (kind === 'good' && r.ivl >= 7) done[id] = 1;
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

  /* ---------------- Side nav: follows the reading position ----------------
   * The direction you are reading is expanded and every other one folds away; the
   * sub-section under the reading line is highlighted. "全部展开 / 全部收起" switch the
   * whole list; "自动" goes back to following the page. A click on one triangle only
   * overrides that direction until you scroll into another one. */

  // Manual "expand all / collapse all" is temporary: it lasts until you scroll into
  // another direction, then the nav follows the page again. Nothing is persisted (a
  // remembered "collapse all" used to switch auto-follow off for good).
  try { localStorage.removeItem('yx-iv-nav-v1'); localStorage.removeItem('yx-iv-nav-mode-v2'); } catch (e) { /* ignore */ }
  var override = {};          // dir id → true/false, cleared when the active direction changes
  var activeKey = null, pinned = null;
  var nav = document.querySelector('.iv-nav');
  // site-extras.css offsets the side nav and the anchor scroll margins by --yx-masthead-h and
  // --yx-subbar-h. site-extras.js publishes those, but it is not loaded on the anonymous
  // /interview/ pages, so set them here as well — otherwise the toolbar height reads as 0 and
  // the nav slides under the toolbar. Re-measure on every scroll frame too: a font swap, a
  // wrapped toolbar or page zoom changes the height, and that is when a stale value shows.
  var toolbar = document.querySelector('.iv-toolbar');
  var pageHead = document.querySelector('.masthead, .ivm');
  var lastOffsets = '';
  function stickyHeight(node) {
    if (!node) return 0;
    var pos = window.getComputedStyle(node).position;
    return pos === 'sticky' || pos === 'fixed' ? Math.round(node.getBoundingClientRect().height) : 0;
  }
  function syncStickyOffsets() {
    var head = stickyHeight(pageHead), sub = stickyHeight(toolbar);
    var k = head + '|' + sub;
    if (k === lastOffsets) return;
    lastOffsets = k;
    document.documentElement.style.setProperty('--yx-masthead-h', head + 'px');
    document.documentElement.style.setProperty('--yx-subbar-h', sub + 'px');
  }
  syncStickyOffsets();
  window.addEventListener('resize', syncStickyOffsets);
  if (window.ResizeObserver && toolbar) new ResizeObserver(syncStickyOffsets).observe(toolbar);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(syncStickyOffsets);
  var navDirs = $$('[data-iv-nav-li]');

  // Deeper nav levels: under each direction's "知识树" entry, every level of the tree
  // (nodes → sub-nodes → leaves); under each topic, its questions.
  function nodeText(li) {
    var s = '';
    li.childNodes.forEach(function (n) {
      if (n.nodeType === 1 && (n.tagName === 'UL' || n.tagName === 'BUTTON' || n.classList.contains('iv-tree-count') || n.classList.contains('iv-tl'))) return;
      s += n.textContent;
    });
    return s.replace(/\s+/g, ' ').trim();
  }
  function navItem(el, text) {
    var item = document.createElement('li');
    var a = document.createElement('a');
    a.href = '#' + el.id;
    a.textContent = text;
    a.title = text;
    item.appendChild(a);
    return item;
  }
  var kidsOf = {};            // section id or node id → [{el, kids}]
  function treeLevel(ul, prefix, navOl) {
    return $$(':scope > li', ul).map(function (li, i) {
      li.id = li.id || prefix + '-' + (i + 1);
      var item = navItem(li, nodeText(li)), kids = [];
      var sub = li.querySelector(':scope > ul');
      if (sub) {
        var ol = document.createElement('ol');
        kids = treeLevel(sub, li.id, ol);
        item.appendChild(ol);
      }
      navOl.appendChild(item);
      return { el: li, kids: kids };
    });
  }
  $$('[data-iv-tree]').forEach(function (tree) {
    var dir = tree.getAttribute('data-iv-tree');
    var entry = nav && nav.querySelector('a[href="#' + dir + '-tree"]');
    var root = tree.querySelector(':scope > ul');
    if (!entry || !root) return;
    var ol = document.createElement('ol');
    ol.className = 'iv-nav__tree';
    kidsOf[dir + '-tree'] = treeLevel(root, dir + '-n', ol);
    entry.parentNode.appendChild(ol);
  });
  $$('[data-iv-topic]').forEach(function (topic) {
    var entry = nav && nav.querySelector('a[href="#' + topic.id + '"]');
    var qs = $$('[data-iv-q]', topic);
    if (!entry || !qs.length) return;
    var ol = document.createElement('ol');
    ol.className = 'iv-nav__tree iv-nav__qs';
    kidsOf[topic.id] = qs.map(function (q) {
      q.id = q.id || 'q-' + q.getAttribute('data-iv-q');
      var t = q.querySelector('.iv-q__text');
      ol.appendChild(navItem(q, t ? t.textContent.trim() : q.id));
      return { el: q, kids: [] };
    });
    entry.parentNode.appendChild(ol);
  });

  var topLinks = {};
  $$('[data-iv-nav]').forEach(function (a) { topLinks[a.getAttribute('data-iv-nav')] = a; });
  var subLinks = {};
  $$('.iv-nav > ol > li > ol > li > a[href^="#"]').forEach(function (a) { subLinks[a.getAttribute('href').slice(1)] = a; });
  var nodeLinks = {};
  $$('.iv-nav__tree a[href^="#"]').forEach(function (a) { nodeLinks[a.getAttribute('href').slice(1)] = a; });
  var allLinks = $$('.iv-nav a[href^="#"]');

  // Reading targets: every direction (plus the library and sources) and, inside each, its tree and topics.
  var tops = Object.keys(topLinks).map(function (id) { return document.getElementById(id); }).filter(Boolean);
  var subsOf = {};
  tops.forEach(function (sec) {
    subsOf[sec.id] = Object.keys(subLinks).map(function (id) { return document.getElementById(id); })
      .filter(function (el) { return el && sec.contains(el); });
  });

  // The chain of nav links for the current position: [direction, section, tree node, tree sub-node].
  var chain = [];
  function syncNav() {
    var openLis = chain.map(function (a) { return a.parentNode; });
    navDirs.forEach(function (li) {
      var id = li.getAttribute('data-iv-nav-li');
      var open = id in override ? override[id] : openLis.indexOf(li) >= 0;
      li.classList.toggle('is-open', open);
      li.querySelector('[data-iv-nav-toggle]').setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    $$('.iv-nav__dir li').forEach(function (li) {
      if (li.querySelector(':scope > ol')) li.classList.toggle('is-open', openLis.indexOf(li) >= 0);
    });
    allLinks.forEach(function (a) {
      var k = chain.indexOf(a);
      a.classList.toggle('is-active', k === 0);
      a.classList.toggle('is-current', k > 0 && k === chain.length - 1);
      a.classList.toggle('is-trail', k > 0 && k < chain.length - 1);
    });
  }

  function readingLine() {
    var bar = document.querySelector('.iv-toolbar');
    var b = bar ? bar.getBoundingClientRect().bottom : 0;
    return Math.max(b + 48, 130);
  }
  function visible(el) { return el && !el.hidden && el.offsetParent; }
  function lastPassed(list, line) {
    var hit = null;
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      if (!visible(el)) continue;
      if (el.getBoundingClientRect().top <= line) hit = el; else break;
    }
    return hit;
  }
  function spy() {
    var line = readingLine();
    var top = lastPassed(tops, line), sub = top ? lastPassed(subsOf[top.id], line) : null;
    var path = [];
    var list = sub && kidsOf[sub.id];
    while (list && list.length) {
      var hit = lastPassed(list.map(function (x) { return x.el; }), line);
      if (!hit) break;
      path.push(hit);
      list = list.filter(function (x) { return x.el === hit; })[0].kids;
    }
    // A link you just clicked stays current until you scroll by hand (the last
    // topics on the page can never reach the reading line on their own).
    if (pinned) {
      var r = pinned.getBoundingClientRect();
      if (r.top < innerHeight && r.bottom > 0) {
        top = tops.filter(function (s) { return s.contains(pinned); })[0] || top;
        sub = (top && subsOf[top.id] || []).filter(function (s) { return s.contains(pinned); })[0] || null;
        path = [];
        for (var p = pinned; p && p !== sub; p = p.parentElement) if (p.id && nodeLinks[p.id]) path.unshift(p);
      } else pinned = null;
    }
    var next = [top && topLinks[top.id], sub && subLinks[sub.id]]
      .concat(path.map(function (el) { return nodeLinks[el.id]; })).filter(Boolean);
    var key = next.map(function (a) { return a.getAttribute('href'); }).join(' ');
    if (key === activeKey) return;
    if ((chain[0] || null) !== (next[0] || null)) override = {};
    activeKey = key;
    chain = next;
    syncNav();
    keepVisible(chain[chain.length - 1] || null);
  }
  // Scroll the nav panel itself (never the page) so the current entry stays in view.
  function keepVisible(a) {
    if (!a || !nav || nav.scrollHeight <= nav.clientHeight) return;
    var n = nav.getBoundingClientRect(), r = a.getBoundingClientRect();
    // 72px clears the pinned "目录" title and direction name.
    if (r.top < n.top + 72) nav.scrollTop -= n.top + 72 - r.top;
    else if (r.bottom > n.bottom - 40) nav.scrollTop += r.bottom - n.bottom + 40;
  }

  var ticking = false;
  function onScroll() { if (!ticking) { ticking = true; requestAnimationFrame(function () { ticking = false; syncStickyOffsets(); spy(); }); } }
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll);
  ['wheel', 'touchmove', 'keydown'].forEach(function (ev) { window.addEventListener(ev, function () { pinned = null; }, { passive: true }); });
  // Dragging the scrollbar or clicking elsewhere also releases a clicked link.
  document.addEventListener('mousedown', function (e) { if (!(e.target instanceof Element) || !e.target.closest('.iv-nav')) pinned = null; });

  document.addEventListener('click', function (e) {
    var t = e.target.closest('[data-iv-nav-toggle]');
    if (t) {
      var id = t.getAttribute('data-iv-nav-toggle');
      override[id] = t.getAttribute('aria-expanded') !== 'true';
      syncNav();
      return;
    }
    var all = e.target.closest('[data-iv-nav-all]');
    if (all) {
      var openAll = all.getAttribute('data-iv-nav-all') === 'open';
      navDirs.forEach(function (li) { override[li.getAttribute('data-iv-nav-li')] = openAll; });
      syncNav();
      return;
    }
    var link = e.target.closest('.iv-nav a[href^="#"]');
    if (link) {
      pinned = document.getElementById(link.getAttribute('href').slice(1));
      // A tree node may sit inside a folded branch: unfold its ancestors (and itself)
      // before the browser jumps to it.
      if (pinned && pinned.closest('[data-iv-tree]')) {
        var p = pinned;
        while (p && !p.hasAttribute('data-iv-tree')) {
          if (p.tagName === 'LI' && p.classList.contains('has-children')) setOpen(p, true);
          p = p.parentElement;
        }
      }
      if (pinned && pinned.matches('details[data-iv-q]')) pinned.open = true;
      setTimeout(spy, 60);
    }
  });

  /* ---------------- Freshness of time-sensitive sections ---------------- */

  $$('[data-iv-fresh]').forEach(function (el) {
    var days = Math.floor((Date.now() - Date.parse(el.getAttribute('data-iv-fresh') + 'T00:00:00')) / 864e5);
    if (days > 45) {
      el.classList.add('is-stale');
      el.appendChild(document.createTextNode(' · 已 ' + days + ' 天未更新，内容可能过时'));
    }
  });

  /* ---------------- Back to top ---------------- */

  var toTop = document.querySelector('[data-iv-top]');
  if (toTop) {
    var showTop = function () { toTop.classList.toggle('is-shown', window.scrollY > 600); };
    window.addEventListener('scroll', showTop, { passive: true });
    toTop.addEventListener('click', function () {
      pinned = null;
      var smooth = !window.matchMedia || !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      window.scrollTo({ top: 0, behavior: smooth ? 'smooth' : 'auto' });
      if (location.hash) history.replaceState(null, '', location.pathname + location.search);
    });
    showTop();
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
  refreshDue();
  reveal();
  spy();
  syncNav();
})();
