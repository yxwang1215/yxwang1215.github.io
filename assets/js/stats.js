/* /stats/ — show the busuanzi counters once they arrive, and tell the visitor
 * roughly where their own connection comes from.
 *
 * busuanzi.pure.mini.js fills #busuanzi_value_* over JSONP. It is a free public
 * service, so treat "never arrives" as a normal outcome rather than an error. */
(function () {
  'use strict';

  var COUNTER_TIMEOUT = 9000;   // ms before a counter is called unavailable
  var COUNTER_STOP = 60000;     // ms before we stop waiting for a late reply
  var GEO_TIMEOUT = 8000;

  /* ---- Visit counters -------------------------------------------------- */

  function tiles() {
    return Array.prototype.slice.call(document.querySelectorAll('[data-st-num]'));
  }

  function settle(tile) {
    var key = tile.getAttribute('data-st-num');
    var value = document.getElementById('busuanzi_value_' + key);
    var raw = value && value.textContent ? value.textContent.trim() : '';
    if (!raw) return false;

    // busuanzi hides its container until its own callback runs; show it and
    // group the digits, which it does not do itself.
    var container = document.getElementById('busuanzi_container_' + key);
    if (container) container.hidden = false;
    var n = Number(raw.replace(/[,\s]/g, ''));
    if (isFinite(n) && n >= 0) value.textContent = n.toLocaleString('en-US');

    drop(tile, '[data-st-dots]');
    drop(tile, '[data-st-msg]');
    tile.classList.remove('is-missing');
    return true;
  }

  function drop(tile, selector) {
    var el = tile.querySelector(selector);
    if (el) el.remove();
  }

  // Say the number is missing without removing busuanzi's own elements: its
  // callback writes into them, and a late reply must still be able to land.
  function giveUp(tile) {
    drop(tile, '[data-st-dots]');
    if (tile.querySelector('[data-st-msg]')) return;
    tile.classList.add('is-missing');
    var msg = document.createElement('span');
    msg.setAttribute('data-st-msg', '');
    msg.textContent = '暂时取不到';
    tile.appendChild(msg);
  }

  function watchCounters() {
    var pending = tiles();
    if (!pending.length) return;
    var started = Date.now();
    var warned = false;
    var timer = setInterval(function () {
      pending = pending.filter(function (tile) { return !settle(tile); });
      var waited = Date.now() - started;
      if (!pending.length || waited > COUNTER_STOP) { clearInterval(timer); return; }
      if (!warned && waited > COUNTER_TIMEOUT) {
        warned = true;
        pending.forEach(giveUp);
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
        if (place && (place.country || place.city)) showPlace(place);
        else locate(i + 1);
      })
      .catch(function () { locate(i + 1); });
  }

  function start() {
    watchCounters();
    locate(0);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
