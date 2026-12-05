/* scheduler.js — pure card-state & scheduling logic for Chris Brauns's system. Browser global `Scheduler` / Node require. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Scheduler = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var BLOCK_TARGETS = [25, 20, 15, 10, 5];            // real mode: day 1..5 (75 total)
  var DEMO_BLOCK_TARGETS = [1, 1, 1, 1, 1];           // demo: 1 rep per block day so the whole deck is walkable quickly
  var DEMO_CORRECT_REPEATS = 1;                        // demo: 1 correct repeat after a miss (real mode stays 3)
  var DEMO_SEED_VERSION = 3;                           // bump to reseed saved demo decks with the new counts
  var STAGE_LABELS = {
    block: 'Block',
    daily: 'Daily',
    weekly: 'Weekly',
    monthly: 'Monthly',
    lifetime: 'For life',
    recovery: 'Failure recovery'
  };
  var CFG = {
    dailyDays: 60,        // article: "daily for 45-60 days" -> 60
    weeklyDays: 365,      // "weekly for a year"
    monthlyDays: 1095,    // "monthly for 2-3 years" -> 3
    intervals: { daily: 1, weekly: 7, monthly: 30, lifetime: 120 },  // "2-3 times per year for life" -> every 4 months
    failsToBlock: 2,      // consecutive review fails -> back to block day 1
    correctRepeats: 3,    // correct repeats required after a fail (2-3)
    blockTargets: BLOCK_TARGETS
  };

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function fmt(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function parse(s) { var p = s.split('-'); return new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])); }
  /** Local calendar date string, optionally shifted by `offsetDays` (used by the demo fast-forward). */
  function today(offsetDays, now) {
    var d = now ? new Date(now) : new Date();
    var s = fmt(d);
    return offsetDays ? addDays(s, offsetDays) : s;
  }
  function addDays(s, n) {
    var d = parse(s); d.setUTCDate(d.getUTCDate() + n);
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
  }
  function daysBetween(a, b) { return Math.round((parse(b) - parse(a)) / 86400000); }

  function stageFor(daysIn, cfg) {
    cfg = cfg || CFG;
    if (daysIn < cfg.dailyDays) return 'daily';
    if (daysIn < cfg.dailyDays + cfg.weeklyDays) return 'weekly';
    if (daysIn < cfg.dailyDays + cfg.weeklyDays + cfg.monthlyDays) return 'monthly';
    return 'lifetime';
  }
  function intervalFor(daysIn, cfg) { cfg = cfg || CFG; return cfg.intervals[stageFor(daysIn, cfg)]; }

  function makeCard(o, todayStr) {
    return {
      id: o.id || ('c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)),
      ref: o.ref, text: o.text, translation: o.translation || '',
      phase: 'block', blockDay: 1, blockReps: 0, blockDate: todayStr,
      reviewStart: null, due: todayStr, consecutiveFails: 0,
      reviewCount: 0, relearns: 0, lastAttempt: null, created: todayStr,
      pendingCorrection: null
    };
  }

  function clone(c) { return JSON.parse(JSON.stringify(c)); }

  function targets(cfg) { return (cfg && cfg.blockTargets) || BLOCK_TARGETS; }
  function blockTarget(card, cfg) { return targets(cfg)[Math.max(0, (card.blockDay || 1) - 1)]; }
  function blockTotal(cfg) { return targets(cfg).reduce(function (a, b) { return a + b; }, 0); }

  /**
   * "Advance day only on a new calendar day": if today's target was reached on an earlier date,
   * move to the next block day. A day that was NOT finished is simply continued (never skipped).
   */
  function syncBlock(card, todayStr, cfg) {
    var c = clone(card);
    if (c.phase !== 'block') return c;
    if (c.blockReps >= blockTarget(c, cfg) && todayStr > c.blockDate && c.blockDay < 5) {
      c.blockDay += 1; c.blockReps = 0; c.blockDate = todayStr;
    }
    return c;
  }

  function isDue(card, todayStr, cfg) {
    var c = syncBlock(card, todayStr, cfg);
    if (c.pendingCorrection && c.pendingCorrection.done < c.pendingCorrection.needed) return true;
    if (c.phase === 'block') return c.blockReps < blockTarget(c, cfg);
    return c.due <= todayStr;
  }

  /** Count one block repetition (only if `pass`). Day 5 completion graduates the card into review. */
  function recordBlockRep(card, todayStr, pass, cfg) {
    var c = syncBlock(card, todayStr, cfg);
    var out = { card: c, counted: false, dayComplete: false, graduated: false };
    if (c.phase !== 'block' || !pass) { c.lastAttempt = todayStr; return out; }
    c.blockReps += 1; c.lastAttempt = todayStr; out.counted = true;
    if (c.blockReps >= blockTarget(c, cfg)) {
      out.dayComplete = true;
      if (c.blockDay === 5) {
        c.phase = 'review'; c.reviewStart = todayStr; c.due = addDays(todayStr, 1);
        c.consecutiveFails = 0; c.blockReps = 0; c.pendingCorrection = null; out.graduated = true;
      }
    }
    return out;
  }

  function toBlock(card, todayStr) {
    var c = clone(card);
    c.phase = 'block'; c.blockDay = 1; c.blockReps = 0; c.blockDate = todayStr;
    c.reviewStart = null; c.due = todayStr; c.consecutiveFails = 0; c.pendingCorrection = null;
    c.relearns = (c.relearns || 0) + 1;
    return c;
  }

  /**
   * Record one graded review attempt.
   * pass -> next due = today + interval(stage by days since entering review).
   * fail -> due tomorrow; if the card had already left the daily stage it is reset to the daily stage;
   *         `failsToBlock` consecutive fails -> back to block day 1.
   *         A fail also starts a pendingCorrection loop (say it correctly N times).
   */
  function recordReview(card, todayStr, pass, cfg) {
    cfg = cfg || CFG;
    var c = clone(card);
    var out = { card: c, backToBlock: false, stage: null, intervalDays: null };
    c.lastAttempt = todayStr; c.reviewCount = (c.reviewCount || 0) + 1;
    var daysIn = daysBetween(c.reviewStart || todayStr, todayStr);
    if (pass) {
      c.consecutiveFails = 0;
      c.pendingCorrection = null;
      out.stage = stageFor(daysIn, cfg); out.intervalDays = cfg.intervals[out.stage];
      c.due = addDays(todayStr, out.intervalDays);
      return out;
    }
    c.consecutiveFails = (c.consecutiveFails || 0) + 1;
    if (c.consecutiveFails >= cfg.failsToBlock) {
      out.card = toBlock(c, todayStr); out.backToBlock = true; return out;
    }
    if (stageFor(daysIn, cfg) !== 'daily') c.reviewStart = todayStr;   // reset to the daily stage
    c.due = addDays(todayStr, 1);
    c.pendingCorrection = { needed: cfg.correctRepeats || 3, done: 0 };
    out.stage = 'daily'; out.intervalDays = 1;
    return out;
  }

  /** Record one correction-repeat attempt. Does not change the review schedule. */
  function recordCorrection(card, pass) {
    var c = clone(card);
    var out = { card: c, finished: false, counted: false };
    if (!c.pendingCorrection) { out.finished = true; return out; }
    if (!pass) return out;
    c.pendingCorrection.done += 1; out.counted = true;
    if (c.pendingCorrection.done >= c.pendingCorrection.needed) {
      c.pendingCorrection = null; out.finished = true;
    }
    return out;
  }

  function inRecovery(card) {
    return !!(card && card.pendingCorrection && card.pendingCorrection.done < card.pendingCorrection.needed);
  }

  /** Human description of where a card is. */
  function describe(card, todayStr, cfg) {
    cfg = cfg || CFG;
    var c = syncBlock(card, todayStr, cfg);
    if (inRecovery(c)) {
      var pc = c.pendingCorrection;
      return { phase: 'review', label: STAGE_LABELS.recovery, stage: 'recovery',
        detail: 'Say it correctly ' + pc.done + ' / ' + pc.needed };
    }
    if (c.phase === 'block') {
      return { phase: 'block', label: 'Block day ' + c.blockDay + ' of 5', stage: 'block-day-' + c.blockDay,
        detail: c.blockReps + '/' + blockTarget(c, cfg) + ' reps today' };
    }
    var daysIn = daysBetween(c.reviewStart, todayStr);
    var st = stageFor(daysIn, cfg);
    return { phase: 'review', label: STAGE_LABELS[st] || st, stage: st,
      detail: 'day ' + daysIn + ' of review · next ' + c.due };
  }

  function verseNum(ref) {
    var m = /Philippians\s+2:(\d+)/i.exec(ref || '');
    return m ? +m[1] : null;
  }

  /**
   * Demo mode seed: hardcode the 8 Philippians 2:3–10 cards into different stages
   * so every stage can be tested immediately, with no fast-forward.
   *   2:3  block day 1
   *   2:4  block day 3
   *   2:5  block day 5
   *   2:6  daily review (due now)
   *   2:7  weekly review (due now)
   *   2:8  monthly review (due now)
   *   2:9  every-120-days / "for life" stage (due now)
   *   2:10 failure recovery (needs correct repeats)
   */
  function demoSpread(cards, todayStr, cfg) {
    cfg = Object.assign({}, CFG, { blockTargets: DEMO_BLOCK_TARGETS, correctRepeats: DEMO_CORRECT_REPEATS }, cfg || {});
    function review(c, daysIn) {
      c.phase = 'review'; c.reviewStart = addDays(todayStr, -daysIn); c.due = todayStr;
      c.blockDay = 5; c.blockReps = 0; c.consecutiveFails = 0; c.pendingCorrection = null;
      return c;
    }
    function block(c, day) {
      c.phase = 'block'; c.blockDay = day; c.blockReps = 0; c.blockDate = todayStr;
      c.reviewStart = null; c.due = todayStr; c.pendingCorrection = null;
      return c;
    }
    function apply(c, n) {
      if (n === 3) return block(c, 1);
      if (n === 4) return block(c, 3);
      if (n === 5) return block(c, 5);
      if (n === 6) return review(c, 3);      // daily (0–59)
      if (n === 7) return review(c, 100);    // weekly (60–424)
      if (n === 8) return review(c, 600);    // monthly (425–1519)
      if (n === 9) return review(c, 1600);   // lifetime / every 120 days
      if (n === 10) {
        review(c, 10);                       // still in daily window
        c.consecutiveFails = 1;
        c.pendingCorrection = { needed: (cfg.correctRepeats || 3), done: 0 };
        return c;
      }
      return c;
    }
    return cards.map(function (card, i) {
      var c = makeCard(card, todayStr);
      c.id = card.id; c.created = card.created || todayStr;
      var n = verseNum(card.ref);
      if (n == null) n = [3, 4, 5, 6, 7, 8, 9, 10][i % 8];
      return apply(c, n);
    });
  }

  var LIBRARY_IMPORT_VERSION = 1;
  var LIBRARY_REVIEW_PERIOD = 120; // lifetime interval: stagger imports across this many days
  // sm-v25: library due dates are staggered from a fixed date (the day the library was first imported on Chris's devices), not from
  // whatever day a device happens to import it, so every device builds the same schedule for cards it has never practised.
  // A verse memorized after this date staggers from its memorized date instead.
  var LIBRARY_ANCHOR = '2026-12-04';
  var REF_ABBR = [
    ['1 John', '1 John'], ['2 Corinthians', '2 Corinthians'], ['1 Corinthians', '1 Corinthians'],
    ['2 Timothy', '2 Timothy'], ['1 Timothy', '1 Timothy'], ['2 Samuel', '2 Samuel'],
    ['2 Kings', '2 Kings'], ['Philemon', 'Philemon'], ['Philippians', 'Philippians'],
    ['Proverbs', 'Proverbs'], ['Romans', 'Romans'], ['Colossians', 'Colossians'],
    ['Galatians', 'Galatians'], ['Ephesians', 'Ephesians'], ['Matthew', 'Matthew'],
    ['Psalms', 'Psalm'], ['Psalm', 'Psalm'], ['Isaiah', 'Isaiah'], ['Hebrews', 'Hebrews'],
    ['Exodus', 'Exodus'], ['Genesis', 'Genesis'], ['Ezekiel', 'Ezekiel'],
    ['Revelation', 'Revelation'], ['Titus', 'Titus'], ['John', 'John'],
    ['Mark', 'Mark'], ['Luke', 'Luke'], ['Acts', 'Acts'], ['Job', 'Job'],
    ['Habakkuk', 'Habakkuk'], ['2 Cor', '2 Corinthians'], ['1 Cor', '1 Corinthians'],
    ['2 Tim', '2 Timothy'], ['1 Tim', '1 Timothy'], ['2 Sam', '2 Samuel'],
    ['Phil', 'Philippians'], ['Prov', 'Proverbs'], ['Rom', 'Romans'],
    ['Col', 'Colossians'], ['Gal', 'Galatians'], ['Eph', 'Ephesians'],
    ['Matt', 'Matthew'], ['Ps', 'Psalm'], ['Isa', 'Isaiah'], ['Heb', 'Hebrews'],
    ['Exod', 'Exodus'], ['Gen', 'Genesis'], ['Ezek', 'Ezekiel'], ['Rev', 'Revelation']
  ];

  function escapeRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  function normRef(ref) {
    var s = String(ref || '').replace(/\s+/g, ' ').trim();
    var i, a, f, re;
    for (i = 0; i < REF_ABBR.length; i++) {
      a = REF_ABBR[i][0]; f = REF_ABBR[i][1];
      re = new RegExp('^' + escapeRe(a) + '(?=\\s|$)', 'i');
      if (re.test(s)) { s = f + s.slice(a.length); break; }
    }
    s = s.replace(/^Philemon\s+1:(\d+)$/i, 'Philemon $1');
    return s.toLowerCase();
  }
  function libraryId(v) {
    if (v && v.id) return v.id;
    return 'lib-' + String(v && v.ref || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  }
  function parseMemorized(s) {
    var m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s || '');
    if (m) return m[3] + '-' + pad(+m[1]) + '-' + pad(+m[2]);
    if (/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return s;
    return null;
  }
  function staggerDue(id, todayStr, period) {
    period = period || LIBRARY_REVIEW_PERIOD;
    var h = 2166136261, i;
    id = String(id || '');
    for (i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619) >>> 0;
    return addDays(todayStr, h % period);
  }
  function isPlaceholderSeed(card, seedVerses) {
    if (!card) return false;
    var seeds = seedVerses || [], i, s;
    for (i = 0; i < seeds.length; i++) {
      s = seeds[i];
      if (s && s.id && s.id === card.id && card.text === s.text) return true;
    }
    return false;
  }
  var VERSE_KEYS = { ref: 1, text: 1, translation: 1, cardNumber: 1, notes: 1, due: 1 };
  /** progress fields only (no verse text, no due date), in a fixed order, for 'never practised' comparisons */
  function untouchedKey(c) {
    return JSON.stringify(Object.keys(c).filter(function (k) { return !VERSE_KEYS[k] && c[k] !== undefined; }).sort().map(function (k) { return [k, c[k]]; }));
  }
  function makeLibraryCard(o, todayStr) {
    var id = libraryId(o);
    var mem = parseMemorized(o.memorized) || todayStr;
    var c = makeCard({ id: id, ref: o.ref, text: o.text, translation: o.translation }, mem);
    c.phase = 'review';
    c.reviewStart = mem;
    c.due = staggerDue(id, mem > LIBRARY_ANCHOR ? mem : LIBRARY_ANCHOR, LIBRARY_REVIEW_PERIOD);
    c.blockDay = 5;
    c.blockReps = 0;
    c.blockDate = mem;
    c.memorized = mem;
    if (o.cardNumber != null && o.cardNumber !== '') c.cardNumber = String(o.cardNumber);
    if (o.notes) c.notes = o.notes;
    return c;
  }
  /**
   * One-time, idempotent import: drop placeholder seed cards (only when they still
   * match the original seed text) and add any missing library verses as already-
   * memorized long-term reviews, staggered across the 120-day lifetime interval.
   * Existing cards with real/custom progress are kept and never duplicated by ref.
   */
  /**
   * Known typo fixes in the imported library. A deck that already has the old card
   * (by the typo's library id) is updated in place: id, ref and text change, schedule
   * and history stay. Only these listed typo ids are rewritten.
   */
  var LIBRARY_RENAMES = {
    'lib-psalm-46-5': { id: 'lib-psalm-49-5', ref: 'Psalm 49:5' }
  };
  function migrateLibrary(cards, library, seedVerses, todayStr) {
    var next = [], i, c, v, id, key, have = {}, added = 0, removed = 0, renamed = 0, rescheduled = 0, changed = false, fix, libById = {};
    cards = cards || [];
    library = library || [];
    for (i = 0; i < library.length; i++) libById[libraryId(library[i])] = library[i];
    for (i = 0; i < cards.length; i++) {
      c = cards[i];
      if (isPlaceholderSeed(c, seedVerses)) { removed++; changed = true; continue; }
      fix = c && c.id && LIBRARY_RENAMES[c.id];
      if (fix && libById[fix.id]) {
        // Copy so we never mutate the caller's card object.
        c = Object.assign({}, c, { id: fix.id, ref: libById[fix.id].ref || fix.ref, text: libById[fix.id].text, translation: libById[fix.id].translation || c.translation });
        if (libById[fix.id].cardNumber != null && libById[fix.id].cardNumber !== '') c.cardNumber = String(libById[fix.id].cardNumber);
        renamed++;
        changed = true;
      }
      // A library card that was never practised (identical to a fresh import apart from its due date) gets the canonical due date,
      // so a device that imported on another day lines up with the others. Practised cards are never touched.
      if (c && c.id && libById[c.id] && !c.lastAttempt && c.phase === 'review') {
        var fresh = makeLibraryCard(libById[c.id], todayStr);
        if (c.due !== fresh.due && untouchedKey(c) === untouchedKey(fresh)) { c = Object.assign({}, c, { due: fresh.due }); rescheduled++; changed = true; }
      }
      next.push(c);
      have[normRef(c.ref)] = true;
      if (c.id) have['id:' + c.id] = true;
    }
    for (i = 0; i < library.length; i++) {
      v = library[i];
      key = normRef(v.ref);
      id = libraryId(v);
      if (have[key] || have['id:' + id]) continue;
      next.push(makeLibraryCard(v, todayStr));
      have[key] = true;
      have['id:' + id] = true;
      added++;
      changed = true;
    }
    return { cards: next, changed: changed, added: added, removed: removed, renamed: renamed, rescheduled: rescheduled };
  }


  function isLongTermReview(card, todayStr, cfg) {
    cfg = cfg || CFG;
    if (!card) return false;
    var c = syncBlock(card, todayStr, cfg);
    if (c.phase !== 'review' || inRecovery(c) || !c.reviewStart) return false;
    var st = stageFor(daysBetween(c.reviewStart, todayStr), cfg);
    return st === 'weekly' || st === 'monthly' || st === 'lifetime';
  }
  /**
   * Next long-term review card for endless mode. Prefers the least-recently-reviewed
   * card that has not been seen this cycle. When every eligible card has been seen,
   * starts a new cycle, skipping the card just finished so it is not repeated immediately.
   * Does not mutate cards or due dates.
   */
  function pickEndless(cards, seenIds, lastId, todayStr, cfg) {
    seenIds = seenIds || [];
    var pool = (cards || []).filter(function (c) { return isLongTermReview(c, todayStr, cfg); });
    var cycled = false;
    if (!pool.length) return { card: null, cycled: false, resetSeen: false };
    var unseen = pool.filter(function (c) { return seenIds.indexOf(c.id) < 0 && c.id !== lastId; });
    if (!unseen.length) {
      cycled = seenIds.length > 0;
      unseen = pool.filter(function (c) { return c.id !== lastId; });
      if (!unseen.length) unseen = pool.slice();
    }
    unseen.sort(function (a, b) {
      var la = a.lastAttempt || a.memorized || '';
      var lb = b.lastAttempt || b.memorized || '';
      if (la !== lb) return la < lb ? -1 : 1;
      return (a.ref || '').localeCompare(b.ref || '');
    });
    return { card: unseen[0], cycled: cycled, resetSeen: cycled };
  }

  function compareEndless(a, b) {
    var la = a.lastAttempt || a.memorized || '';
    var lb = b.lastAttempt || b.memorized || '';
    if (la !== lb) return la < lb ? -1 : 1;
    return (a.ref || '').localeCompare(b.ref || '');
  }
  /** Long-term review cards in endless order (least-recent first, then ref). Does not mutate cards. */
  function endlessPool(cards, todayStr, cfg) {
    return (cards || []).filter(function (c) { return isLongTermReview(c, todayStr, cfg); }).sort(compareEndless);
  }
  /**
   * Next card after `afterId` in the endless ring, wrapping to the first at the end.
   * If afterId is missing or no longer in the pool, returns the first card. Does not mutate cards or due dates.
   */
  function nextEndless(cards, afterId, todayStr, cfg) {
    var pool = endlessPool(cards, todayStr, cfg);
    if (!pool.length) return null;
    if (!afterId) return pool[0];
    var i, k = -1;
    for (i = 0; i < pool.length; i++) if (pool[i].id === afterId) { k = i; break; }
    if (k < 0) return pool[0];
    return pool[(k + 1) % pool.length];
  }

  return {
    BLOCK_TARGETS: BLOCK_TARGETS, DEMO_BLOCK_TARGETS: DEMO_BLOCK_TARGETS,
    DEMO_CORRECT_REPEATS: DEMO_CORRECT_REPEATS, DEMO_SEED_VERSION: DEMO_SEED_VERSION,
    STAGE_LABELS: STAGE_LABELS, CFG: CFG,
    LIBRARY_IMPORT_VERSION: LIBRARY_IMPORT_VERSION, LIBRARY_REVIEW_PERIOD: LIBRARY_REVIEW_PERIOD,
    today: today, addDays: addDays, daysBetween: daysBetween,
    stageFor: stageFor, intervalFor: intervalFor, makeCard: makeCard, syncBlock: syncBlock, isDue: isDue,
    blockTarget: blockTarget, blockTotal: blockTotal, recordBlockRep: recordBlockRep, recordReview: recordReview,
    recordCorrection: recordCorrection, toBlock: toBlock, inRecovery: inRecovery,
    describe: describe, demoSpread: demoSpread, verseNum: verseNum,
    normRef: normRef, libraryId: libraryId, parseMemorized: parseMemorized, staggerDue: staggerDue, LIBRARY_ANCHOR: LIBRARY_ANCHOR, makeLibraryCard: makeLibraryCard,
    isPlaceholderSeed: isPlaceholderSeed, makeLibraryCard: makeLibraryCard, migrateLibrary: migrateLibrary, LIBRARY_RENAMES: LIBRARY_RENAMES,
    isLongTermReview: isLongTermReview, pickEndless: pickEndless, endlessPool: endlessPool, nextEndless: nextEndless
  };
});
