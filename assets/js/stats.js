/* /stats/ — two independent channels.
 *
 *   busuanzi       site-wide visit counts, filled over JSONP by its own script
 *   MapMyVisitors  the visitor map, which renders itself
 *
 * Plus a one-line "where are you connecting from", looked up at most once a day.
 *
 * Everything is cached in localStorage under a day key: a repeat visit paints the
 * last known numbers immediately instead of three loading dots, the geolocation
 * request is skipped until the next day, and a flaky counter shows the cached
 * figure rather than a blank. A live count still replaces the cached one as soon
 * as it arrives — busuanzi's script runs on every page load anyway, so that costs
 * no extra request. */
(function () {
  'use strict';

  var CACHE_KEY = 'yx-stats-v1';
  var KEYS = ['site_pv', 'site_uv', 'page_pv'];
  var COUNTER_TIMEOUT = 9000;   // ms before a counter is called unavailable
  var COUNTER_STOP = 60000;     // ms before we stop waiting for a late reply
  var GEO_TIMEOUT = 8000;

  /* ---- Cache ----------------------------------------------------------- */

  function today() {
    var d = new Date();
    return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
  }

  function readCache() {
    try {
      var raw = localStorage.getItem(CACHE_KEY);
      var data = raw ? JSON.parse(raw) : null;
      return data && typeof data === 'object' ? data : null;
    } catch (e) { return null; }
  }

  function writeCache(patch) {
    try {
      var data = readCache() || {};
      Object.keys(patch).forEach(function (k) { data[k] = patch[k]; });
      data.day = today();
      localStorage.setItem(CACHE_KEY, JSON.stringify(data));
    } catch (e) { /* private mode, quota — the page works without the cache */ }
  }

  var cache = readCache() || {};
  var cacheIsToday = cache.day === today();

  /* ---- Visit counters -------------------------------------------------- */

  function tiles() {
    return Array.prototype.slice.call(document.querySelectorAll('[data-st-num]'));
  }

  function drop(tile, selector) {
    var el = tile.querySelector(selector);
    if (el) el.remove();
  }

  function group(n) {
    return isFinite(n) && n >= 0 ? Number(n).toLocaleString('en-US') : null;
  }

  // Paint a number we already know, before the counter answers.
  function paintCached(tile) {
    var key = tile.getAttribute('data-st-num');
    var counts = cache.counts || {};
    var text = group(counts[key]);
    if (text === null) return false;
    drop(tile, '[data-st-dots]');
    var span = document.createElement('span');
    span.setAttribute('data-st-cached', '');
    span.textContent = text;
    tile.appendChild(span);
    return true;
  }

  // A live value has arrived: show it, drop the placeholder, remember it.
  function settle(tile) {
    var key = tile.getAttribute('data-st-num');
    var value = document.getElementById('busuanzi_value_' + key);
    var raw = value && value.textContent ? value.textContent.trim() : '';
    if (!raw) return false;

    var n = Number(raw.replace(/[,\s]/g, ''));
    var text = group(n);
    if (text !== null) value.textContent = text;

    var container = document.getElementById('busuanzi_container_' + key);
    if (container) container.hidden = false;
    drop(tile, '[data-st-dots]');
    drop(tile, '[data-st-cached]');
    drop(tile, '[data-st-msg]');
    tile.classList.remove('is-missing');

    if (text !== null) {
      var counts = cache.counts || (cache.counts = {});
      counts[key] = n;
    }
    return true;
  }

  // Say the number is missing without removing busuanzi's own elements: its
  // callback writes into them, and a late reply must still be able to land.
  function giveUp(tile) {
    drop(tile, '[data-st-dots]');
    if (tile.querySelector('[data-st-cached]') || tile.querySelector('[data-st-msg]')) return;
    tile.classList.add('is-missing');
    var msg = document.createElement('span');
    msg.setAttribute('data-st-msg', '');
    msg.textContent = '暂时取不到';
    tile.appendChild(msg);
  }

  function markAsOf(stale) {
    var note = document.querySelector('[data-st-asof]');
    if (!note) return;
    if (!stale) { note.hidden = true; return; }
    note.hidden = false;
    note.textContent = '计数服务这次没响应，显示的是上次取到的数字。';
  }

  function watchCounters() {
    var all = tiles();
    if (!all.length) return;

    var usedCache = false;
    all.forEach(function (tile) { if (paintCached(tile)) usedCache = true; });

    var pending = all.slice();
    var started = Date.now();
    var warned = false;
    var timer = setInterval(function () {
      var before = pending.length;
      pending = pending.filter(function (tile) { return !settle(tile); });
      if (pending.length !== before) writeCache({ counts: cache.counts || {} });

      var waited = Date.now() - started;
      if (!pending.length) { clearInterval(timer); markAsOf(false); return; }
      if (waited > COUNTER_STOP) { clearInterval(timer); return; }
      if (!warned && waited > COUNTER_TIMEOUT) {
        warned = true;
        pending.forEach(giveUp);
        markAsOf(usedCache);
      }
    }, 500);
  }

  /* ---- Where this visitor is connecting from ---------------------------- */

  // Two free, keyless, CORS-enabled lookups; the second covers the first being
  // down or over its daily quota. Only the visitor's own browser sees this.
  var GEO_SOURCES = [
    {
      url: 'https://ipwho.is/',
      read: function (d) {
        if (!d || d.success === false) return null;
        return { country: d.country, city: d.city || d.region, flag: d.flag && d.flag.emoji };
      }
    },
    {
      url: 'https://ipapi.co/json/',
      read: function (d) {
        if (!d || d.error) return null;
        return { country: d.country_name, city: d.city || d.region };
      }
    }
  ];

  function fetchJSON(url) {
    if (!window.fetch) return Promise.reject(new Error('no fetch'));
    var ctrl = window.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, GEO_TIMEOUT);
    return fetch(url, { signal: ctrl ? ctrl.signal : undefined, mode: 'cors' })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .finally(function () { clearTimeout(timer); });
  }

  function showPlace(place) {
    var line = document.querySelector('[data-st-geo]');
    var flagEl = document.querySelector('[data-st-flag]');
    if (!line) return;
    var where = [place.country, place.city].filter(Boolean).join(' · ');
    line.textContent = where ? '你好像来自 ' + where : '没能认出你的位置';
    if (flagEl && place.flag) flagEl.textContent = place.flag;
  }

  function locate(i) {
    i = i || 0;
    if (i >= GEO_SOURCES.length) {
      var line = document.querySelector('[data-st-geo]');
      if (line) line.textContent = '这次没查到位置（定位服务没响应）';
      return;
    }
    var source = GEO_SOURCES[i];
    fetchJSON(source.url)
      .then(function (data) {
        var place = source.read(data);
        if (place && (place.country || place.city)) {
          showPlace(place);
          writeCache({ geo: place });
        } else locate(i + 1);
      })
      .catch(function () { locate(i + 1); });
  }

  // The map widget on this page registers the visit by itself. Write the same day
  // key the site-wide beacon checks, so browsing on from here is not counted twice.
  function markMapCounted() {
    try {
      if (document.getElementById('mapmyvisitors')) localStorage.setItem('yx-map-day-v1', today());
    } catch (e) { /* ignore */ }
  }

  function start() {
    markMapCounted();
    watchCounters();

    // One lookup a day: show the cached answer and make no request at all.
    if (cacheIsToday && cache.geo && (cache.geo.country || cache.geo.city)) showPlace(cache.geo);
    else locate(0);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
