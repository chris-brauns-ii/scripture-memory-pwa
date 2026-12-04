const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../grading.js');

const V = 'Do nothing from selfish ambition or conceit, but in humility count others more significant than yourselves.';
const V2 = 'who, though he was in the form of God, did not count equality with God a thing to be grasped,';
const WRONG = 'Let each of you look not only to his own interests, but also to the interests of others.';

// ---------- strict (review) ----------
test('strict: perfect recitation passes with 0 errors', () => {
  const r = G.gradeStrict('do nothing from selfish ambition or conceit but in humility count others more significant than yourselves', V);
  assert.equal(r.pass, true); assert.equal(r.summary.errors, 0);
  assert.ok(r.ops.every(o => o.type === 'match'));
});
test('strict: punctuation/case differences are ignored (incl. LORD vs Lord)', () => {
  assert.equal(G.gradeStrict('DO NOTHING, from selfish ambition; or conceit... but IN humility — count others more significant than yourselves!', V).pass, true);
  assert.equal(G.gradeStrict('the LORD is my shepherd', 'The Lord is my shepherd.').pass, true);
  assert.equal(G.gradeStrict("Timothy's worth", 'Timothy’s worth').pass, true);
});
test('strict: numbers become words; fillers (um/uh) ignored in transcript', () => {
  assert.equal(G.gradeStrict('in 2 or 3 days', 'in two or three days').pass, true);
  assert.equal(G.gradeStrict('on the 25th', 'on the 25th').pass, true);
  assert.deepEqual(G.normalize('twenty-five'), ['twenty', 'five']);
  assert.deepEqual(G.normalize('25'), ['twenty', 'five']);
  assert.equal(G.gradeStrict('do nothing um from selfish uh ambition or conceit but in humility count others more significant than yourselves', V).pass, true);
});
test('strict: a skipped word is reported as missed', () => {
  const r = G.gradeStrict('do nothing from selfish ambition or but in humility count others more significant than yourselves', V);
  assert.equal(r.pass, false); assert.equal(r.summary.errors, 1);
  const bad = r.ops.filter(o => o.type !== 'match');
  assert.equal(bad.length, 1); assert.equal(bad[0].type, 'missed'); assert.equal(bad[0].target, 'conceit,');
});
test('strict: a swapped word is reported as a substitution', () => {
  const r = G.gradeStrict('do nothing from selfish ambition or conceit but in humility count others more important than yourselves', V);
  assert.equal(r.pass, false); assert.equal(r.summary.errors, 1);
  const bad = r.ops.filter(o => o.type !== 'match')[0];
  assert.equal(bad.type, 'sub'); assert.equal(bad.heard, 'important'); assert.equal(bad.target, 'significant');
});
test('strict: an extra word is reported as extra', () => {
  const r = G.gradeStrict('do nothing from selfish ambition or conceit but in true humility count others more significant than yourselves', V);
  assert.equal(r.summary.errors, 1);
  const bad = r.ops.filter(o => o.type !== 'match')[0];
  assert.equal(bad.type, 'extra'); assert.equal(bad.heard, 'true');
});
test('strict: wrong verse fails with many errors', () => {
  const r = G.gradeStrict(WRONG, V);
  assert.equal(r.pass, false); assert.ok(r.summary.errors > 8);
});
test('strict: half recitation fails; missed words counted', () => {
  const half = 'do nothing from selfish ambition or conceit but';
  const r = G.gradeStrict(half, V);
  assert.equal(r.pass, false); assert.equal(r.summary.missed, 8); assert.equal(r.summary.errors, 8);
});
test('strict: empty transcript fails with every word missed', () => {
  const r = G.gradeStrict('', V);
  assert.equal(r.pass, false); assert.equal(r.summary.missed, G.normalize(V).length);
});
test('strict: tap-to-override removes errors; all overridden => pass', () => {
  const r = G.gradeStrict('do nothing from selfish ambition or conceit but in humility count others more important than yourselves', V);
  const id = r.ops.find(o => o.type === 'sub').id;
  const r2 = G.gradeStrict('do nothing from selfish ambition or conceit but in humility count others more important than yourselves', V, [id]);
  assert.equal(r2.pass, true); assert.equal(r2.summary.errors, 0); assert.equal(r2.summary.overridden, 1);
});
test('strict: ops cover every target word exactly once, in order', () => {
  const r = G.gradeStrict('do nothing selfish ambition or banana conceit but in humility count others more significant than yourselves', V2);
  const tgt = r.ops.filter(o => o.target).map(o => o.target).join(' ');
  assert.equal(tgt, V2);
});

// ---------- loose (block) ----------
test('loose: perfect recitation passes', () => {
  const r = G.gradeLoose(V, V); assert.equal(r.pass, true); assert.equal(r.similarity, 1); assert.equal(r.lengthRatio, 1);
});
test('loose: punctuation/case differences pass', () => {
  assert.equal(G.gradeLoose('DO NOTHING from selfish ambition, or conceit; but in humility count others more significant than yourselves', V).pass, true);
});
test('loose: skipped word or swapped word still passes (not strict)', () => {
  assert.equal(G.gradeLoose('do nothing from selfish ambition or but in humility count others more significant than yourselves', V).pass, true);
  assert.equal(G.gradeLoose('do nothing from selfish ambition or conceit but in humility count others more important than yourselves', V).pass, true);
});
test('loose: wrong verse fails', () => {
  const r = G.gradeLoose(WRONG, V); assert.equal(r.pass, false); assert.ok(r.reasons.some(x => /wrong/.test(x)));
});
test('loose: half recitation fails (too short)', () => {
  const r = G.gradeLoose('do nothing from selfish ambition or conceit but in humility', V);
  assert.equal(r.pass, false); assert.ok(r.lengthRatio < 0.75); assert.ok(r.reasons.includes('too short'));
});
test('loose: rambling too long fails', () => {
  const r = G.gradeLoose(V + ' ' + V, V); assert.equal(r.pass, false); assert.ok(r.reasons.includes('too long'));
});
test('loose: silence fails', () => { assert.equal(G.gradeLoose('', V).pass, false); });

// ---------- helpers ----------
test('firstLetterHint keeps punctuation', () => {
  assert.equal(G.firstLetterHint('Do nothing from selfish ambition or conceit,'), 'D n f s a o c,');
});
test('cleanPastedText strips verse numbers / footnote marks / whitespace', () => {
  assert.equal(G.cleanPastedText('  3 Do   nothing\n from [a] selfish '), 'Do nothing from selfish');
});

test('isNoise: transcripts under ~25% of the verse are noise; longer misses are not', () => {
  const no = G.gradeLoose('No', V);
  const mel = G.gradeLoose('Melbourne', V);
  const like = G.gradeLoose('That I know like like like', V);
  const half = G.gradeLoose('do nothing from selfish ambition or conceit but in humility', V);
  assert.ok(no.lengthRatio < 0.25 && G.isNoise(no));
  assert.ok(mel.lengthRatio < 0.25 && G.isNoise(mel));
  assert.ok(like.lengthRatio > 0.25 && !G.isNoise(like));
  assert.ok(!G.isNoise(half));
  assert.ok(!G.isNoise(G.gradeLoose(V, V)));
  assert.equal(G.isNoise(null), false);
});
