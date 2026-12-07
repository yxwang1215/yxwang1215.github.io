/* Spaced-repetition core for /interview/review/ (no DOM; also loaded by tests/review-core.test.cjs).
 *
 * Memory model (Ebbinghaus-style exponential forgetting):
 *   R(t) = 0.9 ^ (t / ivl)
 * A card's interval `ivl` (days) is its "stability": the review falls due when the predicted
 * retention drops to 90 %. Three self-ratings, as in vocabulary apps:
 *   0 不会    first time 1 day;  later back to 1 day, ease down
 *   1 模糊    first time 2 days; later ×1.4, ease slightly down
 *   2 已掌握  first time 4 days; later ×ease (starts at 2.5), ease slightly up
 * Always "已掌握" gives roughly 4 d → 10 d → 26 d → 2 mo → 6 mo → 1 y.
 * Due times are aligned to the start of a study day (04:00), so a card shows up from the
 * morning of the day it falls due.
 *
 * Card state: { ivl, ef, due, n, lapses, last, hist: [[t, grade]] }
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ReviewCore = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var MIN = 6e4, HOUR = 36e5, DAY = 864e5;
  var EF0 = 2.5, EF_MIN = 1.3, EF_MAX = 3.0, MAX_IVL = 365, TARGET = 0.9;
  var GRADES = ['不会', '模糊', '已掌握'];
  var FIRST = [1, 2, 4];
  var DAY_START_HOUR = 4;

  function clamp(x, a, b) { return Math.max(a, Math.min(b, x)); }
  function round1(x) { return Math.round(x * 10) / 10; }

  // Deterministic ±5 % jitter so cards learned together do not stay bunched forever.
  function fuzz(id, n, ivl) {
    if (ivl < 7) return ivl;
    var h = 2166136261;
    var s = id + '#' + n;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    var u = ((h >>> 0) % 1001) / 1000; // 0..1
    return Math.round(ivl * (0.95 + 0.1 * u));
  }

  // 04:00 local time of the study day that contains t.
  function dayStart(t) {
    var d = new Date(t - DAY_START_HOUR * HOUR);
    d.setHours(DAY_START_HOUR, 0, 0, 0);
    return d.getTime();
  }

  function dayKey(t) {
    var d = new Date(t - DAY_START_HOUR * HOUR);
    var m = d.getMonth() + 1, dd = d.getDate();
    return d.getFullYear() + '-' + (m < 10 ? '0' : '') + m + '-' + (dd < 10 ? '0' : '') + dd;
  }

  function retention(card, now) {
    if (!card || !card.last) return null;
    return Math.pow(TARGET, ((now - card.last) / DAY) / Math.max(card.ivl || 1, 0.5));
  }

  // The interval (days) each grade would give, ordered 不会 < 模糊 < 已掌握.
  function intervals(card, now) {
    if (!card || !card.ivl) return FIRST.slice();
    var late = Math.max(0, (now - (card.last || now)) / DAY - card.ivl);
    var hard = Math.max(card.ivl + 1, Math.round(card.ivl * 1.4));
    var good = Math.max(hard + 1, Math.round((card.ivl + late / 2) * (card.ef || EF0)));
    return [1, hard, good];
  }

  function schedule(prev, grade, now, id) {
    var c = prev ? JSON.parse(JSON.stringify(prev)) : { ivl: 0, ef: EF0, n: 0, lapses: 0, hist: [] };
    var reviewed = !!(prev && prev.ivl);
    var ivl = intervals(prev, now)[grade];
    if (grade === 0) {
      if (reviewed) c.lapses = (c.lapses || 0) + 1;
      c.ef = clamp((c.ef || EF0) - (reviewed ? 0.2 : 0.1), EF_MIN, EF_MAX);
    } else if (grade === 1) {
      if (reviewed) c.ef = clamp(c.ef - 0.1, EF_MIN, EF_MAX);
    } else if (reviewed) {
      c.ef = clamp(c.ef + 0.05, EF_MIN, EF_MAX);
    }
    c.ivl = Math.min(MAX_IVL, fuzz(id || '', c.n || 0, ivl));
    c.due = dayStart(now) + c.ivl * DAY;
    delete c.s; delete c.rel;
    c.n = (c.n || 0) + 1;
    c.last = now;
    c.ef = Math.round(c.ef * 100) / 100;
    c.hist = (c.hist || []).concat([[now, grade]]).slice(-30);
    return c;
  }

  // Time until due for each grade (for the button labels).
  function preview(card, now, id) {
    return [0, 1, 2].map(function (g) { return schedule(card, g, now, id || '').due - now; });
  }

  function status(card) {
    if (!card) return 'new';
    if (!card.ivl || card.ivl < 4) return 'learn';
    return card.ivl >= 21 ? 'mature' : 'young';
  }

  // Due cards, the ones with the lowest predicted retention first.
  function dueQueue(ids, state, now) {
    return ids.filter(function (id) { var c = state[id]; return c && c.due <= now; })
      .sort(function (a, b) { return (retention(state[a], now) || 0) - (retention(state[b], now) || 0); });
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

  // Interval in whole days, for labels such as "4 天后".
  function fmtDays(days) {
    if (days < 30) return days + ' 天';
    if (days < 365) return round1(days / 30) + ' 个月';
    return round1(days / 365) + ' 年';
  }

  return {
    MIN: MIN, HOUR: HOUR, DAY: DAY, TARGET: TARGET, GRADES: GRADES, FIRST: FIRST,
    schedule: schedule, preview: preview, intervals: intervals, retention: retention,
    status: status, dayKey: dayKey, dayStart: dayStart, dueQueue: dueQueue, shuffle: shuffle,
    fmtIvl: fmtIvl, fmtDays: fmtDays, fuzz: fuzz
  };
}));
