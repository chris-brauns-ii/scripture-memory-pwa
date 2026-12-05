/* sm-v25: 'either' default + migration, wider notes (aligned pairs, other wordings, different forms), wrong-verse detection. */
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const G = require('../grading.js');
global.window = {};
for (const f of ['translation-notes.js', 'library-verses.js', 'extra-verses.js']) eval(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'));
const NOTES = window.TRANSLATION_NOTES, LIB = window.LIBRARY_VERSES, EXTRA = window.EXTRA_VERSES;
const CORPUS = LIB.concat(EXTRA);
const DB = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'db-attempts-20261205.json'), 'utf8')).attempts;
const card = ref => LIB.find(v => v.ref === ref);
const notesFor = (ref, said) => { const c = card(ref); return G.translationNotes(G.gradeStrict(said, c.text).ops, NOTES[ref], c.translation); };

// ---- settings
test('migration: a stored "whisper" that was never chosen becomes "either"; an explicit choice is kept', () => {
  const Store = require('../store.js');
  assert.equal(Store.DEFAULTS.strictAsr, 'either');
  assert.equal(Store.migrateSettings({ strictAsr: 'whisper' }).settings.strictAsr, 'either');
  assert.equal(Store.migrateSettings({ strictAsr: 'whisper', strictAsrChosen: true }).settings.strictAsr, 'whisper');
  assert.equal(Store.migrateSettings({ strictAsr: 'webspeech' }).settings.strictAsr, 'webspeech');
  const once = Store.migrateSettings({ strictAsr: 'whisper' }).settings;
  assert.equal(once.settingsVer, 25);
  once.strictAsr = 'whisper';   // picked again later without the flag (old UI) -> a v25 save is not re-migrated
  assert.equal(Store.migrateSettings(once).settings.strictAsr, 'whisper');
  assert.equal(Store.migrateSettings(once).changed, false);
});

// ---- wrong verse: the three real cases
test('wrong verse: Psalm 63:1 recited for Psalm 49:5 (both recognisers)', () => {
  const a = DB.find(x => x.ref === 'Psalm 49:5' && /thirst/i.test(x.transcript));
  for (const said of [a.whisper, a.webspeech]) {
    const w = G.findWrongVerse(said, card('Psalm 49:5'), CORPUS);
    assert.ok(w, said); assert.equal(w.ref, 'Psalm 63:1'); assert.ok(w.similarity >= 0.7 && w.targetSimilarity < 0.5, JSON.stringify(w));
  }
});
test('wrong verse: Philippians 3:12 recited for 2 Corinthians 10:5', () => {
  const a = DB.find(x => x.ref === '2 Corinthians 10:5');
  const w = G.findWrongVerse(a.transcript, card('2 Corinthians 10:5'), CORPUS);
  assert.equal(w && w.ref, 'Philippians 3:12', JSON.stringify(w));
});
test('wrong verse: 1 John 4:4 recited for John 8:31', () => {
  const a = DB.find(x => x.ref === 'John 8:31');
  const w = G.findWrongVerse(a.transcript, card('John 8:31'), CORPUS);
  assert.equal(w && w.ref, '1 John 4:4', JSON.stringify(w));
});
test('wrong verse: never fires on a pass, a near miss, or noise, and never names the card itself', () => {
  for (const a of DB) {
    const c = card(a.ref); if (!c) continue;
    const g = G.gradeStrict(a.transcript, c.text);
    const w = G.findWrongVerse(a.transcript, c, CORPUS);
    if (g.pass) assert.equal(w, null, a.ref + ' passed');
    if (w) assert.notEqual(w.ref, a.ref);
  }
  const faint = DB.find(x => x.ref === 'Psalm 49:5' && /should I faint/i.test(x.transcript));
  assert.equal(G.findWrongVerse(faint.transcript, card('Psalm 49:5'), CORPUS), null, 'one wrong word is not a wrong verse');
  assert.equal(G.findWrongVerse('o god you', card('Psalm 49:5'), CORPUS), null, 'too short to judge');   // sm-v26: 4+ opening words now match (see sm26.test.js)
  // over all 45 real attempts, the three known wrong-verse recitations are flagged, plus a real fourth one found by this check:
  // for Titus 2:11 he said the first words of 2:11 and then recited 2:12 ("training us to renounce ... in the present age").
  const flagged = DB.filter(a => card(a.ref) && G.findWrongVerse(a.transcript, card(a.ref), CORPUS)).map(a => a.ref + '->' + G.findWrongVerse(a.transcript, card(a.ref), CORPUS).ref);
  assert.deepEqual(flagged.sort(), ['2 Corinthians 10:5->Philippians 3:12', 'John 8:31->1 John 4:4', 'Psalm 49:5->Psalm 63:1', 'Titus 2:11->Titus 2:12']);
});

// ---- notes
test('notes: "abilities" on NIV 1 Corinthians 10:13 is the ESV wording (ESV "ability", aligned with NIV "can bear")', () => {
  const a = DB.find(x => x.ref === '1 Corinthians 10:13');
  const n = G.translationNotes(G.gradeStrict(a.transcript, a.refText).ops, NOTES['1 Corinthians 10:13'], 'NIV');
  assert.ok(n.some(x => x.word === 'abilities' && x.kind === 'translation' && x.translation === 'ESV'), JSON.stringify(n));
});
test('notes: "broken down" on NIV Proverbs 25:28 is the KJV wording', () => {
  const a = DB.find(x => x.ref === 'Proverbs 25:28');
  const n = G.translationNotes(G.gradeStrict(a.transcript, a.refText).ops, NOTES['Proverbs 25:28'], 'NIV');
  assert.ok(n.some(x => x.word === 'down' && x.kind === 'variant' && x.label === 'KJV'), JSON.stringify(n));
  assert.ok(n.some(x => x.word === 'man' && x.kind === 'translation' && x.translation === 'ESV'), 'the ESV "man" note is still there');
});
test('notes: "fallen" for "fall" (Romans 3:23) is a different form, still a miss', () => {
  const g = G.gradeStrict('for all have sinned and fallen short of the glory of God', card('Romans 3:23').text);
  assert.equal(g.pass, false);
  const n = G.translationNotes(g.ops, NOTES['Romans 3:23'], 'ESV');
  assert.deepEqual(n.map(x => [x.word, x.kind, x.target]), [['fallen', 'form', 'fall']]);
});
test('notes: no form note for unrelated words or sound-alikes; a correct recitation has no notes', () => {
  assert.deepEqual(notesFor('Galatians 6:14', card('Galatians 6:14').text), []);
  const g = G.gradeStrict('for all have sinned and fall shore of the glory of God', card('Romans 3:23').text);
  assert.deepEqual(G.translationNotes(g.ops, NOTES['Romans 3:23'], 'ESV'), []);
});
test('notes: the earlier catches still work (controls, demonstrates, man) and own-translation words never get a note', () => {
  assert.ok(notesFor('2 Corinthians 5:14', "For Christ's love controls us, because we are convinced that one died for all, and therefore all died.").some(x => x.word === 'controls' && x.translation === 'ESV'));
  assert.ok(notesFor('Romans 5:8', card('Romans 5:8').text.replace('shows', 'demonstrates')).some(x => x.word === 'demonstrates' && x.translation === 'NIV'));
  assert.deepEqual(G.translationNotes([{ id: 0, type: 'sub', target: 'x', heard: 'compels' }], NOTES['2 Corinthians 5:14'], 'NIV'), []);
});
test('notes over the 45 real attempts: at least as many translation notes as before, plus the new kinds, and every noted word is still a miss', () => {
  let tr = 0, form = 0, variant = 0;
  for (const a of DB) {
    const g = G.gradeStrict(a.transcript, a.refText);
    const n = G.translationNotes(g.ops, NOTES[a.ref], a.translation);
    for (const x of n) { assert.ok(['sub', 'extra'].includes(g.ops[x.id].type)); if (x.kind === 'translation') tr++; else if (x.kind === 'form') form++; else variant++; }
  }
  assert.ok(tr >= 4, 'translation notes ' + tr); assert.ok(variant >= 1);
});
