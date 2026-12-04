/* Replays the real attempts from the 3:25 PM ET debug export (sm-v17 era) through the sm-v18 grading. */
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const G = require('../grading.js');
global.window = {}; eval(fs.readFileSync(path.join(__dirname, '..', 'translation-notes.js'), 'utf8'));
const NOTES = window.TRANSLATION_NOTES;
const FX = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'real-attempts-20261204-1525.json'), 'utf8')).attempts;
const at = ref => FX.find(a => a.ref === ref);
const bad = r => r.ops.filter(o => ['sub', 'missed', 'extra'].includes(o.type));
const grade = (ref, which) => G.gradeStrict(at(ref)[which], at(ref).refText);

test('Matthew 28:19: "there for" is "therefore" (was 2 errors with Web Speech)', () => {
  const r = grade('Matthew 28:19', 'webspeech');
  assert.equal(r.pass, true);
  const acc = r.ops.filter(o => o.type === 'accepted');
  assert.equal(acc.length, 1); assert.equal(acc[0].kind, 'compound'); assert.equal(acc[0].heard, 'there for');
});
test('Matthew 5:11: "other" for "utter" is accepted, shown as accepted (was a fail)', () => {
  const r = grade('Matthew 5:11', 'webspeech');
  assert.equal(r.pass, true);
  const acc = r.ops.filter(o => o.type === 'accepted');
  assert.deepEqual(acc.map(o => [o.target, o.heard, o.kind]), [['utter', 'other', 'soundalike']]);
  assert.equal(r.summary.accepted, 1); assert.equal(r.summary.errors, 0);
});
test('Colossians 3:5: Whisper passes; Web Speech now only fails on "and purity" for "impurity" (was 4 errors)', () => {
  assert.equal(grade('Colossians 3:5', 'whisperBase').pass, true);
  const ws = grade('Colossians 3:5', 'webspeech');
  assert.equal(ws.pass, false); assert.equal(ws.summary.errors, 2);   // extra "and" + "impurity"→"purity"
  assert.ok(ws.ops.some(o => o.type === 'accepted' && o.heard === 'there for'));
});
test('Romans 3:23 and Galatians 2:20 improve with Whisper (fewer errors than Web Speech)', () => {
  for (const ref of ['Romans 3:23', 'Galatians 2:20']) {
    const ws = grade(ref, 'webspeech').summary.errors, wh = grade(ref, 'whisperBase').summary.errors;
    assert.ok(wh < ws, ref + ': ' + wh + ' < ' + ws);
    assert.equal(wh, 1);   // one residual word each ("short at", "In the life"): treated as real
  }
});
test('2 Corinthians 5:14 controls/compels still fails, now with a translation note', () => {
  const r = grade('2 Corinthians 5:14', 'webspeech');
  assert.equal(r.pass, false); assert.equal(r.summary.errors, 1);
  const notes = G.translationNotes(r.ops, NOTES['2 Corinthians 5:14'], at('2 Corinthians 5:14').translation);
  assert.equal(at('2 Corinthians 5:14').translation, 'NIV');
  assert.deepEqual(notes.map(n => [n.word, n.translation]), [['controls', 'ESV']]);
  // Whisper heard the same word
  assert.equal(grade('2 Corinthians 5:14', 'whisperBase').pass, false);
});
test('Romans 5:8 "demonstrates" (NIV) on an ESV card: still a miss, noted as NIV; Proverbs 25:28 "man" noted as ESV', () => {
  const r = grade('Romans 5:8', 'webspeech');
  assert.equal(r.pass, false);
  assert.deepEqual(G.translationNotes(r.ops, NOTES['Romans 5:8'], 'ESV').map(n => [n.word, n.translation]), [['demonstrates', 'NIV']]);
  const p = grade('Proverbs 25:28', 'webspeech');
  assert.equal(p.pass, false);
  assert.ok(G.translationNotes(p.ops, NOTES['Proverbs 25:28'], 'NIV').some(n => n.word === 'man' && n.translation === 'ESV'));
});
test('a word from the card\'s own translation never gets a note, and a wrong-card translation gets none', () => {
  assert.deepEqual(G.translationNotes([{ id: 0, type: 'sub', target: 'x', heard: 'compels' }], NOTES['2 Corinthians 5:14'], 'NIV'), []);
  assert.deepEqual(G.translationNotes([{ id: 0, type: 'sub', target: 'x', heard: 'controls' }], NOTES['2 Corinthians 5:14'], 'KJV'), []);
  assert.deepEqual(G.translationNotes([{ id: 0, type: 'sub', target: 'x', heard: 'controls' }], undefined, 'NIV'), []);
});
test('real slips are NOT excused: from/for (Galatians 6:14), on/in (2 Timothy 2:22), extra "of" (Ephesians 2:8), missed "the" (1 Timothy 1:17)', () => {
  assert.equal(grade('Galatians 6:14', 'webspeech').pass, false);
  assert.ok(bad(grade('Galatians 6:14', 'webspeech')).some(o => o.target === 'from' && o.heard === 'for'));
  assert.ok(bad(grade('2 Timothy 2:22', 'webspeech')).some(o => o.target === 'on' && o.heard === 'in'));
  assert.equal(grade('Ephesians 2:8', 'webspeech').pass, false);
  assert.equal(grade('1 Timothy 1:17', 'webspeech').pass, false);
  assert.equal(grade('Romans 10:9', 'webspeech').pass, false);
});
test('nothing that passed under sm-v17 fails now, and the count of passes goes up (Web Speech transcripts)', () => {
  let was = 0, now = 0;
  for (const a of FX) {
    const r = G.gradeStrict(a.webspeech, a.refText);
    if (a.oldPass) { was++; assert.equal(r.pass, true, a.ref + ' passed before'); }
    if (r.pass) now++;
  }
  assert.equal(was, 5); assert.ok(now >= 7, 'passes now: ' + now);
});
test('Whisper never hides what it changed: the diff for a Whisper transcript lists its own differences (Proverbs 1:7 extra "that")', () => {
  const r = grade('Proverbs 1:7', 'whisperBase');
  assert.equal(r.pass, false); assert.deepEqual(bad(r).map(o => o.type + ':' + (o.heard || o.target)), ['extra:that']);
});
test('every accepted word on the real transcripts is a listed sound-alike or a compound (no surprises)', () => {
  const seen = new Set();
  for (const a of FX) for (const w of ['webspeech', 'whisperBase', 'whisperTiny']) if (a[w]) G.gradeStrict(a[w], a.refText).ops.filter(o => o.type === 'accepted').forEach(o => seen.add(o.kind + ':' + o.target.toLowerCase().replace(/[^a-z ]/g, '') + '<' + o.heard));
  assert.deepEqual([...seen].sort(), ['compound:am<im', 'compound:i<im', 'compound:therefore<there for', 'soundalike:are<or', 'soundalike:utter<other']);
});
