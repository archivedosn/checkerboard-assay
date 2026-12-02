// Replicate tests (Meletiadis 2010 / 2022), growth-curve AUC and Loewe excess.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const registry = require('../js/methods/index.js');
const F = require('../js/methods/fici.js');
const Bliss = require('../js/methods/bliss.js');
const Loewe = require('../js/methods/loewe.js');
const Auc = require('../js/methods/auc.js');

const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, (msg || '') + ' ' + a + ' vs ' + b);

test('ci95: t-based 95% interval', () => {
  const ci = registry.stats.ci95([1, 2, 3]);
  // mean 2, sd 1, t(2) = 4.303 -> half-width 4.303 / sqrt(3)
  close(ci.mean, 2, 1e-12); close(ci.sd, 1, 1e-12);
  close(ci.half, 4.303 / Math.sqrt(3), 1e-9);
  assert.equal(registry.stats.ci95([1]), null);
  assert.equal(registry.stats.t95(100), 1.96);
});

test('FICI replicate test: CI below 1 is synergy, above 1.25 antagonism, overlapping is no interaction', () => {
  assert.equal(F.replicateTest([0.3, 0.35, 0.4]).call, 'synergy');
  assert.equal(F.replicateTest([2, 2.2, 2.4]).call, 'antagonism');
  assert.equal(F.replicateTest([0.8, 1.1, 1.3]).call, 'no interaction shown');
  // Odds would call 0.45, 0.5 synergy; with 2 plates and t(1) = 12.7 the CI is too wide
  const two = F.replicateTest([0.45, 0.9]);
  assert.equal(two.call, 'no interaction shown');
  assert.equal(two.fewerThan3, true);
  assert.equal(F.replicateTest([0.4]), null);
});

test('FICI pool carries the replicate test and its CSV rows', () => {
  const r = (fici) => ({ ficiMin: { fici, bound: false }, class: F.oddsClass(fici), cutoff: 0.95 });
  const p = F.pool([r(0.3), r(0.35), r(0.4)]);
  assert.equal(p.replicateTest.call, 'synergy');
  assert.match(F.poolToCSV(p), /replicate_call_Meletiadis2010,synergy/);
});

test('Bliss pooling: wells whose 95% CI excludes 0 are significant; ΣSYN / ΣANT sum their means', () => {
  const plate = (x) => ({ excess: x, meanPP: 0, max3x3PP: 0 });
  // well [0][0] consistently +10 pp, [0][1] consistently -5 pp, [1][0] noisy around 0, [1][1] zero
  const rs = [
    plate([[0.10, -0.05], [0.2, 0]]),
    plate([[0.11, -0.06], [-0.2, 0]]),
    plate([[0.09, -0.04], [0.05, 0]]),
  ];
  const p = Bliss.pool(rs, { sameConcs: true });
  const s = p.significance;
  assert.deepEqual(s.cells.map((row) => row.map((c) => c.sig)), [[1, -1], [0, 0]]);
  close(s.sumSynPP, 10, 1e-9); close(s.sumAntPP, -5, 1e-9);
  assert.equal(s.nSyn, 1); assert.equal(s.nAnt, 1); assert.equal(s.nWells, 4);
  assert.equal(Bliss.pool(rs.slice(0, 1), { sameConcs: true }).significance, null);
  assert.equal(Bliss.pool(rs, { sameConcs: false }).significance, null);
});

test('AUC: trapezoid areas, share of reference, Bliss excess on the shares', () => {
  close(Auc.trapz([0, 1, 3], [0, 2, 2]), 1 + 4, 1e-12);
  // 2x2 matrix; reference [0][0] grows linearly to 1 at 2 h; [1][1] grows half as fast
  const series = [0, 1, 2].map((h) => ({
    hours: h, ref: h / 2,
    dod: [[h / 2, h / 2], [h / 2, h / 4]],
  }));
  const res = Auc.run({ series });
  close(res.refAuc, 1, 1e-12);
  close(res.relAuc[1][1], 0.5, 1e-12);
  close(res.excess[0][0], 0.5, 1e-12); // singles inhibit nothing, combination 50%
  assert.equal(res.sparse, true);
  assert.match(Auc.run({ series: series.slice(0, 2) }).unavailable, /at least two later reads/);
});

test('AUC tells a delay from no effect when the endpoints match', () => {
  // both wells reach the reference OD at 4 h, but [0][1] starts late
  const ref = [0, 0.25, 0.5, 0.75, 1], late = [0, 0, 0, 0.5, 1];
  const series = ref.map((v, h) => ({ hours: h, ref: v, dod: [[v, late[h]], [v, v]] }));
  const res = Auc.run({ series });
  close(res.relAuc[0][1], 1 / 2, 1e-12); // area 1 vs reference 2
  close(res.relAuc[1][1], 1, 1e-12);
});

test('Loewe: Hill fit recovers known parameters', () => {
  const d = [0, 1, 2, 4, 8, 16, 32, 64], p = { m: 6, h: 2, Emax: 1 };
  const f = Loewe.fitHill(d, d.map((x) => Loewe.hill(x, p)));
  close(f.m, 6, 1e-3); close(f.h, 2, 1e-3); close(f.Emax, 1, 1e-3);
  assert.deepEqual(f.flags, []);
});

test('Loewe: a drug combined with itself scores zero excess (Bliss does not)', () => {
  const A = [0, 1, 2, 4, 8, 16, 32, 64], p = { m: 6, h: 2, Emax: 1 };
  const frac = A.map((b) => A.map((a) => 1 - Loewe.hill(a + b, p)));
  const r = Loewe.run({ frac, A, B: A });
  r.excess.forEach((row) => row.forEach((x) => close(x, 0, 1e-4)));
  assert.ok(Bliss.run({ frac }).meanPP > 1, 'Bliss calls a self-combination synergistic');
});

test('Loewe: an inactive partner reduces Loewe to the active drug alone', () => {
  const fA = { m: 4, h: 1.5, Emax: 1 }, fB = { m: 1, h: 1, Emax: 0 };
  close(Loewe.loeweExpected(4, 10, fA, fB), 0.5, 1e-9);
});

test('Loewe: weak or extrapolated fits are flagged', () => {
  const d = [0, 1, 2, 4, 8], f = Loewe.fitHill(d, [0, 0.02, 0.05, 0.1, 0.2]);
  assert.ok(f.flags.some((x) => /50%/.test(x) || /extrapolated/.test(x)));
});
