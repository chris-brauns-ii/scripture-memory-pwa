/* debuglog.js — on-device attempt debug log (IndexedDB) + one-tap export (STORE-method zip).
   Pure helpers (zip, csv, prune plan) also load in Node for unit tests; the IndexedDB part only runs in browsers.
   Nothing here touches grading or scheduling: app.js hands it records, it keeps them. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(root);
  else root.DebugLog = factory(root);
})(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';

  var DB_NAME = 'sm-debug', DB_VERSION = 1, dbName = DB_NAME, fallbackKey = 'sm.debug.fallback';
  var LIMITS = { days: 14, maxClips: 300, maxRecords: 3000 };
  var DAY_MS = 86400000;

  // ---------- CRC32 + minimal zip (STORE, no compression) ----------
  var crcTable = null;
  function crc32(u8) {
    if (!crcTable) {
      crcTable = new Uint32Array(256);
      for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1); crcTable[n] = c >>> 0; }
    }
    var crc = 0xFFFFFFFF;
    for (var i = 0; i < u8.length; i++) crc = crcTable[(crc ^ u8[i]) & 0xFF] ^ (crc >>> 8);
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }
  function utf8(s) { return new TextEncoder().encode(s); }
  function dosDateTime(d) {
    var y = Math.max(1980, d.getFullYear());
    return {
      time: ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)) & 0xFFFF,
      date: (((y - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xFFFF
    };
  }
  /** files: [{name, data: Uint8Array|string}] -> Uint8Array (a valid .zip, UTF-8 names, STORE method) */
  function buildZip(files, when) {
    var dt = dosDateTime(when || new Date());
    var parts = [], central = [], offset = 0;
    files.forEach(function (f) {
      var name = utf8(f.name), data = typeof f.data === 'string' ? utf8(f.data) : f.data, crc = crc32(data);
      var lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
      lh.setUint16(10, dt.time, true); lh.setUint16(12, dt.date, true); lh.setUint32(14, crc, true);
      lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true); lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
      parts.push(new Uint8Array(lh.buffer), name, data);
      var ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(10, 0, true);
      ch.setUint16(12, dt.time, true); ch.setUint16(14, dt.date, true); ch.setUint32(16, crc, true);
      ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true); ch.setUint16(28, name.length, true);
      ch.setUint16(30, 0, true); ch.setUint16(32, 0, true); ch.setUint16(34, 0, true); ch.setUint16(36, 0, true); ch.setUint32(38, 0, true); ch.setUint32(42, offset, true);
      central.push(new Uint8Array(ch.buffer), name);
      offset += 30 + name.length + data.length;
    });
    var cdSize = 0; central.forEach(function (p) { cdSize += p.length; });
    var end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(4, 0, true); end.setUint16(6, 0, true);
    end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, cdSize, true); end.setUint32(16, offset, true); end.setUint16(20, 0, true);
    var all = parts.concat(central, [new Uint8Array(end.buffer)]), total = 0;
    all.forEach(function (p) { total += p.length; });
    var out = new Uint8Array(total), pos = 0;
    all.forEach(function (p) { out.set(p, pos); pos += p.length; });
    return out;
  }
  /** Reads a STORE zip made by buildZip (used by tests + a self-check on export). Throws on a bad CRC. */
  function readZip(u8) {
    var dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), eocd = -1, i;
    for (i = u8.length - 22; i >= 0; i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('not a zip: no end record');
    var count = dv.getUint16(eocd + 10, true), pos = dv.getUint32(eocd + 16, true), out = [];
    for (i = 0; i < count; i++) {
      if (dv.getUint32(pos, true) !== 0x02014b50) throw new Error('bad central header');
      var method = dv.getUint16(pos + 10, true), crc = dv.getUint32(pos + 16, true), size = dv.getUint32(pos + 24, true);
      var nl = dv.getUint16(pos + 28, true), el = dv.getUint16(pos + 30, true), cl = dv.getUint16(pos + 32, true), lo = dv.getUint32(pos + 42, true);
      var name = new TextDecoder().decode(u8.subarray(pos + 46, pos + 46 + nl));
      if (method !== 0) throw new Error('only STORE entries are supported');
      var dataStart = lo + 30 + dv.getUint16(lo + 26, true) + dv.getUint16(lo + 28, true);
      var data = u8.subarray(dataStart, dataStart + size);
      if (crc32(data) !== crc) throw new Error('CRC mismatch in ' + name);
      out.push({ name: name, data: data });
      pos += 46 + nl + el + cl;
    }
    return out;
  }

  // ---------- CSV + file names ----------
  function csvEscape(v) { v = v == null ? '' : String(v); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
  var CSV_COLS = ['id', 'timestamp', 'ref', 'translation', 'kind', 'stage', 'engine', 'decision', 'why', 'transcript', 'reference_text',
    'similarity', 'length_ratio', 'errors', 'missed', 'extra', 'swapped', 'overridden_words', 'hint_level', 'peeked', 'typed',
    'listen_ms', 'first_result_ms', 'time_to_result_ms', 'clip_file', 'clip_status', 'clip_bytes', 'clip_peak_rms', 'app_version', 'session', 'user_agent'];
  function csvRow(r) {
    var d = r.decision || {}, sc = r.score || {}, du = r.durations || {}, cl = r.clip || {};
    return [r.id, r.ts, r.ref, r.translation, r.kind, r.stage, r.engine, d.pass == null ? '' : (d.pass ? 'pass' : 'fail'), d.why, r.transcript, r.refText,
      sc.similarity, sc.lengthRatio, sc.errors, sc.missed, sc.extra, sc.sub,
      (r.overrides || []).map(function (o) { return o.target || o.heard; }).join(' | '), r.hint ? r.hint.level : '', r.hint ? r.hint.peeked : '', r.typed,
      du.listenMs, du.firstResultMs, du.timeToResultMs, cl.file, cl.status, cl.bytes, cl.peakRms, r.appVersion, r.session, r.userAgent].map(csvEscape).join(',');
  }
  function toCsv(records) { return CSV_COLS.join(',') + '\n' + records.map(csvRow).join('\n') + (records.length ? '\n' : ''); }

  function slug(s) { return String(s || 'verse').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'verse'; }
  function extFor(mime) {
    mime = String(mime || '').toLowerCase();
    if (mime.indexOf('webm') >= 0) return 'webm'; if (mime.indexOf('mp4') >= 0 || mime.indexOf('aac') >= 0) return 'm4a';
    if (mime.indexOf('ogg') >= 0) return 'ogg'; if (mime.indexOf('wav') >= 0) return 'wav'; if (mime.indexOf('mpeg') >= 0) return 'mp3';
    return 'bin';
  }
  /** audio/<timestamp>_<ref>.<ext>, unique within `used` (an object we add to). */
  function clipFileName(rec, mime, used) {
    var stamp = String(rec.ts || '').replace(/[-:]/g, '').replace(/\.(\d+)Z$/, '$1Z');
    var base = 'audio/' + stamp + '_' + slug(rec.ref), name = base + '.' + extFor(mime), n = 2;
    while (used[name]) name = base + '-' + (n++) + '.' + extFor(mime);
    used[name] = true;
    return name;
  }

  // ---------- retention: newest N clips AND no older than D days (whichever keeps fewer) ----------
  /** list: [{id, ts (ms), hasClip}] -> {deleteRecords:[id], deleteClips:[id]} */
  function planPrune(list, now, limits) {
    var L = Object.assign({}, LIMITS, limits || {}), cut = now - L.days * DAY_MS;
    var byNew = list.slice().sort(function (a, b) { return b.ts - a.ts; });
    var delRec = {}, delClip = {}, keptClips = 0;
    byNew.forEach(function (r, i) {
      if (r.ts < cut || i >= L.maxRecords) { delRec[r.id] = true; if (r.hasClip) delClip[r.id] = true; return; }
      if (r.hasClip) { if (r.ts < cut || keptClips >= L.maxClips) delClip[r.id] = true; else keptClips++; }
    });
    return { deleteRecords: Object.keys(delRec), deleteClips: Object.keys(delClip) };
  }

  // ---------- persistence: localStorage fallback first, IndexedDB when it works ----------
  // The record is always written immediately (fallback is synchronous). The audio clip is attached
  // afterwards in a separate transaction, so a failed or hanging MediaRecorder / Blob put can never
  // roll back or delay the attempt record. That was the durability bug in sm-v15.
  var FALLBACK_KEY = 'sm.debug.fallback';
  var dbP = null, queue = Promise.resolve(), addsSincePrune = 0, lastErr = null;
  var memLs = {};
  function supported() { return !!(root.indexedDB); }
  function lastError() { return lastErr; }
  function setError(e) {
    lastErr = e ? String((e && e.message) || e) : null;
    try { if (lastErr) console.warn('debug log:', lastErr); } catch (x) {}
  }
  function lsGet(k) {
    try { if (typeof localStorage !== 'undefined') return localStorage.getItem(k); } catch (e) {}
    return memLs[k] != null ? memLs[k] : null;
  }
  function lsSet(k, v) {
    memLs[k] = v;
    try { if (typeof localStorage !== 'undefined') localStorage.setItem(k, v); return true; } catch (e) { return false; }
  }
  function lsDel(k) {
    delete memLs[k];
    try { if (typeof localStorage !== 'undefined') localStorage.removeItem(k); } catch (e) {}
  }
  function strip(record) {
    try { return JSON.parse(JSON.stringify(record)); }
    catch (e) { return { id: record && record.id, ts: record && record.ts, tsMs: record && record.tsMs, notes: ['record could not be cloned: ' + e] }; }
  }
  function fallbackLoad() {
    try { var s = lsGet(fallbackKey); return s ? JSON.parse(s) : []; } catch (e) { return []; }
  }
  function fallbackSave(recs) {
    var plan = planPrune(recs.map(function (r) { return { id: r.id, ts: r.tsMs || Date.parse(r.ts) || 0, hasClip: false }; }), Date.now());
    var drop = {}; plan.deleteRecords.forEach(function (id) { drop[id] = true; });
    recs = recs.filter(function (r) { return !drop[r.id]; });
    return lsSet(fallbackKey, JSON.stringify(recs));
  }
  function fallbackPut(record) {
    record = strip(record);
    var recs = fallbackLoad(), i, found = false;
    for (i = 0; i < recs.length; i++) if (recs[i].id === record.id) { recs[i] = record; found = true; break; }
    if (!found) recs.push(record);
    fallbackSave(recs);
    return record;
  }
  function fallbackClear() { lsDel(fallbackKey); }
  function mergeRecords(idb, fb) {
    var by = {}, out = [];
    (idb || []).concat(fb || []).forEach(function (r) {
      if (!r || !r.id) return;
      if (!by[r.id]) { by[r.id] = r; out.push(r); }
      else if ((r.tsMs || 0) >= (by[r.id].tsMs || 0)) {
        var i = out.indexOf(by[r.id]); by[r.id] = r; if (i >= 0) out[i] = r;
      }
    });
    return out;
  }

  function resetDb() { dbP = null; queue = Promise.resolve(); }
  /** Point the debug log at this user's store. Call after Store.setUser / adoptLegacy. */
  function useUser(uid) {
    var nextDb = uid ? 'sm-debug-' + uid : DB_NAME;
    var nextFb = uid ? 'sm.u.' + uid + '.debug.fallback' : FALLBACK_KEY;
    if (nextDb === dbName && nextFb === fallbackKey) return;
    dbName = nextDb; fallbackKey = nextFb; resetDb();
  }
  /** If this user was the first to sign in, copy the un-keyed sm-debug IndexedDB into their db (fallback is already copied by Store.adoptLegacy). */
  function adoptLegacyIfNeeded(uid) {
    if (!uid || !supported()) return Promise.resolve({ copied: 0 });
    var owner = null;
    try { owner = localStorage.getItem((root.Store && root.Store.LEGACY_FLAG) || 'sm.legacy.migratedTo'); } catch (e) {}
    if (owner && owner !== uid) return Promise.resolve({ copied: 0, owner: owner });
    return new Promise(function (res) {
      var q = root.indexedDB.open(DB_NAME, DB_VERSION);
      q.onerror = function () { res({ copied: 0 }); };
      q.onsuccess = function () {
        var old = q.result;
        if (!old.objectStoreNames.contains('attempts')) { old.close(); res({ copied: 0 }); return; }
        var recsP = req(old.transaction('attempts').objectStore('attempts').getAll());
        var clipsP = old.objectStoreNames.contains('clips') ? req(old.transaction('clips').objectStore('clips').getAll()) : Promise.resolve([]);
        Promise.all([recsP, clipsP]).then(function (pair) {
          old.close();
          var recs = pair[0] || [], clips = pair[1] || [];
          if (!recs.length && !clips.length) { res({ copied: 0 }); return; }
          useUser(uid);
          return openDb().then(function (db) {
            var tx = db.transaction(['attempts', 'clips'], 'readwrite');
            var a = tx.objectStore('attempts'), c = tx.objectStore('clips');
            recs.forEach(function (r) { a.put(r); });
            clips.forEach(function (x) { c.put(x); });
            return txDone(tx).then(function () { res({ copied: recs.length, clips: clips.length }); });
          });
        }).catch(function () { try { old.close(); } catch (e) {} res({ copied: 0 }); });
      };
    });
  }

  function openDb() {
    if (dbP) return dbP;
    dbP = new Promise(function (res, rej) {
      var q = root.indexedDB.open(dbName, DB_VERSION);
      q.onupgradeneeded = function () {
        var db = q.result;
        if (!db.objectStoreNames.contains('attempts')) db.createObjectStore('attempts', { keyPath: 'id' }).createIndex('ts', 'tsMs');
        if (!db.objectStoreNames.contains('clips')) db.createObjectStore('clips', { keyPath: 'id' });
      };
      q.onsuccess = function () { res(q.result); };
      q.onerror = function () { dbP = null; rej(q.error); };
      q.onblocked = function () { dbP = null; rej(new Error('IndexedDB blocked')); };
    });
    return dbP;
  }
  function req(r) { return new Promise(function (res, rej) { r.onsuccess = function () { res(r.result); }; r.onerror = function () { rej(r.error); }; }); }
  function txDone(tx) { return new Promise(function (res, rej) { tx.oncomplete = res; tx.onerror = function () { rej(tx.error); }; tx.onabort = function () { rej(tx.error || new Error('tx aborted')); }; }); }
  function enqueue(fn) { var p = queue.then(fn); queue = p.catch(function () {}); return p; }
  function withTimeout(p, ms) { return Promise.race([p, new Promise(function (r) { setTimeout(function () { r(null); }, ms); })]); }

  function putRecordIdb(record) {
    return openDb().then(function (db) {
      var tx = db.transaction('attempts', 'readwrite');
      tx.objectStore('attempts').put(record);
      return txDone(tx);
    });
  }
  function putClipIdb(id, c, tsMs) {
    return openDb().then(function (db) {
      var tx = db.transaction('clips', 'readwrite');
      tx.objectStore('clips').put({ id: id, tsMs: tsMs, blob: c.blob, mime: c.mime || c.blob.type || '', bytes: c.blob.size });
      return txDone(tx);
    });
  }
  function applyClipMeta(record, c) {
    if (c && c.blob) {
      record.clip = Object.assign({}, record.clip || {}, { stored: true, mime: c.mime || c.blob.type || '', bytes: c.blob.size, ms: c.ms == null ? null : c.ms, startOffsetMs: c.startOffsetMs == null ? null : c.startOffsetMs, peakRms: c.peakRms == null ? null : c.peakRms });
    } else {
      record.clip = Object.assign({}, record.clip || {}, { stored: false });
      if (c && c.note) record.clip.status = c.note;
      else if (/^(recorded|whisper-reused)$/.test(record.clip.status || '')) record.clip.status = 'no audio captured';
    }
    return record;
  }

  /** Store an attempt record immediately; attach `clip` (a value or promise) afterwards, never blocking the record. Never rejects. */
  function add(record, clip) {
    record = fallbackPut(record);
    if (!supported()) return Promise.resolve(record);
    return enqueue(function () {
      return putRecordIdb(record).then(function () {
        if (clip == null) { applyClipMeta(record, null); fallbackPut(record); return putRecordIdb(record).then(function () { return record; }); }
        return withTimeout(Promise.resolve(clip), 5000).catch(function () { return null; }).then(function (c) {
          applyClipMeta(record, c);
          var write = Promise.resolve();
          if (c && c.blob) {
            write = putClipIdb(record.id, c, record.tsMs).catch(function (e) {
              setError('clip could not be saved: ' + ((e && e.message) || e));
              record.clip.stored = false;
              record.clip.status = lastErr;
              record.notes = (record.notes || []).concat(lastErr);
            });
          }
          return write.then(function () { fallbackPut(record); return putRecordIdb(record).then(function () { return record; }); });
        });
      }).then(function (r) {
        if (++addsSincePrune >= 20) { addsSincePrune = 0; return pruneNow().then(function () { return r; }); }
        return r;
      });
    }).catch(function (e) { setError('debug log write failed: ' + ((e && e.message) || e)); return record; });
  }
  /** patch: object (shallow-merged) or function(record) -> mutates a clone. Updates fallback immediately. */
  function update(id, patch) {
    function apply(rec) {
      if (!rec) return null;
      rec = strip(rec);
      if (typeof patch === 'function') patch(rec); else Object.assign(rec, patch);
      return strip(rec);
    }
    var cur = fallbackLoad().filter(function (r) { return r.id === id; })[0];
    var next = apply(cur);
    if (next) fallbackPut(next);
    if (!supported()) return Promise.resolve(next);
    return enqueue(function () {
      return openDb().then(function (db) {
        var tx = db.transaction('attempts', 'readwrite'), st = tx.objectStore('attempts');
        return req(st.get(id)).then(function (rec) {
          var out = apply(rec || next);
          if (!out) return null;
          st.put(out);
          return txDone(tx).then(function () { fallbackPut(out); return out; });
        });
      });
    }).catch(function (e) { setError('debug log update failed: ' + ((e && e.message) || e)); return next; });
  }
  function allRecords(db) { return req(db.transaction('attempts').objectStore('attempts').getAll()); }
  function pruneNow(limits, now) {
    return Promise.resolve(supported() ? openDb().then(allRecords).catch(function () { return []; }) : []).then(function (idb) {
      var recs = mergeRecords(idb, fallbackLoad());
      var plan = planPrune(recs.map(function (r) { return { id: r.id, ts: r.tsMs, hasClip: !!(r.clip && r.clip.stored) }; }), now || Date.now(), limits);
      recs.forEach(function (r) {
        if (plan.deleteClips.indexOf(r.id) >= 0 && plan.deleteRecords.indexOf(r.id) < 0) r.clip = Object.assign({}, r.clip, { stored: false, pruned: true });
      });
      var keep = recs.filter(function (r) { return plan.deleteRecords.indexOf(r.id) < 0; });
      fallbackSave(keep);
      if (!supported() || (!plan.deleteRecords.length && !plan.deleteClips.length)) return plan;
      return openDb().then(function (db) {
        var tx = db.transaction(['attempts', 'clips'], 'readwrite'), a = tx.objectStore('attempts'), c = tx.objectStore('clips');
        plan.deleteRecords.forEach(function (id) { a.delete(id); c.delete(id); });
        plan.deleteClips.forEach(function (id) {
          if (plan.deleteRecords.indexOf(id) < 0) {
            c.delete(id);
            var r = keep.filter(function (x) { return x.id === id; })[0];
            if (r) a.put(r);
          }
        });
        return txDone(tx).then(function () { return plan; });
      });
    });
  }
  function prune(limits, now) { return enqueue(function () { return pruneNow(limits, now); }).catch(function (e) { setError(e); return null; }); }
  function stats() {
    return readAll().then(function (all) {
      var bytes = 0, clips = all.clips.length;
      all.records.forEach(function (r) { try { bytes += JSON.stringify(r).length; } catch (e) {} });
      all.clips.forEach(function (c) { bytes += c.bytes || (c.blob && c.blob.size) || 0; });
      return { supported: supported(), attempts: all.records.length, clips: clips, bytes: bytes, lastError: lastErr };
    }).catch(function (e) { return { supported: supported(), attempts: fallbackLoad().length, clips: 0, bytes: 0, error: true, lastError: String(e && e.message || e) }; });
  }
  function clearAll() {
    fallbackClear(); lastErr = null;
    if (!supported()) return Promise.resolve();
    return enqueue(function () {
      return openDb().then(function (db) {
        var tx = db.transaction(['attempts', 'clips'], 'readwrite');
        tx.objectStore('attempts').clear(); tx.objectStore('clips').clear();
        return txDone(tx);
      });
    }).catch(function (e) { setError(e); });
  }
  function readAll() {
    var fb = fallbackLoad();
    if (!supported()) return Promise.resolve({ records: fb, clips: [] });
    return enqueue(function () {
      return openDb().then(function (db) {
        return allRecords(db).then(function (recs) {
          return req(db.transaction('clips').objectStore('clips').getAll()).then(function (clips) {
            return { records: mergeRecords(recs, fb), clips: clips || [] };
          });
        });
      });
    }).catch(function (e) { setError(e); return { records: fb, clips: [] }; });
  }

  /** Records only (no audio blobs), newest and oldest alike; used by cloud sync. */
  function listRecords() {
    var fb = fallbackLoad();
    if (!supported()) return Promise.resolve(fb);
    return enqueue(function () { return openDb().then(allRecords).then(function (recs) { return mergeRecords(recs, fb); }); })
      .catch(function (e) { setError(e); return fb; });
  }
  /** One attempt's saved clip: {blob, mime} or null. */
  function getClip(id) {
    if (!supported()) return Promise.resolve(null);
    return enqueue(function () { return openDb().then(function (db) { return req(db.transaction('clips').objectStore('clips').get(id)); }); })
      .then(function (c) { return c && c.blob ? { blob: c.blob, mime: c.mime || c.blob.type || '' } : null; })
      .catch(function (e) { setError(e); return null; });
  }

  function resultsToCsv(entries) {
    var cols = ['timestamp', 'ref', 'phase', 'transcript', 'grade', 'errors', 'overridden', 'detail', 'via', 'id'];
    return cols.join(',') + '\n' + (entries || []).map(function (e) {
      return [e.ts, e.ref, e.phase, e.transcript, e.grade, e.errors, (e.overridden || []).join(' | '), e.detail, e.via, e.id].map(csvEscape).join(',');
    }).join('\n') + '\n';
  }

  /** Builds the export zip: attempts.json, attempts.csv, optional results-log.*, audio/<timestamp>_<ref>.<ext>. */
  function buildExport(meta) {
    meta = Object.assign({}, meta || {});
    var resultsLog = meta.resultsLog || [];
    delete meta.resultsLog;
    return readAll().then(function (all) {
      var recs = all.records.sort(function (a, b) { return (a.tsMs || 0) - (b.tsMs || 0); }), clipById = {}, used = {}, files = [], audioFiles = [];
      all.clips.forEach(function (c) { clipById[c.id] = c; });
      var chain = Promise.resolve();
      recs = recs.map(function (r) {
        var out = strip(r), c = clipById[r.id];
        if (c && c.blob) {
          var fname = clipFileName(r, c.mime || c.blob.type, used);
          out.clip = Object.assign({}, out.clip, { file: fname });
          chain = chain.then(function () { return c.blob.arrayBuffer(); }).then(function (buf) { audioFiles.push({ name: fname, data: new Uint8Array(buf) }); });
        }
        return out;
      });
      return chain.then(function () {
        var info = Object.assign({ exportedAt: new Date().toISOString(), attempts: recs.length, clips: audioFiles.length }, meta);
        files.push({ name: 'attempts.json', data: JSON.stringify({ export: info, attempts: recs }, null, 2) });
        files.push({ name: 'attempts.csv', data: toCsv(recs) });
        if (resultsLog && resultsLog.length) {
          files.push({ name: 'results-log.json', data: JSON.stringify(resultsLog, null, 2) });
          files.push({ name: 'results-log.csv', data: resultsToCsv(resultsLog) });
        }
        audioFiles.forEach(function (f) { files.push(f); });
        var when = new Date(), p2 = function (n) { return (n < 10 ? '0' : '') + n; };
        return { bytes: buildZip(files, when), name: 'scripture-memory-debug-' + when.getFullYear() + p2(when.getMonth() + 1) + p2(when.getDate()) + '-' + p2(when.getHours()) + p2(when.getMinutes()) + '.zip',
          files: files.map(function (f) { return f.name; }), attempts: recs.length, clips: audioFiles.length, resultsLog: (resultsLog && resultsLog.length) || 0 };
      });
    });
  }

  return {
    LIMITS: LIMITS, FALLBACK_KEY: FALLBACK_KEY, supported: supported, add: add, update: update, prune: prune, stats: stats, clear: clearAll, buildExport: buildExport,
    lastError: lastError, listRecords: listRecords, getClip: getClip, useUser: useUser, adoptLegacyIfNeeded: adoptLegacyIfNeeded,
    // pure helpers (unit-tested)
    crc32: crc32, buildZip: buildZip, readZip: readZip, toCsv: toCsv, CSV_COLS: CSV_COLS, planPrune: planPrune, clipFileName: clipFileName, extFor: extFor,
    fallbackLoad: fallbackLoad, fallbackPut: fallbackPut, fallbackClear: fallbackClear, resultsToCsv: resultsToCsv
  };
});
