/* sm-v26: close-miss checker helpers, iniquity sound-alike, half-finished wrong-verse detection, note guard, prompt decode. */
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const G = require('../grading.js');
global.window = {};
for (const f of ['translation-notes.js', 'library-verses.js', 'extra-verses.js']) eval(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'));
const NOTES = window.TRANSLATION_NOTES, LIB = window.LIBRARY_VERSES, CORPUS = LIB.concat(window.EXTRA_VERSES);
const card = ref => LIB.find(v => v.ref === ref);
const Store = require('../store.js');

test('settings: the close-miss checker is on by default with whisper-small.en, prompt seeding off', () => {
  assert.equal(Store.DEFAULTS.closeCheck, true);
  assert.equal(Store.DEFAULTS.closeCheckModel, 'Xenova/whisper-small.en');
  assert.equal(Store.DEFAULTS.closeCheckPrompt, 'off');
});

test('sound-alike: "inequity" counts as "iniquity" (Psalm 49:5, browser speech)', () => {
  const c = card('Psalm 49:5');
  const g = G.gradeStrict('why should I fear in times of trouble when the inequity of those who cheat me surrounds me', c.text);
  assert.equal(g.pass, true); assert.equal(g.summary.accepted, 1);
  assert.equal(G.soundsAlike('inequity', 'iniquity'), true);
  assert.equal(G.soundsAlike('iniquity', 'inequity'), false, 'one direction only: the verse word is always iniquity');
});

test('wrong verse (opening): short / abandoned recitations of another verse are named', () => {
  const cases = [
    ['Psalm 49:5', 'Oh God, you are my', 'Psalm 63:1'],
    ['Psalm 49:5', 'O God you are my God earnestly', 'Psalm 63:1'],
    ['Acts 20:24', 'I have been crucified with Christ, it is no longer I who live', 'Galatians 2:20'],
    // the real 12-05 attempts (browser speech and Whisper), abandoned with "no, not that"
    ['Acts 20:24', "I've been crucified with Christ is no longer I have no not that", 'Galatians 2:20'],
    ['Acts 20:24', "I've been crucified with Christ. There's no longer I who have no no not that I've no", 'Galatians 2:20'],
    ['Philippians 2:3', 'let each of you look not only', 'Philippians 2:4']
  ];
  for (const [ref, said, want] of cases) {
    const w = G.findWrongVerse(said, card(ref), CORPUS);
    assert.ok(w, ref + ': ' + said); assert.equal(w.ref, want); assert.equal(w.kind, 'opening');
  }
});

test('wrong verse (opening): never flags the card\'s own opening, short or long, for any library verse', () => {
  let flagged = [];
  for (const v of LIB) {
    const w = v.text.split(/\s+/);
    for (const k of [4, 5, 6, 8, 10, 14]) { const x = G.findWrongVerse(w.slice(0, k).join(' '), v, CORPUS); if (x) flagged.push(v.ref + '/' + k + '->' + x.ref); }
  }
  assert.deepEqual(flagged, []);
});

test('wrong verse (opening): not on a near miss, too-short input, or a real start of the card', () => {
  assert.equal(G.findWrongVerse('o god you', card('Psalm 49:5'), CORPUS), null);
  assert.equal(G.findWrongVerse('For all have sinned and fallen short', card('Romans 3:23'), CORPUS), null);
  assert.equal(G.findWrongVerse('But I do not account my life', card('Acts 20:24'), CORPUS), null);
  assert.equal(G.findWrongVerse('Why should I faint in times of trouble', card('Psalm 49:5'), CORPUS), null);
});

test('wrong verse: the whole-verse matches from sm-v25 still win (kind "full")', () => {
  const w = G.findWrongVerse('Whatever you do in order to do everything in the name of the Lord Jesus giving God the father through him', card('1 Corinthians 10:31'), CORPUS);
  assert.equal(w.ref, 'Colossians 3:17'); assert.equal(w.kind, 'full');
});

test('translation notes: a word inside a long stretch of misses is not labelled (John 8:31 trailing off into "little children")', () => {
  const c = card('John 8:31');
  const n = G.translationNotes(G.gradeStrict('So Jesus said to the Jews who had believed him, little children', c.text).ops, NOTES['John 8:31'], c.translation);
  assert.deepEqual(n, []);
  // a real one-word translation swap is still noted
  const c2 = card('1 Corinthians 10:13');
  const said = c2.text.replace('ability', 'abilities');
  if (said !== c2.text) {
    const n2 = G.translationNotes(G.gradeStrict(said, c2.text).ops, NOTES['1 Corinthians 10:13'], c2.translation);
    assert.ok(n2.length >= 1, JSON.stringify(n2));
  }
});

test('divergentRuns: lengths of non-matching stretches', () => {
  const ops = [{ type: 'match' }, { type: 'sub' }, { type: 'match' }, { type: 'missed' }, { type: 'missed' }, { type: 'extra' }, { type: 'accepted' }];
  assert.deepEqual(G.divergentRuns(ops), [0, 1, 0, 3, 3, 3, 0]);
});

test('corroborated: a prompted fix is only trusted when an unprompted recogniser heard that word right', () => {
  const t = card('Psalm 49:5').text;
  const slip = t.replace('fear', 'faint');
  assert.equal(G.corroborated(slip, t, [slip, slip]), false, 'every recogniser heard "faint": a real slip');
  assert.equal(G.corroborated(slip, t, [t.replace('trouble', 'travel'), slip]), true, 'browser speech heard "fear" right');
  assert.equal(G.corroborated(slip, t, []), false);
  assert.equal(G.corroborated(t, t, []), true, 'nothing to fix');
  const extra = t.replace('when the', 'when the the');
  assert.equal(G.corroborated(extra, t, [extra]), false);
  assert.equal(G.corroborated(extra, t, [t]), true);
});

test('prompted decode: verse goes in as <|startofprev|> prompt, is cut off the output, and keeps the last 223 tokens', async () => {
  const Speech = require('../speech.js').Speech || global.Speech || require('../speech.js');
  const ids = { '<|startofprev|>': 50360, '<|startoftranscript|>': 50257, '<|notimestamps|>': 50362 };
  let gen = null;
  const tok = function (text) { return { input_ids: { data: text.trim().split(/\s+/).map((w, i) => 1000 + i) } }; };
  tok.model = { tokens_to_ids: new Map(Object.entries(ids)) };
  tok.decode = seq => seq.map(x => 'w' + x).join(' ');
  const pipe = { tokenizer: tok, processor: async a => ({ input_features: 'F' }), model: { generate: async (f, o) => { gen = o; return { tolist: () => [o.decoder_input_ids.concat([7, 8])] }; } } };
  const long = Array.from({ length: 300 }, (_, i) => 'w' + i).join(' ');
  const r = await Speech._promptedDecode(pipe, new Float32Array(16000), long);
  assert.equal(r.text, 'w7 w8', 'only the generated tokens come back');
  assert.equal(r.promptTokens, 223);
  assert.equal(gen.decoder_input_ids[0], 50360); assert.deepEqual(gen.decoder_input_ids.slice(-2), [50257, 50362]);
  assert.equal(gen.decoder_input_ids.length, 1 + 223 + 2); assert.equal(gen.forced_decoder_ids, null);
  await assert.rejects(Speech._promptedDecode(pipe, new Float32Array(16000 * 31), 'x'), /30 s/);
});

// ---------- endless bookmark sync (public.user_prefs) ----------
const SM = require('../syncmerge.js');

test('bookmark: Store keeps {cardId, finished, from, at}; at only moves when the bookmark changes; cloud values keep their time', () => {
  Store.setUser('bm-user');
  let fired = [];
  Store.onEndlessResumeSaved = m => fired.push(m);
  Store.saveEndlessResume('lib-a', false, { from: 'lib-z', finished: true });
  const m1 = Store.loadEndlessResumeMeta();
  assert.equal(m1.cardId, 'lib-a'); assert.equal(m1.finished, true); assert.equal(m1.from, 'lib-z'); assert.ok(m1.at > 0);
  assert.equal(fired.length, 1);
  Store.saveEndlessResume('lib-a', false);                    // same spot (e.g. starting Endless there): no new time, no push
  assert.equal(Store.loadEndlessResumeMeta().at, m1.at); assert.equal(fired.length, 1);
  Store.saveEndlessResume('lib-b', false, { at: 12345, quiet: true });   // applied from the cloud
  assert.deepEqual([Store.loadEndlessResumeMeta().cardId, Store.loadEndlessResumeMeta().at], ['lib-b', 12345]);
  assert.equal(fired.length, 1, 'a cloud value is not pushed back');
  assert.equal(Store.loadEndlessResume(false), 'lib-b', 'the plain id stays readable for older code');
  Store.saveEndlessResume('lib-d', true);                     // demo never touches the synced meta
  assert.equal(Store.loadEndlessResumeMeta().cardId, 'lib-b');
  Store.onEndlessResumeSaved = null;
});

test('bookmark: an older bookmark without meta reads back with at 0, so a cloud bookmark wins over it', () => {
  const merged = SM.mergeBookmark({ cardId: 'lib-old', finished: false, from: 'lib-old', at: 0 }, { endless_resume: { cardId: 'lib-new', at: 5 }, updated_at: '2026-12-05T18:00:00Z' }, 99);
  assert.equal(merged.apply.cardId, 'lib-new'); assert.equal(merged.push, null);
});

test('bookmark merge: newest wins both ways; missing sides; ties and same spot do nothing', () => {
  const L = (id, at) => ({ cardId: id, finished: false, from: id, at });
  const R = (id, at) => ({ endless_resume: { cardId: id, finished: true, from: 'x', at }, updated_at: new Date(at).toISOString() });
  let r = SM.mergeBookmark(L('a', 100), R('b', 200), 1000);
  assert.equal(r.apply.cardId, 'b'); assert.equal(r.apply.at, 200); assert.equal(r.apply.finished, true); assert.equal(r.push, null);
  r = SM.mergeBookmark(L('a', 300), R('b', 200), 1000);
  assert.equal(r.apply, null); assert.deepEqual(r.push, L('a', 300));
  r = SM.mergeBookmark(L('a', 300), null, 1000);
  assert.equal(r.push.cardId, 'a');
  r = SM.mergeBookmark(L('a', 0), null, 1000);
  assert.equal(r.push.at, 1000, 'a legacy local bookmark is pushed with the current time when the cloud has none');
  r = SM.mergeBookmark(null, R('b', 200), 1000);
  assert.equal(r.apply.cardId, 'b');
  assert.deepEqual(SM.mergeBookmark(null, null, 1), { apply: null, push: null });
  assert.deepEqual(SM.mergeBookmark(L('a', 200), R('b', 200), 1), { apply: null, push: null });
  assert.deepEqual(SM.mergeBookmark(L('b', 100), R('b', 200), 1), { apply: null, push: null });
  r = SM.mergeBookmark(L('a', 100), { endless_resume: { cardId: 'c' }, updated_at: '2026-12-05T18:00:00Z' }, 1);
  assert.equal(r.apply.cardId, 'c'); assert.equal(r.apply.at, Date.parse('2026-12-05T18:00:00Z'), 'falls back to the row time');
  assert.deepEqual(SM.bookmarkRow('u1', L('a', Date.parse('2026-12-05T18:00:00Z'))),
    { user_id: 'u1', endless_resume: { cardId: 'a', finished: false, from: 'a', at: Date.parse('2026-12-05T18:00:00Z') }, updated_at: '2026-12-05T18:00:00.000Z' });
});
