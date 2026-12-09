/* methods/auc.js: Growth-curve area (AUC) and Bliss excess on it.
 * Pure: no DOM access.
 *
 * Uses every read from t0 up to the analysis read (every kinetic cycle), not just the endpoint,
 * so a drug that delays growth scores differently from one that has no effect until late.
 *
 *   AUC[r][c]   = trapezoid area under the corrected dOD curve, t0 -> analysis read (OD·h)
 *   relAUC      = AUC[r][c] / AUC(reference well)       (1 = grows like the reference)
 *   Bliss excess on E = 1 − clip(relAUC, 0, 1), exactly as in bliss.js
 *
 * ctx.series = [{ hours, dod: number[nRows][nCols] (matrix wells, corrected dOD), ref: number }], time order,
 * including the t0 read itself. Concept map ref. [6] (Augostine & Avery 2022: growth curves vs endpoint). */
(function (name, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(function (key, nodePath) { return require(nodePath); });
  } else {
    var CB = (globalThis.CB = globalThis.CB || {});
    CB[name] = factory(function (key) {
      if (!(key in CB)) throw new Error('CB.' + name + ' needs CB.' + key + '; load it first');
      return CB[key];
    });
  }
})('methods/auc', function (need) {
  'use strict';

  var registry = need('methods', './index.js');
  var bliss = need('methods/bliss', './bliss.js');

  var MIN_POINTS = 3; // t0 + at least two later reads
  var NOTE = 'Area under each well\'s growth curve from t0 to the analysis read, as a share of the reference well\'s area. ' +
    'Bliss excess is then applied to these shares. The call uses the SynergyFinder ±10 pp convention, not a statistical test.';
  var SPARSE = 'Fewer than 6 reads: the area is a coarse straight-line estimate between reads.';

  function trapz(ts, ys) {
    var a = 0;
    for (var i = 1; i < ts.length; i++) a += (ts[i] - ts[i - 1]) * (ys[i] + ys[i - 1]) / 2;
    return a;
  }

  function run(ctx) {
    var series = (ctx.series || []).slice().sort(function (x, y) { return x.hours - y.hours; });
    if (series.length < MIN_POINTS) {
      return { method: 'auc', unavailable: 'Needs t0 plus at least two later reads up to the analysis read. Add more reads or choose a later analysis read.' };
    }
    var ts = series.map(function (s) { return s.hours; });
    var refAuc = trapz(ts, series.map(function (s) { return s.ref; }));
    if (!(refAuc > 0)) return { method: 'auc', unavailable: 'The reference well has no positive growth area, so relative areas are meaningless.' };
    var nR = series[0].dod.length, nC = series[0].dod[0].length;
    var auc = [], rel = [];
    for (var r = 0; r < nR; r++) {
      var ar = [], rr = [];
      for (var c = 0; c < nC; c++) {
        var a = trapz(ts, series.map(function (s) { return s.dod[r][c]; }));
        ar.push(a); rr.push(a / refAuc);
      }
      auc.push(ar); rel.push(rr);
    }
    var an = bliss.genericExcessAnalysis(rel, bliss.blissExpected);
    return {
      method: 'auc',
      auc: auc, relAuc: rel, refAuc: refAuc,
      nReads: series.length, fromHours: ts[0], toHours: ts[ts.length - 1],
      sparse: series.length < 6,
      excess: an.excess, mean: an.mean, max3x3: an.max3x3, max3x3At: an.max3x3At,
      meanPP: an.mean === null ? null : an.mean * 100,
      max3x3PP: an.max3x3 === null ? null : an.max3x3 * 100,
      class: bliss.excessClass(an.mean === null ? null : an.mean * 100),
      note: NOTE,
    };
  }

  function toCSV(res) {
    var rows = [];
    function add(metric, value, settings) { rows.push(registry.csvRow(['auc', metric, value, '', settings || ''])); }
    if (res.unavailable) { add('unavailable', res.unavailable); return rows.join('\n'); }
    var span = 'reads=' + res.nReads + ';hours=' + res.fromHours + '-' + res.toHours;
    add('reference_auc_od_h', res.refAuc, span);
    add('bliss_on_auc_mean_excess_pp', res.meanPP, span);
    add('bliss_on_auc_max_3x3_pp', res.max3x3PP, span);
    add('class', res.class, span + ';threshold=+-' + bliss.EXCESS_THRESHOLD_PP + 'pp');
    res.relAuc.forEach(function (row, r) {
      row.forEach(function (x, c) { add('rel_auc_pct_r' + r + '_c' + c, x * 100, span); });
    });
    res.excess.forEach(function (row, i) {
      row.forEach(function (x, j) { add('bliss_on_auc_excess_pp_r' + (i + 1) + '_c' + (j + 1), x * 100, span); });
    });
    return rows.join('\n');
  }

  // Pooling: the same mean ± SD and per-well significance as Bliss, on the AUC-based excess.
  var base = bliss.makeExcessMethod({ id: 'auc', label: 'Growth-curve AUC', expected: bliss.blissExpected, note: NOTE });

  var mod = {
    id: 'auc',
    label: 'Growth-curve AUC',
    requires: ['series'],
    defaults: {},
    run: run,
    toCSV: toCSV,
    pool: function (results, o) {
      var ok = results.filter(function (r) { return r && !r.unavailable; });
      return ok.length ? base.pool(ok, o) : null;
    },
    poolToCSV: function (p) { return p ? base.poolToCSV(p) : ''; },
    trapz: trapz,
    NOTE: NOTE,
    SPARSE: SPARSE,
  };
  registry.register(mod);
  return mod;
});
