// Tests for assets/js/review-core.js (spaced-repetition scheduler). Run: node tests/review-core.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const RC = require('../assets/js/review-core.js');

const T0 = new Date('2026-12-06T10:00:00').getTime();
const days = (ms) => ms / RC.DAY;

// Answer `grade` every time the card falls due; return the intervals in days.
function run(grades, id = 'x/y') {
  let c = null, now = T0;
  const ivls = [];
  for (const g of grades) {
    c = RC.schedule(c, g, now, id);
    ivls.push(days(c.due - now));
    now = c.due;
  }
  return { card: c, ivls };
}

test('new card: good graduates to 1 day, then grows along the curve', () => {
  const { ivls, card } = run([2, 2, 2, 2, 2]);
  assert.equal(ivls[0], 1);
  for (let i = 1; i < ivls.length; i++) assert.ok(ivls[i] > ivls[i - 1] * 1.8, `interval ${i} should grow: ${ivls}`);
  assert.equal(card.s, 'review');
  assert.equal(card.n, 5);
  assert.ok(ivls[4] >= 30 && ivls[4] <= 60, `5th interval ~ a month, got ${ivls[4]}`);
});

test('easy on a new card gives a longer first interval', () => {
  assert.ok(run([3]).ivls[0] >= 3);
});

test('forgetting a mature card relearns in 10 minutes and halves the interval', () => {
  const { card } = run([2, 2, 2, 2]);
  const before = card.ivl;
  const lapsed = RC.schedule(card, 0, card.due, 'x/y');
  assert.equal(lapsed.s, 'learn');
  assert.equal(lapsed.due - card.due, 10 * RC.MIN);
  assert.equal(lapsed.lapses, 1);
  assert.ok(lapsed.ef < card.ef);
  const back = RC.schedule(lapsed, 2, lapsed.due, 'x/y');
  assert.equal(back.s, 'review');
  assert.ok(back.ivl >= 1 && back.ivl <= Math.ceil(before / 2), `relearned interval ${back.ivl} vs ${before}`);
});

test('preview is ordered: forget < hard < good < easy', () => {
  for (const grades of [[], [2], [2, 2, 2]]) {
    const { card } = grades.length ? run(grades) : { card: null };
    const now = card ? card.due : T0;
    const p = RC.preview(card, now, 'x/y');
    assert.ok(p[0] < p[1] && p[1] < p[2] && p[2] < p[3], `preview ${p.map(days)}`);
  }
});

test('ease factor stays within bounds and intervals are capped', () => {
  assert.ok(run(Array(30).fill(3)).card.ivl <= 365);
  let c = null, now = T0;
  for (let i = 0; i < 20; i++) { c = RC.schedule(c, i % 2 ? 1 : 0, now, 'a'); now = c.due; }
  assert.ok(c.ef >= 1.3);
});

test('retention is 90% exactly when a review card falls due', () => {
  const { card } = run([2, 2, 2]);
  assert.ok(Math.abs(RC.retention(card, card.last + card.ivl * RC.DAY) - 0.9) < 1e-9);
});

test('suggested grade follows the share of key points hit', () => {
  assert.equal(RC.suggest(0, 5, false), 0);
  assert.equal(RC.suggest(1, 5, true), 0);
  assert.equal(RC.suggest(3, 5, true), 1);
  assert.equal(RC.suggest(4, 5, true), 2);
});

test('due queue puts relearning cards first, then the most-forgotten', () => {
  const now = T0 + 30 * RC.DAY;
  const state = {
    a: { s: 'review', ivl: 10, last: now - 12 * RC.DAY, due: now - 2 * RC.DAY },
    b: { s: 'review', ivl: 2, last: now - 6 * RC.DAY, due: now - 4 * RC.DAY },
    c: { s: 'learn', ivl: 0, last: now - 20 * RC.MIN, due: now - 10 * RC.MIN },
    d: { s: 'review', ivl: 5, last: now, due: now + 5 * RC.DAY },
  };
  assert.deepEqual(RC.dueQueue(['a', 'b', 'c', 'd', 'e'], state, now), ['c', 'b', 'a']);
});

test('study day rolls over at 04:00', () => {
  assert.equal(RC.dayKey(new Date('2026-12-07T02:30:00').getTime()), '2026-12-06');
  assert.equal(RC.dayKey(new Date('2026-12-07T04:30:00').getTime()), '2026-12-07');
});

test('seeded shuffle is deterministic and a permutation', () => {
  const xs = Array.from({ length: 20 }, (_, i) => i);
  const a = RC.shuffle(xs, 'seed'), b = RC.shuffle(xs, 'seed');
  assert.deepEqual(a, b);
  assert.deepEqual([...a].sort((x, y) => x - y), xs);
  assert.deepEqual(xs, Array.from({ length: 20 }, (_, i) => i), 'input not mutated');
});
