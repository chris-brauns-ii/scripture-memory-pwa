/* grading.js — pure grading logic (no DOM, no storage). Works in browsers (global `Grading`) and Node (require). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Grading = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var ONES = ['zero','one','two','three','four','five','six','seven','eight','nine','ten','eleven','twelve',
    'thirteen','fourteen','fifteen','sixteen','seventeen','eighteen','nineteen'];
  var TENS = ['','','twenty','thirty','forty','fifty','sixty','seventy','eighty','ninety'];
  // Fillers dropped from the *transcript* side only (a verse could legitimately contain "ah").
  var FILLERS = { um:1, uh:1, uhm:1, umm:1, uhh:1, er:1, erm:1, hmm:1, hm:1, mm:1, mmm:1 };

  function numberToWords(n) {
    n = parseInt(n, 10);
    if (isNaN(n)) return [];
    if (n < 20) return [ONES[n]];
    if (n < 100) return n % 10 ? [TENS[Math.floor(n / 10)], ONES[n % 10]] : [TENS[Math.floor(n / 10)]];
    if (n < 1000) {
      var rest = n % 100;
      return [ONES[Math.floor(n / 100)], 'hundred'].concat(rest ? numberToWords(rest) : []);
    }
    if (n < 10000) {
      var r = n % 1000;
      return [ONES[Math.floor(n / 1000)], 'thousand'].concat(r ? numberToWords(r) : []);
    }
    return String(n).split('').map(function (d) { return ONES[+d]; });
  }

  // Normalize ONE raw word (no whitespace) into 0..n tokens.
  function normalizeWord(w) {
    w = w.toLowerCase()
      .replace(/[\u2018\u2019\u02bc`]/g, "'")
      .replace(/[\u2010-\u2015\u2212\/_]/g, ' ')   // dashes/slashes split words
      .replace(/-/g, ' ')
      .replace(/'/g, '')                            // apostrophes vanish: timothy's -> timothys
      .replace(/[^\p{L}\p{N}\s]/gu, ' ');           // all other punctuation
    var out = [];
    w.split(/\s+/).forEach(function (p) {
      if (!p) return;
      if (/^\d+$/.test(p)) { out.push.apply(out, numberToWords(p)); return; }
      var m = /^(\d+)(st|nd|rd|th)$/.exec(p);
      if (m) { out.push(p); return; }
      out.push(p);
    });
    return out;
  }

  /** normalize(text, {dropFillers}) -> array of tokens */
  function normalize(text, opts) {
    opts = opts || {};
    var toks = [];
    String(text == null ? '' : text).split(/\s+/).forEach(function (w) {
      normalizeWord(w).forEach(function (t) {
        if (opts.dropFillers && FILLERS[t]) return;
        toks.push(t);
      });
    });
    return toks;
  }

  // Target tokens carrying the display form (original punctuation/case) for rendering.
  function targetUnits(text) {
    var units = [];
    String(text || '').split(/\s+/).forEach(function (w) {
      if (!w) return;
      var toks = normalizeWord(w);
      toks.forEach(function (t) {
        units.push({ tok: t, display: toks.length === 1 ? w : t });
      });
    });
    return units;
  }

  function lcsLength(a, b) {
    var n = a.length, m = b.length;
    if (!n || !m) return 0;
    var prev = new Array(m + 1).fill(0), cur = new Array(m + 1).fill(0);
    for (var i = 1; i <= n; i++) {
      for (var j = 1; j <= m; j++) {
        cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
      }
      var t = prev; prev = cur; cur = t;
    }
    return prev[m];
  }

  /**
   * Loose grading (block phase): "right verse, roughly right length".
   * similarity = 2*LCS/(|heard|+|target|)  (word-order-aware overlap, 0..1)
   * lengthRatio = |heard| / |target|
   */
  function gradeLoose(transcript, target, opts) {
    opts = opts || {};
    var simMin = opts.simMin != null ? opts.simMin : 0.6;
    var lenMin = opts.lenMin != null ? opts.lenMin : 0.75;
    var lenMax = opts.lenMax != null ? opts.lenMax : 1.25;
    var a = normalize(transcript, { dropFillers: true });
    var b = normalize(target);
    var lcs = lcsLength(a, b);
    var similarity = (a.length + b.length) ? (2 * lcs) / (a.length + b.length) : 0;
    var lengthRatio = b.length ? a.length / b.length : 0;
    var reasons = [];
    if (!a.length) reasons.push('nothing heard');
    else {
      if (similarity < simMin) reasons.push('wrong or too-different words');
      if (lengthRatio < lenMin) reasons.push('too short');
      if (lengthRatio > lenMax) reasons.push('too long');
    }
    return {
      pass: reasons.length === 0,
      similarity: round(similarity), lengthRatio: round(lengthRatio),
      heardWords: a.length, targetWords: b.length, reasons: reasons
    };
  }

  function round(x) { return Math.round(x * 1000) / 1000; }

  /**
   * Strict word-level diff via Levenshtein alignment (sub/ins/del cost 1).
   * Returns ops in target order with extras interleaved:
   *  {type:'match'|'sub'|'missed'|'extra', target, heard, id}
   *   match  — word said correctly
   *   sub    — a different word was said in place of `target`
   *   missed — `target` word was not said
   *   extra  — `heard` word was said that is not in the verse
   */
  function diffWords(transcript, target) {
    var A = normalize(transcript, { dropFillers: true });  // heard
    var U = targetUnits(target);                            // target units
    var B = U.map(function (u) { return u.tok; });
    var n = A.length, m = B.length, i, j;
    var D = [];
    for (i = 0; i <= n; i++) { D.push(new Array(m + 1)); D[i][0] = i; }
    for (j = 0; j <= m; j++) D[0][j] = j;
    for (i = 1; i <= n; i++) {
      for (j = 1; j <= m; j++) {
        D[i][j] = Math.min(
          D[i - 1][j - 1] + (A[i - 1] === B[j - 1] ? 0 : 1),
          D[i - 1][j] + 1,   // extra heard word
          D[i][j - 1] + 1    // missed target word
        );
      }
    }
    var ops = [];
    i = n; j = m;
    while (i > 0 || j > 0) {
      if (i > 0 && j > 0 && D[i][j] === D[i - 1][j - 1] + (A[i - 1] === B[j - 1] ? 0 : 1)) {
        var same = A[i - 1] === B[j - 1];
        ops.push({ type: same ? 'match' : 'sub', target: U[j - 1].display, heard: A[i - 1] });
        i--; j--;
      } else if (j > 0 && D[i][j] === D[i][j - 1] + 1) {
        ops.push({ type: 'missed', target: U[j - 1].display, heard: null });
        j--;
      } else {
        ops.push({ type: 'extra', target: null, heard: A[i - 1] });
        i--;
      }
    }
    ops.reverse();
    ops.forEach(function (o, k) { o.id = k; });
    return { ops: ops, distance: D[n][m], heardWords: n, targetWords: m, summary: summarize(ops, []) };
  }

  /** Count errors given a list/Set of overridden op ids ("recognizer error" taps). */
  function summarize(ops, overridden) {
    var ov = {};
    (overridden || []).forEach ? (overridden.forEach(function (x) { ov[x] = true; })) : null;
    var s = { errors: 0, overridden: 0, missed: 0, extra: 0, sub: 0, pass: true, flagged: 0 };
    ops.forEach(function (o) {
      if (o.type === 'match') return;
      s.flagged++;
      if (ov[o.id]) { s.overridden++; return; }
      s.errors++; s[o.type]++;
    });
    s.pass = s.errors === 0;
    return s;
  }

  /** Strict grade convenience: diff + summary. */
  function gradeStrict(transcript, target, overridden) {
    var d = diffWords(transcript, target);
    d.summary = summarize(d.ops, overridden || []);
    d.pass = d.summary.pass;
    return d;
  }

  /** First-letter hint: "Do nothing from..." -> "D n f ..." (keeps trailing punctuation). */
  function firstLetterHint(text) {
    return String(text || '').split(/\s+/).filter(Boolean).map(function (w) {
      var m = /^([^\p{L}\p{N}]*)([\p{L}\p{N}])([\s\S]*?)([^\p{L}\p{N}]*)$/u.exec(w);
      return m ? m[1] + m[2] + m[4].replace(/^['\u2019]+/, '') : w;
    }).join(' ');
  }

  /** Light cleanup for pasted verse text (verse numbers, brackets, footnote marks, whitespace). */
  function cleanPastedText(s) {
    return String(s || '')
      .replace(/\u00a0/g, ' ')
      .replace(/\[\d+\]|\(\d+\)|\[[a-z]\]/gi, ' ')
      .replace(/^\s*\d+\s+(?=[A-Za-z\u201c"'])/, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /** Heard text under ~25% of the verse length is almost certainly stray noise, not a recitation. */
  function isNoise(grade, minRatio) {
    minRatio = minRatio == null ? 0.25 : minRatio;
    return !!(grade && grade.lengthRatio < minRatio);
  }

  return {
    normalize: normalize, normalizeWord: normalizeWord, numberToWords: numberToWords,
    lcsLength: lcsLength, gradeLoose: gradeLoose, diffWords: diffWords,
    summarize: summarize, gradeStrict: gradeStrict, isNoise: isNoise,
    firstLetterHint: firstLetterHint, cleanPastedText: cleanPastedText
  };
});
