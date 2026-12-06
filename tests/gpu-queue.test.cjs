// Headless checks and difficulty calibration for the Queue Runner engine.
// Run: node tests/gpu-queue.test.cjs
const assert = require('assert');
const Engine = require('../assets/js/gpu-queue.js');

// Basic placement rules.
{
  const g = new Engine({ seed: 42 });
  const id = g.queue[0];
  const job = g.jobs[id];
  assert.ok(g.place(id, 0).ok, 'first job fits an empty node');
  assert.strictEqual(g.nodes[0].cells.filter(c => c === id).length, job.gpus);
  assert.strictEqual(g.place(id, 0).ok, false, 'cannot place twice');
  g.nodes[1].down = 5;
  const other = g.queue[0];
  assert.strictEqual(g.place(other, 1).reason, 'down', 'down node refuses jobs');
}

// A job completes and scores.
{
  const g = new Engine({ seed: 7 });
  const id = g.queue[0];
  g.place(id, 0);
  g.jobs[id].duration = 1;
  g.rand = () => 0.99; // no incidents, no P0
  for (let i = 0; i < 30; i++) g.step(0.1);
  assert.ok(!g.jobs[id], 'job finished');
  assert.ok(g.score > 0 && g.stats.done === 1);
}

// Unfixed low-utilization job gets reaped and costs a heart.
{
  const g = new Engine({ seed: 9 });
  const id = g.queue[0];
  g.place(id, 0);
  g.jobs[id].incident = 'util';
  g.jobs[id].fuse = 0.3;
  g.rand = () => 0.99;
  for (let i = 0; i < 5; i++) g.step(0.1);
  assert.ok(!g.jobs[id]);
  assert.strictEqual(g.hearts, 2);
}

// Bot players for calibration.
function play(seed, skill) {
  const g = new Engine({ seed });
  const seen = {};
  const dt = 0.1;
  while (!g.over) {
    if (skill.fix) {
      g.running().forEach(j => {
        if (!j.incident) { delete seen[j.id]; return; }
        seen[j.id] = (seen[j.id] || 0) + dt;
        if (seen[j.id] >= skill.react) g.fix(j.id);
      });
    }
    skill.cool = (skill.cool || 0) - dt;
    if (skill.cool <= 0) {
      const order = g.queue.slice().sort((a, b) => (g.jobs[b].prio === 'P0') - (g.jobs[a].prio === 'P0') || g.jobs[b].gpus - g.jobs[a].gpus);
      for (const id of order) {
        const n = [0, 1].sort((a, b) => g.nodes[a].cells.filter(Boolean).length - g.nodes[b].cells.filter(Boolean).length).reverse();
        if (n.some(i => g.place(id, i).ok)) { skill.cool = skill.placeEvery; break; }
      }
    }
    g.step(dt);
  }
  return { score: Math.round(g.score), hearts: g.hearts, util: g.stats.busySeconds / (16 * g.t), reason: g.reason, s: g.stats };
}

const tiers = {
  idle: { fix: false, react: 9, placeEvery: 3 },
  casual: { fix: true, react: 2.5, placeEvery: 1.2 },
  good: { fix: true, react: 1.2, placeEvery: 0.6 },
  perfect: { fix: true, react: 0.3, placeEvery: 0.1 }
};
for (const [name, skill] of Object.entries(tiers)) {
  const runs = [];
  for (let s = 1; s <= 40; s++) runs.push(play(s * 7919, { ...skill }));
  const scores = runs.map(r => r.score).sort((a, b) => a - b);
  const med = scores[20];
  const verdicts = {};
  runs.forEach(r => { const v = Engine.verdict(r.score, r.hearts).title; verdicts[v] = (verdicts[v] || 0) + 1; });
  const util = runs.reduce((a, r) => a + r.util, 0) / runs.length;
  const lost = {}; runs.forEach(r => { if (r.hearts <= 0) lost[r.reason] = (lost[r.reason] || 0) + 1; });
  const avg = k => (runs.reduce((a, r) => a + r.s[k], 0) / runs.length).toFixed(1);
  console.log('   lost', JSON.stringify(lost), 'missed', avg('missed'), 'reaped', avg('reaped'), 'nan', avg('nanShipped'), 'drop', avg('dropped'), 'pre', avg('preempted'));
  console.log(name.padEnd(8), 'median', med, 'p10', scores[4], 'p90', scores[36], 'util', util.toFixed(2), JSON.stringify(verdicts));
}
console.log('ok');
