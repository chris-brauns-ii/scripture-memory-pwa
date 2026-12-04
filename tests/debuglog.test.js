const test = require('node:test');
const assert = require('node:assert');
const D = require('../debuglog.js');

test('crc32 matches the standard check value', () => {
  assert.strictEqual(D.crc32(new TextEncoder().encode('123456789')), 0xCBF43926);
  assert.strictEqual(D.crc32(new Uint8Array(0)), 0);
});

test('zip: STORE writer round-trips names (incl. unicode), text and binary bytes', () => {
  const bin = new Uint8Array(1000).map((_, i) => (i * 7) & 255);
  const z = D.buildZip([{ name: 'attempts.json', data: '{"a":"é—ü"}' }, { name: 'audio/20261204T1_Phil-2-3.webm', data: bin }, { name: 'empty.txt', data: '' }]);
  assert.strictEqual(z[0], 0x50); assert.strictEqual(z[1], 0x4b);                 // "PK"
  const back = D.readZip(z);
  assert.deepStrictEqual(back.map(f => f.name), ['attempts.json', 'audio/20261204T1_Phil-2-3.webm', 'empty.txt']);
  assert.strictEqual(new TextDecoder().decode(back[0].data), '{"a":"é—ü"}');
  assert.deepStrictEqual(Array.from(back[1].data), Array.from(bin));
  assert.strictEqual(back[2].data.length, 0);
});

test('zip: a flipped byte is caught by the CRC check', () => {
  const z = D.buildZip([{ name: 'a.bin', data: new Uint8Array([1, 2, 3, 4, 5, 6]) }]);
  z[30 + 5 + 2] ^= 0xff;
  assert.throws(() => D.readZip(z), /CRC mismatch/);
});

test('zip: python-compatible structure (end record counts match)', () => {
  const z = D.buildZip(Array.from({ length: 5 }, (_, i) => ({ name: 'f' + i, data: 'x'.repeat(i) })));
  const dv = new DataView(z.buffer);
  assert.strictEqual(dv.getUint32(z.length - 22, true), 0x06054b50);
  assert.strictEqual(dv.getUint16(z.length - 22 + 10, true), 5);
});

test('csv: header, quoting and one row per record', () => {
  const rec = { id: 'a1', ts: '2026-12-04T10:00:00.000Z', ref: 'Philippians 2:3', translation: 'ESV', kind: 'review', stage: 'daily', engine: 'webspeech',
    decision: { pass: false, why: '1 word(s) off, "quoted"' }, transcript: 'do nothing, from', refText: 'Do nothing from',
    score: { similarity: null, errors: 1, missed: 1, extra: 0, sub: 0 }, overrides: [{ target: 'selfish', heard: 'selfish' }, { target: 'ambition' }],
    hint: { level: 1, peeked: false }, typed: false, durations: { listenMs: 4200, firstResultMs: 900, timeToResultMs: 4300 },
    clip: { file: 'audio/x.webm', status: 'recorded', bytes: 1234, peakRms: 0.12 }, appVersion: 'sm-v15', session: 's', userAgent: 'UA, test' };
  const lines = D.toCsv([rec, Object.assign({}, rec, { id: 'a2' })]).trim().split('\n');
  assert.strictEqual(lines.length, 3);
  assert.strictEqual(lines[0], D.CSV_COLS.join(','));
  assert.ok(lines[1].includes('"1 word(s) off, ""quoted"""'));
  assert.ok(lines[1].includes('selfish | ambition'));
  assert.ok(lines[1].includes('"UA, test"'));
  assert.strictEqual(D.toCsv([]), D.CSV_COLS.join(',') + '\n');
});

test('clip file names: audio/<timestamp>_<ref>.<ext>, unique, safe', () => {
  const used = {};
  const rec = { ts: '2026-12-04T16:30:12.123Z', ref: 'Philippians 2:3' };
  assert.strictEqual(D.clipFileName(rec, 'audio/webm;codecs=opus', used), 'audio/20261204T163012123Z_Philippians-2-3.webm');
  assert.strictEqual(D.clipFileName(rec, 'audio/webm', used), 'audio/20261204T163012123Z_Philippians-2-3-2.webm');
  assert.strictEqual(D.clipFileName(rec, 'audio/mp4', used), 'audio/20261204T163012123Z_Philippians-2-3.m4a');
  assert.strictEqual(D.clipFileName({ ts: 'x', ref: '' }, '', {}), 'audio/x_verse.bin');
});

test('prune plan: drops anything older than 14 days; keeps only the newest 300 clips; never clips of deleted records', () => {
  const now = Date.UTC(2026, 11, 4), day = 86400000;
  const list = [];
  for (let i = 0; i < 305; i++) list.push({ id: 'n' + i, ts: now - i * 1000, hasClip: true });       // 305 recent clips
  list.push({ id: 'old1', ts: now - 15 * day, hasClip: true }, { id: 'old2', ts: now - 20 * day, hasClip: false });
  list.push({ id: 'edge', ts: now - 14 * day + 1000, hasClip: false });
  const p = D.planPrune(list, now);
  assert.deepStrictEqual(p.deleteRecords.sort(), ['old1', 'old2']);
  assert.deepStrictEqual(p.deleteClips.sort(), ['n300', 'n301', 'n302', 'n303', 'n304', 'old1'].sort());
});

test('prune plan: "whichever is smaller" — few clips over 14 days vs many clips in a day', () => {
  const now = 1e12, day = 86400000;
  const a = D.planPrune([{ id: 'x', ts: now - 14.5 * day, hasClip: true }, { id: 'y', ts: now - day, hasClip: true }], now);
  assert.deepStrictEqual(a.deleteClips, ['x']);
  const b = D.planPrune(Array.from({ length: 10 }, (_, i) => ({ id: 'k' + i, ts: now - i, hasClip: true })), now, { maxClips: 4 });
  assert.strictEqual(b.deleteClips.length, 6); assert.deepStrictEqual(b.deleteRecords, []);
  const c = D.planPrune(Array.from({ length: 6 }, (_, i) => ({ id: 'r' + i, ts: now - i, hasClip: false })), now, { maxRecords: 4 });
  assert.deepStrictEqual(c.deleteRecords.sort(), ['r4', 'r5']);
});

test('extFor maps recorder mime types', () => {
  assert.strictEqual(D.extFor('audio/webm;codecs=opus'), 'webm');
  assert.strictEqual(D.extFor('audio/mp4'), 'm4a');
  assert.strictEqual(D.extFor('audio/ogg'), 'ogg');
});

function rec(id, extra) {
  return Object.assign({ id, ts: '2026-12-04T18:15:00.000Z', tsMs: Date.parse('2026-12-04T18:15:00.000Z'), ref: 'John 1:1', kind: 'review', transcript: 'in the beginning', decision: { pass: true, why: 'every word matched' }, clip: { status: 'recorded' } }, extra || {});
}

test('fallback: add writes the record immediately, even without IndexedDB and even if the clip never arrives', async () => {
  D.fallbackClear();
  const hanging = new Promise(function () {}); // never resolves
  const p = D.add(rec('hang1', { kind: 'endless' }), hanging);
  const ids = D.fallbackLoad().map(r => r.id);
  assert.deepStrictEqual(ids, ['hang1']);
  const r = D.fallbackLoad()[0];
  assert.strictEqual(r.kind, 'endless');
  assert.strictEqual(r.transcript, 'in the beginning');
  await p; // add still resolves
});

test('fallback: update patches the stored record; export includes it and an optional results log', async () => {
  D.fallbackClear();
  await D.add(rec('u1'), null);
  await D.update('u1', function (r) { r.committed = true; r.outcome = 'pass'; });
  const got = D.fallbackLoad().find(r => r.id === 'u1');
  assert.strictEqual(got.committed, true);
  assert.strictEqual(got.outcome, 'pass');
  const x = await D.buildExport({ appVersion: 'sm-v16', resultsLog: [{ ts: 't', ref: 'John 1:1', phase: 'review', transcript: 'x', grade: 'pass', errors: 0, overridden: [], detail: '', via: 'typed', id: 'u1' }] });
  const files = D.readZip(x.bytes);
  const names = files.map(f => f.name);
  assert.ok(names.includes('attempts.json') && names.includes('attempts.csv') && names.includes('results-log.json') && names.includes('results-log.csv'));
  const attempts = JSON.parse(new TextDecoder().decode(files.find(f => f.name === 'attempts.json').data)).attempts;
  assert.strictEqual(attempts.length, 1);
  assert.strictEqual(attempts[0].id, 'u1');
  assert.strictEqual(attempts[0].committed, true);
  const results = JSON.parse(new TextDecoder().decode(files.find(f => f.name === 'results-log.json').data));
  assert.strictEqual(results[0].id, 'u1');
  D.fallbackClear();
});

test('fallback: clear empties the store', async () => {
  await D.add(rec('c1'), null);
  assert.ok(D.fallbackLoad().length >= 1);
  await D.clear();
  assert.deepStrictEqual(D.fallbackLoad(), []);
});
