/* Site extras: ⌘K search palette, a backtick terminal, and a shiba desk pet.
   Everything is client-side and lazy: the search index is fetched on first use. */
(function () {
  'use strict';

  var INDEX_URL = '/search.json';
  var indexPromise = null;
  var doc = document;
  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function el(tag, attrs, children) {
    var node = doc.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        if (key === 'text') node.textContent = attrs[key];
        else if (key === 'html') node.innerHTML = attrs[key];
        else node.setAttribute(key, attrs[key]);
      });
    }
    (children || []).forEach(function (child) { if (child) node.appendChild(child); });
    return node;
  }

  function isTyping(target) {
    if (!target) return false;
    var tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
  }

  function store(key, value) {
    try {
      if (value === undefined) return window.localStorage.getItem(key);
      if (value === null) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, value);
    } catch (e) { /* private mode */ }
    return null;
  }

  /* ------------------------------------------------------------------ */
  /* Search index                                                        */
  /* ------------------------------------------------------------------ */

  var EXTRA_ENTRIES = [
    { title: '大模型面试复习手册', url: '/interview/', kind: 'page', text: 'interview 面试 八股 面经 llm pretrain posttrain rlhf dpo grpo infra zero fsdp inference kv cache vllm 量化 agent rag 手撕' },
    { title: 'Now · 最近在做什么', url: '/now/', kind: 'page', text: 'now current status working reading 最近 近况' },
    { title: 'Token Pruning Playground', url: '/playground/', kind: 'lab', text: 'token pruning kv cache vit visual tokens 剪枝 演示 playground demo 多模态' },
    { title: 'Queue Runner · GPU 排队小游戏', url: '/play/gpu-queue/', kind: 'lab', text: 'game gpu queue 游戏 排队 集群 cluster scheduler 小游戏' },
    { title: 'Good Dog Club', url: '/dog/', kind: 'page', text: 'dog 狗 柴犬 shiba' },
    { title: 'Hogwarts', url: '/hogwarts/', kind: 'page', text: 'hogwarts 霍格沃茨 map 地图 castle' },
    { title: 'Research Shelf', url: '/resources/', kind: 'page', text: 'resources 资源 论文 收藏 reading' },
    { title: 'Tools · PDF 工具箱', url: '/tools/', kind: 'page', text: 'tools pdf 合并 拆分 压缩 图片 工具' }
  ];

  function normalize(entry) {
    return {
      title: entry.title || entry.url,
      url: entry.url,
      kind: entry.kind || 'page',
      date: entry.date || '',
      text: entry.text || '',
      hay: ((entry.title || '') + ' ' + (entry.text || '')).toLowerCase()
    };
  }

  function loadIndex() {
    if (indexPromise) return indexPromise;
    indexPromise = fetch(INDEX_URL, { credentials: 'same-origin' })
      .then(function (r) { if (!r.ok) throw new Error('index ' + r.status); return r.json(); })
      .catch(function () { return []; })
      .then(function (list) {
        var seen = {};
        var out = [];
        list.concat(EXTRA_ENTRIES).forEach(function (entry) {
          if (!entry || !entry.url || seen[entry.url]) return;
          seen[entry.url] = true;
          out.push(normalize(entry));
        });
        return out;
      });
    return indexPromise;
  }

  // Score: exact substring in title > substring anywhere > in-order subsequence of the title.
  function score(entry, query) {
    var q = query.toLowerCase().trim();
    if (!q) return entry.kind === 'journal' ? 1 : 2;
    var title = entry.title.toLowerCase();
    var terms = q.split(/\s+/);
    var total = 0;
    for (var i = 0; i < terms.length; i++) {
      var t = terms[i];
      var at = title.indexOf(t);
      if (at === 0) total += 12;
      else if (at > 0) total += 8;
      else if (entry.hay.indexOf(t) >= 0) total += 4;
      else if (subsequence(title, t)) total += 2;
      else return 0;
    }
    return total;
  }

  function subsequence(hay, needle) {
    var j = 0;
    for (var i = 0; i < hay.length && j < needle.length; i++) if (hay[i] === needle[j]) j++;
    return j === needle.length && needle.length > 1;
  }

  function search(list, query, limit) {
    return list
      .map(function (entry) { return { entry: entry, s: score(entry, query) }; })
      .filter(function (x) { return x.s > 0; })
      .sort(function (a, b) { return b.s - a.s || (b.entry.date > a.entry.date ? 1 : -1); })
      .slice(0, limit || 9)
      .map(function (x) { return x.entry; });
  }

  /* ------------------------------------------------------------------ */
  /* ⌘K palette                                                          */
  /* ------------------------------------------------------------------ */

  var palette = null;

  var KIND_LABEL = { journal: 'Journal', page: 'Page', section: 'Section', lab: 'Lab', link: 'Link' };

  function buildPalette() {
    var input = el('input', { type: 'search', 'class': 'yx-palette__input', placeholder: '搜索页面、日记、工具… (Esc 关闭)', 'aria-label': '站内搜索', autocomplete: 'off', spellcheck: 'false' });
    var listbox = el('ul', { 'class': 'yx-palette__list', role: 'listbox', id: 'yx-palette-list' });
    var hint = el('p', { 'class': 'yx-palette__hint', html: '<kbd>↑</kbd><kbd>↓</kbd> 选择 <kbd>Enter</kbd> 打开 <kbd>`</kbd> 终端' });
    var panel = el('div', { 'class': 'yx-palette__panel', role: 'dialog', 'aria-modal': 'true', 'aria-label': '站内搜索' }, [input, listbox, hint]);
    var root = el('div', { 'class': 'yx-palette', hidden: '' }, [panel]);
    doc.body.appendChild(root);

    var state = { items: [], active: 0 };

    function render() {
      listbox.innerHTML = '';
      if (!state.items.length) {
        listbox.appendChild(el('li', { 'class': 'yx-palette__empty', text: '没有找到。试试别的关键词，或者按 ` 打开终端。' }));
        return;
      }
      state.items.forEach(function (item, i) {
        var li = el('li', { role: 'option', 'class': 'yx-palette__item' + (i === state.active ? ' is-active' : ''), 'aria-selected': i === state.active ? 'true' : 'false' }, [
          el('span', { 'class': 'yx-palette__kind yx-kind--' + item.kind, text: KIND_LABEL[item.kind] || item.kind }),
          el('span', { 'class': 'yx-palette__title', text: item.title }),
          el('span', { 'class': 'yx-palette__meta', text: item.date || item.url })
        ]);
        li.addEventListener('mousemove', function () { if (state.active !== i) { state.active = i; render(); } });
        li.addEventListener('click', function () { go(item.url); });
        listbox.appendChild(li);
      });
      var active = listbox.children[state.active];
      if (active && active.scrollIntoView) active.scrollIntoView({ block: 'nearest' });
    }

    function update() {
      loadIndex().then(function (list) {
        state.items = search(list, input.value, 9);
        state.active = 0;
        render();
      });
    }

    input.addEventListener('input', update);
    input.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') { e.preventDefault(); state.active = Math.min(state.items.length - 1, state.active + 1); render(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); state.active = Math.max(0, state.active - 1); render(); }
      else if (e.key === 'Enter') { e.preventDefault(); var item = state.items[state.active]; if (item) go(item.url, e.metaKey || e.ctrlKey); }
      else if (e.key === 'Escape') { e.preventDefault(); close(); }
    });
    root.addEventListener('mousedown', function (e) { if (e.target === root) close(); });

    var lastFocus = null;
    function open(prefill) {
      lastFocus = doc.activeElement;
      root.hidden = false;
      doc.documentElement.classList.add('yx-overlay-open');
      input.value = prefill || '';
      update();
      setTimeout(function () { input.focus(); }, 0);
    }
    function close() {
      root.hidden = true;
      doc.documentElement.classList.remove('yx-overlay-open');
      if (lastFocus && lastFocus.focus) lastFocus.focus();
    }
    return { open: open, close: close, isOpen: function () { return !root.hidden; } };
  }

  function go(url, newTab) {
    if (newTab) window.open(url, '_blank', 'noopener');
    else window.location.href = url;
  }

  function openPalette(prefill) {
    if (!palette) palette = buildPalette();
    if (terminal && terminal.isOpen()) terminal.close();
    palette.open(prefill);
  }

  /* ------------------------------------------------------------------ */
  /* Terminal                                                            */
  /* ------------------------------------------------------------------ */

  var terminal = null;

  var ROUTES = {
    home: '/', about: '/#about-me', works: '/#works', experience: '/#experience', awards: '/#honors-and-awards',
    journal: '/journal/', research: '/research/', journey: '/journey/', memories: '/memories/', now: '/now/',
    tools: '/tools/', tests: '/tests/', resources: '/resources/', navigation: '/navigation/',
    dog: '/dog/', hogwarts: '/hogwarts/', playground: '/playground/', game: '/play/gpu-queue/', interview: '/interview/'
  };

  var FORTUNES = [
    'The bottleneck is never where you profiled first.',
    '先看 df -h，再写数据。',
    'If the loss curve looks too good, check the eval split.',
    'A smoke test that cannot fail is not a test.',
    'KV cache is just memory with ambitions.',
    '能用 batch 解决的，就不要用 for 循环。',
    'Your baseline deserves the same tuning budget as your method.',
    'Read the log tail, not the whole log.',
    '早睡是最便宜的 ablation。',
    'Pruning is easy. Knowing what you pruned is research.'
  ];

  function buildTerminal() {
    var out = el('div', { 'class': 'yx-term__out', 'aria-live': 'polite' });
    var prompt = el('span', { 'class': 'yx-term__prompt', text: 'guest@yxwang:~$' });
    var input = el('input', { 'class': 'yx-term__input', 'aria-label': '终端输入', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off' });
    var line = el('label', { 'class': 'yx-term__line' }, [prompt, input]);
    var closeBtn = el('button', { 'class': 'yx-term__close', type: 'button', 'aria-label': '关闭终端', text: '×' });
    var bar = el('div', { 'class': 'yx-term__bar' }, [
      el('span', { 'class': 'yx-term__dots', 'aria-hidden': 'true', html: '<i></i><i></i><i></i>' }),
      el('span', { 'class': 'yx-term__title', text: 'yxwang — zsh — 80×24' }),
      closeBtn
    ]);
    var body = el('div', { 'class': 'yx-term__body' }, [out, line]);
    var panel = el('div', { 'class': 'yx-term__panel', role: 'dialog', 'aria-label': '终端' }, [bar, body]);
    var root = el('div', { 'class': 'yx-term', hidden: '' }, [panel]);
    doc.body.appendChild(root);

    var history = [];
    var cursor = 0;
    var cwd = '~';
    var booted = false;

    function print(text, cls) {
      var node = el('pre', { 'class': 'yx-term__row' + (cls ? ' ' + cls : '') });
      node.textContent = text;
      out.appendChild(node);
      body.scrollTop = body.scrollHeight;
      return node;
    }
    function printLink(label, url) {
      var row = el('pre', { 'class': 'yx-term__row' });
      var a = el('a', { href: url, text: label });
      row.appendChild(a);
      out.appendChild(row);
      body.scrollTop = body.scrollHeight;
    }

    var commands = {
      help: function () {
        print([
          'Available commands',
          '  ls                 list sections',
          '  cd <section>       go to a section (try: cd journal)',
          '  open <query>       open the best search hit',
          '  search <query>     list search hits (or press ⌘K / Ctrl+K)',
          '  cat about | now    short text',
          '  journal            latest journal entries',
          '  whoami | date | fortune | neofetch | nvidia-smi',
          '  pet                summon or dismiss the shiba',
          '  game | playground  the fun bits',
          '  interview          LLM interview handbook',
          '  clear | exit'
        ].join('\n'));
      },
      ls: function () {
        print(Object.keys(ROUTES).map(function (k) { return k + '/'; }).join('  '), 'is-accent');
      },
      cd: function (args) {
        var target = (args[0] || '').replace(/\/$/, '').replace(/^~\/?/, '').toLowerCase();
        if (!target || target === '~' || target === '..') { cwd = '~'; prompt.textContent = 'guest@yxwang:~$'; return; }
        if (ROUTES[target]) { print('→ ' + ROUTES[target], 'is-dim'); setTimeout(function () { go(ROUTES[target]); }, 260); return; }
        print('cd: no such file or directory: ' + args[0] + '  (try ls)', 'is-err');
      },
      open: function (args) { find(args.join(' '), true); },
      search: function (args) { find(args.join(' '), false); },
      cat: function (args) {
        var what = (args[0] || '').toLowerCase();
        if (what === 'about' || what === 'about.md') {
          print('Yuxuan Wang 王宇轩 — incoming Ph.D. student at Peking University (2027).\nEfficient multimodal LLMs, KV-cache compression, and post-training.\nMore: cd about');
        } else if (what === 'now' || what === 'now.md') {
          print('See what I am up to right now → cd now');
        } else if (what === '/etc/passwd' || what === '.env') {
          print('cat: ' + args[0] + ': nice try 🙂', 'is-err');
        } else {
          print('cat: ' + (args[0] || '') + ': No such file. Try: cat about', 'is-err');
        }
      },
      journal: function () {
        loadIndex().then(function (list) {
          var posts = list.filter(function (x) { return x.kind === 'journal'; })
            .sort(function (a, b) { return a.date < b.date ? 1 : -1; }).slice(0, 6);
          if (!posts.length) { print('journal index unavailable offline', 'is-dim'); return; }
          posts.forEach(function (p) { printLink(p.date + '  ' + p.title, p.url); });
        });
      },
      whoami: function () { print('guest — but you found the terminal, so honorary lab member.'); },
      date: function () { print(new Date().toString()); },
      fortune: function () { print(FORTUNES[Math.floor(Math.random() * FORTUNES.length)], 'is-accent'); },
      echo: function (args) { print(args.join(' ')); },
      pwd: function () { print('/home/guest'); },
      neofetch: function () {
        print([
          '   /\\_/\\      guest@yxwang.top',
          '  ( o.o )     ----------------',
          '   > ^ <      OS: Jekyll on GitHub Pages',
          '  /|   |\\     Host: ' + window.location.host,
          ' (_|   |_)    Shell: yxsh 0.1',
          '              Research: efficient MLLMs, KV cache',
          '              Uptime: since 2023 at Xidian',
          '              Pet: 1 shiba (type `pet`)'
        ].join('\n'), 'is-accent');
      },
      'nvidia-smi': function () {
        var util = function () { return (Math.random() < 0.2 ? Math.floor(Math.random() * 5) : 90 + Math.floor(Math.random() * 10)); };
        var rows = ['+-----------------------------------------------------+',
          '| GPU  Name        Mem-Usage          Util   Job       |',
          '|=====================================================|'];
        for (var g = 0; g < 8; g++) {
          var u = util();
          var mem = u < 5 ? ' 1024MiB / 81920MiB' : (60000 + Math.floor(Math.random() * 20000)) + 'MiB / 81920MiB';
          var job = u < 5 ? 'idle?!   ' : ['opd-sweep', 'kv-prune ', 'loop-ce  ', 'eval-500 '][g % 4];
          rows.push('|  ' + g + '   A800-80GB  ' + pad(mem, 19) + ' ' + pad(u + '%', 5) + '  ' + job + ' |');
        }
        rows.push('+-----------------------------------------------------+');
        print(rows.join('\n'));
        print('hint: idle GPUs get reaped. Play the game → game', 'is-dim');
      },
      pet: function () {
        var on = pet.toggle();
        print(on ? '🐕 the shiba is here. click it.' : 'the shiba went for a nap.', 'is-dim');
      },
      game: function () { go(ROUTES.game); },
      playground: function () { go(ROUTES.playground); },
      interview: function () { go(ROUTES.interview); },
      sudo: function (args) {
        var cmd = args.join(' ');
        if (/rm\s+-rf/.test(cmd)) print('sudo: permission denied. Also, the CephFS thanks you for not doing that.', 'is-err');
        else if (/make me a sandwich/.test(cmd)) print('Okay. 🥪', 'is-accent');
        else print('guest is not in the sudoers file. This incident will be reported to the shiba.', 'is-err');
      },
      rm: function () { print('rm: refusing to remove anything on a homepage.', 'is-err'); },
      vim: function () { print('You are now stuck in vim. Just kidding — type exit.', 'is-dim'); },
      emacs: function () { commands.vim(); },
      history: function () { history.forEach(function (h, i) { print(pad(String(i + 1), 4) + h); }); },
      clear: function () { out.innerHTML = ''; },
      exit: function () { close(); }
    };
    commands.man = commands.help;
    commands['?'] = commands.help;
    commands.dir = commands.ls;
    commands.q = commands.exit;
    commands.quit = commands.exit;

    function find(query, openFirst) {
      if (!query) { print('usage: ' + (openFirst ? 'open' : 'search') + ' <query>', 'is-err'); return; }
      loadIndex().then(function (list) {
        var hits = search(list, query, 6);
        if (!hits.length) { print('no hits for "' + query + '"', 'is-err'); return; }
        if (openFirst) { print('→ ' + hits[0].title, 'is-dim'); setTimeout(function () { go(hits[0].url); }, 260); return; }
        hits.forEach(function (h) { printLink('[' + (KIND_LABEL[h.kind] || h.kind) + '] ' + h.title, h.url); });
      });
    }

    function run(raw) {
      var text = raw.trim();
      print((cwd === '~' ? 'guest@yxwang:~$ ' : '') + text, 'is-echo');
      if (!text) return;
      history.push(text);
      cursor = history.length;
      var parts = text.split(/\s+/);
      var name = parts[0].toLowerCase();
      var fn = commands[name];
      if (fn) fn(parts.slice(1));
      else if (ROUTES[name]) commands.cd([name]);
      else print('yxsh: command not found: ' + parts[0] + '   (type help)', 'is-err');
    }

    function complete() {
      var value = input.value;
      var parts = value.split(/\s+/);
      var pool = parts.length > 1 ? Object.keys(ROUTES) : Object.keys(commands);
      var last = parts[parts.length - 1].toLowerCase();
      var matches = pool.filter(function (k) { return k.indexOf(last) === 0; });
      if (matches.length === 1) { parts[parts.length - 1] = matches[0]; input.value = parts.join(' ') + ' '; }
      else if (matches.length > 1) print(matches.join('  '), 'is-dim');
    }

    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); var v = input.value; input.value = ''; run(v); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); if (cursor > 0) { cursor--; input.value = history[cursor]; } }
      else if (e.key === 'ArrowDown') { e.preventDefault(); if (cursor < history.length - 1) { cursor++; input.value = history[cursor]; } else { cursor = history.length; input.value = ''; } }
      else if (e.key === 'Tab') { e.preventDefault(); complete(); }
      else if (e.key === 'Escape' || (e.key === '`' && !input.value)) { e.preventDefault(); close(); }
      else if (e.key === 'l' && e.ctrlKey) { e.preventDefault(); commands.clear(); }
    });
    closeBtn.addEventListener('click', close);
    root.addEventListener('mousedown', function (e) { if (e.target === root) close(); });
    panel.addEventListener('mouseup', function () { if (!window.getSelection || !String(window.getSelection())) input.focus(); });

    function open() {
      root.hidden = false;
      doc.documentElement.classList.add('yx-overlay-open');
      if (!booted) {
        booted = true;
        print('yxsh 0.1 — type `help` to look around, Tab to complete, Esc to leave.', 'is-dim');
      }
      setTimeout(function () { input.focus(); }, 0);
    }
    function close() {
      root.hidden = true;
      doc.documentElement.classList.remove('yx-overlay-open');
    }
    return { open: open, close: close, isOpen: function () { return !root.hidden; } };
  }

  function pad(s, n) { s = String(s); while (s.length < n) s += ' '; return s; }

  function openTerminal() {
    if (!terminal) terminal = buildTerminal();
    if (palette && palette.isOpen()) palette.close();
    terminal.open();
  }

  /* ------------------------------------------------------------------ */
  /* Shiba desk pet                                                      */
  /* ------------------------------------------------------------------ */

  var PET_OFF_KEY = 'yx-pet-off';
  var PET_SVG = '' +
    '<svg viewBox="0 0 96 72" aria-hidden="true">' +
    '<g class="yx-pet__tail"><path d="M70 38c10-4 14-14 9-20-4-5-11-2-10 4 1 4 5 4 6 1" fill="none" stroke="#d9873a" stroke-width="7" stroke-linecap="round"/></g>' +
    '<ellipse cx="48" cy="44" rx="25" ry="15" fill="#e0913f"/>' +
    '<ellipse cx="42" cy="50" rx="15" ry="8" fill="#fbe9d0"/>' +
    '<g class="yx-pet__legs" fill="#e0913f">' +
    '<rect class="yx-pet__leg yx-pet__leg--a" x="30" y="52" width="7" height="14" rx="3.5"/>' +
    '<rect class="yx-pet__leg yx-pet__leg--b" x="40" y="53" width="7" height="13" rx="3.5"/>' +
    '<rect class="yx-pet__leg yx-pet__leg--b" x="56" y="52" width="7" height="14" rx="3.5"/>' +
    '<rect class="yx-pet__leg yx-pet__leg--a" x="64" y="52" width="7" height="14" rx="3.5"/>' +
    '</g>' +
    '<g class="yx-pet__head">' +
    '<path d="M10 16 L16 2 L25 13 Z" fill="#d9873a"/><path d="M13 14 L16 6 L21 13 Z" fill="#f5c8a0"/>' +
    '<path d="M34 13 L42 2 L45 17 Z" fill="#d9873a"/><path d="M37 13 L42 6 L43 15 Z" fill="#f5c8a0"/>' +
    '<ellipse cx="27" cy="27" rx="19" ry="16" fill="#e0913f"/>' +
    '<path d="M11 31c3 9 9 13 16 13s13-4 16-13c-5 3-10 2-16 2s-11 1-16-2z" fill="#fbe9d0"/>' +
    '<ellipse cx="15" cy="21" rx="3" ry="1.6" fill="#fbe9d0"/><ellipse cx="38" cy="21" rx="3" ry="1.6" fill="#fbe9d0"/>' +
    '<g class="yx-pet__eyes"><circle cx="19" cy="26" r="2.4" fill="#2b2118"/><circle cx="35" cy="26" r="2.4" fill="#2b2118"/></g>' +
    '<path class="yx-pet__closed" d="M16.5 26.5q2.5 2 5 0M32.5 26.5q2.5 2 5 0" stroke="#2b2118" stroke-width="1.6" fill="none" stroke-linecap="round"/>' +
    '<ellipse cx="27" cy="32" rx="3.2" ry="2.3" fill="#2b2118"/>' +
    '<path d="M24 36q3 3 6 0" stroke="#2b2118" stroke-width="1.4" fill="none" stroke-linecap="round"/>' +
    '<ellipse cx="13" cy="33" rx="3" ry="1.8" fill="#f2a08a" opacity=".7"/><ellipse cx="41" cy="33" rx="3" ry="1.8" fill="#f2a08a" opacity=".7"/>' +
    '</g>' +
    '<text class="yx-pet__zzz" x="50" y="12" font-size="11" fill="#6657c8">z z</text>' +
    '</svg>';

  var PET_LINES = [
    '汪！按 ` 可以打开终端。',
    'Ctrl / ⌘ + K 可以搜索全站。',
    '今天喝水了吗？大睡大水理论了解一下。',
    'I approve of this KV cache. 10/10 would compress.',
    '要不要去 /play/gpu-queue/ 排个队？',
    'Token 剪枝演示在 /playground/。',
    '我是一只没有 GPU 的柴犬。',
    '摸摸头可以提升 0.3 个百分点。',
    'Woof. That means "nice homepage".',
    '双击我，我就去睡觉。'
  ];

  var pet = (function () {
    var root = null;
    var state = { x: 0, target: 0, dir: 1, sleeping: false, raf: 0, lastMove: 0, bubbleTimer: 0, line: 0, pats: 0 };

    function create() {
      var bubble = el('div', { 'class': 'yx-pet__bubble', role: 'status', hidden: '' });
      var dog = el('button', { type: 'button', 'class': 'yx-pet__dog', 'aria-label': '柴犬桌宠：点击和它说话，双击让它睡觉', html: PET_SVG });
      var close = el('button', { type: 'button', 'class': 'yx-pet__close', 'aria-label': '收起柴犬', title: '收起（终端输入 pet 可以叫回来）', text: '×' });
      root = el('div', { 'class': 'yx-pet' }, [bubble, dog, close]);
      doc.body.appendChild(root);
      state.x = window.innerWidth - 140;
      state.target = state.x;
      place();

      var clickTimer = 0;
      dog.addEventListener('click', function () {
        clearTimeout(clickTimer);
        clickTimer = setTimeout(function () {
          if (state.sleeping) { wake(); say('……醒了醒了。'); return; }
          state.pats++;
          say(state.pats === 7 ? '你已经摸了我 7 次了，这是一个 lucky number。' : PET_LINES[state.line++ % PET_LINES.length]);
          root.classList.remove('is-happy'); void root.offsetWidth; root.classList.add('is-happy');
        }, 220);
      });
      dog.addEventListener('dblclick', function (e) {
        e.preventDefault();
        clearTimeout(clickTimer);
        if (state.sleeping) wake(); else sleep();
      });
      close.addEventListener('click', function () { hide(true); });

      if (!reduceMotion) {
        doc.addEventListener('mousemove', function (e) {
          state.lastMove = Date.now();
          if (state.sleeping) return;
          state.target = Math.max(8, Math.min(window.innerWidth - 104, e.clientX - 48));
        }, { passive: true });
        state.raf = requestAnimationFrame(tick);
      }
      window.addEventListener('resize', function () {
        state.target = Math.min(state.target, window.innerWidth - 104);
        state.x = Math.min(state.x, window.innerWidth - 104);
        place();
      });
      setTimeout(function () { if (root && !state.sleeping) say(PET_LINES[state.line++]); }, 2400);
    }

    function tick() {
      if (!root) return;
      var dx = state.target - state.x;
      var walking = Math.abs(dx) > 4 && !state.sleeping;
      if (walking) {
        state.dir = dx > 0 ? 1 : -1;
        state.x += Math.max(-2.6, Math.min(2.6, dx * 0.04));
        place();
      }
      root.classList.toggle('is-walking', walking);
      if (!state.sleeping && state.lastMove && Date.now() - state.lastMove > 45000) sleep();
      state.raf = requestAnimationFrame(tick);
    }

    function place() {
      root.style.transform = 'translateX(' + Math.round(state.x) + 'px)';
      root.classList.toggle('is-left', state.dir < 0);
    }

    function say(text) {
      var bubble = root.querySelector('.yx-pet__bubble');
      bubble.textContent = text;
      bubble.hidden = false;
      clearTimeout(state.bubbleTimer);
      state.bubbleTimer = setTimeout(function () { bubble.hidden = true; }, 3600);
    }
    function sleep() { state.sleeping = true; root.classList.add('is-sleeping'); root.classList.remove('is-walking'); }
    function wake() { state.sleeping = false; state.lastMove = Date.now(); root.classList.remove('is-sleeping'); }

    function show() {
      store(PET_OFF_KEY, null);
      if (!root) create(); else root.hidden = false;
    }
    function hide(remember) {
      if (remember) store(PET_OFF_KEY, '1');
      if (root) root.hidden = true;
    }
    return {
      init: function () {
        var onHome = doc.body.classList.contains('home-profile') || window.location.pathname === '/';
        if (onHome && store(PET_OFF_KEY) !== '1') create();
      },
      toggle: function () {
        if (root && !root.hidden) { hide(true); return false; }
        show();
        return true;
      }
    };
  })();

  /* ------------------------------------------------------------------ */
  /* Wiring                                                              */
  /* ------------------------------------------------------------------ */

  function addMastheadButton() {
    var nav = doc.querySelector('.masthead__menu');
    if (!nav || doc.querySelector('.yx-search-btn')) return;
    var mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
    var btn = el('button', { type: 'button', 'class': 'yx-search-btn', 'aria-label': '站内搜索', title: '搜索（' + (mac ? '⌘' : 'Ctrl') + '+K），按 ` 打开终端' }, [
      el('span', { 'class': 'yx-search-btn__icon', 'aria-hidden': 'true', html: '<svg viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/></svg>' }),
      el('kbd', { text: (mac ? '⌘' : 'Ctrl ') + 'K' })
    ]);
    btn.addEventListener('click', function () { openPalette(); });
    nav.appendChild(btn);
  }

  doc.addEventListener('keydown', function (e) {
    if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.key === 'k' || e.key === 'K')) {
      e.preventDefault();
      if (palette && palette.isOpen()) palette.close(); else openPalette();
      return;
    }
    if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === '`' || e.key === '·') {
      e.preventDefault();
      if (terminal && terminal.isOpen()) terminal.close(); else openTerminal();
    } else if (e.key === '/' && !(terminal && terminal.isOpen())) {
      e.preventDefault();
      openPalette();
    }
  });

  doc.addEventListener('click', function (e) {
    var trigger = e.target.closest && e.target.closest('[data-yx-open]');
    if (!trigger) return;
    e.preventDefault();
    if (trigger.getAttribute('data-yx-open') === 'terminal') openTerminal(); else openPalette();
  });

  function init() {
    addMastheadButton();
    pet.init();
    if (window.location.hash === '#terminal') openTerminal();
    else if (window.location.hash === '#search') openPalette();
  }

  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', init);
  else init();

  window.yxExtras = { openPalette: openPalette, openTerminal: openTerminal, _score: score, _search: search };
})();
