/* Spaced-repetition core for /interview/review/ (no DOM; also loaded by tests/review-core.test.cjs).
 *
 * Memory model (Ebbinghaus-style exponential forgetting):
 *   R(t) = 0.9 ^ (t / ivl)
 * A card's interval `ivl` (days) is its "stability": the review falls due when the predicted
 * retention drops to 90 %. Every successful recall stretches the interval by the card's ease
 * factor `ef` (SM-2), so the reviews thin out along the forgetting curve: 10 min → 1 d → 3 d →
 * 7 d → 16 d → 35 d … A lapse sends the card back to a 10-minute relearning step and halves
 * its interval.
 *
 * Card state: { s: 'learn' | 'review', ivl, ef, due, n, lapses, last, rel, hist: [[t, grade]] }
 * Grades: 0 忘了, 1 模糊, 2 记得, 3 轻松.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ReviewCore = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var MIN = 6e4, HOUR = 36e5, DAY = 864e5;
  var EF0 = 2.5, EF_MIN = 1.3, EF_MAX = 3.0, MAX_IVL = 365, TARGET = 0.9;
  var GRADES = ['忘了', '模糊', '记得', '轻松'];

  function clamp(x, a, b) { return Math.max(a, Math.min(b, x)); }
  function round1(x) { return Math.round(x * 10) / 10; }

  // Deterministic ±5 % jitter so cards learned together do not stay bunched forever.
  function fuzz(id, n, ivl) {
    if (ivl < 3) return ivl;
    var h = 2166136261;
    var s = id + '#' + n;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    var u = ((h >>> 0) % 1001) / 1000; // 0..1
    return Math.round(ivl * (0.95 + 0.1 * u));
  }

  function retention(card, now) {
    if (!card || !card.last) return null;
    if (card.s === 'learn') return Math.pow(TARGET, ((now - card.last) / DAY) / (10 / 1440));
    return Math.pow(TARGET, ((now - card.last) / DAY) / Math.max(card.ivl, 0.01));
  }

  // Interval in days the card would get for each grade (for button labels).
  function preview(card, now, id) {
    return [0, 1, 2, 3].map(function (g) { var c = schedule(card, g, now, id || ''); return c.due - now; });
  }

  function schedule(prev, grade, now, id) {
    var c = prev ? JSON.parse(JSON.stringify(prev)) : { s: 'learn', ivl: 0, ef: EF0, n: 0, lapses: 0, hist: [] };
    var fresh = !prev;
    var elapsed = c.last ? (now - c.last) / DAY : 0;
    if (grade === 0) {
      if (c.s === 'review') { c.lapses = (c.lapses || 0) + 1; c.rel = Math.max(1, Math.round(c.ivl * 0.5)); }
      c.ef = clamp(c.ef - 0.2, EF_MIN, EF_MAX);
      c.s = 'learn';
      c.due = now + 10 * MIN;
    } else if (c.s === 'learn') {
      if (grade === 1) {
        c.due = now + (fresh || !c.last || now - c.last < HOUR ? 30 * MIN : 6 * HOUR);
        if (!fresh) c.ef = clamp(c.ef - 0.05, EF_MIN, EF_MAX);
      } else {
        // Graduate. A first-sight "记得" still needs tomorrow's check: one day is where the
        // Ebbinghaus curve falls most steeply.
        var base = c.rel || 1;
        c.ivl = grade === 3 ? Math.max(base, fresh ? 4 : 3) : base;
        if (grade === 3) c.ef = clamp(c.ef + 0.15, EF_MIN, EF_MAX);
        c.s = 'review';
        delete c.rel;
        c.due = now + c.ivl * DAY;
      }
    } else {
      // Review. Recalling a card after it was overdue proves a longer stability: credit half the delay.
      var late = Math.max(0, elapsed - c.ivl);
      // Compute all three so the buttons always order hard < good < easy after rounding.
      var hard = Math.round(Math.max(c.ivl + 1, c.ivl * 1.2));
      var good = Math.max(hard + 1, Math.round((c.ivl + late / 2) * c.ef));
      var easy = Math.max(good + 1, Math.round((c.ivl + late) * c.ef * 1.3));
      var ivl = grade === 1 ? hard : grade === 2 ? good : easy;
      if (grade === 1) c.ef = clamp(c.ef - 0.15, EF_MIN, EF_MAX);
      if (grade === 3) c.ef = clamp(c.ef + 0.15, EF_MIN, EF_MAX);
      c.ivl = Math.min(MAX_IVL, fuzz(id || '', c.n, Math.round(ivl)));
      c.due = now + c.ivl * DAY;
    }
    c.n = (c.n || 0) + 1;
    c.last = now;
    c.ef = Math.round(c.ef * 100) / 100;
    c.hist = (c.hist || []).concat([[now, grade]]).slice(-30);
    return c;
  }

  // Grade suggested by the self-checked key points.
  function suggest(hit, total, wrote) {
    if (!wrote && hit === 0) return 0;
    if (!total) return wrote ? 2 : 0;
    var r = hit / total;
    return r < 0.4 ? 0 : r < 0.75 ? 1 : 2;
  }

  function status(card) {
    if (!card) return 'new';
    if (card.s === 'learn') return 'learn';
    return card.ivl >= 21 ? 'mature' : 'young';
  }

  function dayKey(t) {
    var d = new Date(t);
    // A study day ends at 04:00 local time, so a late-night session still counts as "today".
    d = new Date(d.getTime() - 4 * HOUR);
    var m = d.getMonth() + 1, dd = d.getDate();
    return d.getFullYear() + '-' + (m < 10 ? '0' : '') + m + '-' + (dd < 10 ? '0' : '') + dd;
  }

  // Order the due queue: learning steps first, then the reviews with the lowest predicted retention.
  function dueQueue(ids, state, now) {
    return ids.filter(function (id) { var c = state[id]; return c && c.due <= now; })
      .sort(function (a, b) {
        var ca = state[a], cb = state[b];
        if ((ca.s === 'learn') !== (cb.s === 'learn')) return ca.s === 'learn' ? -1 : 1;
        return (retention(ca, now) || 0) - (retention(cb, now) || 0);
      });
  }

  // Seeded shuffle, so "draw a card" is random but stable across reloads within one day.
  function shuffle(arr, seed) {
    var a = arr.slice(), h = 0;
    for (var i = 0; i < seed.length; i++) h = (Math.imul(h, 31) + seed.charCodeAt(i)) | 0;
    function rnd() { h = (Math.imul(h ^ (h >>> 15), 2246822507) + 0x9e3779b9) | 0; return ((h >>> 0) % 1e6) / 1e6; }
    for (var j = a.length - 1; j > 0; j--) { var k = Math.floor(rnd() * (j + 1)); var t = a[j]; a[j] = a[k]; a[k] = t; }
    return a;
  }

  function fmtIvl(ms) {
    if (ms < HOUR) return Math.max(1, Math.round(ms / MIN)) + ' 分钟';
    if (ms < DAY) return Math.round(ms / HOUR) + ' 小时';
    var d = ms / DAY;
    if (d < 30) return Math.round(d) + ' 天';
    if (d < 365) return round1(d / 30) + ' 个月';
    return round1(d / 365) + ' 年';
  }

  return {
    MIN: MIN, HOUR: HOUR, DAY: DAY, TARGET: TARGET, GRADES: GRADES,
    schedule: schedule, preview: preview, retention: retention, suggest: suggest,
    status: status, dayKey: dayKey, dueQueue: dueQueue, shuffle: shuffle, fmtIvl: fmtIvl, fuzz: fuzz
  };
}));
