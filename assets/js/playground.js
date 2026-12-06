/* Token Pruning Playground: pixel-feature selectors over a ViT-style patch grid. */
(function () {
  'use strict';

  var SIZE = 336;           // source resolution, like a 336px ViT input
  var root = document.querySelector('[data-playground]');
  if (!root) return;

  var canvas = root.querySelector('[data-canvas]');
  var ctx = canvas.getContext('2d');
  var src = document.createElement('canvas');
  src.width = src.height = SIZE;
  var sctx = src.getContext('2d', { willReadFrequently: true });

  var MODELS = {
    '4b': { layers: 36, kvHeads: 8, dim: 128 },
    '7b': { layers: 28, kvHeads: 4, dim: 128 },
    mha: { layers: 32, kvHeads: 32, dim: 128 }
  };
  var PROMPT_TOKENS = 64;

  var state = {
    scene: 'doc', method: 'saliency', keep: 0.25, grid: 24, frames: 1, model: '7b', view: 'overlay',
    queries: [], patches: null, kept: null, scores: null, hover: -1, playing: 0
  };

  /* ---------------- Scenes ---------------- */

  function rng(seed) {
    var s = seed >>> 0;
    return function () { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  }

  var SCENES = {
    doc: function (c) {
      c.fillStyle = '#d9d4c9'; c.fillRect(0, 0, SIZE, SIZE);
      c.save(); c.translate(168, 168); c.rotate(-0.025); c.translate(-168, -168);
      c.fillStyle = '#fffdf8'; c.fillRect(34, 16, 268, 306);
      c.fillStyle = '#20232b'; c.font = 'bold 17px Georgia, serif'; c.fillText('Quarterly Compute Report', 52, 48);
      c.fillStyle = '#6657c8'; c.fillRect(52, 56, 64, 3);
      c.font = '9.5px Helvetica, Arial, sans-serif'; c.fillStyle = '#41444d';
      var lines = ['GPU hours used this quarter rose by 38 percent,', 'driven mostly by long-context evaluation runs.', 'Token pruning cut visual prefill time by half', 'on the document benchmark with no loss in', 'accuracy at a 25 percent budget.'];
      lines.forEach(function (t, i) { c.fillText(t, 52, 78 + i * 13); });
      var bars = [42, 58, 51, 77, 96];
      c.strokeStyle = '#c9cbd3'; c.beginPath(); c.moveTo(56, 244); c.lineTo(196, 244); c.stroke();
      bars.forEach(function (h, i) {
        c.fillStyle = i === 4 ? '#e84a70' : '#8d84d8';
        c.fillRect(64 + i * 26, 244 - h, 16, h);
        c.fillStyle = '#6e7380'; c.font = '8px Helvetica, Arial'; c.fillText('Q' + (i + 1), 66 + i * 26, 255);
      });
      c.fillStyle = '#20232b'; c.font = 'bold 10px Helvetica, Arial'; c.fillText('Total', 214, 178);
      c.font = 'bold 22px Helvetica, Arial'; c.fillStyle = '#e84a70'; c.fillText('$12,480', 212, 204);
      c.fillStyle = '#9a9fab'; c.font = '8px Helvetica, Arial'; c.fillText('incl. storage', 214, 218);
      c.strokeStyle = '#2f6f5e'; c.lineWidth = 2.2; c.beginPath(); c.arc(258, 280, 22, 0, Math.PI * 2); c.stroke();
      c.fillStyle = '#2f6f5e'; c.font = 'bold 9px Helvetica'; c.fillText('PAID', 247, 284);
      c.restore();
    },
    street: function (c) {
      var g = c.createLinearGradient(0, 0, 0, 200); g.addColorStop(0, '#8fc4ec'); g.addColorStop(1, '#dbeefa');
      c.fillStyle = g; c.fillRect(0, 0, SIZE, 210);
      c.fillStyle = '#fff'; [[60, 40, 22], [86, 36, 16], [250, 54, 18], [272, 50, 13]].forEach(function (p) { c.beginPath(); c.arc(p[0], p[1], p[2], 0, Math.PI * 2); c.fill(); });
      var r = rng(7);
      var x = 0;
      while (x < SIZE) {
        var w = 40 + r() * 36, h = 70 + r() * 90;
        c.fillStyle = ['#b9a99a', '#9fa7b3', '#c9b8a6', '#8f98a3'][Math.floor(r() * 4)];
        c.fillRect(x, 210 - h, w - 3, h);
        c.fillStyle = 'rgba(255,255,255,.55)';
        for (var wy = 210 - h + 10; wy < 200; wy += 16) for (var wx = x + 6; wx < x + w - 12; wx += 12) c.fillRect(wx, wy, 6, 8);
        x += w;
      }
      c.fillStyle = '#5d6168'; c.fillRect(0, 210, SIZE, 126);
      c.fillStyle = '#f2d36b'; for (var d = 0; d < SIZE; d += 44) c.fillRect(d, 268, 26, 5);
      c.fillStyle = '#8a8f96'; c.fillRect(0, 206, SIZE, 6);
      c.fillStyle = '#6b4d32'; c.fillRect(46, 150, 7, 60);
      c.fillStyle = '#4f8a4f'; c.beginPath(); c.arc(50, 140, 26, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#4b4e53'; c.fillRect(258, 104, 5, 108);
      c.fillStyle = '#167a4a'; c.fillRect(214, 66, 96, 50);
      c.strokeStyle = '#fff'; c.lineWidth = 2; c.strokeRect(218, 70, 88, 42);
      c.fillStyle = '#fff'; c.font = 'bold 20px Helvetica, Arial'; c.fillText('EXIT 42', 223, 99);
      c.fillStyle = '#d9413a'; c.beginPath(); c.moveTo(94, 296); c.lineTo(104, 262); c.lineTo(176, 262); c.lineTo(196, 280); c.lineTo(214, 284); c.lineTo(214, 300); c.lineTo(94, 300); c.closePath(); c.fill();
      c.fillStyle = '#bfe1f5'; c.fillRect(112, 268, 28, 14); c.fillRect(146, 268, 26, 14);
      c.fillStyle = '#1e1f22'; [[122, 302], [190, 302]].forEach(function (p) { c.beginPath(); c.arc(p[0], p[1], 11, 0, Math.PI * 2); c.fill(); });
      c.fillStyle = '#fff6b0'; c.fillRect(206, 286, 8, 6);
    },
    shiba: function (c) {
      var g = c.createLinearGradient(0, 0, 0, SIZE); g.addColorStop(0, '#cfe8f7'); g.addColorStop(0.55, '#eaf5fb'); g.addColorStop(0.56, '#9ccc7a'); g.addColorStop(1, '#79b35d');
      c.fillStyle = g; c.fillRect(0, 0, SIZE, SIZE);
      var r = rng(3);
      c.strokeStyle = 'rgba(60,110,50,.5)'; c.lineWidth = 1;
      for (var i = 0; i < 160; i++) { var gx = r() * SIZE, gy = 200 + r() * 136; c.beginPath(); c.moveTo(gx, gy); c.lineTo(gx + 2, gy - 6); c.stroke(); }
      c.save(); c.translate(70, 120); c.scale(2.6, 2.6);
      c.fillStyle = '#e0913f'; c.beginPath(); c.ellipse(48, 44, 25, 15, 0, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#fbe9d0'; c.beginPath(); c.ellipse(42, 50, 15, 8, 0, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#e0913f'; [[30, 52], [40, 53], [56, 52], [64, 52]].forEach(function (p) { c.fillRect(p[0], p[1], 7, 14); });
      c.strokeStyle = '#d9873a'; c.lineWidth = 7; c.lineCap = 'round'; c.beginPath(); c.moveTo(70, 38); c.bezierCurveTo(80, 34, 84, 24, 79, 18); c.stroke();
      c.fillStyle = '#d9873a'; c.beginPath(); c.moveTo(10, 16); c.lineTo(16, 2); c.lineTo(25, 13); c.fill(); c.beginPath(); c.moveTo(34, 13); c.lineTo(42, 2); c.lineTo(45, 17); c.fill();
      c.fillStyle = '#e0913f'; c.beginPath(); c.ellipse(27, 27, 19, 16, 0, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#fbe9d0'; c.beginPath(); c.ellipse(27, 36, 14, 8, 0, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#2b2118'; [[19, 26], [35, 26]].forEach(function (p) { c.beginPath(); c.arc(p[0], p[1], 2.4, 0, Math.PI * 2); c.fill(); });
      c.beginPath(); c.ellipse(27, 32, 3.2, 2.3, 0, 0, Math.PI * 2); c.fill();
      c.restore();
      c.fillStyle = '#f4d03f'; c.beginPath(); c.arc(270, 290, 15, 0, Math.PI * 2); c.fill();
      c.strokeStyle = '#fff'; c.lineWidth = 2; c.beginPath(); c.arc(270, 290, 15, -0.6, 0.9); c.stroke();
    }
  };

  function drawScene(name) {
    sctx.clearRect(0, 0, SIZE, SIZE);
    SCENES[name](sctx);
  }

  function drawImage(img) {
    var s = Math.min(img.width, img.height);
    sctx.fillStyle = '#fff';
    sctx.fillRect(0, 0, SIZE, SIZE);
    sctx.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, SIZE, SIZE);
  }

  /* ---------------- Patch features ---------------- */

  function computePatches(grid) {
    var data = sctx.getImageData(0, 0, SIZE, SIZE).data;
    var lum = new Float32Array(SIZE * SIZE);
    for (var i = 0, j = 0; i < lum.length; i++, j += 4) lum[i] = 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2];
    var grad = new Float32Array(SIZE * SIZE);
    for (var y = 1; y < SIZE - 1; y++) {
      for (var x = 1; x < SIZE - 1; x++) {
        var k = y * SIZE + x;
        var gx = lum[k - SIZE + 1] + 2 * lum[k + 1] + lum[k + SIZE + 1] - lum[k - SIZE - 1] - 2 * lum[k - 1] - lum[k + SIZE - 1];
        var gy = lum[k + SIZE - 1] + 2 * lum[k + SIZE] + lum[k + SIZE + 1] - lum[k - SIZE - 1] - 2 * lum[k - SIZE] - lum[k - SIZE + 1];
        grad[k] = Math.sqrt(gx * gx + gy * gy);
      }
    }
    var p = SIZE / grid;
    var patches = [];
    var mean = [0, 0, 0];
    for (var py = 0; py < grid; py++) {
      for (var px = 0; px < grid; px++) {
        var x0 = Math.round(px * p), x1 = Math.round((px + 1) * p), y0 = Math.round(py * p), y1 = Math.round((py + 1) * p);
        var hx = (x0 + x1) >> 1, hy = (y0 + y1) >> 1;
        var quad = new Float32Array(12), cnt = [0, 0, 0, 0];
        var e = 0, n = 0;
        for (var yy = y0; yy < y1; yy++) {
          for (var xx = x0; xx < x1; xx++) {
            var idx = yy * SIZE + xx, q = (yy >= hy ? 2 : 0) + (xx >= hx ? 1 : 0), o = idx * 4;
            quad[q * 3] += data[o]; quad[q * 3 + 1] += data[o + 1]; quad[q * 3 + 2] += data[o + 2];
            cnt[q]++;
            e += grad[idx]; n++;
          }
        }
        var rgb = [0, 0, 0];
        for (q = 0; q < 4; q++) for (var ch = 0; ch < 3; ch++) { quad[q * 3 + ch] /= Math.max(1, cnt[q]) * 255; rgb[ch] += quad[q * 3 + ch] / 4; }
        mean[0] += rgb[0]; mean[1] += rgb[1]; mean[2] += rgb[2];
        patches.push({ x: px, y: py, feat: quad, rgb: rgb, energy: e / n });
      }
    }
    var N = patches.length;
    mean = mean.map(function (v) { return v / N; });
    var maxE = 0, maxD = 0;
    patches.forEach(function (pt) {
      pt.distinct = Math.hypot(pt.rgb[0] - mean[0], pt.rgb[1] - mean[1], pt.rgb[2] - mean[2]);
      maxE = Math.max(maxE, pt.energy); maxD = Math.max(maxD, pt.distinct);
    });
    patches.forEach(function (pt) {
      pt.saliency = (maxE ? pt.energy / maxE : 0) + 0.35 * (maxD ? pt.distinct / maxD : 0);
    });
    return patches;
  }

  function dist2(a, b) {
    var s = 0;
    for (var i = 0; i < a.length; i++) { var d = a[i] - b[i]; s += d * d; }
    return s;
  }

  /* ---------------- Selectors ---------------- */

  function topK(scores, k) {
    var idx = scores.map(function (_, i) { return i; });
    idx.sort(function (a, b) { return scores[b] - scores[a] || a - b; });
    return idx.slice(0, k);
  }

  var SELECTORS = {
    saliency: function (P, k) {
      var s = P.map(function (p) { return p.saliency; });
      return { kept: topK(s, k), scores: s };
    },
    diversity: function (P, k) {
      var N = P.length, g = state.grid;
      var minD = new Float64Array(N).fill(Infinity);
      var isChosen = new Uint8Array(N);
      var chosen = [];
      var cur = topK(P.map(function (p) { return p.saliency; }), 1)[0];
      for (var t = 0; t < k && cur >= 0; t++) {
        chosen.push(cur);
        isChosen[cur] = 1;
        var c = P[cur], best = -1, bestD = -1;
        for (var i = 0; i < N; i++) {
          var dx = (P[i].x - c.x) / g, dy = (P[i].y - c.y) / g;
          var d = dist2(P[i].feat, c.feat) + 0.2 * (dx * dx + dy * dy);
          if (d < minD[i]) minD[i] = d;
          if (!isChosen[i]) {
            var tie = minD[i] + 1e-4 * P[i].saliency;
            if (tie > bestD) { bestD = tie; best = i; }
          }
        }
        cur = best;
      }
      // Heatmap: how well each patch is already covered by the kept set.
      var maxM = 0;
      for (var j = 0; j < N; j++) if (!isChosen[j] && isFinite(minD[j])) maxM = Math.max(maxM, minD[j]);
      var scores = [];
      for (j = 0; j < N; j++) scores.push(isChosen[j] ? 1 : 1 - (maxM ? minD[j] / maxM : 0));
      return { kept: chosen, scores: scores };
    },
    query: function (P, k) {
      if (!state.queries.length) return SELECTORS.saliency(P, k);
      var g = state.grid;
      var anchors = state.queries.map(function (q) {
        var px = Math.min(g - 1, Math.floor(q.x * g)), py = Math.min(g - 1, Math.floor(q.y * g));
        return P[py * g + px];
      });
      var s = P.map(function (p) {
        var best = 0;
        anchors.forEach(function (a) {
          var sim = Math.exp(-dist2(p.feat, a.feat) / 0.08);
          var dx = (p.x - a.x) / g, dy = (p.y - a.y) / g;
          var near = Math.exp(-(dx * dx + dy * dy) / 0.012);
          best = Math.max(best, 0.55 * near + 0.3 * sim * near + 0.15 * sim);
        });
        return best + 0.08 * p.saliency;
      });
      return { kept: topK(s, k), scores: s };
    },
    pool: function (P, k) {
      var g = state.grid, N = P.length;
      var stride = Math.sqrt(N / k);
      var kept = [], seen = {};
      for (var fy = stride / 2; fy < g; fy += stride) {
        for (var fx = stride / 2; fx < g; fx += stride) {
          var i = Math.min(g - 1, Math.floor(fy)) * g + Math.min(g - 1, Math.floor(fx));
          if (!seen[i]) { seen[i] = 1; kept.push(i); }
        }
      }
      var s = P.map(function (_, i) { return seen[i] ? 1 : 0.15; });
      return { kept: kept.slice(0, Math.max(k, 1)), scores: s };
    },
    random: function (P, k) {
      var r = rng(1215 + state.grid);
      var s = P.map(function () { return r(); });
      return { kept: topK(s, k), scores: s };
    }
  };

  /* ---------------- Render ---------------- */

  function recompute(full) {
    if (full || !state.patches) state.patches = computePatches(state.grid);
    var N = state.patches.length;
    var k = Math.max(1, Math.round(N * state.keep));
    var res = SELECTORS[state.method](state.patches, k);
    state.kept = new Uint8Array(N);
    res.kept.forEach(function (i) { state.kept[i] = 1; });
    state.scores = res.scores;
    render();
    stats(res.kept.length, N);
  }

  function render() {
    var W = canvas.width, g = state.grid, cell = W / g, N = g * g;
    var P = state.patches, kept = state.kept;
    ctx.imageSmoothingEnabled = true;
    ctx.clearRect(0, 0, W, W);

    if (state.view === 'seen') {
      // Fill each dropped patch with the mean colour of its nearest kept patch.
      ctx.drawImage(src, 0, 0, W, W);
      var keptIdx = [];
      for (var i = 0; i < N; i++) if (kept[i]) keptIdx.push(i);
      for (i = 0; i < N; i++) {
        if (kept[i]) continue;
        var best = -1, bd = Infinity;
        for (var t = 0; t < keptIdx.length; t++) {
          var q = P[keptIdx[t]], d = (q.x - P[i].x) * (q.x - P[i].x) + (q.y - P[i].y) * (q.y - P[i].y);
          if (d < bd) { bd = d; best = keptIdx[t]; }
        }
        var c = best >= 0 ? P[best].rgb : [0.5, 0.5, 0.5];
        ctx.fillStyle = 'rgb(' + Math.round(c[0] * 255) + ',' + Math.round(c[1] * 255) + ',' + Math.round(c[2] * 255) + ')';
        ctx.fillRect(Math.floor(P[i].x * cell), Math.floor(P[i].y * cell), Math.ceil(cell), Math.ceil(cell));
      }
    } else if (state.view === 'heat') {
      ctx.drawImage(src, 0, 0, W, W);
      ctx.fillStyle = 'rgba(16,18,26,.55)'; ctx.fillRect(0, 0, W, W);
      var s = state.scores, lo = Infinity, hi = -Infinity;
      s.forEach(function (v) { lo = Math.min(lo, v); hi = Math.max(hi, v); });
      for (i = 0; i < N; i++) {
        var v = hi > lo ? (s[i] - lo) / (hi - lo) : 0;
        ctx.fillStyle = heat(v);
        ctx.fillRect(P[i].x * cell, P[i].y * cell, cell, cell);
      }
      outlineKept(cell, 'rgba(255,255,255,.9)');
    } else {
      ctx.drawImage(src, 0, 0, W, W);
      ctx.fillStyle = 'rgba(22,24,32,.72)';
      for (i = 0; i < N; i++) if (!kept[i]) ctx.fillRect(P[i].x * cell, P[i].y * cell, cell, cell);
      if (g <= 32) {
        ctx.strokeStyle = 'rgba(255,255,255,.08)'; ctx.lineWidth = 1;
        ctx.beginPath();
        for (var l = 1; l < g; l++) { ctx.moveTo(l * cell, 0); ctx.lineTo(l * cell, W); ctx.moveTo(0, l * cell); ctx.lineTo(W, l * cell); }
        ctx.stroke();
      }
      outlineKept(cell, 'rgba(184,173,255,.95)');
    }

    if (state.method === 'query') {
      state.queries.forEach(function (q, n) {
        var x = q.x * W, y = q.y * W;
        ctx.fillStyle = '#e84a70'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 3;
        ctx.beginPath(); ctx.arc(x, y, 12, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.fillStyle = '#fff'; ctx.font = 'bold 13px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(String(n + 1), x, y + 0.5);
        ctx.textAlign = 'start'; ctx.textBaseline = 'alphabetic';
      });
    }

    if (state.hover >= 0 && state.hover < N) {
      var h = P[state.hover];
      ctx.strokeStyle = '#ffd166'; ctx.lineWidth = 2.5;
      ctx.strokeRect(h.x * cell + 1, h.y * cell + 1, cell - 2, cell - 2);
    }
  }

  function outlineKept(cell, color) {
    var g = state.grid, kept = state.kept;
    ctx.strokeStyle = color; ctx.lineWidth = Math.max(1.5, cell / 14);
    ctx.beginPath();
    for (var y = 0; y < g; y++) {
      for (var x = 0; x < g; x++) {
        if (!kept[y * g + x]) continue;
        var X = x * cell, Y = y * cell;
        if (y === 0 || !kept[(y - 1) * g + x]) { ctx.moveTo(X, Y); ctx.lineTo(X + cell, Y); }
        if (y === g - 1 || !kept[(y + 1) * g + x]) { ctx.moveTo(X, Y + cell); ctx.lineTo(X + cell, Y + cell); }
        if (x === 0 || !kept[y * g + x - 1]) { ctx.moveTo(X, Y); ctx.lineTo(X, Y + cell); }
        if (x === g - 1 || !kept[y * g + x + 1]) { ctx.moveTo(X + cell, Y); ctx.lineTo(X + cell, Y + cell); }
      }
    }
    ctx.stroke();
  }

  function heat(v) {
    // Indigo → violet → pink → amber
    var stops = [[40, 36, 110], [102, 87, 200], [232, 74, 112], [255, 209, 102]];
    var t = Math.max(0, Math.min(0.9999, v)) * (stops.length - 1);
    var i = Math.floor(t), f = t - i;
    var a = stops[i], b = stops[i + 1];
    return 'rgba(' + Math.round(a[0] + (b[0] - a[0]) * f) + ',' + Math.round(a[1] + (b[1] - a[1]) * f) + ',' + Math.round(a[2] + (b[2] - a[2]) * f) + ',.78)';
  }

  /* ---------------- Numbers ---------------- */

  function bytes(n) {
    var u = ['B', 'KB', 'MB', 'GB', 'TB'], i = 0;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return (n >= 100 ? n.toFixed(0) : n >= 10 ? n.toFixed(1) : n.toFixed(2)) + ' ' + u[i];
  }
  function fmt(n) { return n >= 1e9 ? (n / 1e9).toFixed(2) + 'B' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : String(Math.round(n)); }

  function stats(k, N) {
    var m = MODELS[state.model];
    var per = 2 * m.layers * m.kvHeads * m.dim * 2;
    var F = state.frames;
    var keptT = k * F, fullT = N * F;
    var pairs = function (v) { var n = v + PROMPT_TOKENS; return n * (n + 1) / 2; };
    var eKept = 0, eAll = 0;
    state.patches.forEach(function (p, i) { eAll += p.energy; if (state.kept[i]) eKept += p.energy; });
    set('tokens', fmt(keptT) + ' <small>of ' + fmt(fullT) + '</small>');
    set('kv', bytes(keptT * per) + ' <small>was ' + bytes(fullT * per) + '</small>');
    set('pairs', (pairs(fullT) / pairs(keptT)).toFixed(1) + '× fewer <small>' + fmt(pairs(keptT)) + '</small>');
    set('energy', (eAll ? (100 * eKept / eAll) : 0).toFixed(0) + '%');
    root.querySelector('[data-keep-out]').textContent = Math.round(state.keep * 100) + '%';
    root.querySelector('[data-bar]').style.width = (state.keep * 100) + '%';
  }
  function set(key, html) { root.querySelector('[data-stat="' + key + '"]').innerHTML = html; }

  /* ---------------- Wiring ---------------- */

  function selectScene(name) {
    state.scene = name;
    state.queries = name === 'street' ? [{ x: 0.78, y: 0.27 }] : name === 'doc' ? [{ x: 0.74, y: 0.58 }] : [{ x: 0.36, y: 0.5 }];
    root.querySelectorAll('[data-scene]').forEach(function (b) { b.setAttribute('aria-selected', b.getAttribute('data-scene') === name ? 'true' : 'false'); });
    drawScene(name);
    recompute(true);
  }

  root.querySelectorAll('[data-scene]').forEach(function (b) {
    b.addEventListener('click', function () { selectScene(b.getAttribute('data-scene')); });
  });

  root.querySelector('[data-upload]').addEventListener('change', function (e) {
    var file = e.target.files && e.target.files[0];
    if (!file) return;
    var url = URL.createObjectURL(file);
    var img = new Image();
    img.onload = function () {
      drawImage(img);
      URL.revokeObjectURL(url);
      state.scene = 'upload';
      state.queries = [{ x: 0.5, y: 0.5 }];
      root.querySelectorAll('[data-scene]').forEach(function (b) { b.setAttribute('aria-selected', 'false'); });
      recompute(true);
    };
    img.src = url;
  });

  root.querySelectorAll('input[name="pg-method"]').forEach(function (r) {
    r.addEventListener('change', function () {
      state.method = r.value;
      root.querySelector('[data-query-note]').hidden = state.method !== 'query';
      recompute(false);
    });
  });
  root.querySelectorAll('input[name="pg-view"]').forEach(function (r) {
    r.addEventListener('change', function () { state.view = r.value; render(); });
  });

  var keepInput = root.querySelector('[data-keep]');
  keepInput.addEventListener('input', function () { stopPlay(); state.keep = keepInput.value / 100; recompute(false); });
  root.querySelector('[data-grid]').addEventListener('change', function (e) { state.grid = +e.target.value; recompute(true); });
  root.querySelector('[data-frames]').addEventListener('change', function (e) { state.frames = +e.target.value; recompute(false); });
  root.querySelector('[data-model]').addEventListener('change', function (e) { state.model = e.target.value; recompute(false); });

  var playBtn = root.querySelector('[data-play]');
  function stopPlay() { if (state.playing) { cancelAnimationFrame(state.playing); state.playing = 0; playBtn.textContent = '▶ Sweep'; } }
  playBtn.addEventListener('click', function () {
    if (state.playing) { stopPlay(); return; }
    var t0 = performance.now(), from = 100, to = 5, dur = 3600;
    playBtn.textContent = '■ Stop';
    (function step(now) {
      var f = Math.min(1, (now - t0) / dur);
      var v = Math.round(from + (to - from) * (1 - Math.pow(1 - f, 2)));
      keepInput.value = v; state.keep = v / 100; recompute(false);
      if (f < 1) state.playing = requestAnimationFrame(step); else { state.playing = 0; playBtn.textContent = '▶ Sweep'; }
    })(t0);
  });

  function locate(e) {
    var r = canvas.getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
  }
  var tip = root.querySelector('[data-tip]');
  canvas.addEventListener('mousemove', function (e) {
    var p = locate(e), g = state.grid;
    var i = Math.min(g - 1, Math.floor(p.y * g)) * g + Math.min(g - 1, Math.floor(p.x * g));
    if (i !== state.hover) { state.hover = i; render(); }
    tip.hidden = false;
    tip.style.left = (p.x * 100) + '%';
    tip.style.top = (p.y * 100) + '%';
    tip.textContent = 'token #' + i + ' · ' + (state.kept[i] ? 'kept' : 'dropped') + ' · score ' + Number(state.scores[i]).toFixed(2);
  });
  canvas.addEventListener('mouseleave', function () { state.hover = -1; tip.hidden = true; render(); });
  canvas.addEventListener('click', function (e) {
    if (state.method !== 'query') return;
    var p = locate(e);
    if (state.queries.length >= 2) state.queries.shift();
    state.queries.push(p);
    recompute(false);
  });
  canvas.addEventListener('dblclick', function (e) {
    if (state.method !== 'query') return;
    e.preventDefault();
    state.queries = [];
    recompute(false);
  });

  selectScene('doc');

  window.yxPlayground = { state: state, selectors: SELECTORS, recompute: recompute };
})();
