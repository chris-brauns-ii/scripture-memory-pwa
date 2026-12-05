const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../syncmerge.js');
const S = require('../scheduler.js');

const NOW = Date.parse('2026-12-05T15:00:00Z');
const rec = (id, o) => Object.assign({ id, ts: new Date(NOW - 10 * 60000).toISOString(), tsMs: NOW - 10 * 60000, kind: 'review', transcript: 'x', cardId: 'lib-a', decision: { pass: true }, clip: { stored: false } }, o);

test('attemptUuid is stable, user-scoped and uuid shaped', () => {
  const a = M.attemptUuid('u1', 'abc'), b = M.attemptUuid('u1', 'abc');
  assert.equal(a, b);
  assert.notEqual(a, M.attemptUuid('u2', 'abc'));
  assert.notEqual(a, M.attemptUuid('u1', 'abd'));
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});
test('clipPath is <uid>/<uuid>.<ext>', () => {
  assert.equal(M.clipPath('U', 'ID', 'audio/webm;codecs=opus'), 'U/ID.webm');
  assert.equal(M.clipPath('U', 'ID', 'audio/mp4'), 'U/ID.m4a');
  assert.equal(M.clipPath('U', 'ID', ''), 'U/ID.bin');
});

test('planFlush: only settled, unsent, non-demo records, oldest first, respecting backoff and limit', () => {
  const recs = [
    rec('new', { ts: new Date(NOW - 5000).toISOString(), tsMs: NOW - 5000 }),            // still settling
    rec('done'), rec('demo', { demo: true }), rec('old', { tsMs: NOW - 3600000, ts: new Date(NOW - 3600000).toISOString() }),
    rec('backoff'), rec('ok')
  ];
  const state = { synced: { done: 1 }, retry: { backoff: { tries: 2, next: NOW + 1000 } } };
  const ids = M.planFlush(recs, state, NOW, 20).map(r => r.id);
  assert.deepEqual(ids, ['old', 'ok']);
  assert.deepEqual(M.planFlush(recs, state, NOW, 1).map(r => r.id), ['old']);
  assert.deepEqual(M.planFlush(recs, state, NOW + 2000, 20).map(r => r.id).sort(), ['backoff', 'new', 'ok', 'old'].filter(x => x !== 'new').sort());
});
test('retries are idempotent: a failed send is re-planned later, a sent one never again', () => {
  let st = { synced: {}, retry: {} };
  const recs = [rec('r1')];
  st = M.markFailed(st, 'r1', NOW);
  assert.equal(M.planFlush(recs, st, NOW + 1000, 5).length, 0);            // inside the 30 s backoff
  assert.equal(M.planFlush(recs, st, NOW + 31000, 5).length, 1);
  st = M.markFailed(st, 'r1', NOW + 31000);
  assert.equal(st.retry.r1.tries, 2);
  assert.equal(st.retry.r1.next, NOW + 31000 + 60000);                       // doubles
  for (let i = 0; i < 20; i++) st = M.markFailed(st, 'r1', NOW);
  assert.ok(st.retry.r1.next - NOW <= 3600000);                              // capped at an hour
  st = M.markSent(st, 'r1');
  assert.equal(M.planFlush(recs, st, NOW + 1e9, 5).length, 0);
  assert.equal(st.retry.r1, undefined);
  // the row id is the same on every try, so the server sees one attempt
  assert.equal(M.attemptRow(recs[0], 'U', null, null).id, M.attemptRow(recs[0], 'U', null, null).id);
});
test('trimState drops bookkeeping for pruned records', () => {
  const st = M.trimState({ synced: { a: 1, gone: 1 }, retry: { b: { tries: 1, next: 5 }, gone2: { tries: 1, next: 5 } } }, [{ id: 'a' }, { id: 'b' }]);
  assert.deepEqual(Object.keys(st.synced), ['a']);
  assert.deepEqual(Object.keys(st.retry), ['b']);
});
test('attemptRow maps a debug record to the attempts table', () => {
  const r = rec('r1', { transcript: 'for god so loved', decision: { pass: false, why: 'missed' }, clip: { stored: true, mime: 'audio/webm' } });
  const row = M.attemptRow(r, 'U', { mime: 'audio/webm' }, { 'lib-a': true });
  assert.equal(row.user_id, 'U'); assert.equal(row.verse_id, 'lib-a'); assert.equal(row.mode, 'review');
  assert.equal(row.recognized_text, 'for god so loved'); assert.equal(row.graded_correct, false);
  assert.equal(row.audio_clip_url, 'U/' + row.id + '.webm'); assert.equal(row.details, r); assert.equal(row.created_at, r.ts);
  const nores = M.attemptRow(rec('r2', { decision: { pass: null } }), 'U', null, { 'lib-a': true });
  assert.equal(nores.graded_correct, null); assert.equal(nores.audio_clip_url, null);
  assert.equal(M.attemptRow(rec('r3', { cardId: 'c123custom' }), 'U', null, { 'lib-a': true }).verse_id, null);   // custom card: FK safe
  assert.equal(M.attemptRow(r, 'U', null, null).verse_id, null);                                                    // verse list unknown
});
test('isAlreadyThere recognises duplicate / already-exists answers', () => {
  assert.ok(M.isAlreadyThere({ statusCode: '409', message: 'The resource already exists' }));
  assert.ok(M.isAlreadyThere({ code: '23505', message: 'duplicate key' }));
  assert.ok(!M.isAlreadyThere({ statusCode: '403', message: 'new row violates row-level security policy' }));
  assert.ok(!M.isAlreadyThere(null));
});

// ---------- card merge ----------
const card = (id, o) => Object.assign({ id, ref: 'Ref ' + id, text: 'text ' + id, translation: 'ESV', phase: 'review', due: '2026-12-10', lastAttempt: null, reviewCount: 0 }, o);
const row = (c, t) => ({ card_id: c.id, state: c, updated_at: new Date(t).toISOString() });

test('track: first baseline uses lastAttempt; later user edits stamp now; quiet changes keep the stamp', () => {
  const a = card('lib-a', { lastAttempt: '2026-12-01' }), b = card('lib-b');
  let m = M.track({ init: false, cards: {} }, [a, b], NOW, false);
  assert.equal(m.cards['lib-a'].t, Date.parse('2026-12-01')); assert.equal(m.cards['lib-b'].t, 0);
  m.init = true;
  const a2 = Object.assign({}, a, { reviewCount: 1 });
  m = M.track(m, [a2, b], NOW, true);
  assert.equal(m.cards['lib-a'].t, NOW); assert.equal(m.cards['lib-b'].t, 0);
  const b2 = Object.assign({}, b, { blockDay: 3 });                  // e.g. day roll-over
  m = M.track(m, [a2, b2], NOW + 5, false);
  assert.equal(m.cards['lib-b'].t, 0);
  assert.equal(m.cards['lib-b'].h, M.cardHash(b2));
  const custom = card('c1', { created: '2026-12-02' });
  assert.equal(M.track({ init: false, cards: {} }, [custom], NOW, false).cards.c1.t, Date.parse('2026-12-02'));
  assert.equal(M.track(m, [a2, b2, card('c9')], NOW + 9, true).cards.c9.t, NOW + 9);   // card added after init
});
test('verse-field edits to a library card are not progress edits', () => {
  const a = card('lib-a');
  assert.equal(M.cardHash(a), M.cardHash(Object.assign({}, a, { text: 'corrected', ref: 'Other 1:1', cardNumber: '9', notes: 'n' })));
  const c = card('c1');
  assert.notEqual(M.cardHash(c), M.cardHash(Object.assign({}, c, { text: 'edited' })));
});
test('track: deleting a custom card leaves a tombstone, library cards do not', () => {
  const a = card('lib-a'), c = card('c1');
  let m = M.track({ init: true, cards: {} }, [a, c], NOW, true);
  m = M.track(m, [], NOW + 10, true);
  assert.deepEqual(m.cards.c1, { del: true, t: NOW + 10 });
  assert.equal(m.cards['lib-a'], undefined);
});
test('merge: first sign-in with local progress and an empty server uploads progressed cards only', () => {
  const a = card('lib-a', { lastAttempt: '2026-12-01', reviewCount: 4 }), b = card('lib-b');
  const meta = M.track({ init: false, cards: {} }, [a, b], NOW, false);
  const r = M.mergeCards([a, b], meta, [], S.LIBRARY_RENAMES);
  assert.equal(r.cards.length, 2);
  assert.deepEqual(r.push.map(p => p.card_id), ['lib-a']);
  assert.equal(r.push[0].updated_at, new Date(Date.parse('2026-12-01')).toISOString());
  assert.equal(r.changed, false);
});
test('merge: a new device with only default cards downloads remote progress', () => {
  const a = card('lib-a'), b = card('lib-b');
  const meta = M.track({ init: false, cards: {} }, [a, b], NOW, false);
  const ra = card('lib-a', { lastAttempt: '2026-12-04', reviewCount: 9, due: '2027-01-01' });
  const r = M.mergeCards([a, b], meta, [row(ra, NOW - 1000)], {});
  assert.equal(r.cards.find(c => c.id === 'lib-a').reviewCount, 9);
  assert.equal(r.cards.find(c => c.id === 'lib-b').reviewCount, 0);
  assert.equal(r.push.length, 0); assert.equal(r.pulled, 1); assert.ok(r.changed);
  // and a completely empty deck gets the cards added
  const e = M.mergeCards([], { init: true, cards: {} }, [row(ra, NOW)], {});
  assert.equal(e.cards.length, 1); assert.equal(e.meta.cards['lib-a'].t, NOW);
});
test('merge: last write wins per card, in both directions, ties go to the server', () => {
  const a = card('lib-a', { reviewCount: 1 }), b = card('lib-b', { reviewCount: 1 }), c = card('lib-c', { reviewCount: 1 });
  let meta = { init: true, cards: {} };
  [a, b, c].forEach(x => { meta.cards[x.id] = { h: M.cardHash(x), t: NOW }; });
  const ra = card('lib-a', { reviewCount: 5 }), rb = card('lib-b', { reviewCount: 7 }), rc = card('lib-c', { reviewCount: 8 });
  const r = M.mergeCards([a, b, c], meta, [row(ra, NOW + 1000), row(rb, NOW - 1000), row(rc, NOW)], {});
  assert.equal(r.cards.find(x => x.id === 'lib-a').reviewCount, 5);       // server newer
  assert.equal(r.cards.find(x => x.id === 'lib-b').reviewCount, 1);       // local newer
  assert.equal(r.cards.find(x => x.id === 'lib-c').reviewCount, 8);       // tie -> server
  assert.deepEqual(r.push.map(p => p.card_id), ['lib-b']);
  assert.equal(r.push[0].updated_at, new Date(NOW).toISOString());
});
test('merge: converged state produces no work (idempotent)', () => {
  const a = card('lib-a', { reviewCount: 3 });
  const meta = { init: true, cards: { 'lib-a': { h: M.cardHash(a), t: NOW } } };
  const server = [row(JSON.parse(JSON.stringify(a)), NOW)];                  // jsonb round trip
  const r = M.mergeCards([a], meta, server, {});
  assert.equal(r.push.length, 0); assert.equal(r.changed, false);
  const again = M.mergeCards(r.cards, r.meta, server, {});
  assert.deepEqual(again.push, []); assert.equal(again.changed, false);
});
test('merge: a verse-text fix applied locally does not bounce against the server copy', () => {
  const a = card('lib-a', { reviewCount: 3, text: 'old text' });
  const meta = { init: true, cards: { 'lib-a': { h: M.cardHash(a), t: NOW } } };
  const fixed = Object.assign({}, a, { text: 'fixed text' });
  const r = M.mergeCards([fixed], meta, [row(a, NOW)], {});
  assert.equal(r.cards[0].text, 'fixed text'); assert.equal(r.push.length, 0); assert.equal(r.changed, false);
});
test('merge: the card 31 rename holds (server row under the old id maps to the new id, nothing is duplicated)', () => {
  const local = card('lib-psalm-49-5', { ref: 'Psalm 49:5', reviewCount: 2, lastAttempt: '2026-12-02' });
  const meta = M.track({ init: false, cards: {} }, [local], NOW, false);
  const old = card('lib-psalm-46-5', { ref: 'Psalm 46:5', reviewCount: 6 });
  const r = M.mergeCards([local], meta, [row(old, NOW + 5000)], S.LIBRARY_RENAMES);
  assert.equal(r.cards.length, 1);
  assert.equal(r.cards[0].reviewCount, 6);                                   // newer server progress wins
  assert.equal(r.cards.filter(c => c.id === 'lib-psalm-46-5').length, 0);
  // the rename itself is then finished by the verse table (new id, ref, text) without touching the schedule
  const lib = [{ id: 'lib-psalm-49-5', ref: 'Psalm 49:5', translation: 'ESV', text: 'right text', memorized: '2020-01-01', cardNumber: '31' }];
  const v = M.applyVerses([Object.assign({}, r.cards[0], { id: 'lib-psalm-46-5' })], lib, S, '2026-12-05');
  assert.equal(v.cards.length, 1); assert.equal(v.cards[0].id, 'lib-psalm-49-5'); assert.equal(v.cards[0].ref, 'Psalm 49:5');
  assert.equal(v.cards[0].text, 'right text'); assert.equal(v.cards[0].reviewCount, 6);
});
test('merge: server copy of a verse already present under another id is not added twice', () => {
  const local = card('lib-a', { ref: 'John 3:16' });
  const meta = M.track({ init: false, cards: {} }, [local], NOW, false);
  const dup = card('lib-x', { ref: 'john 3 16' });
  const r = M.mergeCards([local], meta, [row(dup, NOW)], {});
  assert.equal(r.cards.length, 1);
});
test('merge: deleting a custom card propagates as a tombstone and removes it elsewhere', () => {
  const c = card('c1', { created: '2026-12-01' });
  // device A deleted it
  let metaA = M.track({ init: true, cards: { c1: { h: M.cardHash(c), t: NOW - 5000 } } }, [], NOW, true);
  const rA = M.mergeCards([], metaA, [row(c, NOW - 5000)], {});
  assert.equal(rA.push.length, 1); assert.deepEqual(rA.push[0].state, { _deleted: true });
  // device B still has it and sees the tombstone
  const metaB = { init: true, cards: { c1: { h: M.cardHash(c), t: NOW - 5000 } } };
  const rB = M.mergeCards([c], metaB, [{ card_id: 'c1', state: { _deleted: true }, updated_at: new Date(NOW).toISOString() }], {});
  assert.equal(rB.cards.length, 0); assert.equal(rB.removed, 1);
  // but a card edited after the deletion wins and comes back
  const metaC = { init: true, cards: { c1: { h: 'zzz', t: NOW + 9000 } } };
  const rC = M.mergeCards([c], metaC, [{ card_id: 'c1', state: { _deleted: true }, updated_at: new Date(NOW).toISOString() }], {});
  assert.equal(rC.cards.length, 1); assert.equal(rC.push.length, 1);
});

// ---------- verses ----------
test('libraryFromRows maps table rows to library entries ordered by card number', () => {
  const lib = M.libraryFromRows([
    { id: 'lib-b', card_number: 2, reference: 'B 1:1', text: 'b', translation: 'NIV', memorized: '2011-01-02', notes: null },
    { id: 'lib-a', card_number: 1, reference: 'A 1:1', text: 'a', translation: 'ESV', memorized: '2010-01-01', notes: 'IB' },
    { id: 'bad', card_number: 3, reference: '', text: 'x' }
  ]);
  assert.deepEqual(lib.map(v => v.id), ['lib-a', 'lib-b']);
  assert.deepEqual(lib[0], { id: 'lib-a', ref: 'A 1:1', translation: 'ESV', text: 'a', memorized: '2010-01-01', cardNumber: '1', notes: 'IB' });
});
test('applyVerses adds new verses, fixes text/ref in place and never touches schedule or unknown cards', () => {
  const lib = M.libraryFromRows([
    { id: 'lib-a', card_number: 1, reference: 'John 3:16', text: 'corrected', translation: 'ESV', memorized: '2010-01-01' },
    { id: 'lib-n', card_number: 2, reference: 'Romans 8:1', text: 'new verse', translation: 'ESV', memorized: '2012-02-02' }
  ]);
  const have = [card('lib-a', { ref: 'John 3:16', text: 'typo', reviewCount: 12, due: '2027-02-02' }), card('c1', { ref: 'Mine 1:1' })];
  const r = M.applyVerses(have, lib, S, '2026-12-05');
  assert.ok(r.changed); assert.equal(r.added, 1); assert.equal(r.updated, 1);
  const a = r.cards.find(c => c.id === 'lib-a');
  assert.equal(a.text, 'corrected'); assert.equal(a.reviewCount, 12); assert.equal(a.due, '2027-02-02');
  assert.ok(r.cards.find(c => c.id === 'c1'));
  assert.ok(r.cards.find(c => c.id === 'lib-n'));
  assert.equal(have[0].text, 'typo');                                        // input not mutated
  const again = M.applyVerses(r.cards, lib, S, '2026-12-05');
  assert.equal(again.changed, false);
});

// ---------- sign-in link paste ----------
const SITE = 'https://chris-brauns-ii.github.io/scripture-memory-pwa/';
const HASH = 'a'.repeat(64);
const confirmUrl = (type, extra) =>
  `https://jlljeasdgilcuikwrjfx.supabase.co/auth/v1/verify?token=${HASH}&type=${type}&redirect_to=${encodeURIComponent(SITE)}${extra || ''}`;

test('parseSignInLink: ConfirmationURL token is the token hash (signup and magiclink)', () => {
  for (const type of ['signup', 'magiclink', 'email']) {
    const p = M.parseSignInLink(confirmUrl(type));
    assert.equal(p.kind, 'token_hash');
    assert.equal(p.token_hash, HASH);
    assert.equal(p.type, type);
    assert.equal(p.redirect_to, SITE);
  }
});
test('parseSignInLink: accepts Mail wrapping, encoding, and surrounding text', () => {
  const u = confirmUrl('signup');
  assert.equal(M.parseSignInLink('<' + u + '>').token_hash, HASH);
  assert.equal(M.parseSignInLink('Confirm email address\n' + u + '\nIf you did not ask for this, ignore it.').token_hash, HASH);
  assert.equal(M.parseSignInLink(u.replace(/&/g, '&amp;')).token_hash, HASH);
  const wrapped = SITE + '?confirmation_url=' + encodeURIComponent(u);
  const p = M.parseSignInLink(wrapped);
  assert.equal(p.kind, 'token_hash'); assert.equal(p.token_hash, HASH); assert.equal(p.type, 'signup');
  const p2 = M.parseSignInLink('here is the site ' + SITE + ' and the link ' + u);
  assert.equal(p2.kind, 'token_hash'); assert.equal(p2.type, 'signup');
});
test('parseSignInLink: finished redirect with #access_token / refresh_token', () => {
  const at = 'eyJhbGciOiJIUzI1NiJ9.aaa.sig', rt = 'v1-refresh-token';
  const u = SITE + '#access_token=' + at + '&refresh_token=' + rt + '&expires_in=3600&token_type=bearer&type=magiclink';
  const p = M.parseSignInLink(u);
  assert.equal(p.kind, 'session');
  assert.equal(p.access_token, at);
  assert.equal(p.refresh_token, rt);
  // also as a query (some clients put tokens there) and with surrounding text
  const q = M.parseSignInLink('Session: ' + SITE + '?access_token=' + at + '&refresh_token=' + rt);
  assert.equal(q.kind, 'session'); assert.equal(q.refresh_token, rt);
});
test('parseSignInLink: PKCE ?code= (only when there is no verify token)', () => {
  const p = M.parseSignInLink(SITE + '?code=auth-code-123&type=magiclink');
  assert.equal(p.kind, 'pkce'); assert.equal(p.code, 'auth-code-123');
  // a verify URL wins over a site URL with a code in the same paste
  const both = M.parseSignInLink(confirmUrl('magiclink') + ' ' + SITE + '?code=other');
  assert.equal(both.kind, 'token_hash'); assert.equal(both.type, 'magiclink');
});
test('parseSignInLink: a 6-digit code is recognised, empty and junk are invalid', () => {
  assert.deepEqual(M.parseSignInLink('  123 456  '), { kind: 'otp', token: '123456' });
  assert.equal(M.parseSignInLink('').kind, 'invalid');
  assert.equal(M.parseSignInLink('hello there').kind, 'invalid');
  assert.equal(M.parseSignInLink(SITE).kind, 'invalid');
});
test('typesToTry: URL type first, then email, then the other default-template types', () => {
  assert.deepEqual(M.typesToTry('magiclink').slice(0, 3), ['magiclink', 'email', 'signup']);
  assert.equal(M.typesToTry('signup')[0], 'signup');
  assert.equal(M.typesToTry('email')[0], 'email');
  assert.ok(M.typesToTry('').includes('email') && M.typesToTry('')[0] === 'email' || M.typesToTry('')[0] === 'magiclink');
  assert.ok(M.typesToTry('email').includes('magiclink') && M.typesToTry('email').includes('signup'));
});


test('sm-v25 full upload: never-practised cards the server lacks are uploaded at the epoch; newer server rows are never overwritten', () => {
  const S2 = require('../scheduler.js');
  const a = S2.makeLibraryCard({ id: 'lib-a', ref: 'A 1:1', text: 'a', translation: 'ESV', memorized: '2013-01-01' }, '2026-12-04');
  const b = S2.makeLibraryCard({ id: 'lib-b', ref: 'B 1:1', text: 'b', translation: 'ESV', memorized: '2013-01-01' }, '2026-12-04');
  const meta = M.track({}, [a, b], Date.parse('2026-12-05T12:00:00Z'), false);
  assert.equal(M.mergeCards([a, b], meta, [], {}).push.length, 0, 'normal sync: untouched cards are not uploaded');
  const serverB = Object.assign({}, b, { phase: 'block', blockDay: 1 });
  const r = M.mergeCards([a, b], meta, [{ card_id: 'lib-b', state: serverB, updated_at: '2026-12-05T15:06:13Z' }], {}, { full: true });
  assert.deepEqual(r.push.map(p => [p.card_id, p.updated_at]), [['lib-a', '1970-01-01T00:00:00.000Z']]);
  assert.equal(r.cards.find(c => c.id === 'lib-b').phase, 'block', 'the newer server row wins');
  // another device that later uploads real progress beats the epoch row
  const ra = M.mergeCards([a], M.track({}, [a], 0, false), [{ card_id: 'lib-a', state: Object.assign({}, a, { due: '2099-01-01' }), updated_at: '1970-01-01T00:00:00.000Z' }], {}, { full: true });
  assert.equal(ra.push.length, 0);
});
