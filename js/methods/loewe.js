/* methods/loewe.js: Loewe additivity excess from fitted single-drug curves.
 * Pure: no DOM access.
 *
 * 1. Fit each drug alone (row 0 for A, column 0 for B) with a Hill curve on fractional inhibition
 *      E(d) = Emax · d^h / (d^h + m^h)          (m = EC50, h = Hill slope, 0 ≤ Emax ≤ 1)
 *    by least squares (Nelder–Mead, several starts).
 * 2. For each combination well, the Loewe-expected inhibition E is the one that solves
 *      dA / D_A(E) + dB / D_B(E) = 1,   D(E) = m · (E / (Emax − E))^(1/h)   (∞ when E ≥ Emax)
 *    found by bisection. A drug with itself gives zero excess by construction (Meletiadis et al. 2010's
 *    self-drug control), which the Bliss model does not.
 * 3. Excess = observed − expected, summarised like Bliss (mean, best 3×3 window).
 *
 * Foucquier & Guedj 2015; Meletiadis et al. 2022; SynergyFinder 3.0 (Ianevski et al. 2022). */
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
})('methods/loewe', function (need) {
  'use strict';

  var registry = need('methods', './index.js');
  var bliss = need('methods/bliss', './bliss.js');

  var H_MIN = 0.2, H_MAX = 10;
  var NOTE = 'Loewe has no agreed statistical cut-off; the call uses the SynergyFinder ±10 pp convention. It depends on how well the single-drug curves fit; check the fit table.';

  function clip01(x) { return x < 0 ? 0 : (x > 1 ? 1 : x); }

  function hill(d, p) {
    if (!(d > 0)) return 0;
    var x = Math.pow(d / p.m, p.h);
    return p.Emax * x / (1 + x);
  }

  // ------------------------------------------------------------ Nelder–Mead
  function nelderMead(f, x0, step, iters) {
    var n = x0.length, pts = [x0.slice()];
    for (var i = 0; i < n; i++) { var p = x0.slice(); p[i] += step[i]; pts.push(p); }
    var vals = pts.map(f);
    for (var it = 0; it < (iters || 400); it++) {
      var order = vals.map(function (v, k) { return k; }).sort(function (a, b) { return vals[a] - vals[b]; });
      pts = order.map(function (k) { return pts[k]; }); vals = order.map(function (k) { return vals[k]; });
      if (Math.abs(vals[n] - vals[0]) < 1e-14) break;
      var cen = new Array(n).fill(0);
      for (var j = 0; j < n; j++) for (var d = 0; d < n; d++) cen[d] += pts[j][d] / n;
      var at = function (t) { return cen.map(function (c, d) { return c + t * (pts[n][d] - c); }); };
      var xr = at(-1), fr = f(xr);
      if (fr < vals[0]) {
        var xe = at(-2), fe = f(xe);
        if (fe < fr) { pts[n] = xe; vals[n] = fe; } else { pts[n] = xr; vals[n] = fr; }
      } else if (fr < vals[n - 1]) {
        pts[n] = xr; vals[n] = fr;
      } else {
        var xc = fr < vals[n] ? at(-0.5) : at(0.5), fc = f(xc);
        if (fc < Math.min(fr, vals[n])) { pts[n] = xc; vals[n] = fc; } else {
          for (var s = 1; s <= n; s++) {
            pts[s] = pts[s].map(function (v, d) { return pts[0][d] + 0.5 * (v - pts[0][d]); });
            vals[s] = f(pts[s]);
          }
        }
      }
    }
    var best = 0;
    for (var b = 1; b <= n; b++) if (vals[b] < vals[best]) best = b;
    return { x: pts[best], f: vals[best] };
  }

  /**
   * Fit a Hill curve to (dose, inhibition) points. Returns
   * { m, h, Emax, r2, sse, n, flags: [string], dMax, dMin }.
   */
  function fitHill(doses, effects) {
    var pts = [];
    doses.forEach(function (d, i) { if (isFinite(effects[i])) pts.push([d, clip01(effects[i])]); });
    var pos = pts.filter(function (p) { return p[0] > 0; }).map(function (p) { return p[0]; });
    var dMin = Math.min.apply(null, pos), dMax = Math.max.apply(null, pos);
    var lmLo = Math.log(dMin / 100), lmHi = Math.log(dMax * 100);
    function unpack(x) {
      return {
        m: Math.exp(Math.max(lmLo, Math.min(lmHi, x[0]))),
        h: Math.max(H_MIN, Math.min(H_MAX, Math.exp(x[1]))),
        Emax: clip01(x[2]),
      };
    }
    function sse(x) {
      var p = unpack(x), s = 0;
      pts.forEach(function (q) { var e = hill(q[0], p) - q[1]; s += e * e; });
      // gentle pull back inside the bounds so the simplex does not wander off
      var pen = Math.max(0, x[0] - lmHi) + Math.max(0, lmLo - x[0]) + Math.max(0, -x[2]) + Math.max(0, x[2] - 1);
      return s + pen * pen;
    }
    var eMaxObs = Math.max.apply(null, pts.map(function (p) { return p[1]; }));
    var best = null;
    pos.forEach(function (d) {
      [0, Math.log(3)].forEach(function (lh) {
        [1, Math.max(0.05, eMaxObs)].forEach(function (em) {
          var r = nelderMead(sse, [Math.log(d), lh, em], [0.7, 0.5, 0.1], 500);
          if (!best || r.f < best.f) best = r;
        });
      });
    });
    var p = unpack(best.x);
    var meanE = pts.reduce(function (s, q) { return s + q[1]; }, 0) / pts.length;
    var sst = pts.reduce(function (s, q) { return s + (q[1] - meanE) * (q[1] - meanE); }, 0);
    var sseV = pts.reduce(function (s, q) { var e = hill(q[0], p) - q[1]; return s + e * e; }, 0);
    var r2 = sst > 0 ? 1 - sseV / sst : null;
    var flags = [];
    if (p.Emax < 0.5) flags.push('reaches under 50% inhibition alone, so Loewe has little to work with');
    if (p.m > dMax) flags.push('EC50 lies above the highest tested dose (extrapolated)');
    if (p.m < dMin) flags.push('EC50 lies below the lowest tested dose (extrapolated)');
    if (r2 !== null && r2 < 0.8) flags.push('poor fit (R² ' + r2.toFixed(2) + ')');
    return { m: p.m, h: p.h, Emax: p.Emax, r2: r2, sse: sseV, n: pts.length, flags: flags, dMin: dMin, dMax: dMax };
  }

  /** Dose of a drug alone that gives inhibition E; Infinity when E is out of its reach. */
  function doseFor(E, p) {
    if (!(E > 0)) return 0;
    if (E >= p.Emax) return Infinity;
    return p.m * Math.pow(E / (p.Emax - E), 1 / p.h);
  }

  /** Loewe-expected inhibition for doses (dA, dB) given the two fits. */
  function loeweExpected(dA, dB, fA, fB) {
    var top = Math.max(fA.Emax, fB.Emax);
    if (!(top > 0)) return 0;
    function f(E) {
      var a = dA > 0 ? dA / doseFor(E, fA) : 0, b = dB > 0 ? dB / doseFor(E, fB) : 0;
      return a + b;
    }
    var lo = 0, hi = top * (1 - 1e-9);
    if (f(hi) > 1) return top;
    for (var i = 0; i < 80; i++) {
      var mid = (lo + hi) / 2;
      if (f(mid) > 1) lo = mid; else hi = mid;
    }
    return (lo + hi) / 2;
  }

  function run(ctx) {
    var frac = ctx.frac, A = ctx.A, B = ctx.B;
    var EA = frac[0].map(function (g) { return 1 - clip01(g); });
    var EB = frac.map(function (row) { return 1 - clip01(row[0]); });
    var fA = fitHill(A, EA), fB = fitHill(B, EB);
    var an = bliss.genericExcessAnalysis(frac, function (ea, eb, r, c) { return loeweExpected(A[c], B[r], fA, fB); });
    var expected = an.excess.map(function (row, i) {
      return row.map(function (x, j) { return an.E[i + 1][j + 1] - x; });
    });
    return {
      method: 'loewe',
      fitA: fA, fitB: fB,
      expected: expected,
      excess: an.excess, mean: an.mean, max3x3: an.max3x3, max3x3At: an.max3x3At,
      meanPP: an.mean === null ? null : an.mean * 100,
      max3x3PP: an.max3x3 === null ? null : an.max3x3 * 100,
      shaky: fA.flags.length > 0 || fB.flags.length > 0,
      class: bliss.excessClass(an.mean === null ? null : an.mean * 100),
      note: NOTE,
    };
  }

  function toCSV(res) {
    var rows = [];
    function add(metric, value, settings) { rows.push(registry.csvRow(['loewe', metric, value, '', settings || ''])); }
    [['A', res.fitA], ['B', res.fitB]].forEach(function (x) {
      var f = x[1], k = x[0];
      add('fit_' + k + '_EC50', f.m); add('fit_' + k + '_hill', f.h); add('fit_' + k + '_Emax', f.Emax); add('fit_' + k + '_R2', f.r2);
      if (f.flags.length) add('fit_' + k + '_flags', f.flags.join('; '));
    });
    add('mean_excess_pp', res.meanPP);
    add('class', res.class, 'threshold=+-' + bliss.EXCESS_THRESHOLD_PP + 'pp');
    add('max_3x3_mean_excess_pp', res.max3x3PP);
    res.excess.forEach(function (row, i) {
      row.forEach(function (x, j) { add('excess_pp_r' + (i + 1) + '_c' + (j + 1), x * 100); });
    });
    return rows.join('\n');
  }

  var base = bliss.makeExcessMethod({ id: 'loewe', label: 'Loewe excess', expected: function () { return 0; }, note: NOTE });

  var mod = {
    id: 'loewe',
    label: 'Loewe excess',
    requires: ['endpoint'],
    defaults: {},
    run: run,
    toCSV: toCSV,
    pool: base.pool,
    poolToCSV: base.poolToCSV,
    fitHill: fitHill,
    hill: hill,
    doseFor: doseFor,
    loeweExpected: loeweExpected,
    NOTE: NOTE,
  };
  registry.register(mod);
  return mod;
});
