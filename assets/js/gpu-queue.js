/* Queue Runner: keep a two-node GPU cluster busy until the paper deadline.
   The engine is pure (no DOM) so it can be simulated headlessly; the UI below drives it. */
(function (global) {
  'use strict';

  var GPUS_PER_NODE = 8;
  var NODE_COUNT = 2;
  var QUEUE_MAX = 7;

  var NAMES = ['kv-prune', 'opd-sweep', 'loop-ce', 'smoke-test', 'eval-500', 'abl-no-gate', 'lr-sweep', 'vit-probe',
    'long-ctx', 'distill-4b', 'rerun-seed2', 'baseline++', 'grpo-v3', 'mmlu-redo', 'ruler-128k', 'tok-merge'];

  var INCIDENTS = {
    util: { label: 'util 3%', hint: '修 dataloader', fuse: 4.5 },
    oom: { label: 'CUDA OOM', hint: '减 micro-batch', fuse: 3.2 },
    nan: { label: 'loss = NaN', hint: '回滚 checkpoint', fuse: 0 }
  };

  function makeRng(seed) {
    var s = (seed >>> 0) || 1;
    return function () { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) % 1e9) / 1e9; };
  }

  function Engine(opts) {
    opts = opts || {};
    this.rand = makeRng(opts.seed || Date.now());
    this.duration = opts.duration || 150;
    this.t = 0;
    this.score = 0;
    this.hearts = 3;
    this.combo = 0;
    this.over = false;
    this.reason = '';
    this.nextId = 1;
    this.queue = [];
    this.jobs = {};
    this.events = [];
    this.stats = { done: 0, gpuSeconds: 0, busySeconds: 0, reaped: 0, crashed: 0, nanShipped: 0, missed: 0, dropped: 0, fixes: 0, nodeDowns: 0, bestCombo: 0, preempted: 0 };
    this.nodes = [];
    for (var n = 0; n < NODE_COUNT; n++) {
      var cells = [];
      for (var g = 0; g < GPUS_PER_NODE; g++) cells.push(0);
      this.nodes.push({ id: n, cells: cells, down: 0 });
    }
    this.spawnIn = 0.4;
    this.nodeDownIn = 50 + this.rand() * 25;
    for (var i = 0; i < 3; i++) this.spawn(i === 0 ? 'P1' : null);
  }

  Engine.prototype.emit = function (type, text, tone) {
    this.events.push({ t: this.t, type: type, text: text, tone: tone || 'info' });
  };

  Engine.prototype.spawn = function (forcePrio) {
    var r = this.rand;
    var roll = r();
    var gpus = roll < 0.3 ? 1 : roll < 0.55 ? 2 : roll < 0.8 ? 4 : 8;
    var prio = forcePrio || (this.t > 12 && r() < 0.13 ? 'P0' : 'P1');
    var name = NAMES[Math.floor(r() * NAMES.length)];
    var job = {
      id: this.nextId++, name: name, gpus: gpus, prio: prio,
      duration: Math.round((6 + r() * 10) * 10) / 10,
      progress: 0, ckpt: 0, speed: 1, wait: 0, patience: prio === 'P0' ? 9 : Infinity,
      node: -1, slot: -1, incident: null, fuse: 0, age: 0
    };
    this.jobs[job.id] = job;
    if (prio === 'P0') this.queue.unshift(job.id); else this.queue.push(job.id);
    if (prio === 'P0') this.emit('p0', 'P0 作业 ' + name + ' 到了，' + job.patience + ' 秒内必须上卡', 'warn');
    while (this.queue.length > QUEUE_MAX) this.dropOne();
  };

  Engine.prototype.dropOne = function () {
    var dropIdx = -1;
    for (var q = this.queue.length - 1; q >= 0; q--) if (this.jobs[this.queue[q]].prio !== 'P0') { dropIdx = q; break; }
    if (dropIdx < 0) dropIdx = this.queue.length - 1;
    var dropped = this.jobs[this.queue[dropIdx]];
    this.queue.splice(dropIdx, 1);
    delete this.jobs[dropped.id];
    this.score = Math.max(0, this.score - 20);
    this.stats.dropped++;
    this.emit('drop', '队列满了，' + dropped.name + ' 没赶上 DDL（−20）', 'bad');
  };

  Engine.prototype.freeBlock = function (node, size) {
    if (node.down > 0) return -1;
    for (var s = 0; s + size <= GPUS_PER_NODE; s += 1) {
      var ok = true;
      for (var g = s; g < s + size; g++) if (node.cells[g]) { ok = false; break; }
      if (ok) return s;
    }
    return -1;
  };

  Engine.prototype.place = function (jobId, nodeIdx) {
    if (this.over) return { ok: false, reason: 'over' };
    var qi = this.queue.indexOf(jobId);
    if (qi < 0) return { ok: false, reason: 'notQueued' };
    var job = this.jobs[jobId];
    var node = this.nodes[nodeIdx];
    if (!node) return { ok: false, reason: 'noNode' };
    if (node.down > 0) return { ok: false, reason: 'down' };
    var slot = this.freeBlock(node, job.gpus);
    var preempted = 0;
    if (slot < 0 && job.prio === 'P0') {
      slot = this.preemptFor(node, job.gpus);
      if (slot >= 0) preempted = 1;
    }
    if (slot < 0) return { ok: false, reason: job.prio === 'P0' ? 'allP0' : 'full' };
    for (var g = slot; g < slot + job.gpus; g++) node.cells[g] = job.id;
    job.node = nodeIdx;
    job.slot = slot;
    job.age = 0;
    this.queue.splice(this.queue.indexOf(jobId), 1);
    return { ok: true, preempted: preempted };
  };

  // P0 jobs may evict P1 jobs: pick the window that throws away the least unsaved work.
  Engine.prototype.preemptFor = function (node, size) {
    var self = this, bestSlot = -1, bestCost = Infinity;
    for (var s = 0; s + size <= GPUS_PER_NODE; s++) {
      var ids = {}, cost = 0, blocked = false;
      for (var g = s; g < s + size; g++) {
        var id = node.cells[g];
        if (!id || ids[id]) continue;
        var j = this.jobs[id];
        if (j.prio === 'P0') { blocked = true; break; }
        ids[id] = 1;
        cost += j.gpus * (j.progress - j.ckpt) * j.duration + 1;
      }
      if (!blocked && cost < bestCost) { bestCost = cost; bestSlot = s; }
    }
    if (bestSlot < 0) return -1;
    var evicted = {};
    for (var c = bestSlot; c < bestSlot + size; c++) if (node.cells[c]) evicted[node.cells[c]] = 1;
    Object.keys(evicted).forEach(function (id) {
      var j = self.jobs[id];
      self.requeue(j, true);
      self.stats.preempted++;
      self.emit('preempt', j.name + ' 被 P0 抢占，回到队列（保留 checkpoint）', 'warn');
    });
    while (this.queue.length > QUEUE_MAX) this.dropOne();
    return this.freeBlock(node, size);
  };

  Engine.prototype.release = function (job) {
    var node = this.nodes[job.node];
    if (node) for (var g = 0; g < GPUS_PER_NODE; g++) if (node.cells[g] === job.id) node.cells[g] = 0;
    job.node = -1;
    job.slot = -1;
  };

  Engine.prototype.requeue = function (job, front) {
    this.release(job);
    job.progress = job.ckpt;
    job.incident = null;
    job.wait = 0;
    if (job.prio === 'P0') job.patience = job.wait + 9;
    if (front) this.queue.unshift(job.id); else this.queue.push(job.id);
  };

  Engine.prototype.fix = function (jobId) {
    var job = this.jobs[jobId];
    if (!job || !job.incident || this.over) return false;
    var kind = job.incident;
    if (kind === 'oom') job.speed = Math.max(0.6, job.speed * 0.85);
    if (kind === 'nan') job.progress = job.ckpt;
    job.incident = null;
    job.fuse = 0;
    this.score += 5;
    this.stats.fixes++;
    this.emit('fix', job.name + '：' + INCIDENTS[kind].hint + ' ✓', 'good');
    return true;
  };

  Engine.prototype.running = function () {
    var out = [];
    for (var id in this.jobs) if (this.jobs[id].node >= 0) out.push(this.jobs[id]);
    return out;
  };

  Engine.prototype.utilization = function () {
    var busy = 0, total = 0;
    this.nodes.forEach(function (n) { n.cells.forEach(function (c) { total++; if (c) busy++; }); });
    return busy / total;
  };

  Engine.prototype.loseHeart = function (why) {
    this.hearts--;
    this.combo = 0;
    if (this.hearts <= 0) { this.over = true; this.reason = why; }
  };

  Engine.prototype.step = function (dt) {
    if (this.over) return;
    var self = this;
    this.t += dt;
    var phase = Math.min(1, this.t / this.duration);

    // Arrivals speed up as the deadline approaches.
    this.spawnIn -= dt;
    if (this.spawnIn <= 0) {
      this.spawn();
      this.spawnIn = (2.9 - 1.1 * phase) * (0.7 + this.rand() * 0.6);
    }

    // Waiting jobs.
    for (var i = this.queue.length - 1; i >= 0; i--) {
      var w = this.jobs[this.queue[i]];
      w.wait += dt;
      if (w.prio === 'P0' && w.wait > w.patience) {
        this.queue.splice(i, 1);
        delete this.jobs[w.id];
        this.score = Math.max(0, this.score - 50);
        this.stats.missed++;
        this.emit('miss', 'P0 作业 ' + w.name + ' 等太久被老板撤了（−50，−♥）', 'bad');
        this.loseHeart('P0 作业没排上');
      }
    }

    // Node failures.
    this.nodes.forEach(function (n) { if (n.down > 0) { n.down = Math.max(0, n.down - dt); if (!n.down) self.emit('up', 'node-' + (n.id + 1) + ' 重启完成', 'info'); } });
    this.nodeDownIn -= dt;
    if (this.nodeDownIn <= 0) {
      this.nodeDownIn = 38 + this.rand() * 30;
      var target = this.nodes[this.rand() < 0.5 ? 0 : 1];
      if (target.down <= 0) {
        target.down = 7;
        this.stats.nodeDowns++;
        var victims = this.running().filter(function (j) { return j.node === target.id; });
        victims.forEach(function (j) { self.requeue(j, true); });
        this.emit('down', 'node-' + (target.id + 1) + ' 掉线！' + victims.length + ' 个作业回到队列，从 checkpoint 续跑', 'bad');
      }
    }

    // Running jobs.
    var busy = 0;
    this.running().forEach(function (job) {
      busy += job.gpus;
      job.age += dt;
      if (job.incident && job.incident !== 'nan') {
        job.fuse -= dt;
        if (job.fuse <= 0) {
          if (job.incident === 'util') {
            self.release(job);
            delete self.jobs[job.id];
            self.score = Math.max(0, self.score - 30);
            self.stats.reaped++;
            self.emit('reap', job.name + ' 利用率太低被回收（−30，−♥）', 'bad');
            self.loseHeart('作业被低利用率回收');
          } else {
            self.stats.crashed++;
            self.combo = 0;
            self.requeue(job, false);
            self.emit('crash', job.name + ' OOM 崩了，回到队尾', 'bad');
          }
          return;
        }
        if (job.incident === 'util') return; // stalled jobs make no progress
      }
      var before = job.progress;
      job.progress = Math.min(1, job.progress + dt * job.speed / job.duration);
      if (before < 0.5 && job.progress >= 0.5 && !job.incident) job.ckpt = 0.5;
      if (job.progress >= 1) { self.complete(job); return; }
      // Incidents: none in a job's first second; rate rises a little with time.
      if (!job.incident && job.age > 1) {
        var rate = (0.028 + 0.02 * phase) * Math.sqrt(job.gpus / 2);
        if (self.rand() < rate * dt) {
          var roll = self.rand();
          job.incident = roll < 0.42 ? 'util' : (roll < 0.75 || job.progress > 0.85) ? 'oom' : 'nan';
          job.fuse = INCIDENTS[job.incident].fuse;
        }
      }
    });
    this.stats.busySeconds += busy * dt;
    if (busy >= 14) this.score += 4 * dt;

    if (!this.over && this.t >= this.duration) { this.over = true; this.reason = 'deadline'; this.t = this.duration; }
  };

  Engine.prototype.complete = function (job) {
    this.release(job);
    delete this.jobs[job.id];
    if (job.incident === 'nan') {
      this.stats.nanShipped++;
      this.emit('nan', job.name + ' 跑完了，但结果全是 NaN（−♥）', 'bad');
      this.loseHeart('把 NaN 写进了论文');
      return;
    }
    var mult = 1 + Math.min(this.combo, 10) * 0.1;
    var pts = Math.round(job.gpus * job.duration * (job.prio === 'P0' ? 2 : 1) * mult);
    this.score += pts;
    this.combo++;
    this.stats.done++;
    this.stats.gpuSeconds += job.gpus * job.duration;
    this.stats.bestCombo = Math.max(this.stats.bestCombo, this.combo);
    this.emit('done', job.name + ' 完成 +' + pts + (this.combo > 1 ? '（连击 ×' + mult.toFixed(1) + '）' : ''), 'good');
  };

  Engine.VERDICTS = [
    { min: 0, title: 'Reject', note: '“The experiments are insufficient to support the claims.”' },
    { min: 1200, title: 'Weak Reject', note: '“Promising, but the authors should add more baselines.”' },
    { min: 2200, title: 'Borderline Accept', note: '“My concerns were addressed in the rebuttal. Score raised to 6.”' },
    { min: 3000, title: 'Accept (Poster)', note: '“Thorough experiments across many settings.”' },
    { min: 3700, title: 'Accept (Oral)', note: '“How did they run all of this before the deadline?”' }
  ];

  Engine.verdict = function (score, hearts) {
    var v = Engine.VERDICTS[0];
    Engine.VERDICTS.forEach(function (x) { if (score >= x.min) v = x; });
    if (hearts <= 0) v = { title: 'Desk Reject', note: '“The submission was withdrawn before the deadline.”' };
    return v;
  };

  Engine.INCIDENTS = INCIDENTS;
  Engine.GPUS_PER_NODE = GPUS_PER_NODE;
  Engine.QUEUE_MAX = QUEUE_MAX;

  if (typeof module !== 'undefined' && module.exports) module.exports = Engine;
  global.QueueEngine = Engine;

  /* ==================================================================== */
  /* UI                                                                   */
  /* ==================================================================== */

  if (typeof document === 'undefined') return;
  var root = document.querySelector('[data-queue-game]');
  if (!root) return;

  var BEST_KEY = 'yx-queue-best';
  var $ = function (sel) { return root.querySelector(sel); };
  var els = {
    time: $('[data-hud="time"]'), score: $('[data-hud="score"]'), combo: $('[data-hud="combo"]'), hearts: $('[data-hud="hearts"]'),
    util: $('[data-hud="util"]'), utilBar: $('[data-hud="utilbar"]'), queue: $('[data-queue]'), cluster: $('[data-cluster]'),
    feed: $('[data-feed]'), start: $('[data-screen="start"]'), end: $('[data-screen="end"]'), best: root.querySelectorAll('[data-best]'),
    pause: $('[data-pause]')
  };

  var game = null, selected = 0, raf = 0, last = 0, paused = false, seenEvents = 0;

  function best(v) {
    try {
      if (v === undefined) return +(localStorage.getItem(BEST_KEY) || 0);
      localStorage.setItem(BEST_KEY, String(v));
    } catch (e) { /* ignore */ }
    return v || 0;
  }
  function showBest() { var b = best(); els.best.forEach(function (n) { n.textContent = b ? String(b) : '—'; }); }

  function start() {
    game = new Engine({ seed: (Math.random() * 1e9) | 0 });
    selected = game.queue[0] || 0;
    seenEvents = 0;
    paused = false;
    els.feed.innerHTML = '';
    els.start.hidden = true;
    els.end.hidden = true;
    els.pause.textContent = '暂停';
    root.classList.add('is-playing');
    last = performance.now();
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(loop);
    render();
  }

  function loop(now) {
    var dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (!paused) {
      game.step(dt);
      if (selected && game.queue.indexOf(selected) < 0) selected = game.queue[0] || 0;
      render();
    }
    if (game.over) { finish(); return; }
    raf = requestAnimationFrame(loop);
  }

  function finish() {
    render();
    root.classList.remove('is-playing');
    var score = Math.round(game.score);
    var prev = best();
    if (score > prev) best(score);
    showBest();
    var v = Engine.verdict(score, game.hearts);
    var s = game.stats;
    $('[data-end="verdict"]').textContent = v.title;
    $('[data-end="note"]').textContent = v.note;
    $('[data-end="score"]').textContent = score + (score > prev && prev ? '（新纪录！）' : '');
    $('[data-end="why"]').textContent = game.reason === 'deadline' ? 'DDL 到了。' : '三颗心用完：' + game.reason + '。';
    $('[data-end="stats"]').innerHTML = [
      ['完成作业', s.done], ['GPU·h（游戏时间）', Math.round(s.gpuSeconds)], ['平均利用率', Math.round(100 * s.busySeconds / (16 * Math.max(1, game.t))) + '%'],
      ['最高连击', s.bestCombo], ['救回事故', s.fixes], ['被回收 / 崩溃 / NaN', s.reaped + ' / ' + s.crashed + ' / ' + s.nanShipped], ['节点掉线', s.nodeDowns]
    ].map(function (r) { return '<div><dt>' + r[0] + '</dt><dd>' + r[1] + '</dd></div>'; }).join('');
    els.end.hidden = false;
    var again = $('[data-action="again"]');
    if (again) again.focus();
  }

  function fmtTime(sec) {
    var s = Math.max(0, Math.ceil(sec));
    return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2);
  }

  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  function render() {
    if (!game) return;
    var remain = game.duration - game.t;
    els.time.textContent = fmtTime(remain);
    els.time.parentNode.classList.toggle('is-urgent', remain < 20);
    els.score.textContent = Math.round(game.score);
    els.combo.textContent = '×' + (1 + Math.min(game.combo, 10) * 0.1).toFixed(1);
    els.hearts.textContent = '♥♥♥'.slice(0, Math.max(0, game.hearts)) + '♡♡♡'.slice(0, 3 - Math.max(0, game.hearts));
    var u = game.utilization();
    els.util.textContent = Math.round(u * 100) + '%';
    els.utilBar.style.width = (u * 100) + '%';
    els.utilBar.classList.toggle('is-full', u >= 0.875);

    // Queue
    var qhtml = game.queue.map(function (id, i) {
      var j = game.jobs[id];
      var urgent = j.prio === 'P0';
      var pct = urgent ? Math.max(0, 1 - j.wait / j.patience) : 0;
      return '<button type="button" class="qr-job' + (id === selected ? ' is-selected' : '') + (urgent ? ' is-p0' : '') + '" data-pick="' + id + '" aria-pressed="' + (id === selected) + '">' +
        '<span class="qr-job__key">' + (i + 1) + '</span>' +
        '<span class="qr-job__name">' + esc(j.name) + (j.ckpt ? ' <em>续</em>' : '') + '</span>' +
        '<span class="qr-job__meta"><b class="qr-prio">' + j.prio + '</b> ' + j.gpus + ' 卡 · ' + Math.round(j.duration) + 's</span>' +
        '<span class="qr-job__gpus">' + new Array(j.gpus + 1).join('<i></i>') + '</span>' +
        (urgent ? '<span class="qr-job__fuse" style="width:' + (pct * 100).toFixed(1) + '%"></span>' : '') +
        '</button>';
    }).join('');
    for (var k = game.queue.length; k < Engine.QUEUE_MAX; k++) qhtml += '<div class="qr-job qr-job--empty" aria-hidden="true"></div>';
    els.queue.innerHTML = qhtml;

    // Cluster
    var sel = game.jobs[selected];
    els.cluster.innerHTML = game.nodes.map(function (n) {
      var fits = sel && game.freeBlock(n, sel.gpus) >= 0;
      var cells = n.cells.map(function (c) { return '<i class="qr-cell' + (c ? ' is-busy' : '') + '"></i>'; }).join('');
      var jobs = game.running().filter(function (j) { return j.node === n.id; }).map(function (j) {
        var inc = j.incident ? Engine.INCIDENTS[j.incident] : null;
        return '<button type="button" class="qr-run' + (j.prio === 'P0' ? ' is-p0' : '') + (inc ? ' has-incident is-' + j.incident : '') + '" data-fix="' + j.id + '" ' +
          'style="left:' + (j.slot / Engine.GPUS_PER_NODE * 100) + '%;width:' + (j.gpus / Engine.GPUS_PER_NODE * 100) + '%"' +
          (inc ? ' aria-label="' + esc(j.name + ' ' + inc.label + '，点击' + inc.hint) + '"' : ' tabindex="-1"') + '>' +
          '<span class="qr-run__fill" style="width:' + (j.progress * 100).toFixed(1) + '%"></span>' +
          (j.ckpt ? '<span class="qr-run__ckpt" title="checkpoint"></span>' : '') +
          '<span class="qr-run__name">' + esc(j.name) + '</span>' +
          (inc ? '<span class="qr-run__alert">' + inc.label + (inc.fuse ? ' · ' + Math.max(0, j.fuse).toFixed(1) + 's' : '') + '<small>' + inc.hint + '</small></span>' : '') +
          '</button>';
      }).join('');
      return '<div class="qr-node' + (n.down ? ' is-down' : '') + (sel && !n.down ? (fits ? ' can-fit' : ' no-fit') : '') + '" data-node="' + n.id + '" role="button" tabindex="0" aria-label="node-' + (n.id + 1) + '">' +
        '<div class="qr-node__head"><span>node-' + (n.id + 1) + '</span><kbd>' + (n.id === 0 ? 'Q' : 'W') + '</kbd></div>' +
        '<div class="qr-node__lane">' + cells + jobs + '</div>' +
        (n.down ? '<div class="qr-node__down">NODE DOWN · 重启中 ' + n.down.toFixed(1) + 's</div>' : '') +
        '</div>';
    }).join('');

    // Feed
    while (seenEvents < game.events.length) {
      var e = game.events[seenEvents++];
      var li = document.createElement('li');
      li.className = 'qr-feed__item is-' + e.tone;
      li.textContent = fmtTime(game.duration - e.t) + '  ' + e.text;
      els.feed.insertBefore(li, els.feed.firstChild);
      while (els.feed.children.length > 6) els.feed.removeChild(els.feed.lastChild);
    }
    if (game.events.length > 30) { game.events.splice(0, game.events.length - 30); seenEvents = game.events.length; }
  }

  function tryPlace(nodeIdx) {
    if (!game || game.over || paused) return;
    if (!selected) { flash('先选一个排队的作业'); return; }
    var r = game.place(selected, nodeIdx);
    if (r.ok) { if (r.preempted) flash('P0 抢占了 P1 作业，它们会从 checkpoint 续跑'); selected = game.queue[0] || 0; render(); return; }
    var nodeEl = els.cluster.querySelector('[data-node="' + nodeIdx + '"]');
    if (nodeEl) { nodeEl.classList.remove('is-shake'); void nodeEl.offsetWidth; nodeEl.classList.add('is-shake'); }
    flash(r.reason === 'down' ? '这台机器正在重启' : r.reason === 'allP0' ? '这台全是 P0，抢占不了' : '这台没有 ' + game.jobs[selected].gpus + ' 张连续的空卡');
  }

  function fixMostUrgent() {
    var list = game.running().filter(function (j) { return j.incident; });
    list.sort(function (a, b) { return (a.incident === 'nan' ? 99 : a.fuse) - (b.incident === 'nan' ? 99 : b.fuse); });
    if (list[0]) { game.fix(list[0].id); render(); }
  }

  var flashTimer = 0;
  function flash(text) {
    var f = $('[data-flash]');
    f.textContent = text;
    f.hidden = false;
    clearTimeout(flashTimer);
    flashTimer = setTimeout(function () { f.hidden = true; }, 1400);
  }

  root.addEventListener('pointerdown', function (e) {
    if (!game || game.over) return;
    var pick = e.target.closest('[data-pick]');
    if (pick) { e.preventDefault(); selected = +pick.getAttribute('data-pick'); render(); return; }
    var fix = e.target.closest('[data-fix]');
    if (fix && game.jobs[+fix.getAttribute('data-fix')] && game.jobs[+fix.getAttribute('data-fix')].incident) { e.preventDefault(); game.fix(+fix.getAttribute('data-fix')); render(); return; }
    var node = e.target.closest('[data-node]');
    if (node) { e.preventDefault(); tryPlace(+node.getAttribute('data-node')); }
  });

  root.addEventListener('click', function (e) {
    var act = e.target.closest('[data-action]');
    if (!act) return;
    var a = act.getAttribute('data-action');
    if (a === 'start' || a === 'again') start();
    if (a === 'pause' && game && !game.over) { paused = !paused; els.pause.textContent = paused ? '继续' : '暂停'; root.classList.toggle('is-paused', paused); last = performance.now(); }
    if (a === 'share' && game) {
      var v = Engine.verdict(Math.round(game.score), game.hearts);
      var text = 'Queue Runner：' + Math.round(game.score) + ' 分，' + v.title + '。' + window.location.href;
      if (navigator.clipboard) navigator.clipboard.writeText(text).then(function () { act.textContent = '已复制'; });
    }
  });

  document.addEventListener('keydown', function (e) {
    if (!game || game.over || e.metaKey || e.ctrlKey || e.altKey) return;
    if (document.querySelector('.yx-term:not([hidden]), .yx-palette:not([hidden])')) return;
    var k = e.key.toLowerCase();
    if (k >= '1' && k <= '7') { var id = game.queue[+k - 1]; if (id) { selected = id; render(); } e.preventDefault(); }
    else if (k === 'q') { tryPlace(0); e.preventDefault(); }
    else if (k === 'w') { tryPlace(1); e.preventDefault(); }
    else if (k === ' ' || k === 'f') { fixMostUrgent(); e.preventDefault(); }
    else if (k === 'p' || k === 'escape') { $('[data-action="pause"]').click(); e.preventDefault(); }
  });

  document.addEventListener('visibilitychange', function () {
    if (document.hidden && game && !game.over && !paused) $('[data-action="pause"]').click();
  });

  showBest();
  global.yxQueueGame = function () { return game; };
})(typeof window !== 'undefined' ? window : globalThis);
