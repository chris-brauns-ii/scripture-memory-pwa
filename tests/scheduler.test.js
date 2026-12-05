const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../scheduler.js');

const T0 = '2026-12-03';
const fresh = () => S.makeCard({ id: 'x', ref: 'Philippians 2:3', text: 'a b c' }, T0);

test('block: 25/20/15/10/5 targets, 75 total', () => {
  assert.deepEqual(S.BLOCK_TARGETS, [25, 20, 15, 10, 5]);
  assert.equal(S.BLOCK_TARGETS.reduce((a, b) => a + b), 75);
});
test('block: failed reps do not count; passed reps tally; day completes at target', () => {
  let c = fresh();
  assert.equal(S.recordBlockRep(c, T0, false).counted, false);
  let r;
  for (let i = 0; i < 25; i++) { r = S.recordBlockRep(c, T0, true); c = r.card; }
  assert.equal(c.blockReps, 25); assert.equal(r.dayComplete, true); assert.equal(r.graduated, false);
  assert.equal(S.isDue(c, T0), false);              // done for today
});
test('block: day advances only on a new calendar day', () => {
  let c = fresh(); c.blockReps = 25;
  assert.equal(S.syncBlock(c, T0).blockDay, 1);
  const n = S.syncBlock(c, S.addDays(T0, 1));
  assert.equal(n.blockDay, 2); assert.equal(n.blockReps, 0);
  assert.equal(S.isDue(c, S.addDays(T0, 1)), true);
});
test('block: an unfinished day is continued, not skipped', () => {
  let c = fresh(); c.blockReps = 10;
  const n = S.syncBlock(c, S.addDays(T0, 3));
  assert.equal(n.blockDay, 1); assert.equal(n.blockReps, 10);
});
test('block: finishing day 5 graduates to review, first review due next day', () => {
  let c = fresh(); c.blockDay = 5; c.blockReps = 4; c.blockDate = T0;
  const r = S.recordBlockRep(c, T0, true);
  assert.equal(r.graduated, true); assert.equal(r.card.phase, 'review');
  assert.equal(r.card.reviewStart, T0); assert.equal(r.card.due, S.addDays(T0, 1));
});
test('taper: stage boundaries and intervals (daily 60d, weekly 1y, monthly 3y, then every 4 months)', () => {
  assert.equal(S.stageFor(0), 'daily'); assert.equal(S.stageFor(59), 'daily');
  assert.equal(S.stageFor(60), 'weekly'); assert.equal(S.stageFor(424), 'weekly');
  assert.equal(S.stageFor(425), 'monthly'); assert.equal(S.stageFor(1519), 'monthly');
  assert.equal(S.stageFor(1520), 'lifetime');
  assert.deepEqual([0, 60, 425, 1520].map(d => S.intervalFor(d)), [1, 7, 30, 120]);
});
function reviewCard(daysIn, extra) {
  return Object.assign(fresh(), { phase: 'review', reviewStart: S.addDays(T0, -daysIn), due: T0, blockDay: 5 }, extra || {});
}
test('review pass: due date follows the taper by days since entering review', () => {
  assert.equal(S.recordReview(reviewCard(3), T0, true).card.due, S.addDays(T0, 1));
  assert.equal(S.recordReview(reviewCard(100), T0, true).card.due, S.addDays(T0, 7));
  assert.equal(S.recordReview(reviewCard(600), T0, true).card.due, S.addDays(T0, 30));
  assert.equal(S.recordReview(reviewCard(1600), T0, true).card.due, S.addDays(T0, 120));
});
test('review fail: due tomorrow; weekly+ resets to daily stage; daily stays', () => {
  const a = S.recordReview(reviewCard(100), T0, false);
  assert.equal(a.card.due, S.addDays(T0, 1)); assert.equal(a.card.reviewStart, T0); assert.equal(a.card.consecutiveFails, 1);
  assert.equal(S.stageFor(0), 'daily');
  const b = S.recordReview(reviewCard(10), T0, false);
  assert.equal(b.card.reviewStart, S.addDays(T0, -10));
});
test('review: 2 consecutive fails send the card back to block day 1; a pass in between resets the count', () => {
  const f1 = S.recordReview(reviewCard(10), T0, false);
  const f2 = S.recordReview(f1.card, S.addDays(T0, 1), false);
  assert.equal(f2.backToBlock, true); assert.equal(f2.card.phase, 'block'); assert.equal(f2.card.blockDay, 1);
  assert.equal(f2.card.blockReps, 0); assert.equal(f2.card.relearns, 1);
  const p = S.recordReview(f1.card, S.addDays(T0, 1), true);
  const f3 = S.recordReview(p.card, S.addDays(T0, 2), false);
  assert.equal(f3.backToBlock, false); assert.equal(f3.card.consecutiveFails, 1);
});
test('isDue for review cards', () => {
  const c = reviewCard(5, { due: S.addDays(T0, 2) });
  assert.equal(S.isDue(c, T0), false); assert.equal(S.isDue(c, S.addDays(T0, 2)), true);
});
test('demoSpread hardcodes Philippians 2:3–10 into distinct stages, all due now', () => {
  const seeds = [3, 4, 5, 6, 7, 8, 9, 10].map(v => ({ id: 's' + v, ref: 'Philippians 2:' + v, text: 'x' }));
  const cards = S.demoSpread(seeds, T0);
  assert.equal(cards.length, 8);
  assert.deepEqual(cards.map(c => c.phase + ':' + (c.phase === 'block' ? c.blockDay : S.describe(c, T0).stage)),
    ['block:1', 'block:3', 'block:5', 'review:daily', 'review:weekly', 'review:monthly', 'review:lifetime', 'review:recovery']);
  assert.ok(cards.every(c => S.isDue(c, T0)));
  assert.equal(cards[0].blockReps, 0);
  assert.equal(cards[7].consecutiveFails, 1);
  assert.deepEqual(cards[7].pendingCorrection, { needed: 1, done: 0 });
  assert.equal(S.describe(cards[0], T0).label, 'Block day 1 of 5');
  assert.equal(S.describe(cards[3], T0).label, 'Daily');
  assert.equal(S.describe(cards[4], T0).label, 'Weekly');
  assert.equal(S.describe(cards[5], T0).label, 'Monthly');
  assert.equal(S.describe(cards[6], T0).label, 'For life');
  assert.equal(S.describe(cards[7], T0).label, 'Failure recovery');
});
test('demo block targets are 1 rep/day; real targets stay 25/20/15/10/5', () => {
  const demoCfg = Object.assign({}, S.CFG, { blockTargets: S.DEMO_BLOCK_TARGETS, correctRepeats: S.DEMO_CORRECT_REPEATS });
  const c = S.makeCard({ id: 'x', ref: 'Philippians 2:3', text: 'a' }, T0);
  assert.equal(S.blockTarget(c), 25);
  assert.equal(S.blockTarget(c, demoCfg), 1);
  const r = S.recordBlockRep(c, T0, true, demoCfg);
  assert.equal(r.dayComplete, true); assert.equal(r.graduated, false); assert.equal(r.card.blockReps, 1);
  assert.deepEqual(S.DEMO_BLOCK_TARGETS, [1, 1, 1, 1, 1]);
  assert.equal(S.DEMO_CORRECT_REPEATS, 1);
});
test('demo review fail requires only 1 correct repeat', () => {
  const demoCfg = Object.assign({}, S.CFG, { blockTargets: S.DEMO_BLOCK_TARGETS, correctRepeats: S.DEMO_CORRECT_REPEATS });
  const rc = Object.assign(S.makeCard({ id: 'x', ref: 'Philippians 2:6', text: 'a' }, T0), {
    phase: 'review', reviewStart: S.addDays(T0, -3), due: T0, blockDay: 5
  });
  const f = S.recordReview(rc, T0, false, demoCfg);
  assert.deepEqual(f.card.pendingCorrection, { needed: 1, done: 0 });
  const a = S.recordCorrection(f.card, true);
  assert.equal(a.finished, true); assert.equal(a.card.pendingCorrection, null);
});
test('pendingCorrection is set on a review fail and cleared after the required correct repeats', () => {
  const rc = Object.assign(S.makeCard({ id: 'x', ref: 'Philippians 2:6', text: 'a' }, T0), {
    phase: 'review', reviewStart: S.addDays(T0, -3), due: T0, blockDay: 5
  });
  const f = S.recordReview(rc, T0, false);
  assert.deepEqual(f.card.pendingCorrection, { needed: 3, done: 0 });
  const a = S.recordCorrection(f.card, true);
  const b = S.recordCorrection(a.card, true);
  const c = S.recordCorrection(b.card, true);
  assert.equal(c.finished, true); assert.equal(c.card.pendingCorrection, null);
});

test('seed verses: 8 separate ESV cards, Philippians 2:3-10, text verified against esv.org/biblegateway', () => {
  global.window = {}; delete require.cache[require.resolve('../seeds.js')];
  require('../seeds.js');
  const seeds = global.window.SEED_VERSES, verified = require('./esv-verified.json');
  assert.equal(seeds.length, 8);
  assert.deepEqual(seeds.map(s => s.ref), [3, 4, 5, 6, 7, 8, 9, 10].map(v => 'Philippians 2:' + v));
  assert.ok(seeds.every(s => s.translation === 'ESV'));
  assert.deepEqual(seeds, verified);
});

test('library verses: 195 unique refs with text in the right translation', () => {
  global.window = {};
  delete require.cache[require.resolve('../library-verses.js')];
  require('../library-verses.js');
  const lib = global.window.LIBRARY_VERSES;
  assert.equal(lib.length, 195);
  assert.equal(new Set(lib.map(v => v.ref)).size, 195);
  assert.ok(lib.every(v => v.text && v.text.length > 20 && v.translation && v.memorized));
  const niv = lib.filter(v => v.translation === 'NIV').map(v => v.ref).sort();
  assert.deepEqual(niv, ['1 Corinthians 10:13', '2 Corinthians 5:14', '2 Corinthians 5:15', 'Proverbs 25:28']);
  const t22 = lib.find(v => v.ref === '2 Timothy 2:22');
  assert.equal(t22.translation, 'ESV');
  assert.match(t22.notes, /blank/);
  const phil = lib.find(v => v.ref === 'Philippians 2:3');
  assert.equal(phil.memorized, '2014-01-16');
  assert.equal(phil.cardNumber, '71');
});

test('normRef unifies abbreviations without confusing Philemon and Philippians', () => {
  assert.equal(S.normRef('Phil 2:3'), S.normRef('Philippians 2:3'));
  assert.equal(S.normRef('Ps 67:1'), S.normRef('Psalm 67:1'));
  assert.equal(S.normRef('2 Cor 5:14'), S.normRef('2 Corinthians 5:14'));
  assert.equal(S.normRef('Philemon 1:6'), S.normRef('Philemon 6'));
  assert.notEqual(S.normRef('Philemon 6'), S.normRef('Philippians 6:1'));
});

test('migrateLibrary removes matching placeholders, adds library verses, stays idempotent, and does not flood today', () => {
  global.window = {};
  delete require.cache[require.resolve('../seeds.js')];
  delete require.cache[require.resolve('../library-verses.js')];
  require('../seeds.js');
  require('../library-verses.js');
  const seeds = global.window.SEED_VERSES;
  const lib = global.window.LIBRARY_VERSES;
  const placeholders = seeds.map(s => S.makeCard(s, T0));
  placeholders[0].blockReps = 4;
  const first = S.migrateLibrary(placeholders, lib, seeds, T0);
  assert.equal(first.removed, 8);
  assert.equal(first.added, 195);
  assert.equal(first.cards.length, 195);
  assert.ok(first.cards.every(c => c.phase === 'review'));
  assert.ok(first.cards.every(c => S.describe(c, T0).stage === 'lifetime'));
  const offsets = first.cards.map(c => S.daysBetween(S.LIBRARY_ANCHOR, c.due));   // staggered from the fixed library anchor (sm-v25)
  assert.ok(Math.min(...offsets) >= 0 && Math.max(...offsets) <= 119);
  assert.ok(new Set(offsets).size >= 50, 'dues should be spread across the 120-day window');
  const due = first.cards.filter(c => S.isDue(c, T0));
  assert.ok(due.length <= 8, 'due today was ' + due.length);
  const again = S.migrateLibrary(first.cards, lib, seeds, T0);
  assert.equal(again.changed, false);
  assert.equal(again.added, 0);
  assert.equal(again.removed, 0);
  const custom = S.makeCard({ id: 'seed-phil2-3', ref: 'Philippians 2:3', text: 'custom wording', translation: 'ESV' }, T0);
  const withoutPhil = first.cards.filter(c => S.normRef(c.ref) !== S.normRef('Philippians 2:3'));
  const mixed = S.migrateLibrary(withoutPhil.concat([custom]), lib, seeds, T0);
  assert.equal(mixed.removed, 0);
  assert.equal(mixed.cards.filter(c => S.normRef(c.ref) === S.normRef('Philippians 2:3')).length, 1);
  const user = S.makeCard({ id: 'user-1', ref: 'Rom 3:23', text: 'x', translation: 'ESV' }, T0);
  const mid = first.cards.filter(c => S.normRef(c.ref) !== S.normRef('Romans 3:23'));
  const dup = S.migrateLibrary(mid.concat([user]), lib, seeds, T0);
  assert.equal(dup.cards.filter(c => S.normRef(c.ref) === S.normRef('Romans 3:23')).length, 1);
  assert.equal(dup.cards.find(c => c.id === 'user-1').text, 'x');
});


test('migrateLibrary rewrites the Psalm 46:5 typo in place and leaves Psalm 49:6 alone', () => {
  global.window = {};
  delete require.cache[require.resolve('../library-verses.js')];
  require('../library-verses.js');
  const lib = global.window.LIBRARY_VERSES;
  const typo = lib.find(v => v.ref === 'Psalm 49:5');
  const six = lib.find(v => v.ref === 'Psalm 49:6');
  assert.ok(typo && typo.id === 'lib-psalm-49-5' && typo.cardNumber === '31');
  assert.match(typo.text, /^Why should I fear in times of trouble/);
  assert.ok(six && six.id === 'lib-psalm-49-6' && six.cardNumber === '59');
  assert.equal(lib.filter(v => /Psalm 46:5/.test(v.ref) || v.id === 'lib-psalm-46-5').length, 0);
  assert.equal(lib.filter(v => v.ref === 'Psalm 49:5').length, 1);

  const old = S.makeLibraryCard({
    id: 'lib-psalm-46-5', ref: 'Psalm 46:5', translation: 'ESV',
    text: 'God is in the midst of her; she shall not be moved; God will help her when morning dawns.',
    memorized: '2013-07-09', cardNumber: '31'
  }, T0);
  old.due = '2027-01-15';
  old.lastAttempt = '2026-12-01';
  old.phase = 'review';
  old.reviewStart = '2013-07-09';
  const neighbor = S.makeLibraryCard(six, T0);
  neighbor.due = '2026-12-20';
  neighbor.lastAttempt = '2026-12-02';   // practised, so its own due date is kept
  const first = S.migrateLibrary([old, neighbor], lib, [], T0);
  assert.equal(first.renamed, 1);
  assert.equal(first.added, 193); // the rest of the 195, minus the two already present
  const moved = first.cards.find(c => c.id === 'lib-psalm-49-5');
  assert.ok(moved);
  assert.equal(moved.ref, 'Psalm 49:5');
  assert.equal(moved.text, typo.text);
  assert.equal(moved.due, '2027-01-15');
  assert.equal(moved.lastAttempt, '2026-12-01');
  assert.equal(moved.reviewStart, '2013-07-09');
  assert.equal(moved.cardNumber, '31');
  assert.equal(first.cards.filter(c => c.id === 'lib-psalm-46-5' || c.ref === 'Psalm 46:5').length, 0);
  assert.equal(first.cards.filter(c => c.ref === 'Psalm 49:5').length, 1);
  const kept = first.cards.find(c => c.id === 'lib-psalm-49-6');
  assert.equal(kept.ref, 'Psalm 49:6');
  assert.equal(kept.due, '2026-12-20');
  assert.equal(kept.text, six.text);
  const again = S.migrateLibrary(first.cards, lib, [], T0);
  assert.equal(again.changed, false);
  assert.equal(again.renamed, 0);
  assert.equal(again.added, 0);
});

test('isLongTermReview is weekly/monthly/lifetime only, not daily, block, or recovery', () => {
  const life = Object.assign(S.makeCard({ id: 'life', ref: 'Life 1:1', text: 'x' }, T0), {
    phase: 'review', reviewStart: S.addDays(T0, -2000), due: S.addDays(T0, 40), lastAttempt: '2019-01-01'
  });
  const weekly = Object.assign(S.makeCard({ id: 'wk', ref: 'Week 1:1', text: 'x' }, T0), {
    phase: 'review', reviewStart: S.addDays(T0, -60), due: T0, lastAttempt: T0
  });
  const daily = Object.assign(S.makeCard({ id: 'day', ref: 'Day 1:1', text: 'x' }, T0), {
    phase: 'review', reviewStart: T0, due: T0, lastAttempt: T0
  });
  const rec = Object.assign(S.makeCard({ id: 'rec', ref: 'Rec 1:1', text: 'x' }, T0), {
    phase: 'review', reviewStart: S.addDays(T0, -2000), due: T0, lastAttempt: T0,
    pendingCorrection: { needed: 3, done: 0 }
  });
  const block = S.makeCard({ id: 'blk', ref: 'Block 1:1', text: 'x' }, T0);
  assert.equal(S.isLongTermReview(life, T0), true);
  assert.equal(S.isLongTermReview(weekly, T0), true);
  assert.equal(S.isLongTermReview(daily, T0), false);
  assert.equal(S.isLongTermReview(rec, T0), false);
  assert.equal(S.isLongTermReview(block, T0), false);
  assert.equal(S.isLongTermReview(null, T0), false);
});

test('pickEndless: least-recent first, no repeats until a full cycle, due dates untouched', () => {
  function lt(id, last, due) {
    return Object.assign(S.makeCard({ id: id, ref: 'Book 1:' + id, text: 'text ' + id }, T0), {
      phase: 'review', reviewStart: S.addDays(T0, -2000), due: due, lastAttempt: last, memorized: last
    });
  }
  const c = lt('c', '2019-01-01', '2027-03-01');
  const a = lt('a', '2020-01-01', '2027-01-01');
  const b = lt('b', '2021-01-01', '2027-02-01');
  const daily = Object.assign(S.makeCard({ id: 'd', ref: 'Daily 1:1', text: 'd' }, T0), {
    phase: 'review', reviewStart: T0, due: T0, lastAttempt: '2000-01-01'
  });
  const rec = Object.assign(lt('r', '2000-01-01', '2027-04-01'), { pendingCorrection: { needed: 3, done: 0 } });
  const block = S.makeCard({ id: 'blk', ref: 'Block 1:1', text: 'b' }, T0);
  const cards = [a, b, c, daily, rec, block];
  const snap = cards.map(x => ({ id: x.id, due: x.due, lastAttempt: x.lastAttempt, phase: x.phase, pending: x.pendingCorrection || null }));
  let seen = [], last = null, order = [];
  for (let i = 0; i < 6; i++) {
    const r = S.pickEndless(cards, seen, last, T0);
    assert.ok(r.card, 'expected a pick at step ' + i);
    assert.ok(['a', 'b', 'c'].includes(r.card.id));
    if (r.resetSeen) seen = [];
    if (i < 3) assert.equal(r.cycled, false);
    if (i === 3) assert.equal(r.cycled, true);
    order.push(r.card.id);
    if (seen.indexOf(r.card.id) < 0) seen.push(r.card.id);
    last = r.card.id;
  }
  assert.deepEqual(order.slice(0, 3), ['c', 'a', 'b']);
  assert.equal(order[3], 'c', 'after a full cycle, skip the card just finished and restart with the least-recent');
  assert.equal(new Set(order.slice(0, 3)).size, 3);
  assert.deepEqual(cards.map(x => ({ id: x.id, due: x.due, lastAttempt: x.lastAttempt, phase: x.phase, pending: x.pendingCorrection || null })), snap);
  assert.equal(S.pickEndless([daily, block], [], null, T0).card, null);
});

test('nextEndless: starts at the least-recent, walks the ring, wraps, skips missing ids, leaves dues alone', () => {
  function lt(id, last, ref) {
    return Object.assign(S.makeCard({ id: id, ref: ref || ('Book 1:' + id), text: 'text ' + id }, T0), {
      phase: 'review', reviewStart: S.addDays(T0, -2000), due: '2027-03-01', lastAttempt: last, memorized: last
    });
  }
  const c = lt('c', '2019-01-01');
  const a = lt('a', '2020-01-01');
  const b = lt('b', '2021-01-01');
  const daily = Object.assign(S.makeCard({ id: 'd', ref: 'Daily 1:1', text: 'd' }, T0), {
    phase: 'review', reviewStart: T0, due: T0, lastAttempt: '2000-01-01'
  });
  const cards = [a, b, c, daily];
  const snap = JSON.stringify(cards.map(x => ({ id: x.id, due: x.due, lastAttempt: x.lastAttempt })));
  const pool = S.endlessPool(cards, T0);
  assert.deepEqual(pool.map(x => x.id), ['c', 'a', 'b']);
  assert.equal(S.nextEndless(cards, null, T0).id, 'c');
  assert.equal(S.nextEndless(cards, 'c', T0).id, 'a');
  assert.equal(S.nextEndless(cards, 'a', T0).id, 'b');
  assert.equal(S.nextEndless(cards, 'b', T0).id, 'c', 'wraps around to the first card');
  assert.equal(S.nextEndless(cards, 'gone', T0).id, 'c', 'a missing bookmark falls back to the first card');
  assert.equal(S.nextEndless([daily], null, T0), null, 'daily-stage cards are not in the endless pool');
  assert.equal(JSON.stringify(cards.map(x => ({ id: x.id, due: x.due, lastAttempt: x.lastAttempt }))), snap);
});



test('sm-v25: library schedule is the same whichever day a device imports it; never-practised cards line up, practised ones are kept', () => {
  global.window = {};
  delete require.cache[require.resolve('../library-verses.js')];
  require('../library-verses.js');
  const lib = global.window.LIBRARY_VERSES;
  const mac = S.migrateLibrary([], lib, [], '2026-12-04').cards;
  const phone = S.migrateLibrary([], lib, [], '2026-12-05').cards;
  const later = S.migrateLibrary([], lib, [], '2027-02-01').cards;
  assert.deepEqual(phone.map(c => c.due), mac.map(c => c.due));
  assert.deepEqual(later.map(c => c.due), mac.map(c => c.due));
  // a device that imported with the old per-day stagger: untouched cards are moved onto the shared schedule, quietly
  const shifted = mac.map(c => Object.assign({}, c, { due: S.addDays(c.due, 1) }));
  shifted[0].lastAttempt = '2026-12-04'; shifted[0].due = '2027-04-03';   // practised card: left alone
  const fixed = S.migrateLibrary(shifted, lib, [], '2026-12-05');
  assert.equal(fixed.rescheduled, 194);
  assert.equal(fixed.added, 0);
  assert.equal(fixed.cards[0].due, '2027-04-03');
  assert.deepEqual(fixed.cards.slice(1).map(c => c.due), mac.slice(1).map(c => c.due));
  assert.equal(S.migrateLibrary(fixed.cards, lib, [], '2026-12-06').changed, false);
  // a card in the block phase (e.g. relearning after two misses) is never rescheduled
  const blk = mac.map(c => Object.assign({}, c));
  blk[1] = Object.assign({}, blk[1], { phase: 'block', blockDay: 1, due: '2026-12-05' });
  assert.equal(S.migrateLibrary(blk, lib, [], '2026-12-05').cards[1].due, '2026-12-05');
  // a verse memorized after the anchor staggers from its memorized date
  const newer = S.makeLibraryCard({ id: 'lib-x', ref: 'X 1:1', text: 'x', translation: 'ESV', memorized: '2027-03-01' }, '2027-03-05');
  assert.ok(newer.due >= '2027-03-01');
});
