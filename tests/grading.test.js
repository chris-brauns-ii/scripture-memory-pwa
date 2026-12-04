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

// ---------- sm-v18: compounds, sound-alikes, translation notes ----------
const T1 = 'Put to death therefore what is earthly in you.';
test('compound: "there for" = "therefore", "where for" = "wherefore"', () => {
  assert.equal(G.gradeStrict('put to death there for what is earthly in you', T1).pass, true);
  assert.equal(G.gradeStrict('and wherefore is it so', 'And wherefore is it so').pass, true);
  assert.equal(G.gradeStrict('and where for is it so', 'And wherefore is it so').pass, true);
});
test('compound: "into" for "in to" and "in to" for "into"; "im" for "I am"', () => {
  assert.equal(G.gradeStrict('he went into the house', 'he went in to the house').pass, true);
  assert.equal(G.gradeStrict('he went in to the house', 'he went into the house').pass, true);
  assert.equal(G.gradeStrict('im the way', 'I am the way').pass, true);
  assert.equal(G.gradeStrict('i am the way', "I'm the way").pass, true);
});
test('compound is only forgiven when it really is the same words: a missing half still fails', () => {
  const r = G.gradeStrict('put to death there what is earthly in you', T1);
  assert.equal(r.pass, false);
  assert.equal(G.gradeStrict('he went in the house', 'he went into the house').pass, false);
});
test('accepted ops are visible, not hidden, and count as correct', () => {
  const r = G.gradeStrict('and utter all kinds of evil', 'and utter all kinds of evil'.replace('utter', 'utter'));
  assert.equal(r.summary.accepted, 0);
  const r2 = G.gradeStrict('and other all kinds of evil', 'and utter all kinds of evil');
  assert.equal(r2.pass, true); assert.equal(r2.summary.accepted, 1); assert.equal(r2.summary.flagged, 0);
  const a = r2.ops.find(o => o.type === 'accepted'); assert.equal(a.heard, 'other'); assert.equal(a.target, 'utter');
  assert.equal(r2.ops.filter(o => o.target).map(o => o.target).join(' '), 'and utter all kinds of evil');
});
test('sound-alikes are directional where they are not true homophones', () => {
  assert.equal(G.gradeStrict('we or the people', 'we are the people').pass, true);     // verse "are", heard "or"
  assert.equal(G.gradeStrict('we are the people', 'we or the people').pass, false);    // verse "or", heard "are": not excused
  assert.equal(G.gradeStrict('the other word', 'the utter word').pass, true);
  assert.equal(G.gradeStrict('the utter word', 'the other word').pass, false);
});
test('true homophones are accepted either way (there/their, to/too, no/know)', () => {
  assert.equal(G.gradeStrict('their is no one', 'there is no one').pass, true);
  assert.equal(G.gradeStrict('me too', 'me to').pass, true);
  assert.equal(G.gradeStrict('i no it', 'I know it').pass, true);
});
test('deliberately NOT sound-alikes: on/in, from/for, a/the, and/an, is/his, sin/sinned', () => {
  [['on', 'in'], ['in', 'on'], ['from', 'for'], ['for', 'from'], ['a', 'the'], ['and', 'an'], ['is', 'his'], ['sin', 'sinned']].forEach(([t, h]) => {
    assert.equal(G.gradeStrict('we ' + h + ' it', 'we ' + t + ' it').pass, false, t + '/' + h);
    assert.equal(G.soundsAlike(h, t), false, t + '/' + h);
  });
});
test('summarize: accepted never counts as an error and an override tap on it is not needed', () => {
  const s = G.summarize([{ id: 0, type: 'accepted' }, { id: 1, type: 'match' }, { id: 2, type: 'sub' }], []);
  assert.equal(s.errors, 1); assert.equal(s.accepted, 1); assert.equal(s.flagged, 1);
});
test('translationNotes: matches inflections, ignores matches and the card\'s own wording', () => {
  const entry = { ESV: ['controls', 'utter'], NIV: ['compels', 'demonstrate'] };
  const ops = [{ id: 0, type: 'sub', target: 'compels', heard: 'controls' }, { id: 1, type: 'sub', target: 'shows', heard: 'demonstrates' }, { id: 2, type: 'match', target: 'x', heard: 'controls' }, { id: 3, type: 'missed', target: 'utter', heard: null }];
  assert.deepEqual(G.translationNotes(ops, entry, 'NIV').map(n => n.id + n.translation), ['0ESV']);
  assert.deepEqual(G.translationNotes(ops, entry, 'ESV').map(n => n.id + n.translation), ['1NIV']);
});
