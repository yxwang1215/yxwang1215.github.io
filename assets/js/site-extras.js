/* Site extras: ⌘K search palette, a backtick terminal, and a shiba desk pet.
   Everything is client-side and lazy: the search index is fetched on first use. */
(function () {
  'use strict';

  // Pages under /interview/ are deliberately anonymous: the terminal still opens,
  // but without the commands, the prompt and the palette that name who runs the site.
  var ANON = window.YX_ANON === true;
  var SHELL_USER = ANON ? 'guest@llm-prep' : 'guest@yxwang';
  var SHELL_PROMPT = SHELL_USER + ':~$';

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
    { title: 'LLM 手撕 OJ', url: '/interview/oj/', kind: 'page', text: 'oj online judge 刷题 判题 手撕 softmax attention rope dpo grpo adamw leetcode 代码' },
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
    dog: '/dog/', hogwarts: '/hogwarts/', playground: '/playground/', game: '/play/gpu-queue/', interview: '/interview/', oj: '/interview/oj/'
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

  var SITE = window.YX_SITE || {};
  // Supplied by scripts.html on every page that has an identity; left empty on the
  // anonymous ones, where these commands are removed anyway.
  var LINKS = {
    cv: SITE.cv || '',
    github: SITE.github ? 'https://github.com/' + SITE.github : '',
    scholar: SITE.scholar || '',
    email: SITE.email || ''
  };
  var THEMES = ['default', 'dracula', 'matrix', 'solarized', 'paper'];
  var TERM_THEME_KEY = 'yx-term-theme';
  var TERM_HIST_KEY = 'yx-term-history';
  var CAT_FILES = ['about', 'now', 'secrets.txt'];

  var MAN = {
    help: 'list the everyday commands',
    ls: 'list every section of the site',
    tree: 'draw the site map',
    cd: 'cd <section> — jump to a section (Tab completes)',
    open: 'open <query> — jump to the best search hit',
    search: 'search <query> — list search hits',
    cat: 'cat about | now | secrets.txt',
    journal: 'latest journal entries',
    contact: 'show the email address and copy it',
    cv: 'open the CV (PDF) in a new tab',
    github: 'open GitHub in a new tab',
    scholar: 'open Google Scholar in a new tab',
    share: 'copy the link of this page',
    theme: 'theme [default | dracula | matrix | solarized | paper] — remembered by your browser',
    train: 'train [steps] — launch a (fake) training run. Ctrl+C to kill it',
    sl: 'a shiba runs across the screen',
    shibasay: 'shibasay <text> — the shiba says it',
    pet: 'summon or dismiss the shiba desk pet',
    treat: 'give the shiba a treat',
    fortune: 'one line of research wisdom',
    neofetch: 'system info, shiba edition',
    'nvidia-smi': 'check the (imaginary) GPUs',
    uname: 'which OS you are browsing from',
    uptime: 'how long this tab has been open',
    history: 'history [-c] — show or clear past commands (kept in your browser)',
    secrets: 'you found it',
    clear: 'clear the screen (also Ctrl+L, cls)',
    exit: 'close the terminal (also Esc)'
  };

  var SECRETS = [
    'Things the help page does not tell you',
    '  sudo make me a sandwich      sudo rm -rf /      cat .env',
    '  vim   emacs   rm   ping   ipconfig   matrix',
    '  train 300                    (watch the loss; sometimes it goes NaN)',
    '  sl                           shibasay 你好',
    '  cmd1 ; cmd2   or   cmd1 && cmd2      run several commands',
    '  Windows muscle memory works too: cls  dir  type  ver',
    '',
    'Outside the terminal',
    '  ⌘K / Ctrl+K or /   search the whole site',
    '  click the shiba for advice; the 7th pat is special',
    '  double-click it to put it to sleep; it also naps after 45 s of stillness',
    '  add #terminal or #search to any URL to open them directly'
  ];

  function detectOS() {
    var ua = navigator.userAgent || '';
    if (/Windows/.test(ua)) return 'Windows';
    if (/iPhone|iPad|iPod/.test(ua)) return 'iOS';
    if (/Android/.test(ua)) return 'Android';
    if (/Mac/.test(ua)) return 'macOS';
    if (/CrOS/.test(ua)) return 'ChromeOS';
    if (/Linux/.test(ua)) return 'Linux';
    return 'somewhere nice';
  }
  var PAGE_START = Date.now();

  function repeat(ch, n) { var r = ''; while (n-- > 0) r += ch; return r; }
  function textWidth(t) {
    var w = 0;
    for (var i = 0; i < t.length; i++) w += t.charCodeAt(i) > 0x2e7f ? 2 : 1;
    return w;
  }
  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    return new Promise(function (resolve, reject) {
      var ta = el('textarea', { style: 'position:fixed;left:-9999px;top:0', readonly: '' });
      ta.value = text;
      doc.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = doc.execCommand('copy'); } catch (e) { ok = false; }
      doc.body.removeChild(ta);
      if (ok) resolve(); else reject(new Error('copy failed'));
    });
  }
  function isBacktick(e) {
    return e.key === '`' || e.key === '·' || (e.code === 'Backquote' && !e.shiftKey && (e.key === 'Dead' || e.key === 'Unidentified'));
  }

  function buildTerminal() {
    var out = el('div', { 'class': 'yx-term__out', 'aria-live': 'polite' });
    var prompt = el('span', { 'class': 'yx-term__prompt', text: SHELL_PROMPT });
    var input = el('input', { 'class': 'yx-term__input', 'aria-label': '终端输入', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off' });
    var line = el('label', { 'class': 'yx-term__line' }, [prompt, input]);
    var closeBtn = el('button', { 'class': 'yx-term__close', type: 'button', 'aria-label': '关闭终端', text: '×' });
    var bar = el('div', { 'class': 'yx-term__bar' }, [
      el('span', { 'class': 'yx-term__dots', 'aria-hidden': 'true', html: '<i></i><i></i><i></i>' }),
      el('span', { 'class': 'yx-term__title', text: (ANON ? 'llm-prep' : 'yxwang') + ' — zsh — 80×24' }),
      closeBtn
    ]);
    var body = el('div', { 'class': 'yx-term__body' }, [out, line]);
    var panel = el('div', { 'class': 'yx-term__panel', role: 'dialog', 'aria-label': '终端' }, [bar, body]);
    var root = el('div', { 'class': 'yx-term', hidden: '' }, [panel]);
    doc.body.appendChild(root);

    var history = [];
    try { history = JSON.parse(store(TERM_HIST_KEY) || '[]') || []; } catch (e) { history = []; }
    var cursor = history.length;
    var cwd = '~';
    var booted = false;
    var job = null;

    function applyTheme(name) {
      if (name && name !== 'default') root.setAttribute('data-theme', name);
      else root.removeAttribute('data-theme');
    }
    applyTheme(store(TERM_THEME_KEY));

    function saveHistory() { store(TERM_HIST_KEY, JSON.stringify(history.slice(-100))); }
    function stopJob(note) {
      if (!job) return false;
      job.stop();
      job = null;
      if (note) print(note, 'is-dim');
      return true;
    }
    function startJob(intervalMs, frame) {
      stopJob();
      var id = setInterval(function () { if (frame() === false) { clearInterval(id); if (job && job.id === id) job = null; } }, intervalMs);
      job = { id: id, stop: function () { clearInterval(id); } };
    }
    function cols() { return Math.max(30, Math.floor((body.clientWidth - 32) / 8.2)); }
    function openExternal(label, url) {
      if (!url) { print('not available here', 'is-err'); return; }
      printLink(label + '  ↗', url);
      window.open(url, '_blank', 'noopener');
    }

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
          '  tree               site map',
          '  contact | cv | github | scholar | share',
          '  theme <name>       default dracula matrix solarized paper',
          '  train | sl | shibasay <text>',
          '  pet | treat        summon the shiba / give it a treat',
          '  game | playground  the fun bits',
          '  interview | oj     LLM interview handbook / online judge',
          '  man <command>      what a command does',
          '  clear | exit'
        ].join('\n'));
        print('psst… try `secrets`', 'is-dim');
      },
      ls: function () {
        print(Object.keys(ROUTES).map(function (k) { return k + '/'; }).join('  '), 'is-accent');
      },
      cd: function (args) {
        var target = (args[0] || '').replace(/\/$/, '').replace(/^~\/?/, '').toLowerCase();
        if (!target || target === '~' || target === '..') { cwd = '~'; prompt.textContent = SHELL_PROMPT; return; }
        if (ROUTES[target]) { print('→ ' + ROUTES[target], 'is-dim'); setTimeout(function () { go(ROUTES[target]); }, 260); return; }
        print('cd: no such file or directory: ' + args[0] + '  (try ls)', 'is-err');
      },
      open: function (args) { find(args.join(' '), true); },
      search: function (args) { find(args.join(' '), false); },
      cat: function (args) {
        var what = (args[0] || '').toLowerCase();
        if (what === 'about' || what === 'about.md') {
          print(SITE.bio || 'See the About section → cd about');
        } else if (what === 'now' || what === 'now.md') {
          print('See what I am up to right now → cd now');
        } else if (what === 'secrets' || what === 'secrets.txt') {
          commands.secrets();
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
          '   /\\_/\\      ' + SHELL_USER + '.top',
          '  ( o.o )     ----------------',
          '   > ^ <      OS: Jekyll on GitHub Pages',
          '  /|   |\\     Host: ' + window.location.host,
          ' (_|   |_)    Shell: yxsh 0.2 · ' + detectOS(),
          '              Research: efficient MLLMs, KV cache',
          '              Uptime: ' + (SITE.since || 'since you pressed `'),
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
      oj: function () { go(ROUTES.oj); },
      sudo: function (args) {
        var cmd = args.join(' ');
        if (/rm\s+-rf/.test(cmd)) print('sudo: permission denied. Also, the CephFS thanks you for not doing that.', 'is-err');
        else if (/make me a sandwich/.test(cmd)) print('Okay. 🥪', 'is-accent');
        else print('guest is not in the sudoers file. This incident will be reported to the shiba.', 'is-err');
      },
      rm: function () { print('rm: refusing to remove anything on a homepage.', 'is-err'); },
      vim: function () { print('You are now stuck in vim. Just kidding — type exit.', 'is-dim'); },
      emacs: function () { commands.vim(); },
      history: function (args) {
        if (args[0] === '-c') { history = []; cursor = 0; saveHistory(); print('history cleared', 'is-dim'); return; }
        history.forEach(function (h, i) { print(pad(String(i + 1), 4) + h); });
      },
      secrets: function () { print(SECRETS.join('\n'), 'is-accent'); },
      man: function (args) {
        var name = (args[0] || '').toLowerCase();
        if (!name) { commands.help(); return; }
        if (MAN[name]) print(name + ' — ' + MAN[name]);
        else if (commands[name]) print(name + ' — no manual entry. Some things are better discovered.', 'is-dim');
        else print('No manual entry for ' + args[0], 'is-err');
      },
      tree: function () {
        var groups = [
          ['home', ['about', 'works', 'experience', 'awards']],
          ['writing', ['journal', 'research', 'journey', 'memories', 'now']],
          ['tools', ['tools', 'tests', 'resources', 'navigation']],
          ['interview', ['interview', 'oj']],
          ['fun', ['playground', 'game', 'dog', 'hogwarts']]
        ];
        var lines = ['~'];
        groups.forEach(function (g, gi) {
          var lastG = gi === groups.length - 1;
          lines.push((lastG ? '└── ' : '├── ') + g[0] + '/');
          g[1].forEach(function (k, ki) {
            lines.push((lastG ? '    ' : '│   ') + (ki === g[1].length - 1 ? '└── ' : '├── ') + pad(k, 12) + ROUTES[k]);
          });
        });
        print(lines.join('\n'), 'is-accent');
        print('cd <name> to go there', 'is-dim');
      },
      contact: function () {
        printLink(LINKS.email, 'mailto:' + LINKS.email);
        copyText(LINKS.email).then(function () { print('(copied to clipboard)', 'is-dim'); }, function () {});
      },
      cv: function () { openExternal('CV (PDF)', LINKS.cv); },
      github: function () { openExternal('github.com/' + SITE.github, LINKS.github); },
      scholar: function () { openExternal('Google Scholar', LINKS.scholar); },
      share: function () {
        var url = window.location.href.replace(/#terminal$/, '');
        copyText(url).then(function () { print('copied: ' + url, 'is-dim'); }, function () { print(url); });
      },
      theme: function (args) {
        var name = (args[0] || '').toLowerCase();
        if (!name) {
          var cur = store(TERM_THEME_KEY) || 'default';
          print(THEMES.map(function (t) { return (t === cur ? '* ' : '  ') + t; }).join('\n'));
          print('usage: theme <name>', 'is-dim');
          return;
        }
        if (THEMES.indexOf(name) < 0) { print('theme: unknown theme ' + args[0] + '  (try: ' + THEMES.join(' ') + ')', 'is-err'); return; }
        store(TERM_THEME_KEY, name === 'default' ? null : name);
        applyTheme(name);
        print('theme → ' + name, 'is-accent');
      },
      matrix: function () { commands.theme(['matrix']); print('Wake up, Neo… (theme default to go back)', 'is-dim'); },
      train: function (args) {
        var total = Math.max(20, Math.min(1000, parseInt(args[0], 10) || 200));
        var loss = 2.6 + Math.random() * 0.5;
        var step = 0;
        var nanAt = Math.random() < 0.15 ? Math.floor(total * (0.4 + Math.random() * 0.4)) : -1;
        print('launching run yx-' + Math.random().toString(36).slice(2, 7) + ' on 8×A800 (imaginary)…', 'is-dim');
        var row = print('');
        function render() {
          var w = 24, n = Math.round(w * step / total);
          row.textContent = 'step ' + pad(step + '/' + total, 10) + '[' + repeat('█', n) + repeat('░', w - n) + ']  loss ' + (isNaN(loss) ? 'nan  ' : loss.toFixed(3));
        }
        function finish() {
          if (isNaN(loss)) {
            row.className = 'yx-term__row is-err';
            print('loss went NaN at step ' + step + '. Have you tried lowering the learning rate?', 'is-err');
            return;
          }
          var acc = (58 + Math.random() * 6).toFixed(1);
          print('done. eval acc ' + acc + ' (+0.3 over baseline, p = 0.49). Run more seeds.', 'is-accent');
        }
        function tick() {
          step = Math.min(total, step + Math.max(1, Math.round(total / 40)));
          if (nanAt > 0 && step >= nanAt) loss = NaN;
          else loss = Math.max(0.05, loss * (0.93 + Math.random() * 0.04) + (Math.random() - 0.5) * 0.04);
          render();
          if (isNaN(loss) || step >= total) { finish(); return false; }
        }
        render();
        if (reduceMotion) { while (tick() !== false) {} return; }
        startJob(110, tick);
      },
      sl: function () {
        var frames = [
          ['  /\\_/\\', ' ( o.o )_______', '  > ω <        )~', '   /\\ /\\  /\\ /\\'],
          ['  /\\_/\\', ' ( o.o )_______', '  > ω <        )~', '   || ||  || ||']
        ];
        var width = cols();
        var art = frames[0];
        var artW = 18;
        var block = print('', 'is-accent');
        var x = width;
        function draw(f) {
          block.textContent = f.map(function (line) {
            var padded = x >= 0 ? repeat(' ', x) + line : line.slice(-x);
            return padded.slice(0, width);
          }).join('\n');
        }
        if (reduceMotion) { x = 2; draw(art); return; }
        startJob(45, function () {
          x -= 1;
          draw(frames[(x >> 1) & 1]);
          if (x < -artW) { block.textContent = ''; print('汪！', 'is-accent'); return false; }
        });
      },
      shibasay: function (args) {
        var text = args.join(' ') || 'Woof.';
        var max = 34, linesOut = [], cur = '', curW = 0;
        for (var i = 0; i < text.length; i++) {
          var ch = text[i], cw = textWidth(ch);
          if (curW + cw > max) { linesOut.push(cur); cur = ''; curW = 0; if (ch === ' ') continue; }
          cur += ch; curW += cw;
        }
        if (cur) linesOut.push(cur);
        var w = 0;
        linesOut.forEach(function (l) { w = Math.max(w, textWidth(l)); });
        var box = [' ' + repeat('_', w + 2)];
        linesOut.forEach(function (l, i2) {
          var left = linesOut.length === 1 ? '<' : i2 === 0 ? '/' : i2 === linesOut.length - 1 ? '\\' : '|';
          var right = linesOut.length === 1 ? '>' : i2 === 0 ? '\\' : i2 === linesOut.length - 1 ? '/' : '|';
          box.push(left + ' ' + l + repeat(' ', w - textWidth(l)) + ' ' + right);
        });
        box.push(' ' + repeat('-', w + 2));
        box.push('        \\   /\\_/\\', '         \\ ( o.o )', '            > ω <   ~');
        print(box.join('\n'));
      },
      treat: function () {
        pet.treat();
        print('🍖 delivered. The shiba is very pleased.', 'is-dim');
      },
      uname: function (args) {
        var os = detectOS();
        print(args[0] === '-a' ? 'yxsh 0.2 ' + window.location.host + ' ' + os + ' ' + (navigator.language || '') + ' shiba-powered' : os);
      },
      uptime: function () {
        var s = Math.floor((Date.now() - PAGE_START) / 1000);
        print('up ' + Math.floor(s / 60) + ' min ' + (s % 60) + ' s on this tab, 1 shiba, load average: 0.42 0.42 0.42');
      },
      ping: function (args) {
        var host = args[0] || 'shiba';
        print('PING ' + host + ': 64 bytes, time=0.1 ms — pong. (The shiba fetched it.)');
      },
      ipconfig: function () { print('IPv4 Address . . . : 127.0.0.1\nThere is no place like 127.0.0.1.'); },
      clear: function () { out.innerHTML = ''; },
      exit: function () { close(); }
    };
    commands['?'] = commands.help;
    commands.dir = commands.ls;
    commands.q = commands.exit;
    commands.quit = commands.exit;
    commands.cls = commands.clear;
    commands.type = commands.cat;
    commands.ver = function () { print('yxsh 0.2 — running on ' + detectOS()); };
    commands.ifconfig = commands.ipconfig;
    commands.email = commands.contact;
    commands.resume = commands.cv;
    commands.cowsay = commands.shibasay;

    // Anonymous pages: no owner, no index of the personal side of the site.
    if (ANON) {
      ['ls', 'dir', 'cd', 'tree', 'open', 'search', 'cat', 'type', 'journal',
       'whoami', 'contact', 'email', 'cv', 'resume', 'github', 'scholar',
       'game', 'playground'].forEach(function (name) {
        delete commands[name];
        delete MAN[name];
      });
      commands.help = function () {
        print([
          'Available commands',
          '  interview | oj     the handbook / the online judge',
          '  date | fortune | neofetch | nvidia-smi | uname | uptime',
          '  theme <name>       default dracula matrix solarized paper',
          '  train | sl | shibasay <text>',
          '  pet | treat        summon the shiba / give it a treat',
          '  share              copy the link of this page',
          '  history | man <command>',
          '  clear | exit'
        ].join('\n'));
        print('psst… try `secrets`', 'is-dim');
      };
      commands['?'] = commands.help;
    }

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
      print((cwd === '~' ? SHELL_PROMPT + ' ' : '') + text, 'is-echo');
      if (!text) return;
      stopJob();
      if (history[history.length - 1] !== text) history.push(text);
      cursor = history.length;
      saveHistory();
      text.split(/\s*(?:;|&&)\s*/).forEach(function (piece) {
        if (!piece) return;
        var parts = piece.split(/\s+/);
        var name = parts[0].toLowerCase();
        var fn = commands[name];
        if (fn) fn(parts.slice(1));
        else if (ROUTES[name]) commands.cd([name]);
        else print('yxsh: command not found: ' + parts[0] + '   (type help)', 'is-err');
      });
    }

    function complete() {
      var value = input.value;
      var parts = value.split(/\s+/);
      var head = parts[0].toLowerCase();
      var pool = parts.length === 1 ? Object.keys(commands)
        : head === 'man' ? Object.keys(MAN)
        : head === 'theme' ? THEMES
        : (head === 'cat' || head === 'type') ? CAT_FILES
        : Object.keys(ROUTES);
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
      else if (e.key === 'Escape') { e.preventDefault(); if (!stopJob('^C')) close(); }
      else if (isBacktick(e) && !input.value) { e.preventDefault(); close(); }
      else if ((e.key === 'l' || e.key === 'L') && e.ctrlKey) { e.preventDefault(); commands.clear(); }
      else if ((e.key === 'u' || e.key === 'U') && e.ctrlKey) { e.preventDefault(); input.value = ''; }
      else if ((e.key === 'c' || e.key === 'C') && e.ctrlKey && !e.shiftKey && input.selectionStart === input.selectionEnd && !String(window.getSelection ? window.getSelection() : '')) {
        e.preventDefault();
        if (!stopJob('^C')) { print(SHELL_PROMPT + ' ' + input.value + '^C', 'is-echo'); input.value = ''; }
      }
    });
    closeBtn.addEventListener('click', close);
    root.addEventListener('mousedown', function (e) { if (e.target === root) close(); });
    panel.addEventListener('mouseup', function () { if (!window.getSelection || !String(window.getSelection())) input.focus(); });

    function open() {
      root.hidden = false;
      doc.documentElement.classList.add('yx-overlay-open');
      if (!booted) {
        booted = true;
        print('yxsh 0.2 — type `help` to look around, Tab to complete, Esc to leave.', 'is-dim');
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
    '<defs><linearGradient id="yxpet-fur" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ee9f50"/><stop offset="1" stop-color="#d3742e"/></linearGradient></defs>' +
    '<ellipse cx="50" cy="68.6" rx="29" ry="2.6" fill="#3c2814" opacity=".12"/>' +
    '<g class="yx-pet__tail" stroke-linecap="round" fill="none">' +
    '<path d="M73 35C78 27 86 24 86 17C86 10 77 9 75 15C73 20 79 23 81 19" stroke="#a65a26" stroke-width="9.6"/>' +
    '<path d="M73 35C78 27 86 24 86 17C86 10 77 9 75 15C73 20 79 23 81 19" stroke="url(#yxpet-fur)" stroke-width="7.4"/>' +
    '<path d="M77.5 12.5C75.2 16.5 78.2 21 81 19" stroke="#fbeedd" stroke-width="2.6"/>' +
    '</g>' +
    '<g stroke="#a65a26" stroke-width="1.1">' +
    '<g class="yx-pet__leg yx-pet__leg--b"><rect x="41" y="49" width="7" height="17" rx="3.5" fill="#c86d2c"/><rect x="41" y="60.5" width="7" height="5.5" rx="2.8" fill="#eadcc6" stroke="none"/></g>' +
    '<g class="yx-pet__leg yx-pet__leg--a"><rect x="70" y="49" width="7" height="17" rx="3.5" fill="#c86d2c"/><rect x="70" y="60.5" width="7" height="5.5" rx="2.8" fill="#eadcc6" stroke="none"/></g>' +
    '<path d="M34 36C38 30 50 30 60 31C72 32 80 36 80 45C80 53 74 58 64 58L42 58C34 58 30 52 30 45C30 41 31 38 34 36Z" fill="url(#yxpet-fur)"/>' +
    '</g>' +
    '<path d="M31 40C29 48 32 56 40 58C38 52 37 45 39 38Z" fill="#fbeedd"/>' +
    '<path d="M38 55Q52 60.5 69 55.5Q61 58.4 52 58.4Q44 58.4 38 55Z" fill="#fbeedd"/>' +
    '<g stroke="#a65a26" stroke-width="1.1">' +
    '<g class="yx-pet__leg yx-pet__leg--a"><rect x="33" y="50" width="7.4" height="16.5" rx="3.7" fill="url(#yxpet-fur)"/><rect x="33" y="60.6" width="7.4" height="5.9" rx="3" fill="#fbeedd"/></g>' +
    '<g class="yx-pet__leg yx-pet__leg--b"><rect x="61" y="50" width="7.4" height="16.5" rx="3.7" fill="url(#yxpet-fur)"/><rect x="61" y="60.6" width="7.4" height="5.9" rx="3" fill="#fbeedd"/></g>' +
    '</g>' +
    '<g class="yx-pet__head">' +
    '<g stroke="#a65a26" stroke-width="1.1" stroke-linejoin="round">' +
    '<path d="M9 22C9 14 11 7 14 3C18 5 23 9 26 13Z" fill="url(#yxpet-fur)"/>' +
    '<path d="M24 13C27 9 32 5 36 3C39 7 41 14 41 22Z" fill="url(#yxpet-fur)"/>' +
    '<path d="M25 11.5C36 11.5 43 18 43 27C43 30 44.5 32 45 34C42 35 41 38 38 40C34 43 29 43.5 25 43.5C21 43.5 16 43 12 40C9 38 8 35 5 34C5.5 32 7 30 7 27C7 18 14 11.5 25 11.5Z" fill="url(#yxpet-fur)"/>' +
    '</g>' +
    '<path d="M12.2 17C12.2 12.5 13.4 9.5 14.8 7.2C17.2 8.8 19.6 10.8 21.4 13Z" fill="#f7d4b4"/>' +
    '<path d="M28.6 13C30.4 10.8 32.8 8.8 35.2 7.2C36.6 9.5 37.8 12.5 37.8 17Z" fill="#f7d4b4"/>' +
    '<path d="M7.6 30C10 33 12 34.5 17 34C20 33.5 22 30.6 25 30.6C28 30.6 30 33.5 33 34C38 34.5 40 33 42.4 30C43 32 44.5 33 45 34C42 35 41 38 38 40C34 43 29 43.5 25 43.5C21 43.5 16 43 12 40C9 38 8 35 5 34C5.5 33 7 32 7.6 30Z" fill="#fbeedd"/>' +
    '<ellipse cx="16.6" cy="19.4" rx="2.5" ry="1.4" fill="#fbeedd" transform="rotate(-12 16.6 19.4)"/>' +
    '<ellipse cx="33.4" cy="19.4" rx="2.5" ry="1.4" fill="#fbeedd" transform="rotate(12 33.4 19.4)"/>' +
    '<ellipse cx="11.6" cy="32.4" rx="2.8" ry="1.6" fill="#f29a87" opacity=".55"/><ellipse cx="38.4" cy="32.4" rx="2.8" ry="1.6" fill="#f29a87" opacity=".55"/>' +
    '<g class="yx-pet__eyes"><ellipse cx="17" cy="25.6" rx="2.5" ry="2.9" fill="#2a1d14"/><ellipse cx="33" cy="25.6" rx="2.5" ry="2.9" fill="#2a1d14"/>' +
    '<circle cx="16.1" cy="24.5" r=".95" fill="#fff"/><circle cx="32.1" cy="24.5" r=".95" fill="#fff"/></g>' +
    '<path class="yx-pet__closed" d="M14.5 26Q17 28.3 19.5 26M30.5 26Q33 28.3 35.5 26" stroke="#2a1d14" stroke-width="1.5" fill="none" stroke-linecap="round"/>' +
    '<path class="yx-pet__tongue" d="M23.5 37.2Q25 42 26.5 37.2Z" fill="#ee7a7a"/>' +
    '<path d="M22.3 31.6Q25 30.2 27.7 31.6Q27.4 34 25 34.6Q22.6 34 22.3 31.6Z" fill="#2a1d14"/>' +
    '<ellipse cx="24.1" cy="31.7" rx=".9" ry=".45" fill="#fff" opacity=".55"/>' +
    '<path d="M25 34.6V36.1M22 36Q23.5 38.3 25 36.1Q26.5 38.3 28 36" stroke="#2a1d14" stroke-width="1.25" fill="none" stroke-linecap="round" stroke-linejoin="round"/>' +
    '<path d="M14.5 41.4Q25 47.2 35.5 41.4" stroke="#6657c8" stroke-width="3" fill="none" stroke-linecap="round"/>' +
    '<circle cx="25" cy="46.4" r="2.1" fill="#f2c14e" stroke="#c99a2e" stroke-width=".6"/>' +
    '</g>' +
    '</svg>' +
    '<span class="yx-pet__zzz" aria-hidden="true">z<small>z</small></span>';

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
          clearTimeout(state.happyTimer); state.happyTimer = setTimeout(function () { root.classList.remove('is-happy'); }, 1400);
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
      treat: function () {
        show();
        if (state.sleeping) wake();
        say('🍖 谢谢！尾巴已经摇到 120 Hz 了。');
        root.classList.remove('is-happy'); void root.offsetWidth; root.classList.add('is-happy');
        clearTimeout(state.happyTimer); state.happyTimer = setTimeout(function () { root.classList.remove('is-happy'); }, 1400);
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
    // The palette searches the whole site, personal pages included, so it stays
    // off where the identity does; the terminal opens everywhere.
    if (!ANON && (e.metaKey || e.ctrlKey) && !e.altKey && (e.key === 'k' || e.key === 'K')) {
      e.preventDefault();
      if (palette && palette.isOpen()) palette.close(); else openPalette();
      return;
    }
    if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
    if (isBacktick(e)) {
      e.preventDefault();
      if (terminal && terminal.isOpen()) terminal.close(); else openTerminal();
    } else if (!ANON && e.key === '/' && !(terminal && terminal.isOpen())) {
      e.preventDefault();
      openPalette();
    }
  });

  doc.addEventListener('click', function (e) {
    var trigger = e.target.closest && e.target.closest('[data-yx-open]');
    if (!trigger) return;
    e.preventDefault();
    if (trigger.getAttribute('data-yx-open') === 'terminal' || ANON) openTerminal(); else openPalette();
  });

  /* Sticky offsets: expose the sticky masthead's height (and a page's own sticky
     sub-bar, e.g. the interview toolbar) as CSS variables so page-level sticky
     elements sit below the masthead instead of on top of it. */
  function trackStickyOffsets() {
    var root = doc.documentElement;
    var masthead = doc.querySelector('.masthead');
    var subbar = doc.querySelector('.iv-toolbar');
    if (!masthead && !subbar) return;
    function stickyHeight(node) {
      if (!node) return 0;
      var pos = window.getComputedStyle(node).position;
      return pos === 'sticky' || pos === 'fixed' ? Math.round(node.getBoundingClientRect().height) : 0;
    }
    var frame = 0;
    function update() {
      frame = 0;
      root.style.setProperty('--yx-masthead-h', stickyHeight(masthead) + 'px');
      root.style.setProperty('--yx-subbar-h', stickyHeight(subbar) + 'px');
    }
    function schedule() { if (!frame) frame = requestAnimationFrame(update); }
    update();
    window.addEventListener('resize', schedule);
    if (window.ResizeObserver) {
      var ro = new ResizeObserver(schedule);
      if (masthead) ro.observe(masthead);
      if (subbar) ro.observe(subbar);
    }
  }

  function init() {
    trackStickyOffsets();
    addMastheadButton();
    pet.init();
    if (window.location.hash === '#terminal') openTerminal();
    else if (window.location.hash === '#search') openPalette();
  }

  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', init);
  else init();

  window.yxExtras = { openPalette: openPalette, openTerminal: openTerminal, _score: score, _search: search };
})();
