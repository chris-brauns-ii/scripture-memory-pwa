/* sessionrec.js — sm-v26.1 debug session recording (rrweb). TEST-ONLY, off by default ("Record sessions for debugging").
   One continuous rrweb recording per Endless session, with markers per verse and per attempt. Stored on this device only
   (IndexedDB), pruned like audio clips (14 days / 300 items) plus a size cap, exported as a zip from Settings.
   - rrweb (vendor/rrweb-record-2.3.1.min.js, ~24 KiB gzipped) is loaded lazily, only when a recording actually starts.
   - It never opens the microphone and never records audio: markers link to the existing attempt clips by id (attemptId = debug record id).
   - It never starts on the Verses tab (that tab renders ~750 KB of DOM); a recording also ends if the app leaves the Today tab.
   Pure helpers (planPrune, exportFiles, markers) also load in Node for unit tests. Nothing here touches grading or scheduling. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(root);
  else root.SessionRec = factory(root);
})(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';

  var RRWEB_URL = 'vendor/rrweb-record-2.3.1.min.js', RRWEB_VERSION = '2.3.1';
  var DB_NAME = 'sm-rec', DB_VERSION = 1, dbName = DB_NAME;
  var LIMITS = { days: 14, maxItems: 300, maxEventsPerRecording: 60000, maxBytesPerRecording: 15 * 1024 * 1024, maxTotalBytes: 150 * 1024 * 1024 };
  var DAY_MS = 86400000, FLUSH_MS = 5000, LOAD_TIMEOUT_MS = 8000;

  function supported() { return !!root.indexedDB; }

  // ---------- pure helpers ----------
  /** list: [{id, tsMs, bytes}] -> ids to delete: older than `days`, beyond `maxItems` newest, or beyond the total-bytes cap (oldest first). */
  function planPrune(list, now, limits) {
    var L = Object.assign({}, LIMITS, limits || {}), cut = now - L.days * DAY_MS, del = [], kept = [];
    list.slice().sort(function (a, b) { return b.tsMs - a.tsMs; }).forEach(function (r, i) {
      if (r.tsMs < cut || i >= L.maxItems) del.push(r.id); else kept.push(r);
    });
    var total = 0;
    kept.forEach(function (r, i) {   // newest first: keep until the budget is spent (the newest one always stays)
      total += r.bytes || 0;
      if (total > L.maxTotalBytes && i > 0) del.push(r.id);
    });
    return del;
  }
  function p2(n) { return (n < 10 ? '0' : '') + n; }
  function stamp(ms) { var d = new Date(ms); return d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate()) + '-' + p2(d.getHours()) + p2(d.getMinutes()) + p2(d.getSeconds()); }
  function fileFor(rec) { return 'sessions/' + stamp(rec.tsMs) + '_' + rec.id + '.json'; }
  function summarize(rec) {
    var ms = rec.markers || [], attempts = ms.filter(function (m) { return m.tag === 'attempt'; });
    return { id: rec.id, file: fileFor(rec), startedAt: new Date(rec.tsMs).toISOString(), endedAt: rec.endedMs ? new Date(rec.endedMs).toISOString() : null,
      durationMs: rec.endedMs ? rec.endedMs - rec.tsMs : null, status: rec.status === 'recording' ? 'interrupted (the page closed before the session ended)' : rec.status,
      endReason: rec.endReason || null, kind: rec.kind, events: rec.eventCount, bytes: rec.bytes,
      verses: ms.filter(function (m) { return m.tag === 'verse'; }).length, attempts: attempts.length,
      attemptIds: attempts.map(function (m) { return m.data && m.data.attemptId; }).filter(Boolean) };
  }
  var README = 'Scripture Memory session recordings (rrweb ' + RRWEB_VERSION + ')\n\n' +
    'Each sessions/<time>_<id>.json holds one continuous recording of one Endless session:\n' +
    '  events   rrweb events (a full DOM snapshot, then incremental changes). Replay with rrweb-player / rrweb Replayer: new rrweb.Replayer(events)\n' +
    '  markers  [{t (ms since the session started), at (epoch ms), tag, data}] where tag is session-start | verse | attempt | outcome | session-end\n' +
    '           (the same markers are also inside events as rrweb custom events, type 5)\n' +
    'No audio is recorded. attempt markers carry attemptId = the id of the attempt in the debug-log export (attempts.json, and the clip file named\n' +
    'for that attempt in audio/), so a moment in the replay lines up with its transcript, grade and audio clip.\n' +
    'sessions-index.json summarises every recording. Text typed into inputs is masked.\n';
  /** recs -> [{name, data}] for DebugLog.buildZip */
  function exportFiles(recs, meta) {
    var files = [], index = [];
    recs.slice().sort(function (a, b) { return a.tsMs - b.tsMs; }).forEach(function (rec) {
      var s = summarize(rec);
      files.push({ name: s.file, data: JSON.stringify({ format: 'rrweb-events', rrwebVersion: RRWEB_VERSION, session: s, meta: rec.meta || {}, markers: rec.markers || [], events: rec.events || [] }) });
      index.push(s);
    });
    files.unshift({ name: 'sessions-index.json', data: JSON.stringify({ export: Object.assign({ exportedAt: new Date().toISOString(), recordings: recs.length, rrwebVersion: RRWEB_VERSION }, meta || {}), sessions: index }, null, 2) });
    files.unshift({ name: 'README.txt', data: README });
    return files;
  }

  // ---------- persistence (IndexedDB, own database so the attempt log is never at risk) ----------
  var dbP = null, queue = Promise.resolve(), lastErr = null;
  function setError(e) { lastErr = e ? String((e && e.message) || e) : null; try { if (lastErr) console.warn('session recording:', lastErr); } catch (x) {} }
  function lastError() { return lastErr; }
  function useUser(uid) {
    var next = uid ? DB_NAME + '-' + uid : DB_NAME;
    if (next === dbName) return;
    dbName = next; dbP = null; queue = Promise.resolve();
  }
  function openDb() {
    if (dbP) return dbP;
    dbP = new Promise(function (res, rej) {
      var q = root.indexedDB.open(dbName, DB_VERSION);
      q.onupgradeneeded = function () { var db = q.result; if (!db.objectStoreNames.contains('sessions')) db.createObjectStore('sessions', { keyPath: 'id' }); };
      q.onsuccess = function () { res(q.result); };
      q.onerror = function () { dbP = null; rej(q.error); };
      q.onblocked = function () { dbP = null; rej(new Error('IndexedDB blocked')); };
    });
    return dbP;
  }
  function req(r) { return new Promise(function (res, rej) { r.onsuccess = function () { res(r.result); }; r.onerror = function () { rej(r.error); }; }); }
  function txDone(tx) { return new Promise(function (res, rej) { tx.oncomplete = res; tx.onerror = function () { rej(tx.error); }; tx.onabort = function () { rej(tx.error || new Error('tx aborted')); }; }); }
  function enqueue(fn) { var p = queue.then(fn); queue = p.catch(function () {}); return p; }
  function putRec(rec) {
    if (!supported()) return Promise.resolve();
    return enqueue(function () { return openDb().then(function (db) { var tx = db.transaction('sessions', 'readwrite'); tx.objectStore('sessions').put(rec); return txDone(tx); }); })
      .catch(function (e) { setError(e); });
  }
  function all() {
    if (!supported()) return Promise.resolve([]);
    return enqueue(function () { return openDb().then(function (db) { return req(db.transaction('sessions').objectStore('sessions').getAll()); }); })
      .then(function (r) { return r || []; }).catch(function (e) { setError(e); return []; });
  }
  /** Lightweight list for Settings (no events): newest first. */
  function list() {
    return all().then(function (recs) {
      return recs.sort(function (a, b) { return b.tsMs - a.tsMs; }).map(function (r) { var s = summarize(r); s.tsMs = r.tsMs; return s; });
    });
  }
  function stats() {
    return all().then(function (recs) {
      var bytes = 0, markers = 0; recs.forEach(function (r) { bytes += r.bytes || 0; markers += (r.markers || []).length; });
      return { supported: supported(), recordings: recs.length, bytes: bytes, markers: markers, active: !!cur, lastError: lastErr };
    });
  }
  function prune() {
    return all().then(function (recs) {
      var del = planPrune(recs.map(function (r) { return { id: r.id, tsMs: r.tsMs, bytes: r.bytes }; }), Date.now());
      if (!del.length) return 0;
      return enqueue(function () { return openDb().then(function (db) { var tx = db.transaction('sessions', 'readwrite'), s = tx.objectStore('sessions'); del.forEach(function (id) { s.delete(id); }); return txDone(tx); }); })
        .then(function () { return del.length; });
    }).catch(function (e) { setError(e); return 0; });
  }
  function clear() {
    if (!supported()) return Promise.resolve();
    return enqueue(function () { return openDb().then(function (db) { var tx = db.transaction('sessions', 'readwrite'); tx.objectStore('sessions').clear(); return txDone(tx); }); }).catch(setError);
  }
  /** Zip bytes for DebugLog.buildZip; id = one recording, or all when omitted. Resolves {files, count} (count 0 = nothing recorded). */
  function exportData(id, meta) {
    return all().then(function (recs) {
      if (id) recs = recs.filter(function (r) { return r.id === id; });
      return { files: recs.length ? exportFiles(recs, meta) : [], count: recs.length, recs: recs };
    });
  }

  // ---------- recording ----------
  var cur = null, rrwebP = null, testRecorder = null;
  function loadRrweb() {
    if (testRecorder) return Promise.resolve(testRecorder);
    if (rrwebP) return rrwebP;
    rrwebP = new Promise(function (res, rej) {
      var pick = function () { var g = root.rrwebRecord; var fn = g && (typeof g === 'function' ? g : g.record); return fn || null; };
      if (pick()) { res(pick()); return; }
      if (typeof document === 'undefined') { rej(new Error('no document')); return; }
      var s = document.createElement('script'), t = setTimeout(function () { rej(new Error('rrweb load timed out')); }, LOAD_TIMEOUT_MS);
      s.src = RRWEB_URL; s.async = true;
      s.onload = function () { clearTimeout(t); var f = pick(); f ? res(f) : rej(new Error('rrweb loaded but record() is missing')); };
      s.onerror = function () { clearTimeout(t); rej(new Error('could not load ' + RRWEB_URL)); };
      document.head.appendChild(s);
    }).catch(function (e) { rrwebP = null; throw e; });
    return rrwebP;
  }
  function rid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
  function snapshotRec(c, status) {
    return { id: c.id, tsMs: c.tsMs, endedMs: c.endedMs || null, status: status, endReason: c.endReason || null, kind: c.kind, meta: c.meta, markers: c.markers, events: c.events,
      eventCount: c.events.length, bytes: c.bytes };
  }
  function flush(c) {
    c = c || cur;
    if (!c) return Promise.resolve();
    clearTimeout(c.timer); c.timer = null;
    if (!c.dirty && !c.endedMs) return Promise.resolve();
    c.dirty = false;
    return putRec(snapshotRec(c, c.endedMs ? 'complete' : 'recording'));
  }
  function schedule(c) { c.dirty = true; if (!c.timer) c.timer = setTimeout(function () { c.timer = null; flush(c); }, FLUSH_MS); }

  /** Marker (verse / attempt / outcome ...). Always kept in the recording's marker list; also embedded as an rrweb custom event once recording runs. */
  function mark(tag, data) {
    var c = cur;
    if (!c) return false;
    var now = Date.now(), m = { t: now - c.tsMs, at: now, tag: tag, data: data || {} };
    c.markers.push(m);
    if (c.stop && c.rec && c.rec.addCustomEvent) { try { c.rec.addCustomEvent(tag, m.data); } catch (e) {} }
    schedule(c);
    return true;
  }
  /** opts: { kind, tab (the visible tab, must be 'study'), allowed() -> still on the Today tab, meta }. Resolves true once rrweb is recording, false when skipped. */
  function begin(opts) {
    opts = opts || {};
    if (cur) return cur.ready;
    if (opts.tab && opts.tab !== 'study') return Promise.resolve(false);   // never on the Verses (or any non-Today) tab
    if (!supported()) return Promise.resolve(false);
    var c = { id: rid(), tsMs: Date.now(), kind: opts.kind || 'endless', meta: Object.assign({ rrwebVersion: RRWEB_VERSION }, opts.meta || {}), markers: [], events: [], bytes: 0, stop: null, rec: null, timer: null, dirty: false, endedMs: 0, allowed: opts.allowed || null };
    cur = c;
    mark('session-start', { kind: c.kind });
    c.ready = loadRrweb().then(function (rec) {
      if (cur !== c) return false;                                   // the session ended while rrweb was loading
      if (c.allowed && !c.allowed()) { end('left-today-tab', c); return false; }
      c.rec = rec;
      c.stop = rec({
        emit: function (ev) {
          if (cur !== c) return;
          c.events.push(ev); c.bytes += JSON.stringify(ev).length; schedule(c);
          if (c.events.length >= LIMITS.maxEventsPerRecording || c.bytes >= LIMITS.maxBytesPerRecording) end('size-cap', c);
        },
        maskAllInputs: true, recordCanvas: false, collectFonts: false, inlineImages: false,
        sampling: { mousemove: false, mouseInteraction: true, scroll: 150, input: 'last' }
      }) || function () {};
      // markers made while rrweb was loading are replayed into the event stream too
      c.markers.forEach(function (m) { try { if (rec.addCustomEvent) rec.addCustomEvent(m.tag, m.data); } catch (e) {} });
      return true;
    }).catch(function (e) { setError(e); c.meta.error = String(e && e.message || e); if (cur === c) end('rrweb-unavailable', c); return false; });
    return c.ready;
  }
  /** Ends the current recording (idempotent). Resolves once it is saved. Recordings that never produced an event are discarded. */
  function end(reason, c) {
    c = c || cur;
    if (!c || cur !== c) return Promise.resolve(null);
    var hadRrweb = !!c.stop;
    try { if (c.stop) c.stop(); } catch (e) {}
    c.stop = null; c.endReason = reason || 'stopped'; c.endedMs = Date.now();
    cur = null;
    c.markers.push({ t: c.endedMs - c.tsMs, at: c.endedMs, tag: 'session-end', data: { reason: c.endReason } });
    clearTimeout(c.timer); c.timer = null;
    if (!c.events.length && !hadRrweb) return Promise.resolve(null);   // nothing recorded (rrweb never started): keep no empty file
    return putRec(snapshotRec(c, 'complete')).then(prune).then(function () { return { id: c.id, events: c.events.length, markers: c.markers.length, reason: c.endReason }; });
  }
  function active() { return !!cur; }
  function current() { return cur ? { id: cur.id, events: cur.events.length, markers: cur.markers.length, bytes: cur.bytes, recording: !!cur.stop } : null; }

  // Keep the stored copy fresh when the page is hidden or closed (iOS can kill a hidden tab without a further event).
  if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden' && cur) flush(cur); });
    if (root.addEventListener) root.addEventListener('pagehide', function () { if (cur) flush(cur); });
  }

  return {
    LIMITS: LIMITS, RRWEB_VERSION: RRWEB_VERSION, RRWEB_URL: RRWEB_URL, supported: supported, begin: begin, end: end, mark: function (t, d) { return mark(t, d); }, active: active, current: current,
    list: list, stats: stats, prune: prune, clear: clear, exportData: exportData, useUser: useUser, lastError: lastError, flush: function () { return flush(cur); },
    // pure helpers + test hooks
    planPrune: planPrune, exportFiles: exportFiles, summarize: summarize, fileFor: fileFor,
    _setRecorder: function (fn) { testRecorder = fn || null; }
  };
});
