/* methods/index.js: Method registry, the extension point (SPEC section 3.2).
 * Pure: no DOM access.
 *
 * A method module is { id, label, requires, defaults, run(ctx) -> Result, pool?(results) -> PooledResult,
 *                      toCSV(result) -> string }.
 * Its renderer lives in index.html's script, keyed by id.
 * ctx = { frac, A, B, settings, plate, allReadsFrac }
 *
 * Each method file registers itself when loaded, so adding a method means adding one file
 * (plus its <script> tag and renderer). Node callers can use loadAll() to load every file in this folder. */
(function (name, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    // Node: dependencies come from require()
    module.exports = factory(function (key, nodePath) { return require(nodePath); });
  } else {
    // Browser <script>: dependencies come from the global CB (load order matters)
    var CB = (globalThis.CB = globalThis.CB || {});
    CB[name] = factory(function (key) {
      if (!(key in CB)) throw new Error('CB.' + name + ' needs CB.' + key + '; load it first');
      return CB[key];
    });
  }
})('methods', function (need) {
  'use strict';

  var registry = [];

  function register(mod) {
    ['id', 'label', 'run', 'toCSV'].forEach(function (k) {
      if (!mod[k]) throw new Error('Method module is missing "' + k + '"');
    });
    var i = indexOf(mod.id);
    if (i >= 0) registry[i] = mod; else registry.push(mod);
    return mod;
  }

  function indexOf(id) {
    for (var i = 0; i < registry.length; i++) if (registry[i].id === id) return i;
    return -1;
  }

  function get(id) { var i = indexOf(id); return i < 0 ? null : registry[i]; }
  function list() { return registry.slice(); }

  /** Node only: require every method file next to this one (each registers itself). */
  function loadAll() {
    var fs = require('fs'), path = require('path');
    fs.readdirSync(__dirname).filter(function (f) { return /\.js$/.test(f) && f !== 'index.js'; })
      .sort().forEach(function (f) { require(path.join(__dirname, f)); });
    return list();
  }

  // ------------------------------------------------------------ CSV helpers shared by methods
  var CSV_HEADER = 'method,metric,value,bound,settings';

  function csvCell(v) {
    if (v === null || v === undefined) return '';
    // numbers: 15 significant digits drops floating-point noise (1.2764000000000002 -> 1.2764)
    var s = typeof v === 'number' ? (isFinite(v) ? String(Number(v.toPrecision(15))) : '') : String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function csvRow(cells) { return cells.map(csvCell).join(','); }

  // ------------------------------------------------------------ summary statistics shared by pool() functions
  function finite(xs) { return xs.filter(function (x) { return typeof x === 'number' && isFinite(x); }); }

  function median(xs) {
    var v = finite(xs).sort(function (a, b) { return a - b; });
    if (!v.length) return null;
    var m = Math.floor(v.length / 2);
    return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
  }

  function mean(xs) {
    var v = finite(xs);
    return v.length ? v.reduce(function (s, x) { return s + x; }, 0) / v.length : null;
  }

  /** Sample standard deviation (n − 1); null when n < 2. */
  function sd(xs) {
    var v = finite(xs);
    if (v.length < 2) return null;
    var m = mean(v);
    return Math.sqrt(v.reduce(function (s, x) { return s + (x - m) * (x - m); }, 0) / (v.length - 1));
  }

  // Two-sided 95% Student t critical values for df = 1..30; normal value beyond.
  var T95 = [12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228,
    2.201, 2.179, 2.160, 2.145, 2.131, 2.120, 2.110, 2.101, 2.093, 2.086,
    2.080, 2.074, 2.069, 2.064, 2.060, 2.056, 2.052, 2.048, 2.045, 2.042];
  function t95(df) { return df < 1 ? null : (df <= 30 ? T95[df - 1] : 1.96); }

  /** Mean with a two-sided 95% t confidence interval; null when fewer than 2 finite values. */
  function ci95(xs) {
    var v = finite(xs);
    if (v.length < 2) return null;
    var m = mean(v), s = sd(v), h = t95(v.length - 1) * s / Math.sqrt(v.length);
    return { mean: m, sd: s, n: v.length, lo: m - h, hi: m + h, half: h };
  }

  return {
    register: register,
    get: get,
    list: list,
    loadAll: loadAll,
    CSV_HEADER: CSV_HEADER,
    csvRow: csvRow,
    stats: { median: median, mean: mean, sd: sd, finite: finite, t95: t95, ci95: ci95 },
  };
});
