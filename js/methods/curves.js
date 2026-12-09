/* methods/curves.js: Full growth curves from kinetic runs, and how the synergy call moves with time.
 * Pure: no DOM access.
 *
 * ctx.curves = { hours: number[T], dod: [T][nRows][nCols] (matrix wells, corrected dOD), ref: number[T] (reference dOD),
 *                raw: [T][nRows][nCols] (matrix wells, raw OD) }, t0 first, every read after t0 in time order.
 *
 * Per-well curve features (model-free, so they work on any curve shape):
 *   maxDod   largest corrected dOD reached; relMax = maxDod / reference maxDod
 *   rate     steepest rise in dOD (OD/h): least-squares slope over a sliding window of RATE_WINDOW_H hours
 *   tDetect  first time dOD reaches DETECT_FRAC of the reference's maximum (linear interpolation), null if never
 *   relAuc   area under the dOD curve over the whole run / the reference's area
 *
 * Over time: at every read where the reference has grown to at least MIN_REF_FRAC of its maximum,
 *   Bliss mean excess (pp) on that read, and FICImin + Odds class at the chosen cut-off.
 *   Early reads are skipped because growth fractions are noise while the reference is still near zero.
 *
 * Expected Bliss curve for a combination well: ref(t) × gA(t) × gB(t), where gA, gB are the single-drug wells'
 * growth fractions clipped to 0–1 (Bliss independence on growth). Observed below expected = more inhibition than expected. */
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
})('methods/curves', function (need) {
  'use strict';

  var registry = need('methods', './index.js');
  var bliss = need('methods/bliss', './bliss.js');
  var fici = need('methods/fici', './fici.js');

  var MIN_POINTS = 6;        // t0 + five later reads
  var RATE_WINDOW_H = 2;     // hours of data in each growth-rate fit
  var DETECT_FRAC = 0.1;     // "detectable growth" = 10% of the reference's maximum dOD
  var MIN_REF_FRAC = 0.1;    // synergy-over-time starts once the reference reaches 10% of its maximum

  var NOTE = 'Curves are corrected dOD (same t0, drift and reference settings as the heatmaps). Features are read straight off ' +
    'the curves, with no fitted growth model. Bliss and FICI over time use each read as if it were the endpoint.';

  function clip01(x) { return x < 0 ? 0 : (x > 1 ? 1 : x); }

  function trapz(ts, ys) {
    var a = 0;
    for (var i = 1; i < ts.length; i++) a += (ts[i] - ts[i - 1]) * (ys[i] + ys[i - 1]) / 2;
    return a;
  }

  function slope(ts, ys) {
    var n = ts.length, mt = 0, my = 0;
    for (var i = 0; i < n; i++) { mt += ts[i]; my += ys[i]; }
    mt /= n; my /= n;
    var sxy = 0, sxx = 0;
    for (var j = 0; j < n; j++) { sxy += (ts[j] - mt) * (ys[j] - my); sxx += (ts[j] - mt) * (ts[j] - mt); }
    return sxx > 0 ? sxy / sxx : 0;
  }

  /** Steepest least-squares slope over any RATE_WINDOW_H-hour stretch (at least 3 points). */
  function maxRate(ts, ys) {
    var best = null;
    for (var i = 0; i < ts.length; i++) {
      var j = i;
      while (j + 1 < ts.length && ts[j + 1] - ts[i] <= RATE_WINDOW_H + 1e-9) j++;
      if (j - i + 1 < 3) continue;
      var s = slope(ts.slice(i, j + 1), ys.slice(i, j + 1));
      if (best === null || s > best.rate) best = { rate: s, at: (ts[i] + ts[j]) / 2 };
    }
    return best || { rate: 0, at: null };
  }

  /** First time ys reaches level, interpolated between reads; null if it never does. */
  function crossing(ts, ys, level) {
    if (ys[0] >= level) return ts[0];
    for (var i = 1; i < ts.length; i++) {
      if (ys[i] >= level) {
        var f = (level - ys[i - 1]) / (ys[i] - ys[i - 1]);
        return ts[i - 1] + f * (ts[i] - ts[i - 1]);
      }
    }
    return null;
  }

  function wellSeries(cv, r, c) { return cv.dod.map(function (g) { return g[r][c]; }); }

  function features(ts, ys, refMax, refAuc, refRate) {
    var mx = Math.max.apply(null, ys), rt = maxRate(ts, ys), auc = trapz(ts, ys);
    return {
      maxDod: mx, relMax: refMax > 0 ? mx / refMax : null,
      rate: rt.rate, rateAt: rt.at, relRate: refRate > 0 ? rt.rate / refRate : null,
      tDetect: crossing(ts, ys, DETECT_FRAC * refMax),
      auc: auc, relAuc: refAuc > 0 ? auc / refAuc : null,
    };
  }

  /** Bliss-expected dOD curve for matrix well (r, c), from its two single-drug wells. */
  function expectedCurve(cv, r, c) {
    return cv.hours.map(function (_, t) {
      var ref = cv.ref[t];
      if (!(ref > 0)) return null;
      return ref * clip01(cv.dod[t][0][c] / ref) * clip01(cv.dod[t][r][0] / ref);
    });
  }

  function run(ctx) {
    var cv = ctx.curves;
    if (!cv || cv.hours.length < MIN_POINTS) {
      return { method: 'curves', unavailable: 'Growth curves need a kinetic run or at least six reads after t0.' };
    }
    var ts = cv.hours;
    var refMax = Math.max.apply(null, cv.ref);
    if (!(refMax > 0)) return { method: 'curves', unavailable: 'The reference well never grows, so the curves cannot be compared with it.' };
    var refAuc = trapz(ts, cv.ref), refRate = maxRate(ts, cv.ref);
    var ref = features(ts, cv.ref, refMax, refAuc, refRate.rate);

    var nR = cv.dod[0].length, nC = cv.dod[0][0].length, wells = [];
    for (var r = 0; r < nR; r++) {
      var row = [];
      for (var c = 0; c < nC; c++) row.push(features(ts, wellSeries(cv, r, c), refMax, refAuc, refRate.rate));
      wells.push(row);
    }

    // the call at every read, as if that read were the endpoint
    var cutoff = ctx.settings.cutoff;
    var overTime = [];
    for (var t = 1; t < ts.length; t++) {
      if (!(cv.ref[t] >= MIN_REF_FRAC * refMax)) continue;
      var frac = cv.dod[t].map(function (rw) { return rw.map(function (d) { return d / cv.ref[t]; }); });
      var bl = bliss.genericExcessAnalysis(frac, bliss.blissExpected);
      var fa = fici.analyse(frac, ctx.A, ctx.B, cutoff);
      overTime.push({
        hours: ts[t],
        blissPP: bl.mean === null ? null : bl.mean * 100,
        blissClass: bliss.excessClass(bl.mean === null ? null : bl.mean * 100),
        ficiMin: fa.ficiMin ? fa.ficiMin.fici : null,
        ficiBound: fa.ficiMin ? fa.ficiMin.bound : false,
        class: fa.class,
      });
    }
    var classes = overTime.map(function (o) { return o.class || 'none'; });
    var changes = 0, blissChanges = 0;
    for (var k = 1; k < classes.length; k++) if (classes[k] !== classes[k - 1]) changes++;
    for (var q = 1; q < overTime.length; q++) if (overTime[q].blissClass !== overTime[q - 1].blissClass) blissChanges++;

    var steps = [];
    for (var s = 1; s < ts.length; s++) steps.push(ts[s] - ts[s - 1]);
    steps.sort(function (x, y) { return x - y; });

    return {
      method: 'curves',
      nReads: ts.length, span: ts[ts.length - 1] - ts[0], step: steps[Math.floor(steps.length / 2)],
      ref: ref, refMax: refMax, wells: wells,
      overTime: overTime, classChanges: changes, blissClassChanges: blissChanges, cutoff: cutoff,
      detectFrac: DETECT_FRAC, rateWindow: RATE_WINDOW_H, minRefFrac: MIN_REF_FRAC,
      note: NOTE,
    };
  }

  function toCSV(res) {
    var rows = [];
    function add(metric, value, settings) { rows.push(registry.csvRow(['curves', metric, value, '', settings || ''])); }
    if (res.unavailable) { add('unavailable', res.unavailable); return rows.join('\n'); }
    var span = 'reads=' + res.nReads + ';hours=' + res.span.toFixed(2);
    add('reference_max_dod', res.ref.maxDod, span);
    add('reference_max_rate_od_per_h', res.ref.rate, 'window_h=' + res.rateWindow);
    add('reference_t_detect_h', res.ref.tDetect, 'level=' + res.detectFrac + 'x_ref_max');
    res.wells.forEach(function (row, r) {
      row.forEach(function (w, c) {
        var k = '_r' + r + '_c' + c;
        add('max_dod' + k, w.maxDod, span);
        add('max_rate_od_per_h' + k, w.rate, 'window_h=' + res.rateWindow);
        add('t_detect_h' + k, w.tDetect, 'level=' + res.detectFrac + 'x_ref_max');
        add('rel_auc_pct' + k, w.relAuc === null ? null : w.relAuc * 100, span);
      });
    });
    res.overTime.forEach(function (o) {
      var h = 'hours=' + o.hours.toFixed(2);
      add('bliss_mean_excess_pp_at_read', o.blissPP, h);
      add('bliss_class_at_read', o.blissClass, h + ';threshold=+-' + bliss.EXCESS_THRESHOLD_PP + 'pp');
      add('fici_min_at_read', o.ficiMin, h + ';cutoff=' + res.cutoff);
    });
    return rows.join('\n');
  }

  var mod = {
    id: 'curves',
    label: 'Growth curves',
    requires: ['curves'],
    defaults: {},
    run: run,
    toCSV: toCSV,
    expectedCurve: expectedCurve,
    maxRate: maxRate,
    crossing: crossing,
    NOTE: NOTE,
  };
  registry.register(mod);
  return mod;
});
