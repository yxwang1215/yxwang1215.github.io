const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const read = p => readFileSync(join(__dirname, "..", p), "utf8");
const page = read("_pages/diary.md");
const js = read("assets/js/site-polish.js");
const css = read("assets/css/site-polish-journal.css");
const head = read("_includes/head/custom.html");
const scripts = read("_includes/scripts.html");
const cssEntry = read("assets/css/site-polish.css");

test("Journal page picks a period with two selects, not one pill per month", () => {
  assert.match(page, /group_by_exp: "entry", "entry\.date \| date: '%Y'"/);
  assert.match(page, /class="journal-period"/);
  assert.match(page, /aria-label="按年月筛选"/);
  assert.match(page, /<select data-journal-year>/);
  assert.match(page, /<select data-journal-month>/);
  assert.match(page, /<option value="all">全部年份<\/option>/);
  assert.match(page, /<option value="all">全部月份<\/option>/);
  // 12 个月的 option 由一个固定列表渲染，与有没有记录无关
  assert.match(page, /journal_months = "01,02,03,04,05,06,07,08,09,10,11,12" \| split: ","/);
  // 旧的一月一个按钮的做法不留残余
  assert.doesNotMatch(page, /journal-filter-list--months|data-journal-month="\{\{ month\.name/);
  // 每张卡片仍然带自己的年月，供比对
  assert.match(page, /data-month="{{ entry\.date \| date: '%Y-%m' }}"/);
});

test("every select has a label and the reset button starts hidden", () => {
  assert.match(page, /<span class="sr-only">按年份筛选<\/span>/);
  assert.match(page, /<span class="sr-only">按月份筛选<\/span>/);
  assert.match(page, /data-journal-period-reset hidden/);
});

test("filtering combines search, tag, year and month instead of replacing them", () => {
  assert.match(js, /let activeYear = "all";/);
  assert.match(js, /let activeMonth = "all";/);
  assert.match(js, /const \[itemYear, itemMonth\] = \(item\.dataset\.month \|\| ""\)\.split\("-"\);/);
  assert.match(js, /matchesQuery && matchesTag && matchesYear && matchesMonth/);
  assert.match(js, /Boolean\(query\) \|\| activeTag !== "all" \|\| periodActive/);
});

test("month options carry counts and empty months are disabled", () => {
  assert.match(js, /const refreshMonthOptions = \(\) =>/);
  assert.match(js, /option\.disabled = n === 0;/);
  // 换年后若当前月份变空，退回「全部月份」而不是留下空结果
  assert.match(js, /if \(monthSelect\.selectedOptions\[0\]\?\.disabled\) \{\s*monthSelect\.value = "all";/);
  // 首次加载就标好篇数，不等用户先交互
  assert.match(js, /\n    refreshMonthOptions\(\);/);
  assert.match(js, /yearSelect\?\.addEventListener\("change"/);
  assert.match(js, /monthSelect\?\.addEventListener\("change"/);
  assert.match(js, /periodReset\?\.addEventListener\("click"/);
});

test("the two selects share one frame styled like the search box", () => {
  assert.match(css, /\.journal-period\s*\{[^}]*grid-column:\s*1 \/ -1;/);
  // 外框和搜索框同款：12px 圆角、同一条边框色、同一个最小高度
  assert.match(css, /\.journal-period\s*\{[^}]*border-radius:\s*12px;/);
  assert.match(css, /\.journal-period\s*\{[^}]*min-height:\s*2\.45rem;/);
  // 下拉自己不再是胶囊，去边框融进外框
  assert.match(css, /\.journal-period select\s*\{[^}]*border:\s*0;/);
  assert.doesNotMatch(css, /\.journal-period select\s*\{[^}]*border-radius:\s*999px;/);
  // 两个下拉之间用一条分隔线，而不是各自成块
  assert.match(css, /\.journal-period__field \+ \.journal-period__field::before\s*\{/);
  assert.match(css, /\.journal-period select\s*\{[^}]*font-variant-numeric:\s*tabular-nums;/);
  assert.doesNotMatch(css, /journal-filter-list--months/);
});

test("the frame shows when a period is set, and stays keyboard-visible", () => {
  assert.match(css, /\.journal-period\.is-active\s*\{[^}]*border-color:\s*var\(--academic-accent/);
  assert.match(js, /period\?\.classList\.toggle\("is-active", periodActive\);/);
  // select 的 ring 去掉了，焦点指示必须落到外框上
  assert.match(css, /\.journal-period:focus-within\s*\{[^}]*outline:\s*2px solid/);
  assert.match(css, /\.journal-period select:focus\s*\{\s*outline:\s*0;/);
  // 收起态是灰字，但展开的选项面板要用深色，否则系统面板会继承那个灰
  assert.match(css, /\.journal-period select option\s*\{\s*color:/);
  assert.match(css, /\.journal-period select option:disabled\s*\{\s*color:/);
});

test("the clear control is an icon button with a text alternative", () => {
  assert.match(page, /<span class="sr-only">清除年月筛选<\/span>/);
  assert.match(css, /\.journal-period__reset\s*\{[^}]*border-radius:\s*50%;/);
  assert.match(css, /\.journal-period__reset:hover\s*\{/);
  // 窄屏把「期间」字样收掉，给两个下拉留宽度
  assert.match(css, /@media \(max-width: 480px\)\s*\{\s*\.journal-period__label\s*\{\s*display:\s*none;/);
});

test("changed assets get a fresh cache key, including the script", () => {
  const version = "20261205-journal-period-v2";
  // JS 以前完全没有版本串，缓存 10 分钟就会发旧代码，按钮因此点不动
  assert.match(scripts, new RegExp(`site-polish\\.js' \\| relative_url }}\\?v=${version}`));
  assert.match(head, new RegExp(`site-polish\\.css' \\| relative_url }}\\?v=${version}`));
  // 分片 CSS 走 @import，外层和分片的版本串必须一起动
  assert.match(cssEntry, new RegExp(`site-polish-journal\\.css\\?v=${version}`));
});
