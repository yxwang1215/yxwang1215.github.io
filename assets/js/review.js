/* /interview/review/: spaced-repetition flashcards in exam mode. Scheduling lives in review-core.js. */
(function () {
  'use strict';
  var RC = window.ReviewCore;
  var dataEl = document.getElementById('rv-data');
  if (!RC || !dataEl) return;
  var DATA = JSON.parse(dataEl.textContent);

  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  // Inline markdown used in questions and key points: `code` and **bold**.
  function fmt(s) {
    return esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  }

  /* ---------------- Storage ---------------- */
  var K_STATE = 'yx-iv-cards-v1', K_SET = 'yx-iv-cards-set-v1', K_LOG = 'yx-iv-cards-log-v1';
  function load(k, d) { try { var v = JSON.parse(localStorage.getItem(k)); return v && typeof v === 'object' ? v : d; } catch (e) { return d; } }
  function store(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage full or blocked */ } }
  var state = load(K_STATE, {}), log = load(K_LOG, {});
  var settings = load(K_SET, {});
  settings.dir = settings.dir || ['all']; settings.co = settings.co || ['all'];
  settings.level = settings.level || 'all';
  if (typeof settings.newLimit !== 'number') settings.newLimit = 15;
  settings.order = settings.order || 'random';

  /* ---------------- Cards ---------------- */
  var CO_ALIAS = { '抖音': '字节', '豆包': '字节', '阿里云': '阿里', '淘天': '阿里', '钉钉': '阿里', '阿里千问': '阿里', '通义': '阿里', '腾讯混元': '腾讯', '腾讯广告': '腾讯', '京东科技': '京东', '京东物流': '京东' };
  var OVERSEAS = ['techinterview.org', 'AI Engineering from Scratch', 'Outcome School', 'DataScienceHired'];
  var NOT_CO = ['未注明公司', '高频考点', '高频题', '多家公司'];
  var CO_FIRST = ['字节', '智谱', 'MiniMax', '月之暗面', 'DeepSeek', '阿里', '腾讯', '美团', '快手', '百度', '小红书', '京东'];
  function companiesOf(label) {
    var head = String(label || '').split('（')[0];
    var out = [];
    head.split('；').forEach(function (p) {
      p = p.trim(); if (!p) return;
      if (OVERSEAS.indexOf(p) >= 0) p = '海外题库';
      else if (NOT_CO.indexOf(p) >= 0) return;
      p = CO_ALIAS[p] || p;
      if (out.indexOf(p) < 0) out.push(p);
    });
    return out;
  }

  var cards = [], byId = {}, dirTitle = {};
  DATA.dirs.forEach(function (d) {
    dirTitle[d.id] = d.title;
    (d.cards || []).forEach(function (c, i) {
      var cos = companiesOf(c.from);
      (c.also || []).forEach(function (a) { companiesOf(a[0]).forEach(function (x) { if (cos.indexOf(x) < 0) cos.push(x); }); });
      var card = {
        gid: d.id + '/' + c.id, dir: d.id, idx: i, raw: c, cos: cos,
        topicTitle: d.topics[c.topic] || c.topic,
        learn: (d.learn || []).filter(function (t) { return (t.topics || []).indexOf(c.topic) >= 0; }),
        text: [c.q, c.orig, c.from, (c.tags || []).join(' '), d.title, (c.also || []).map(function (a) { return a[0]; }).join(' ')].join(' ').toLowerCase()
      };
      cards.push(card); byId[card.gid] = card;
    });
  });
  // Drop progress for cards that no longer exist so stats stay honest.
  Object.keys(state).forEach(function (k) { if (!byId[k]) delete state[k]; });

  /* ---------------- Filters ---------------- */
  var coCount = {};
  cards.forEach(function (c) { c.cos.forEach(function (x) { coCount[x] = (coCount[x] || 0) + 1; }); });
  var coList = Object.keys(coCount).filter(function (x) { return coCount[x] >= 2 || CO_FIRST.indexOf(x) >= 0; });
  coList.sort(function (a, b) {
    var ia = CO_FIRST.indexOf(a), ib = CO_FIRST.indexOf(b);
    if (a === '海外题库') return 1; if (b === '海外题库') return -1;
    if (ia >= 0 || ib >= 0) return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    return coCount[b] - coCount[a];
  });
  var coBox = $('[data-rv-group="co"]');
  coBox.innerHTML = '<button type="button" class="rv-chip is-on" data-rv-val="all">全部</button>' + coList.map(function (x) {
    return '<button type="button" class="rv-chip" data-rv-val="' + esc(x) + '">' + esc(x) + ' <small>' + coCount[x] + '</small></button>';
  }).join('');

  function syncChips() {
    ['dir', 'co'].forEach(function (g) {
      $$('[data-rv-group="' + g + '"] .rv-chip').forEach(function (b) { b.classList.toggle('is-on', settings[g].indexOf(b.getAttribute('data-rv-val')) >= 0); });
    });
    $$('[data-rv-group="level"] .rv-chip').forEach(function (b) { b.classList.toggle('is-on', b.getAttribute('data-rv-val') === settings.level); });
    $('[data-rv-newlimit]').value = settings.newLimit;
    $('[data-rv-order]').value = settings.order;
    var pool = scope();
    var due = pool.filter(function (c) { var s = state[c.gid]; return s && s.due <= Date.now(); }).length;
    var fresh = pool.filter(function (c) { return !state[c.gid]; }).length;
    $('[data-rv-scope]').textContent = '范围内 ' + pool.length + ' 张：' + due + ' 张到期，' + fresh + ' 张没学过';
  }
  function bindMulti(group) {
    $$('[data-rv-group="' + group + '"]').forEach(function (box) {
      box.addEventListener('click', function (e) {
        var b = e.target.closest('.rv-chip'); if (!b) return;
        var v = b.getAttribute('data-rv-val'), cur = settings[group];
        if (v === 'all') cur = ['all'];
        else {
          cur = cur.filter(function (x) { return x !== 'all'; });
          var i = cur.indexOf(v);
          if (i >= 0) cur.splice(i, 1); else cur.push(v);
          if (!cur.length) cur = ['all'];
        }
        settings[group] = cur; store(K_SET, settings); syncChips();
      });
    });
  }
  bindMulti('dir'); bindMulti('co');
  $('[data-rv-group="level"]').addEventListener('click', function (e) {
    var b = e.target.closest('.rv-chip'); if (!b) return;
    settings.level = b.getAttribute('data-rv-val'); store(K_SET, settings); syncChips();
  });
  $('[data-rv-newlimit]').addEventListener('change', function (e) {
    var v = Math.max(0, Math.min(200, parseInt(e.target.value, 10) || 0));
    settings.newLimit = v; store(K_SET, settings); refreshStats(); syncChips();
  });
  $('[data-rv-order]').addEventListener('change', function (e) { settings.order = e.target.value; store(K_SET, settings); });

  function scope() {
    return cards.filter(function (c) {
      if (settings.dir[0] !== 'all' && settings.dir.indexOf(c.dir) < 0) return false;
      if (settings.co[0] !== 'all' && !c.cos.some(function (x) { return settings.co.indexOf(x) >= 0; })) return false;
      if (settings.level !== 'all' && c.raw.level !== settings.level) return false;
      return true;
    });
  }

  /* ---------------- Log and stats ---------------- */
  function today() { return RC.dayKey(Date.now()); }
  function logDay(k) { return log[k] || (log[k] = { r: 0, n: 0 }); }
  function newLeftToday() { return Math.max(0, settings.newLimit - ((log[today()] || {}).n || 0)); }
  function streak() {
    var n = 0, t = Date.now();
    if (!(log[RC.dayKey(t)] || {}).r) t -= RC.DAY; // today not started yet: count up to yesterday
    while ((log[RC.dayKey(t)] || {}).r) { n++; t -= RC.DAY; }
    return n;
  }
  function refreshStats() {
    var now = Date.now(), due = 0, seen = 0, mature = 0;
    cards.forEach(function (c) {
      var s = state[c.gid]; if (!s) return;
      seen++; if (s.due <= now) due++; if (RC.status(s) === 'mature') mature++;
    });
    var set = function (k, v) { var el = $('[data-rv-stat="' + k + '"]'); if (el) el.textContent = v; };
    set('due', due); set('new', newLeftToday()); set('seen', seen); set('mature', mature); set('streak', streak());
  }

  /* ---------------- Session ---------------- */
  var studyEl = $('[data-rv-study]'), doneEl = $('[data-rv-done]'), setupEl = $('.rv-setup');
  var session = null; // {queue: [gid], kind: {gid: label}, total, done}
  // phase: 'ask' (question only) or 'review' (answer shown). `before` is the card's state
  // before this visit, so changing the grade re-schedules from the same starting point.
  var cur = null, phase = 'ask', graded = null, before = null;

  function interleave(due, fresh) {
    var out = [], j = 0;
    for (var i = 0; i < due.length; i++) {
      out.push(due[i]);
      if ((i + 1) % 3 === 0 && j < fresh.length) out.push(fresh[j++]);
    }
    return out.concat(fresh.slice(j));
  }
  function startSession(opts) {
    opts = opts || {};
    var now = Date.now(), pool = scope(), kind = {}, queue;
    if (opts.only) {
      queue = opts.only.slice();
      queue.forEach(function (g) { kind[g] = '自选'; });
    } else if (opts.ahead) {
      queue = pool.filter(function (c) { return state[c.gid]; })
        .sort(function (a, b) { return state[a.gid].due - state[b.gid].due; })
        .slice(0, opts.ahead).map(function (c) { return c.gid; });
      queue.forEach(function (g) { kind[g] = '提前复习'; });
    } else {
      var due = RC.dueQueue(pool.map(function (c) { return c.gid; }), state, now);
      due.forEach(function (g) { kind[g] = '到期复习'; });
      var fresh = pool.filter(function (c) { return !state[c.gid]; });
      if (settings.order === 'random') fresh = RC.shuffle(fresh, today() + '|' + settings.dir.join(',') + settings.co.join(','));
      fresh = fresh.slice(0, opts.extraNew != null ? opts.extraNew : newLeftToday()).map(function (c) { return c.gid; });
      fresh.forEach(function (g) { kind[g] = '新卡'; });
      queue = interleave(due, fresh);
    }
    session = { queue: queue, kind: kind, total: queue.length, done: 0 };
    setupEl.hidden = true; doneEl.hidden = true;
    if (!queue.length) { finish(); return; }
    studyEl.hidden = false;
    next();
    studyEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function next() {
    if (!session.queue.length) { finish(); return; }
    cur = byId[session.queue[0]];
    phase = 'ask'; graded = null; before = state[cur.gid] || null;
    var c = cur.raw, s = state[cur.gid];
    $('[data-rv-bar]').style.width = (100 * session.done / Math.max(1, session.total)).toFixed(1) + '%';
    var kind = session.kind[cur.gid] || '新卡';
    var meta = [
      '<span class="rv-badge rv-badge--' + esc(kind) + '">' + esc(kind) + '</span>',
      esc(dirTitle[cur.dir]) + ' · ' + esc(cur.topicTitle),
      '<span class="rv-lv rv-lv--' + esc(c.level) + '">' + esc(c.level) + '</span>',
      cur.cos.length ? '<span class="rv-co">' + cur.cos.map(esc).join(' / ') + '</span>' : '',
      '<span class="rv-left">本轮还剩 ' + session.queue.length + ' 张' + (s ? ' · 已复习 ' + s.n + ' 次' : '') + '</span>',
      '<button type="button" class="rv-link" data-rv-quit>结束本轮</button>'
    ];
    $('[data-rv-meta]').innerHTML = meta.join(' ');
    $('[data-rv-q]').innerHTML = fmt(c.q);
    var orig = $('[data-rv-orig]');
    orig.hidden = !c.orig; orig.innerHTML = c.orig ? '原题 / 备注：' + fmt(c.orig) : '';
    var hint = $('[data-rv-hint]'); hint.hidden = true; hint.innerHTML = c.hint ? '提示：' + fmt(c.hint) : '';
    $('[data-rv-hintbtn]').hidden = !c.hint;
    $('[data-rv-show]').hidden = false;
    $('[data-rv-skip]').hidden = session.queue.length < 2;
    $('[data-rv-next]').hidden = true;
    $('[data-rv-review]').hidden = true;
    $('[data-rv-tip]').textContent = '先在心里回答（最好说出来），再按把握选一个；选完会显示参考答案。';
    labelGrades();
  }

  // Button labels: when the card would come back for each grade.
  function labelGrades() {
    var now = Date.now();
    $$('[data-rv-grade]').forEach(function (b) {
      var g = +b.getAttribute('data-rv-grade');
      b.classList.toggle('is-picked', graded === g);
      var lbl = b.querySelector('[data-rv-ivl]');
      if (lbl) lbl.textContent = RC.fmtDays(RC.schedule(before, g, now, cur.gid).ivl) + '后复习';
    });
  }

  function reveal() {
    if (!cur || phase === 'review') return;
    var c = cur.raw;
    phase = 'review';
    var tpl = document.getElementById('rv-a-' + cur.dir + '--' + c.id);
    $('[data-rv-ref]').innerHTML = tpl ? tpl.innerHTML : fmt(c.a);
    $('[data-rv-keys]').innerHTML = (c.keys || []).map(function (k) { return '<li>' + fmt(k) + '</li>'; }).join('');
    $('[data-rv-show]').hidden = true;
    $('[data-rv-review]').hidden = false;
    if (graded === null) $('[data-rv-tip]').textContent = '对照答案，按实际掌握程度选一个：';
    renderLearn();
    renderSource();
    renderCurve();
  }

  function grade(g) {
    if (!cur) return;
    var now = Date.now(), first = graded === null;
    if (first) {
      var day = logDay(RC.dayKey(now)); day.r++; if (!before) day.n++;
      session.done++;
    }
    graded = g;
    var next_ = RC.schedule(before, g, now, cur.gid);
    state[cur.gid] = next_;
    store(K_STATE, state); store(K_LOG, log);
    reveal();
    renderCurve();
    var when = new Date(next_.due);
    $('[data-rv-tip]').innerHTML = '已记为<b class="rv-tip--' + g + '">“' + RC.GRADES[g] + '”</b>，' + RC.fmtDays(next_.ivl) +
      '后（' + (when.getMonth() + 1) + ' 月 ' + when.getDate() + ' 日）再复习。选错了可以直接点其他按钮改。';
    $('[data-rv-learn]').classList.toggle('is-weak', g === 0);
    $('[data-rv-skip]').hidden = true;
    $('[data-rv-next]').hidden = false;
    labelGrades();
    refreshStats(); renderDash();
  }

  function advance() {
    if (!cur || graded === null) return;
    session.queue.shift();
    next();
    studyEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function renderLearn() {
    var c = cur.raw, links = [];
    cur.learn.forEach(function (t) { links.push('<a href="' + esc(t.url) + '" target="_blank" rel="noopener">📖 教程：' + esc(t.title) + '</a>'); });
    links.push('<a href="' + esc(DATA.handbook) + '#' + esc(cur.dir + '-' + c.topic) + '" target="_blank" rel="noopener">📚 手册：' + esc(cur.topicTitle) + '</a>');
    if (c.oj) links.push('<a href="' + esc(DATA.oj) + '#' + esc(c.oj) + '" target="_blank" rel="noopener">⌨️ 去 OJ 手撕这道</a>');
    $('[data-rv-learn]').innerHTML = '<h3><span class="rv-learn__weak">这块还没掌握，先去学：</span><span class="rv-learn__ok">相关内容：</span></h3><p>' + links.join('') + '</p>';
  }
  function srcLink(label, ref) {
    var s = ref && DATA.sources[ref];
    return esc(label) + (s ? ' — <a href="' + esc(s.url) + '" target="_blank" rel="noopener">' + esc(s.title) + '</a>' : '');
  }
  function renderSource() {
    var c = cur.raw;
    var parts = ['<b>出处</b> ' + srcLink(c.from, c.ref)];
    (c.also || []).forEach(function (a) { parts.push('<b>同类</b> ' + srcLink(a[0], a[1])); });
    if (c.tags && c.tags.length) parts.push('<b>标签</b> ' + c.tags.map(esc).join(' · '));
    $('[data-rv-source]').innerHTML = parts.join('<br>');
  }

  // Forgetting curve of the current card: R(t) = 0.9^(t / I) since the last review.
  function renderCurve() {
    var fig = $('[data-rv-curve]'), s = state[cur.gid];
    if (!s || !s.ivl) {
      fig.innerHTML = '<figcaption>新卡：选完之后按遗忘曲线安排第一次复习（不会 1 天、模糊 2 天、已掌握 4 天）。</figcaption>';
      return;
    }
    var W = 520, H = 150, P = 30, span = Math.max(s.ivl * 2, 2), now = Date.now();
    var x = function (d) { return P + (W - 2 * P) * d / span; };
    var y = function (r) { return (H - P) - (H - 2 * P) * (Math.max(r, 0.4) - 0.4) / 0.6; };
    var pts = [];
    for (var i = 0; i <= 60; i++) { var d = span * i / 60; pts.push(x(d).toFixed(1) + ',' + y(Math.pow(RC.TARGET, d / s.ivl)).toFixed(1)); }
    var elapsed = (now - s.last) / RC.DAY, rNow = Math.pow(RC.TARGET, elapsed / s.ivl);
    var svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="遗忘曲线">' +
      '<line x1="' + P + '" y1="' + (H - P) + '" x2="' + (W - P) + '" y2="' + (H - P) + '" class="ax"/>' +
      '<line x1="' + P + '" y1="' + P + '" x2="' + P + '" y2="' + (H - P) + '" class="ax"/>' +
      '<line x1="' + P + '" y1="' + y(0.9) + '" x2="' + (W - P) + '" y2="' + y(0.9) + '" class="tg"/>' +
      '<text x="' + (W - P) + '" y="' + (y(0.9) - 4) + '" class="lb" text-anchor="end">90%：到期</text>' +
      '<polyline points="' + pts.join(' ') + '" class="cv"/>' +
      '<line x1="' + x(s.ivl) + '" y1="' + P + '" x2="' + x(s.ivl) + '" y2="' + (H - P) + '" class="due"/>' +
      '<circle cx="' + x(Math.min(elapsed, span)) + '" cy="' + y(rNow) + '" r="5" class="now"/>' +
      '<text x="' + P + '" y="' + (H - 8) + '" class="lb">上次复习</text>' +
      '<text x="' + x(s.ivl) + '" y="' + (H - 8) + '" class="lb" text-anchor="middle">第 ' + s.ivl + ' 天</text>' +
      '<text x="' + (P - 4) + '" y="' + (P + 4) + '" class="lb" text-anchor="end">100%</text>' +
      '<text x="' + (P - 4) + '" y="' + (H - P) + '" class="lb" text-anchor="end">40%</text>' +
      '</svg>';
    fig.innerHTML = svg + '<figcaption>这张卡的遗忘曲线：上次复习后过了 ' + elapsed.toFixed(1) + ' 天，预测保持率约 ' + Math.round(rNow * 100) + '%（红点），第 ' + s.ivl + ' 天降到 90% 时再复习。易度 ' + s.ef + '，已复习 ' + s.n + ' 次，遗忘 ' + (s.lapses || 0) + ' 次。</figcaption>';
  }

  function finish() {
    studyEl.hidden = true; doneEl.hidden = false; setupEl.hidden = true;
    var now = Date.now(), pool = scope(), soon = 0, nextDue = Infinity;
    pool.forEach(function (c) { var s = state[c.gid]; if (s && s.due > now) { nextDue = Math.min(nextDue, s.due); if (s.due - now < RC.DAY) soon++; } });
    var done = session ? session.done : 0;
    var msg = done ? '这一轮答了 ' + done + ' 次。' : '这个范围里现在没有到期的卡，今天的新卡额度也用完了。';
    if (nextDue < Infinity) msg += ' 下一张在 ' + RC.fmtIvl(nextDue - now) + '后到期，24 小时内共有 ' + soon + ' 张。';
    $('[data-rv-donetext]').textContent = msg;
    session = null; cur = null;
    refreshStats(); syncChips(); renderDash();
  }

  /* ---------------- Events ---------------- */
  $('[data-rv-start]').addEventListener('click', function () { startSession(); });
  $('[data-rv-show]').addEventListener('click', reveal);
  $('[data-rv-next]').addEventListener('click', advance);
  $('[data-rv-hintbtn]').addEventListener('click', function () { $('[data-rv-hint]').hidden = false; });
  $('[data-rv-skip]').addEventListener('click', function () {
    if (!session || session.queue.length < 2 || graded !== null) return;
    session.queue.push(session.queue.shift()); next();
  });
  studyEl.addEventListener('click', function (e) {
    var b = e.target && e.target.closest && e.target.closest('[data-rv-grade]');
    if (b) grade(+b.getAttribute('data-rv-grade'));
  });
  $('[data-rv-meta]').addEventListener('click', function (e) { if (e.target.closest('[data-rv-quit]')) finish(); });
  $('[data-rv-more]').addEventListener('click', function () { startSession({ extraNew: 10 }); });
  $('[data-rv-ahead]').addEventListener('click', function () { startSession({ ahead: 10 }); });
  $('[data-rv-back]').addEventListener('click', function () { doneEl.hidden = true; setupEl.hidden = false; setupEl.scrollIntoView({ behavior: 'smooth' }); });
  document.addEventListener('keydown', function (e) {
    if (!cur || studyEl.hidden || e.ctrlKey || e.metaKey || e.altKey) return;
    var t = e.target || {};
    if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT') return;
    if (/^[1-3]$/.test(e.key)) { e.preventDefault(); grade(+e.key - 1); return; }
    if (e.key === ' ' || e.key === 'Enter') {
      if (t.tagName === 'BUTTON' || t.tagName === 'A' || t.tagName === 'SUMMARY') return;
      e.preventDefault();
      if (graded !== null) advance(); else reveal();
    }
  });

  /* ---------------- Dashboard ---------------- */
  function renderDash() {
    var now = Date.now(), days = [];
    for (var i = 0; i < 14; i++) days.push(0);
    var base = new Date(RC.dayKey(now) + 'T04:00:00').getTime();
    cards.forEach(function (c) {
      var s = state[c.gid]; if (!s) return;
      var d = Math.floor((s.due - base) / RC.DAY);
      if (d < 0) d = 0;
      if (d < 14) days[d]++;
    });
    var max = Math.max.apply(null, days.concat([1]));
    $('[data-rv-forecast]').innerHTML = days.map(function (n, i) {
      var label = i === 0 ? '今天' : i === 1 ? '明天' : '+' + i;
      return '<div class="rv-fc"><span class="rv-fc__n">' + (n || '') + '</span><i style="height:' + (100 * n / max).toFixed(0) + '%"></i><span class="rv-fc__d">' + label + '</span></div>';
    }).join('');

    var heat = [], start = now - (20 * 7 - 1) * RC.DAY, wd = new Date(start).getDay();
    for (var p = 0; p < wd; p++) heat.push('<i class="h-pad"></i>');
    for (var t = start; t <= now + 1000; t += RC.DAY) {
      var k = RC.dayKey(t), n = (log[k] || {}).r || 0;
      var lv = n === 0 ? 0 : n < 10 ? 1 : n < 25 ? 2 : n < 50 ? 3 : 4;
      heat.push('<i class="h' + lv + '" title="' + k + '：' + n + ' 次"></i>');
    }
    $('[data-rv-heat]').innerHTML = heat.join('');

    var rows = DATA.dirs.map(function (d) {
      var cnt = { new: 0, learn: 0, young: 0, mature: 0 }, tot = 0;
      cards.forEach(function (c) { if (c.dir === d.id) { cnt[RC.status(state[c.gid])]++; tot++; } });
      var bar = ['new', 'learn', 'young', 'mature'].map(function (k) {
        return cnt[k] ? '<i class="s-' + k + '" style="width:' + (100 * cnt[k] / tot).toFixed(1) + '%" title="' + cnt[k] + '"></i>' : '';
      }).join('');
      return '<tr><th scope="row">' + esc(d.title) + '</th><td><div class="rv-bar2">' + bar + '</div></td><td>' + (tot - cnt.new) + ' / ' + tot + '</td></tr>';
    });
    $('[data-rv-dirs]').innerHTML = rows.join('');
  }

  /* ---------------- Card bank ---------------- */
  var listEl = $('[data-rv-list]');
  function renderList(q) {
    q = (q || '').trim().toLowerCase();
    var now = Date.now();
    listEl.innerHTML = cards.filter(function (c) { return !q || c.text.indexOf(q) >= 0; }).map(function (c) {
      var s = state[c.gid], st = RC.status(s);
      var stTxt = { new: '没学过', learn: '学习中', young: '复习中', mature: '已牢固' }[st];
      var due = s ? (s.due <= now ? '已到期' : RC.fmtIvl(s.due - now) + '后到期') : '';
      return '<li class="rv-item st-' + st + '"><div class="rv-item__main">' +
        '<span class="rv-item__q">' + fmt(c.raw.q) + '</span>' +
        '<span class="rv-item__meta"><span class="rv-lv rv-lv--' + esc(c.raw.level) + '">' + esc(c.raw.level) + '</span>' +
        '<span>' + esc(dirTitle[c.dir]) + ' · ' + esc(c.topicTitle) + '</span>' +
        (c.cos.length ? '<span class="rv-item__co">' + c.cos.map(esc).join(' / ') + '</span>' : '') +
        '<span class="rv-item__st">' + stTxt + (due ? ' · ' + due : '') + '</span></span></div>' +
        '<button type="button" class="rv-btn rv-btn--sm" data-rv-one="' + esc(c.gid) + '">练这张</button></li>';
    }).join('');
  }
  var searchTimer = 0;
  $('[data-rv-search]').addEventListener('input', function (e) {
    clearTimeout(searchTimer); searchTimer = setTimeout(function () { renderList(e.target.value); }, 120);
  });
  listEl.addEventListener('click', function (e) {
    var b = e.target.closest('[data-rv-one]'); if (!b) return;
    startSession({ only: [b.getAttribute('data-rv-one')] });
  });

  syncChips(); refreshStats(); renderDash(); renderList('');
}());
