'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../js/methods/index.js');
M.loadAll();
const curves = M.get('curves');

// a logistic curve: K / (1 + exp(-r (t - tm)))
const logistic = (K, r, tm) => (t) => K / (1 + Math.exp(-r * (t - tm)));

function plate(fn, nR, nC, hours) {
  // fn(r, c) -> curve function of t; reference = well [0][0]
  const dod = hours.map((t) => Array.from({ length: nR }, (_, r) => Array.from({ length: nC }, (_, c) => fn(r, c)(t) - fn(r, c)(0))));
  return { hours, dod, ref: dod.map((g) => g[0][0]), raw: dod.map((g) => g.map((row) => row.map((v) => v + 0.1))) };
}
const hours = Array.from({ length: 97 }, (_, i) => i * 0.5);
const A = [0, 1, 2], B = [0, 1, 2];
const settings = { cutoff: 0.9 };

test('curves: needs enough reads', () => {
  const cv = plate(() => logistic(1, 0.8, 10), 3, 3, [0, 1, 2]);
  assert.ok(curves.run({ curves: cv, A, B, settings }).unavailable);
});

test('curves: identical wells match the reference', () => {
  const cv = plate(() => logistic(1.2, 0.8, 10), 3, 3, hours);
  const res = curves.run({ curves: cv, A, B, settings });
  const w = res.wells[2][2];
  assert.ok(Math.abs(w.relMax - 1) < 1e-9);
  assert.ok(Math.abs(w.relAuc - 1) < 1e-9);
  assert.ok(Math.abs(w.relRate - 1) < 1e-9);
  // max slope of a logistic is K r / 4 = 0.24; a 2 h window slightly underestimates it
  assert.ok(w.rate > 0.2 && w.rate <= 0.24, String(w.rate));
  assert.equal(res.classChanges, 0);
});

test('curves: a delayed well is detected later and has a smaller area', () => {
  const cv = plate((r, c) => logistic(1.2, 0.8, r === 1 && c === 1 ? 20 : 10), 3, 3, hours);
  const res = curves.run({ curves: cv, A, B, settings });
  assert.ok(res.wells[1][1].tDetect - res.ref.tDetect > 9.5 && res.wells[1][1].tDetect - res.ref.tDetect < 10.5);
  assert.ok(res.wells[1][1].relAuc < 0.9);
  assert.ok(Math.abs(res.wells[1][1].relMax - 1) < 0.01); // it catches up by 48 h
});

test('curves: Bliss expected curve is ref × gA × gB', () => {
  const cv = plate((r, c) => logistic(1.2 * (r === 1 && c === 0 ? 0.5 : 1) * (r === 0 && c === 1 ? 0.4 : 1), 0.8, 10), 3, 3, hours);
  const ex = curves.expectedCurve(cv, 1, 1);
  const t = 60; // 30 h
  assert.ok(Math.abs(ex[t] - cv.ref[t] * 0.5 * 0.4) < 1e-9);
  assert.equal(ex[0], null); // reference has not grown at t0
});

test('curves: crossing interpolates between reads', () => {
  assert.equal(curves.crossing([0, 1, 2], [0, 0.2, 0.4], 0.3), 1.5);
  assert.equal(curves.crossing([0, 1], [0, 0.1], 0.5), null);
});

test('excess calls: SynergyFinder ±10 pp convention', () => {
  const bliss = M.get('bliss');
  assert.equal(bliss.excessClass(10.01), 'synergy');
  assert.equal(bliss.excessClass(10), 'indifference');
  assert.equal(bliss.excessClass(-10), 'indifference');
  assert.equal(bliss.excessClass(-10.6), 'antagonism');
  assert.equal(bliss.excessClass(null), null);
});

test('excess calls: replicate call needs the CI of plate means to exclude 0', () => {
  const bliss = M.get('bliss');
  assert.equal(bliss.replicateCall([5]), null);
  assert.equal(bliss.replicateCall([12, 14, 13]).class, 'synergy');
  assert.equal(bliss.replicateCall([-12, -14, -13]).class, 'antagonism');
  assert.equal(bliss.replicateCall([-20, 20, 5]).class, 'indifference');
});

test('excess calls: every excess method returns a class', () => {
  const frac = [[1, 0.5, 0.1], [0.6, 0.05, 0.0], [0.2, 0.0, 0.0]];
  const ctx = { frac, A: [0, 1, 2], B: [0, 1, 2], settings: { cutoff: 0.9 } };
  ['bliss', 'hsa', 'loewe'].forEach((id) => {
    const r = M.get(id).run(ctx);
    assert.ok(['synergy', 'indifference', 'antagonism'].includes(r.class), id + ': ' + r.class);
    assert.match(M.get(id).toCSV(r), /,class,/);
  });
});
