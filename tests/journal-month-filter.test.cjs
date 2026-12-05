const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const read = p => readFileSync(join(__dirname, "..", p), "utf8");
const page = read("_pages/diary.md");
const js = read("assets/js/site-polish.js");
const css = read("assets/css/site-polish-journal.css");

test("Journal page renders a year-month filter group beside the tag filters", () => {
  // 月份来自条目日期，按倒序分组（diary_entries 已经是 reverse 过的）
  assert.match(page, /group_by_exp: "entry", "entry\.date \| date: '%Y-%m'"/);
  assert.match(page, /class="journal-filter-list journal-filter-list--months"/);
  assert.match(page, /aria-label="按年月筛选"/);
  assert.match(page, /data-journal-month="all"/);
  assert.match(page, /data-journal-month="{{ month\.name }}"/);
  // 每张卡片带上自己的年月，供筛选比对
  assert.match(page, /data-month="{{ entry\.date \| date: '%Y-%m' }}"/);
  // 标签筛选仍然在，两组各一个「全部」按钮
  assert.match(page, /data-journal-filter="all"/);
  assert.equal((page.match(/journal-filter-list--months/g) || []).length, 1);
});

test("filtering combines search, tag and month instead of replacing them", () => {
  assert.match(js, /let activeMonth = "all";/);
  assert.match(js, /matchesMonth\s*=\s*\n?\s*activeMonth === "all" \|\| normalize\(item\.dataset\.month\) === activeMonth/);
  assert.match(js, /const shouldShow = matchesQuery && matchesTag && matchesMonth;/);
  // 筛选中的 body 标记要把年月也算进去，否则样式状态会漏
  assert.match(js, /Boolean\(query\) \|\| activeTag !== "all" \|\| activeMonth !== "all"/);
});

test("both filter groups share one binding helper", () => {
  assert.match(js, /const bindFilterGroup = \(buttons, dataKey, onPick\) =>/);
  assert.match(js, /bindFilterGroup\(filterButtons, "journalFilter"/);
  assert.match(js, /bindFilterGroup\(monthButtons, "journalMonth"/);
  // 一次点击只在本组内切换 is-active，不影响另一组
  assert.match(js, /buttons\.forEach\(\(candidate\) => \{\s*const isActive = candidate === button;/);
});

test("the month row sits on its own line and reuses the pill styling", () => {
  assert.match(css, /\.journal-filter-list--months\s*\{[^}]*grid-column:\s*1 \/ -1;/);
  assert.match(css, /\.journal-filter-label\s*\{/);
  assert.match(css, /\.journal-filter-count\s*\{/);
  // 数字对齐，避免月份按钮宽度跳动
  assert.match(css, /\.journal-filter-list--months button\s*\{[^}]*font-variant-numeric:\s*tabular-nums;/);
});
