/* store.js — localStorage persistence (falls back to memory if storage is blocked).
   Real-mode cards/log and demo-mode cards/log are stored separately so testing never overwrites real progress.
   After sm-v22, every user's data is stored under sm.u.<uid>.* . Un-keyed sm.cards / sm.log / … from earlier
   versions are copied once, to the first account that signs in on this device. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(root);
  else factory(root);
})(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';

  var LEGACY_FLAG = 'sm.legacy.migratedTo';
  var LEGACY_ITEMS = [
    { old: 'sm.cards', name: 'cards' },
    { old: 'sm.log', name: 'log' },
    { old: 'sm.settings', name: 'settings' },
    { old: 'sm.endless.resume', name: 'endless.resume' },
    { old: 'sm.endless.resume.meta', name: 'endless.resume.meta' },
    { old: 'sm.demo.cards', name: 'demo.cards' },
    { old: 'sm.demo.log', name: 'demo.log' },
    { old: 'sm.demo.endless.resume', name: 'demo.endless.resume' },
    { old: 'sm.debug.fallback', name: 'debug.fallback' },
    { old: 'sm.cloud.meta', name: 'cloud.meta' },
    { old: 'sm.cloud.sync', name: 'cloud.sync' }
  ];

  var currentUid = null;
  var mem = {};

  function userKey(uid, name) { return 'sm.u.' + uid + '.' + name; }
  function k(name) { return currentUid ? userKey(currentUid, name) : null; }

  function rawGet(key) {
    if (!key) return null;
    try { if (typeof localStorage !== 'undefined') return localStorage.getItem(key); } catch (e) {}
    return mem[key] != null ? mem[key] : null;
  }
  function rawSet(key, str) {
    if (!key) return false;
    mem[key] = str;
    try { if (typeof localStorage !== 'undefined') { localStorage.setItem(key, str); return true; } } catch (e) {}
    return true;
  }
  function rawDel(key) {
    delete mem[key];
    try { if (typeof localStorage !== 'undefined') localStorage.removeItem(key); } catch (e) {}
  }
  function get(key, dflt) {
    try { var s = rawGet(key); return s ? JSON.parse(s) : dflt; }
    catch (e) { return dflt; }
  }
  function set(key, v) {
    if (!key) return false;
    return rawSet(key, JSON.stringify(v));
  }

  function hasLegacyValue(storageGet) {
    return LEGACY_ITEMS.some(function (it) {
      var s = storageGet(it.old);
      return s != null && s !== '';
    });
  }

  /**
   * Copy un-keyed sm-v21 data to sm.u.<uid>.* once, for the first account that signs in on this device.
   * storage is an optional { getItem, setItem } (used by unit tests). Does not delete the originals;
   * later sign-ins see the flag and are left alone. Returns { adopted, owner, copied: [name] }.
   */
  function adoptLegacy(uid, storage) {
    if (!uid) return { adopted: false, owner: null, copied: [] };
    var getItem = storage && storage.getItem ? function (k) { return storage.getItem(k); } : rawGet;
    var setItem = storage && storage.setItem ? function (k, v) { storage.setItem(k, v); } : rawSet;
    var existing = getItem(LEGACY_FLAG);
    if (existing) return { adopted: false, owner: existing, copied: [] };
    var copied = [];
    LEGACY_ITEMS.forEach(function (it) {
      var s = getItem(it.old);
      if (s == null || s === '') return;
      var dest = userKey(uid, it.name);
      if (getItem(dest) == null || getItem(dest) === '') setItem(dest, s);
      copied.push(it.name);
    });
    setItem(LEGACY_FLAG, uid);
    return { adopted: true, owner: uid, copied: copied };
  }

  var DEFAULTS = {
    simMin: 0.6, lenMin: 0.75, lenMax: 1.25,       // block-phase loose grading
    silenceMs: 4000, lang: 'en-US',                // sm-v26-notecard: ~4 s of silence (or Finished) ends a recitation; no grading on a mid-verse pause
    engine: 'webspeech',                           // 'webspeech' | 'whisper'
    whisperModel: 'Xenova/whisper-tiny.en',
    strictAsr: 'either',                           // Review/Endless grading: 'either' (default since sm-v25) | 'whisper' | 'webspeech'
    strictAsrChosen: false,                        // true once the user picks a policy in Settings (then migrations leave it alone)
    settingsVer: 27,
    strictModel: 'Xenova/whisper-base.en',         // model used to re-read the attempt clip
    correctRepeats: 3, blockMode: 'stay',          // 'stay' on a card until its day is done | 'cycle'
    autoAdvanceMs: 0, autoListen: true,             // sm-v26-notecard: 0 = wait for Next on a pass; a value set in Advanced is honored
    dayOffset: 0, demoDayOffset: 0,
    demoMode: false, sound: true,
    saveClips: true,                               // debug log: keep a short audio clip of each spoken attempt
    closeCheck: true,                              // sm-v26: close misses (1-5 words off) are re-read by a larger Whisper that decides
    closeCheckModel: 'Xenova/whisper-small.en',
    closeCheckPrompt: 'off',                       // 'off' | 'guarded' (verse text as Whisper prompt, only with corroboration)
    recordSessions: false                          // sm-v26.1: test-only rrweb recording of each Endless session (off by default)
  };

  /**
   * One-time settings migrations. sm-v25: the old default policy 'whisper' becomes 'either' unless the user picked it explicitly.
   * Older saves stored the whole settings object, so a stored 'whisper' is usually just the old default.
   */
  function migrateSettings(saved) {
    var s = Object.assign({}, saved || {}), changed = false;
    if (!(s.settingsVer >= 25)) {
      if (s.strictAsr === 'whisper' && !s.strictAsrChosen) { s.strictAsr = 'either'; changed = true; }
      s.settingsVer = 25; changed = true;
    }
    if (!(s.settingsVer >= 26)) {
      // sm-v26-notecard: the old 1.5 s default ended recitations on a breath mid-verse and graded half a verse.
      // Only the untouched old default moves; a value the user chose in Settings is kept.
      if (s.silenceMs == null || s.silenceMs === 1500) s.silenceMs = 4000;
      s.settingsVer = 26; changed = true;
    }
    if (!(s.settingsVer >= 27)) {
      // sm-v26-notecard: a pass holds on the turned-over card until Next. The old 1800 ms default
      // was listed in Advanced but never actually used (the timer was a hard-coded 700 ms).
      // Only the untouched old default moves; a delay the user chose is kept and now honored.
      if (s.autoAdvanceMs == null || s.autoAdvanceMs === 1800) s.autoAdvanceMs = 0;
      s.settingsVer = 27; changed = true;
    }
    return { settings: s, changed: changed };
  }

  var Store = {
    DEFAULTS: DEFAULTS, migrateSettings: migrateSettings, LEGACY_FLAG: LEGACY_FLAG, LEGACY_ITEMS: LEGACY_ITEMS,
    userKey: userKey, adoptLegacy: adoptLegacy, hasLegacyValue: hasLegacyValue,
    setUser: function (uid) { currentUid = uid || null; return currentUid; },
    userId: function () { return currentUid; },
    loadCards: function (demo) { var key = k(demo ? 'demo.cards' : 'cards'); return key ? get(key, null) : null; },
    saveCards: function (c, demo) {
      var key = k(demo ? 'demo.cards' : 'cards'); if (!key) return false;
      var ok = set(key, c);
      if (!demo && typeof Store.onCardsSaved === 'function') { try { Store.onCardsSaved(c); } catch (e) {} }
      return ok;
    },
    loadLog: function (demo) { var key = k(demo ? 'demo.log' : 'log'); return key ? get(key, []) : []; },
    saveLog: function (l, demo) { return set(k(demo ? 'demo.log' : 'log'), l); },
    loadEndlessResume: function (demo) { var key = k(demo ? 'demo.endless.resume' : 'endless.resume'); return key ? get(key, null) : null; },
    /** Saves the Endless bookmark. Real mode also keeps { cardId, finished, from, at } so devices can sync it
        (newest `at` wins). `at` only moves when the bookmark actually changes, unless opts.at is given (a value
        pulled from the cloud). opts.quiet skips the onEndlessResumeSaved hook (used when applying a cloud value). */
    saveEndlessResume: function (id, demo, opts) {
      opts = opts || {};
      if (demo) return set(k('demo.endless.resume'), id);
      var prevId = Store.loadEndlessResume(false), prev = Store.loadEndlessResumeMeta();
      var ok = set(k('endless.resume'), id);
      if (!id) return ok;
      var changed = prevId !== id || !prev || prev.cardId !== id;
      var meta = (opts.at || changed || !prev.at) ? { cardId: id, finished: !!opts.finished, from: opts.from || id, at: opts.at || Date.now() } : prev;
      if (meta !== prev) set(k('endless.resume.meta'), meta);
      if (meta !== prev && !opts.quiet && typeof Store.onEndlessResumeSaved === 'function') { try { Store.onEndlessResumeSaved(meta); } catch (e) {} }
      return ok;
    },
    /** { cardId, finished, from, at } or null. A bookmark saved before sm-v26 has no meta: it comes back with at 0. */
    loadEndlessResumeMeta: function () {
      var key = k('endless.resume.meta'); if (!key) return null;
      var m = get(key, null), id = Store.loadEndlessResume(false);
      if (m && m.cardId && m.cardId === id) return m;
      return id ? { cardId: id, finished: false, from: id, at: 0 } : null;
    },
    loadSettings: function () {
      var key = k('settings'); if (!key) return Object.assign({}, DEFAULTS);
      var raw = get(key, null);
      if (!raw) return Object.assign({}, DEFAULTS);
      var m = migrateSettings(raw);
      if (m.changed) set(key, m.settings);
      return Object.assign({}, DEFAULTS, m.settings);
    },
    saveSettings: function (s) { return set(k('settings'), s); },
    clearAll: function () {
      // Only this user's keys (and a leftover un-keyed debug fallback if we are mid-migration). Other users stay put.
      if (currentUid) {
        LEGACY_ITEMS.forEach(function (it) { rawDel(userKey(currentUid, it.name)); });
      }
    },
    clearDemo: function () {
      if (!currentUid) return;
      ['demo.cards', 'demo.log', 'demo.endless.resume'].forEach(function (n) { rawDel(userKey(currentUid, n)); });
    }
  };

  root.Store = Store;
  return Store;
});
