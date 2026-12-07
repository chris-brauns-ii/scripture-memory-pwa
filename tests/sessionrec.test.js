/* sm-v26.1: rrweb session recording (sessionrec.js): pure helpers, caps, lifecycle with a fake recorder + in-memory IndexedDB, store default. */
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');

// tiny in-memory IndexedDB (just what sessionrec.js uses: one keyPath store, put/getAll/delete/clear)
function fakeIdb() {
  const dbs = {};
  const reqOf = fn => { const r = {}; setTimeout(() => { r.result = fn(); r.onsuccess && r.onsuccess(); }, 0); return r; };
  return { open(name) {
    const q = {}; dbs[name] = dbs[name] || { rows: new Map(), stores: [] };
    setTimeout(() => {
      const d = dbs[name];
      const db = { objectStoreNames: { contains: n => d.stores.includes(n) }, createObjectStore(n) { d.stores.push(n); },
        transaction() { const tx = {}; const done = () => setTimeout(() => tx.oncomplete && tx.oncomplete(), 0);
          tx.objectStore = () => ({ put(v) { d.rows.set(v.id, JSON.parse(JSON.stringify(v))); done(); return {}; }, delete(id) { d.rows.delete(id); done(); }, clear() { d.rows.clear(); done(); },
            getAll() { return reqOf(() => [...d.rows.values()].map(v => JSON.parse(JSON.stringify(v)))); } }); return tx; } };
      q.result = db; if (!d.stores.length) q.onupgradeneeded && q.onupgradeneeded(); q.onsuccess && q.onsuccess();
    }, 0);
    return q; } };
}
global.self = { indexedDB: fakeIdb() };
const SR = require('../sessionrec.js');
const Store = require('../store.js');
const DebugLog = require('../debuglog.js');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const DAY = 86400000;

test('setting: recordSessions is OFF by default', () => { assert.equal(Store.DEFAULTS.recordSessions, false); });

test('retention: 14 days, 300 items, total-bytes cap (oldest first), newest always kept', () => {
  const now = Date.now(), mk = (id, ageDays, bytes) => ({ id, tsMs: now - ageDays * DAY, bytes: bytes || 1000 });
  assert.deepEqual(SR.planPrune([mk('a', 1), mk('b', 13.9), mk('c', 14.5), mk('d', 30)], now).sort(), ['c', 'd']);
  const many = []; for (let i = 0; i < 305; i++) many.push({ id: 'r' + i, tsMs: now - i * 1000, bytes: 10 });
  const del = SR.planPrune(many, now); assert.equal(del.length, 5); assert.ok(['r300', 'r301', 'r302', 'r303', 'r304'].every(i => del.includes(i)));
  const big = [mk('new', 0, 100 * 1024 * 1024), mk('mid', 1, 60 * 1024 * 1024), mk('old', 2, 40 * 1024 * 1024)];
  assert.deepEqual(SR.planPrune(big, now).sort(), ['mid', 'old'], '150 MB budget: newest 100 MB fits, the next 60 MB does not');
  assert.deepEqual(SR.planPrune([mk('huge', 0, 500 * 1024 * 1024)], now), [], 'the newest recording is never dropped by the size cap alone');
  assert.equal(SR.LIMITS.days, 14); assert.equal(SR.LIMITS.maxItems, 300);
});

test('export: README, index and one JSON per recording; attempt ids listed; interrupted recordings are labelled', () => {
  const recs = [{ id: 'x1', tsMs: Date.parse('2026-12-06T20:00:00Z'), endedMs: Date.parse('2026-12-06T20:05:00Z'), status: 'complete', endReason: 'stopped', kind: 'endless', meta: { appVersion: 'sm-v26.1' },
    markers: [{ t: 0, at: 1, tag: 'verse', data: { ref: 'John 3:16' } }, { t: 10, at: 2, tag: 'attempt', data: { attemptId: 'abc' } }], events: [{ type: 4 }, { type: 2 }], eventCount: 2, bytes: 20 },
  { id: 'x2', tsMs: Date.parse('2026-12-07T20:00:00Z'), status: 'recording', markers: [], events: [{ type: 4 }], eventCount: 1, bytes: 10, kind: 'endless' }];
  const files = SR.exportFiles(recs, { appVersion: 'sm-v26.1' });
  assert.deepEqual(files.map(f => f.name).slice(0, 2), ['README.txt', 'sessions-index.json']);
  assert.equal(files.filter(f => /^sessions\/\d{8}-\d{6}_x\d\.json$/.test(f.name)).length, 2);
  const idx = JSON.parse(files[1].data); assert.equal(idx.sessions[0].attemptIds[0], 'abc'); assert.equal(idx.sessions[0].durationMs, 300000); assert.match(idx.sessions[1].status, /interrupted/);
  const zip = DebugLog.readZip(DebugLog.buildZip(files)); assert.equal(zip.length, files.length, 'zip round-trips');
  assert.match(files[0].data, /attemptId/);
});

const fakeRecorder = () => { const r = { emitted: 0, stopped: 0, custom: [] }; const fn = opts => { r.opts = opts; r.emit = opts.emit; opts.emit({ type: 4, data: {} }); opts.emit({ type: 2, data: { node: 'snapshot' } }); return () => { r.stopped++; }; };
  fn.addCustomEvent = (tag, payload) => { r.custom.push(tag); r.emit && r.emit({ type: 5, data: { tag, payload } }); }; r.fn = fn; return r; };

test('lifecycle: Verses (or any non-Today) tab never starts a recording and never loads rrweb', async () => {
  const fr = fakeRecorder(); SR._setRecorder(fr.fn); await SR.clear();
  assert.equal(await SR.begin({ kind: 'endless', tab: 'verses' }), false);
  assert.equal(await SR.begin({ kind: 'endless', tab: 'settings' }), false);
  assert.equal(SR.active(), false); assert.equal(fr.opts, undefined, 'record() was never called'); assert.equal((await SR.stats()).recordings, 0);
  SR._setRecorder(null);
});

test('lifecycle: one session = one recording with markers; saved on end; no rrweb options that touch the mic', async () => {
  const fr = fakeRecorder(); SR._setRecorder(fr.fn); await SR.clear();
  const p = SR.begin({ kind: 'endless', tab: 'study', allowed: () => true, meta: { appVersion: 'sm-v26.1' } });
  assert.equal(SR.active(), true); SR.mark('verse', { ref: 'A 1:1' });          // marker made while rrweb is still "loading"
  assert.equal(await p, true);
  SR.mark('attempt', { attemptId: 'id1' }); SR.mark('outcome', { attemptId: 'id1', grade: 'pass' }); SR.mark('verse', { ref: 'B 2:2' });
  assert.equal(await SR.begin({ kind: 'endless', tab: 'study' }), true, 'a second begin during the session joins the same recording');
  const res = await SR.end('stopped'); assert.equal(res.reason, 'stopped'); assert.equal(fr.stopped, 1); assert.equal(SR.active(), false);
  const x = await SR.exportData(); assert.equal(x.count, 1); const rec = x.recs[0];
  assert.equal(rec.status, 'complete'); assert.equal(rec.kind, 'endless');
  assert.deepEqual(rec.markers.map(m => m.tag), ['session-start', 'verse', 'attempt', 'outcome', 'verse', 'session-end']);
  assert.ok(rec.events.some(e => e.type === 5 && e.data.tag === 'attempt'), 'markers are embedded as rrweb custom events');
  assert.ok(rec.events.some(e => e.type === 2) && rec.events.some(e => e.type === 4));
  assert.equal(fr.opts.maskAllInputs, true); assert.equal(fr.opts.recordCanvas, false);
  assert.equal(await SR.end('again'), null, 'end is idempotent');
  SR.mark('verse', { ref: 'ignored' }); assert.equal((await SR.exportData()).recs[0].markers.length, 6, 'markers after the end are dropped');
  SR._setRecorder(null);
});

test('lifecycle: ending while rrweb loads, leaving the Today tab, size cap and load failure', async () => {
  await SR.clear();
  // ended before rrweb finished loading -> nothing recorded, nothing saved
  const fr = fakeRecorder(); SR._setRecorder(fr.fn);
  const p = SR.begin({ kind: 'endless', tab: 'study' }); await SR.end('stopped'); assert.equal(await p, false); assert.equal((await SR.stats()).recordings, 0, 'an empty recording is not kept'); assert.equal(fr.opts, undefined);
  // tab left while rrweb was loading
  let ok = true; const p2 = SR.begin({ kind: 'endless', tab: 'study', allowed: () => ok }); ok = false; assert.equal(await p2, false); assert.equal(SR.active(), false); assert.equal(fr.opts, undefined, 'record() not started once the tab is no longer Today');
  // size cap
  const fr2 = fakeRecorder(); SR._setRecorder(fr2.fn); await SR.begin({ kind: 'endless', tab: 'study' });
  fr2.emit({ type: 3, data: { blob: 'x'.repeat(SR.LIMITS.maxBytesPerRecording + 10) } });
  assert.equal(SR.active(), false, 'a recording stops itself at the per-recording size cap'); await sleep(30);
  const x = await SR.exportData(); assert.equal(x.recs.at(-1).endReason, 'size-cap'); assert.equal(fr2.stopped, 1);
  // load failure: no recording, error surfaced, session carries on
  await SR.clear(); SR._setRecorder(null);
  assert.equal(await SR.begin({ kind: 'endless', tab: 'study' }), false, 'rrweb file missing (Node has no document): no recording'); assert.equal(SR.active(), false); assert.ok(SR.lastError());
  assert.equal((await SR.stats()).recordings, 0);
});

test('flush: a live recording is saved as "recording" (interrupted if the page dies) and finished on end', async () => {
  await SR.clear(); const fr = fakeRecorder(); SR._setRecorder(fr.fn);
  await SR.begin({ kind: 'endless', tab: 'study' }); SR.mark('verse', { ref: 'A 1:1' }); await SR.flush();
  let x = await SR.exportData(); assert.equal(x.recs[0].status, 'recording'); assert.match(SR.summarize(x.recs[0]).status, /interrupted/);
  await SR.end('stopped'); x = await SR.exportData(); assert.equal(x.count, 1); assert.equal(x.recs[0].status, 'complete');
  SR._setRecorder(null);
});

test('files: sw precaches sessionrec.js, rrweb vendored locally and NOT precached/loaded by index.html; version sm-v26.1', () => {
  const rd = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.match(rd('sw.js'), /const VERSION = 'sm-v26\.1'/); assert.match(rd('sw.js'), /'sessionrec\.js'/); assert.doesNotMatch(rd('sw.js'), /rrweb/);
  assert.doesNotMatch(rd('index.html'), /rrweb-record/); assert.match(rd('index.html'), /<script src="sessionrec\.js"><\/script>/);
  assert.match(rd('app.js'), /APP_VERSION = 'sm-v26\.1'/);
  assert.ok(fs.statSync(path.join(__dirname, '..', 'vendor/rrweb-record-2.3.1.min.js')).size > 50000);
  assert.equal(SR.RRWEB_URL, 'vendor/rrweb-record-2.3.1.min.js');
});
