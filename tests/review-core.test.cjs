// Tests for assets/js/review-core.js (spaced-repetition scheduler). Run: node tests/review-core.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const RC = require('../assets/js/review-core.js');

const T0 = new Date('2026-12-07T10:00:00').getTime();
const [AGAIN, HARD, GOOD] = [0, 1, 2];

// Rate the card `grade` every time it falls due; return the card and its intervals in days.
function run(grades, id = 'x/y') {
  let c = null, now = T0;
  const ivls = [];
  for (const g of grades) {
    c = RC.schedule(c, g, now, id);
    ivls.push(c.ivl);
    now = c.due + 2 * RC.HOUR;
  }
  return { card: c, ivls };
}

test('three grades, labelled as in the UI', () => {
  assert.deepEqual(RC.GRADES, ['不会', '模糊', '已掌握']);
});

test('a new card comes back after 1, 2 or 4 days, never within the same day', () => {
  assert.deepEqual([AGAIN, HARD, GOOD].map((g) => RC.schedule(null, g, T0, 'a').ivl), [1, 2, 4]);
  for (const g of [AGAIN, HARD, GOOD]) {
    const c = RC.schedule(null, g, T0, 'a');
    assert.ok(c.due - T0 >= 18 * RC.HOUR, `grade ${g} due too soon`);
  }
});

test('always "mastered" follows the curve: 4 d, 10 d, ~1 month, ~2 months, then half a year', () => {
  const { ivls } = run([GOOD, GOOD, GOOD, GOOD, GOOD]);
  assert.equal(ivls[0], 4);
  assert.equal(ivls[1], 10);
  assert.ok(ivls[2] >= 24 && ivls[2] <= 28, `3rd ${ivls[2]}`);
  assert.ok(ivls[3] >= 60 && ivls[3] <= 80, `4th ${ivls[3]}`);
  assert.ok(ivls[4] >= 150 && ivls[4] <= 220, `5th ${ivls[4]}`);
});

test('"fuzzy" grows slowly, and never shrinks the interval', () => {
  const { ivls } = run([HARD, HARD, HARD, HARD, HARD]);
  for (let i = 1; i < ivls.length; i++) assert.ok(ivls[i] > ivls[i - 1], `${ivls}`);
  assert.ok(ivls[4] < run([GOOD, GOOD, GOOD, GOOD, GOOD]).ivls[4]);
});

test('"don\'t know" on a known card resets to one day and lowers the ease', () => {
  const { card } = run([GOOD, GOOD, GOOD]);
  const lapsed = RC.schedule(card, AGAIN, card.due, 'x/y');
  assert.equal(lapsed.ivl, 1);
  assert.equal(lapsed.lapses, 1);
  assert.ok(lapsed.ef < card.ef);
});

test('button intervals are strictly ordered for every state', () => {
  let c = null, now = T0;
  for (const g of [GOOD, HARD, GOOD, AGAIN, HARD, GOOD, GOOD]) {
    const iv = [AGAIN, HARD, GOOD].map((x) => RC.schedule(c, x, now, 'k').ivl);
    assert.ok(iv[0] < iv[1] && iv[1] < iv[2], `intervals ${iv}`);
    c = RC.schedule(c, g, now, 'k');
    now = c.due + RC.HOUR;
  }
});

test('due time is aligned to 04:00 of the target study day', () => {
  const late = new Date('2026-12-07T23:30:00').getTime();
  const c = RC.schedule(null, GOOD, late, 'a');
  const due = new Date(c.due);
  assert.equal(due.getHours(), 4);
  assert.equal(RC.dayKey(c.due), '2026-12-11');
});

test('ease stays within bounds and intervals are capped at a year', () => {
  assert.ok(run(Array(20).fill(GOOD)).card.ivl <= 365);
  let c = null, now = T0;
  for (let i = 0; i < 20; i++) { c = RC.schedule(c, AGAIN, now, 'a'); now = c.due; }
  assert.ok(c.ef >= 1.3);
});

test('retention is 90% exactly one interval after the last review', () => {
  const { card } = run([GOOD, GOOD]);
  assert.ok(Math.abs(RC.retention(card, card.last + card.ivl * RC.DAY) - 0.9) < 1e-9);
});

test('cards saved by the old four-grade version still schedule', () => {
  const old = { s: 'learn', ivl: 0, ef: 2.3, due: T0 - RC.HOUR, n: 2, lapses: 0, last: T0 - 2 * RC.HOUR, hist: [] };
  assert.equal(RC.schedule(old, GOOD, T0, 'a').ivl, 4);
  const oldReview = { s: 'review', ivl: 8, ef: 2.5, due: T0, n: 3, last: T0 - 8 * RC.DAY, hist: [] };
  const c = RC.schedule(oldReview, GOOD, T0, 'a');
  assert.ok(c.ivl >= 19 && !('s' in c));
});

test('due queue puts the most-forgotten cards first', () => {
  const now = T0 + 30 * RC.DAY;
  const state = {
    a: { ivl: 10, last: now - 12 * RC.DAY, due: now - 2 * RC.DAY },
    b: { ivl: 2, last: now - 6 * RC.DAY, due: now - 4 * RC.DAY },
    d: { ivl: 5, last: now, due: now + 5 * RC.DAY },
  };
  assert.deepEqual(RC.dueQueue(['a', 'b', 'd', 'e'], state, now), ['b', 'a']);
});

test('study day rolls over at 04:00', () => {
  assert.equal(RC.dayKey(new Date('2026-12-08T02:30:00').getTime()), '2026-12-07');
  assert.equal(RC.dayKey(new Date('2026-12-08T04:30:00').getTime()), '2026-12-08');
});

test('seeded shuffle is deterministic and a permutation', () => {
  const xs = Array.from({ length: 20 }, (_, i) => i);
  const a = RC.shuffle(xs, 'seed'), b = RC.shuffle(xs, 'seed');
  assert.deepEqual(a, b);
  assert.deepEqual([...a].sort((x, y) => x - y), xs);
});
