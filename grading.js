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

  // ---- Strict-mode sound-alike handling --------------------------------------------------------------------------------
  // The recogniser hears sounds, not spelling, so a few differences are not mistakes by the speaker. These are shown in the diff as
  // "accepted" (counted as correct, never hidden) so a wrong acceptance is always visible and can be reported.
  //
  // 1) Compounds: the same sounds split differently ("there for" = "therefore", "in to" = "into", "any one" = "anyone").
  //    Generic rule: two adjacent heard words whose spelling joins into a word of the verse, or one heard word that equals two
  //    adjacent verse words joined. Contractions and the "therefore" family are spelled out in CONTRACTIONS because "im" is not "i"+"m" and "there"+"for" is "therefor".
  var CONTRACTIONS = {
    im: ['i', 'am'], ive: ['i', 'have'], youre: ['you', 'are'], youve: ['you', 'have'], youll: ['you', 'will'], weve: ['we', 'have'],
    theyre: ['they', 'are'], theyve: ['they', 'have'], hes: ['he', 'is'], shes: ['she', 'is'], thats: ['that', 'is'],
    whos: ['who', 'is'], theres: ['there', 'is'], dont: ['do', 'not'], didnt: ['did', 'not'], doesnt: ['does', 'not'],
    isnt: ['is', 'not'], arent: ['are', 'not'], cant: ['can', 'not'], cannot: ['can', 'not'], lets: ['let', 'us'],
    // spelled differently from the plain concatenation (there+for is "therefor"), so listed by hand
    therefore: ['there', 'for'], wherefore: ['where', 'for']
  };
  function isJoin(x, y, z) { return z === x + y || (CONTRACTIONS[z] && CONTRACTIONS[z][0] === x && CONTRACTIONS[z][1] === y); }

  // 2) Words that sound the same. HOMOPHONE_GROUPS are true homophones (either direction). HEARD_AS lists a verse word and the other
  //    words a recogniser reliably produces for it (verse word -> heard words); these are only accepted in that direction.
  //    Deliberately NOT included: on/in and from/for (distinct words that differ in meaning; a real slip, e.g. Galatians 6:14 "for"
  //    where the verse says "from"), a/the, and/an, is/his, of/a, and anything that changes tense or number (sin/sinned).
  var HOMOPHONE_GROUPS = [
    ['their', 'there', 'theyre'], ['to', 'too', 'two'], ['no', 'know'], ['new', 'knew'], ['one', 'won'], ['son', 'sun'], ['see', 'sea'],
    ['hear', 'here'], ['right', 'write', 'rite'], ['would', 'wood'], ['whole', 'hole'], ['holy', 'wholly'], ['peace', 'piece'],
    ['pray', 'prey'], ['rain', 'reign'], ['meet', 'meat'], ['heal', 'heel'], ['weak', 'week'], ['wait', 'weight'], ['made', 'maid'],
    ['way', 'weigh'], ['blessed', 'blest'], ['your', 'youre'], ['i', 'eye'], ['heard', 'herd'], ['forth', 'fourth'], ['lo', 'low'],
    ['by', 'buy', 'bye'], ['be', 'bee'], ['great', 'grate'], ['sight', 'site'], ['soul', 'sole']
  ];
  var HEARD_AS = {
    utter: ['other'], are: ['or'], prophets: ['profits'], prophet: ['profit'],
    // sm-v26: recognisers write the everyday word for the Bible one (Psalm 49:5, "when the inequity of those who cheat me")
    iniquity: ['inequity'], iniquities: ['inequities']
  };
  var HOMO = {};
  function addHomo(t, h) { (HOMO[t] = HOMO[t] || {})[h] = true; }
  HOMOPHONE_GROUPS.forEach(function (g) { g.forEach(function (a) { g.forEach(function (b) { if (a !== b) addHomo(a, b); }); }); });
  Object.keys(HEARD_AS).forEach(function (t) { HEARD_AS[t].forEach(function (h) { addHomo(t, h); }); });
  /** true when heard word h counts as target word t because they sound the same (identical words are handled by the caller) */
  function soundsAlike(h, t) { return !!(HOMO[t] && HOMO[t][h]); }

  /** Rewrites the heard tokens against the verse tokens: merges/splits compounds. Returns [{tok, raw, compound}] */
  function alignHeard(A, B) {
    var inB = {}, out = [], i, k;
    B.forEach(function (t) { inB[t] = true; });
    var verseWords = Object.keys(inB);
    for (i = 0; i < A.length; i++) {
      var a = A[i], nxt = A[i + 1], done = false;
      if (nxt != null && !(inB[a] && inB[nxt])) {
        // two heard words that join into one verse word ("there" + "for" -> "therefore")
        for (k = 0; k < verseWords.length; k++) {
          if (isJoin(a, nxt, verseWords[k])) { out.push({ tok: verseWords[k], raw: a + ' ' + nxt, compound: true }); i++; done = true; break; }
        }
      }
      if (!done && !inB[a]) {
        // one heard word that is two adjacent verse words ("into" for "in to", "im" for "I am")
        for (k = 0; k + 1 < B.length; k++) {
          if (isJoin(B[k], B[k + 1], a)) { out.push({ tok: B[k], raw: a, compound: true }, { tok: B[k + 1], raw: a, compound: true, part: true }); done = true; break; }
        }
      }
      if (!done) out.push({ tok: a, raw: a });
    }
    return out;
  }

  /**
   * Strict word-level diff via Levenshtein alignment (sub/ins/del cost 1).
   * Returns ops in target order with extras interleaved:
   *  {type:'match'|'accepted'|'sub'|'missed'|'extra', target, heard, id}
   *   match  — word said correctly
   *   accepted — a sound-alike or differently-split word counted as correct (kind: 'soundalike'|'compound'; heard holds what was heard)
   *   sub    — a different word was said in place of `target`
   *   missed — `target` word was not said
   *   extra  — `heard` word was said that is not in the verse
   */
  function diffWords(transcript, target) {
    var A0 = normalize(transcript, { dropFillers: true });  // heard
    var U = targetUnits(target);                            // target units
    var B = U.map(function (u) { return u.tok; });
    var AO = alignHeard(A0, B), A = AO.map(function (x) { return x.tok; });
    var n = A.length, m = B.length, i, j;
    function same(a, b) { return a === b || soundsAlike(a, b); }
    var D = [];
    for (i = 0; i <= n; i++) { D.push(new Array(m + 1)); D[i][0] = i; }
    for (j = 0; j <= m; j++) D[0][j] = j;
    for (i = 1; i <= n; i++) {
      for (j = 1; j <= m; j++) {
        D[i][j] = Math.min(
          D[i - 1][j - 1] + (same(A[i - 1], B[j - 1]) ? 0 : 1),
          D[i - 1][j] + 1,   // extra heard word
          D[i][j - 1] + 1    // missed target word
        );
      }
    }
    var ops = [];
    i = n; j = m;
    while (i > 0 || j > 0) {
      if (i > 0 && j > 0 && D[i][j] === D[i - 1][j - 1] + (same(A[i - 1], B[j - 1]) ? 0 : 1)) {
        var ao = AO[i - 1], isSame = A[i - 1] === B[j - 1], t = U[j - 1].display;
        if (ao.compound) ops.push({ type: 'accepted', kind: 'compound', target: t, heard: ao.raw });
        else if (isSame) ops.push({ type: 'match', target: t, heard: A[i - 1] });
        else if (soundsAlike(A[i - 1], B[j - 1])) ops.push({ type: 'accepted', kind: 'soundalike', target: t, heard: A[i - 1] });
        else ops.push({ type: 'sub', target: t, heard: A[i - 1] });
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
    return { ops: ops, distance: D[n][m], heardWords: A0.length, targetWords: m, summary: summarize(ops, []) };
  }

  // ---- Light stemming (notes only, never grading) ------------------------------------------------------------------------
  var IRREGULAR = { fallen: 'fall', fell: 'fall', gave: 'give', given: 'give', taken: 'take', took: 'take', spoke: 'speak', spoken: 'speak',
    wrote: 'write', written: 'write', knew: 'know', known: 'know', saw: 'see', seen: 'see', came: 'come', went: 'go', gone: 'go',
    made: 'make', said: 'say', ran: 'run', men: 'man', children: 'child', women: 'woman' };
  /** crude English stem: abilities -> ability, fallen -> fall, sinned -> sin, loved/love -> lov */
  function stem(w) {
    w = String(w || '').toLowerCase();
    if (IRREGULAR[w]) w = IRREGULAR[w];
    if (w.length <= 3) return w;
    if (/(ies|ied)$/.test(w) && w.length > 4) return w.slice(0, -3) + 'y';
    if (/sses$/.test(w)) return w.slice(0, -2);
    if (/ing$/.test(w) && w.length > 5) w = w.slice(0, -3);
    else if (/ed$/.test(w) && w.length > 4) w = w.slice(0, -2);
    else if (/en$/.test(w) && w.length > 5) w = w.slice(0, -2);
    else if (/es$/.test(w) && w.length > 4) w = w.slice(0, -2);
    else if (/s$/.test(w) && !/(ss|us|is)$/.test(w)) w = w.slice(0, -1);
    if (/([^aeiouls])\1$/.test(w)) w = w.slice(0, -1);
    if (w.length > 3) w = w.replace(/e$/, '');
    return w;
  }
  /** two different words that share a stem (fallen/fall, abilities/ability) */
  function sameStem(a, b) { a = String(a || '').toLowerCase(); b = String(b || '').toLowerCase(); return !!a && !!b && a !== b && stem(a) === stem(b); }
  function plain(w) { return normalize(w).join(' '); }

  /**
   * Notes on a strict miss. Informational only: every noted word is still a miss.
   * entry (translation-notes.js, per verse): { ESV:[words only ESV uses], NIV:[...], pairs:[{ESV:[...], NIV:[...]}] (aligned differences),
   *   variants:{ NIV:[{heard, target, label}] } (other common wordings, e.g. KJV) }.
   * Returns [{id, word, kind, translation?, target?, label?}]:
   *   kind 'translation' — the heard word is the other translation's (ESV <-> NIV) wording for this verse
   *   kind 'variant'     — the heard word is another common wording (label, e.g. 'KJV')
   *   kind 'form'        — a different form of the verse word (fallen for fall)
   */
  function translationNotes(ops, entry, cardTranslation) {
    var out = [], hasTr = !!entry && (cardTranslation === 'ESV' || cardTranslation === 'NIV');
    var other = cardTranslation === 'ESV' ? 'NIV' : 'ESV';
    var otherStems = {}, ownStems = {}, pairs = [], variants = [];
    if (hasTr) {
      (entry[other] || []).forEach(function (w) { otherStems[stem(w)] = true; });
      (entry[cardTranslation] || []).forEach(function (w) { ownStems[stem(w)] = true; });
      (entry.pairs || []).forEach(function (p) {
        var o = (p[other] || []).map(stem), c = (p[cardTranslation] || []).map(stem);
        pairs.push({ other: o, own: c });
        o.forEach(function (x) { if (c.indexOf(x) < 0) otherStems[x] = true; });
      });
    }
    if (entry && entry.variants && entry.variants[cardTranslation]) variants = entry.variants[cardTranslation];
    // sm-v26: a word inside a long stretch of misses (the recitation left the verse, e.g. John 8:31 trailing off into 1 John 4:4's
    // "little children") is not a translation difference; those differ by a word or three, with matched words around them.
    var run = divergentRuns(ops);
    ops.forEach(function (o, k) {
      if ((o.type !== 'sub' && o.type !== 'extra') || !o.heard) return;
      if (run[k] > MAX_NOTE_RUN) return;
      var h = o.heard, hs = stem(h), t = o.target ? plain(o.target) : '', ts = t ? stem(t) : '';
      var i;
      for (i = 0; i < variants.length; i++) {
        var v = variants[i];
        if (stem(v.heard) === hs && (!t || !v.target || stem(v.target) === ts)) { out.push({ id: o.id, word: h, kind: 'variant', label: v.label || 'another version', target: o.target || null }); return; }
      }
      if (hasTr) {
        // aligned: the verse word and the heard word sit in the same differing stretch of the two translations
        for (i = 0; i < pairs.length; i++) {
          if (pairs[i].other.indexOf(hs) >= 0 && pairs[i].own.indexOf(hs) < 0 && (!ts || pairs[i].own.indexOf(ts) >= 0)) { out.push({ id: o.id, word: h, kind: 'translation', translation: other, target: o.target || null }); return; }
        }
        if (otherStems[hs] && !ownStems[hs] && h.length > 2) { out.push({ id: o.id, word: h, kind: 'translation', translation: other, target: o.target || null }); return; }
      }
      if (o.type === 'sub' && t && sameStem(h, t) && !soundsAlike(h, t)) out.push({ id: o.id, word: h, kind: 'form', target: o.target });
    });
    return out;
  }

  var MAX_NOTE_RUN = 4;
  /** For each op index, the length of the stretch of consecutive non-matching ops (missed/extra/sub) it sits in; 0 for matches. */
  function divergentRuns(ops) {
    var out = new Array(ops.length), k = 0;
    while (k < ops.length) {
      var bad = ops[k].type !== 'match' && ops[k].type !== 'accepted';
      if (!bad) { out[k] = 0; k++; continue; }
      var e = k; while (e < ops.length && ops[e].type !== 'match' && ops[e].type !== 'accepted') e++;
      for (var x = k; x < e; x++) out[x] = e - k;
      k = e;
    }
    return out;
  }

  // ---- Wrong-verse detection -------------------------------------------------------------------------------------------
  /** word-order-aware overlap 0..1: 2*LCS/(|a|+|b|) on normalized words (fillers dropped from the heard side) */
  function similarity(transcript, text) {
    var a = normalize(transcript, { dropFillers: true }), b = normalize(text);
    return (a.length + b.length) ? round(2 * lcsLength(a, b) / (a.length + b.length)) : 0;
  }
  /**
   * When a strict attempt is far off the card (similarity < failBelow), look for a verse in corpus ([{ref, text, translation}])
   * that matches much better (>= matchMin and at least margin above the card). Returns {ref, translation, similarity, targetSimilarity} or null.
   */
  function findWrongVerse(transcript, target, corpus, opts) {
    opts = opts || {};
    var failBelow = opts.failBelow != null ? opts.failBelow : 0.5, matchMin = opts.matchMin != null ? opts.matchMin : 0.7;
    var margin = opts.margin != null ? opts.margin : 0.2, minWords = opts.minWords != null ? opts.minWords : 4;
    var A = normalize(transcript, { dropFillers: true });
    if (A.length < minWords || !target) return null;
    var tt = normalize(target.text), ts = (A.length + tt.length) ? 2 * lcsLength(A, tt) / (A.length + tt.length) : 0;
    if (ts >= failBelow) return null;
    var tref = String(target.ref || '').toLowerCase(), ttext = tt.join(' '), best = null, seen = {};
    (corpus || []).forEach(function (v) {
      if (!v || !v.text || !v.ref) return;
      var r = String(v.ref).toLowerCase();
      if (r === tref || seen[r]) return;
      var B = normalize(v.text);
      if (!B.length || B.join(' ') === ttext) return;
      seen[r] = true;
      var sim = 2 * lcsLength(A, B) / (A.length + B.length);
      if (!best || sim > best.similarity) best = { ref: v.ref, translation: v.translation || '', similarity: sim };
    });
    if (!best || best.similarity < matchMin || best.similarity - ts < margin) return opts.opening === false ? null : findWrongOpening(transcript, target, corpus, opts);
    return { ref: best.ref, translation: best.translation, similarity: round(best.similarity), targetSimilarity: round(ts), kind: 'full' };
  }

  /**
   * sm-v26: a short or abandoned recitation that STARTS another verse ("O God, you are my…" -> Psalm 63:1; "I have been crucified
   * with Christ, it is no longer I who live" -> Galatians 2:20 when the card was Acts 20:24). The whole-verse check above cannot see
   * these because a few words are a small share of a long verse. Here the heard words are matched against the OPENING of each verse
   * (its first heard-length + 3 words, with the first match within its first 3 words). It fires only when:
   *   - at least minWords (4) heard words line up with that opening and they cover >= openMin (60%) of what was heard,
   *   - the card itself explains the words clearly worse (its coverage is at least openMargin (0.25) lower), so saying the card's
   *     own opening (even when another verse opens the same way) never flags, and
   *   - one verse wins clearly: a runner-up with a different opening within 1 matched word makes it ambiguous -> null.
   * Returns {ref, translation, similarity (coverage of the heard words), targetSimilarity, kind:'opening', matchedWords} or null.
   */
  function openingEq(a, b) { return a === b || soundsAlike(a, b) || (OPEN_ALIKE[a] && OPEN_ALIKE[a] === OPEN_ALIKE[b]); }
  var OPEN_ALIKE = { o: 'o', oh: 'o' };
  function lcsEq(a, b) {
    var m = b.length, prev = new Array(m + 1).fill(0), cur = new Array(m + 1).fill(0), first = -1;
    for (var i = 1; i <= a.length; i++) {
      for (var j = 1; j <= m; j++) cur[j] = openingEq(a[i - 1], b[j - 1]) ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
      var t = prev; prev = cur; cur = t;
    }
    return prev[m];
  }
  function openTokens(text) {
    // "I've" / "I have" both count: expand the contraction so it lines up with the verse words
    var out = [];
    normalize(text, { dropFillers: true }).forEach(function (t) { if (CONTRACTIONS[t] && t !== 'cannot') out.push(CONTRACTIONS[t][0], CONTRACTIONS[t][1]); else out.push(t); });
    return out;
  }
  function firstHit(A, W, within) {
    for (var j = 0; j < Math.min(within, W.length); j++) for (var i = 0; i < Math.min(A.length, 4); i++) if (openingEq(A[i], W[j])) return true;
    return false;
  }
  function findWrongOpening(transcript, target, corpus, opts) {
    opts = opts || {};
    var minWords = opts.openMinWords || 4, openMin = opts.openMin != null ? opts.openMin : 0.6, openMargin = opts.openMargin != null ? opts.openMargin : 0.25;
    var A = openTokens(transcript);
    if (A.length < minWords || !target) return null;
    var T = openTokens(target.text), tcov = lcsEq(A, T) / A.length;
    var tref = String(target.ref || '').toLowerCase(), ttext = T.join(' '), seen = {}, cands = [];
    (corpus || []).forEach(function (v) {
      if (!v || !v.text || !v.ref) return;
      var r = String(v.ref).toLowerCase();
      if (r === tref || seen[r]) return;
      var V = openTokens(v.text);
      if (!V.length || V.join(' ') === ttext) return;
      seen[r] = true;
      var W = V.slice(0, A.length + 3);
      if (!firstHit(A, W, 3)) return;
      var L = lcsEq(A, W);
      if (L < minWords) return;
      cands.push({ ref: v.ref, translation: v.translation || '', L: L, cov: L / A.length, open: V.slice(0, 6).join(' ') });
    });
    if (!cands.length) return null;
    cands.sort(function (a, b) { return b.L - a.L; });
    var best = cands[0];
    if (best.cov < openMin || best.cov - tcov < openMargin) return null;
    for (var k = 1; k < cands.length; k++) if (best.L - cands[k].L <= 1 && cands[k].open !== best.open) return null;
    return { ref: best.ref, translation: best.translation, similarity: round(best.cov), targetSimilarity: round(tcov), kind: 'opening', matchedWords: best.L };
  }

  /**
   * sm-v26 (prompt-seeding guard): true when every word `text` gets wrong against `target` was heard right by at least one of the
   * `others` transcripts (independent, unprompted recognisers). Positions are target word indices; an extra word counts at the
   * index it was inserted before.
   */
  function positions(ops) {
    var j = 0, bad = {}, extraAt = {}, ok = {};
    ops.forEach(function (o) {
      if (o.type === 'extra') { extraAt[j] = true; bad['x' + j] = true; return; }
      if (o.type === 'match' || o.type === 'accepted') ok[j] = true; else bad['t' + j] = true;
      j++;
    });
    return { bad: bad, ok: ok, extraAt: extraAt };
  }
  function corroborated(text, target, others) {
    var me = positions(diffWords(text, target).ops), keys = Object.keys(me.bad);
    if (!keys.length) return true;
    var alt = (others || []).filter(function (t) { return t && String(t).trim(); }).map(function (t) { return positions(diffWords(t, target).ops); });
    if (!alt.length) return false;
    return keys.every(function (k) {
      var j = +k.slice(1);
      return alt.some(function (a) { return k[0] === 't' ? !!a.ok[j] : !a.extraAt[j]; });
    });
  }

  /** Count errors given a list/Set of overridden op ids ("recognizer error" taps). */
  function summarize(ops, overridden) {
    var ov = {};
    (overridden || []).forEach ? (overridden.forEach(function (x) { ov[x] = true; })) : null;
    var s = { errors: 0, overridden: 0, missed: 0, extra: 0, sub: 0, pass: true, flagged: 0, accepted: 0 };
    ops.forEach(function (o) {
      if (o.type === 'match') return;
      if (o.type === 'accepted') { s.accepted++; return; }   // sound-alike or compound: counts as correct, still shown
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
    summarize: summarize, gradeStrict: gradeStrict, translationNotes: translationNotes, stem: stem, sameStem: sameStem, similarity: similarity, findWrongVerse: findWrongVerse, findWrongOpening: findWrongOpening, corroborated: corroborated, divergentRuns: divergentRuns, soundsAlike: soundsAlike, isNoise: isNoise,
    firstLetterHint: firstLetterHint, cleanPastedText: cleanPastedText
  };
});
