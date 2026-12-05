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

test("the period row reuses the pill look and sits on its own line", () => {
  assert.match(css, /\.journal-period\s*\{[^}]*grid-column:\s*1 \/ -1;/);
  assert.match(css, /\.journal-period select\s*\{[^}]*border-radius:\s*999px;/);
  assert.match(css, /\.journal-period select\s*\{[^}]*font-variant-numeric:\s*tabular-nums;/);
  assert.match(css, /\.journal-period select:focus-visible\s*\{/);
  assert.doesNotMatch(css, /journal-filter-list--months/);
});

test("changed assets get a fresh cache key, including the script", () => {
  const version = "20261205-journal-period";
  // JS 以前完全没有版本串，缓存 10 分钟就会发旧代码，按钮因此点不动
  assert.match(scripts, new RegExp(`site-polish\\.js' \\| relative_url }}\\?v=${version}`));
  assert.match(head, new RegExp(`site-polish\\.css' \\| relative_url }}\\?v=${version}`));
  // 分片 CSS 走 @import，外层和分片的版本串必须一起动
  assert.match(cssEntry, new RegExp(`site-polish-journal\\.css\\?v=${version}`));
});
