/* store.js — localStorage persistence (falls back to memory if storage is blocked).
   Real-mode cards/log and demo-mode cards/log are stored separately so testing never overwrites real progress. */
(function (root) {
  'use strict';
  var K = {
    cards: 'sm.cards', log: 'sm.log', settings: 'sm.settings',
    demoCards: 'sm.demo.cards', demoLog: 'sm.demo.log',
    endlessResume: 'sm.endless.resume', demoEndlessResume: 'sm.demo.endless.resume'
  };
  var mem = {};
  function get(k, dflt) {
    try { var s = localStorage.getItem(k); return s ? JSON.parse(s) : dflt; }
    catch (e) { return mem[k] != null ? mem[k] : dflt; }
  }
  function set(k, v) {
    mem[k] = v;
    try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; }
  }
  function keys(demo) { return demo ? { cards: K.demoCards, log: K.demoLog, endlessResume: K.demoEndlessResume } : { cards: K.cards, log: K.log, endlessResume: K.endlessResume }; }
  var DEFAULTS = {
    simMin: 0.6, lenMin: 0.75, lenMax: 1.25,       // block-phase loose grading
    silenceMs: 1500, lang: 'en-US',
    engine: 'webspeech',                           // 'webspeech' | 'whisper'
    whisperModel: 'Xenova/whisper-tiny.en',
    strictAsr: 'whisper',                          // Review/Endless grading: 'whisper' | 'either' | 'webspeech'
    strictModel: 'Xenova/whisper-base.en',         // model used to re-read the attempt clip
    correctRepeats: 3, blockMode: 'stay',          // 'stay' on a card until its day is done | 'cycle'
    autoAdvanceMs: 1800, autoListen: true,
    dayOffset: 0, demoDayOffset: 0,
    demoMode: false, sound: true,
    saveClips: true                                // debug log: keep a short audio clip of each spoken attempt
  };
  root.Store = {
    DEFAULTS: DEFAULTS,
    loadCards: function (demo) { return get(keys(demo).cards, null); },
    saveCards: function (c, demo) { var ok = set(keys(demo).cards, c); if (!demo && typeof root.Store.onCardsSaved === 'function') { try { root.Store.onCardsSaved(c); } catch (e) {} } return ok; },
    loadLog: function (demo) { return get(keys(demo).log, []); },
    saveLog: function (l, demo) { return set(keys(demo).log, l); },
    loadEndlessResume: function (demo) { return get(keys(demo).endlessResume, null); },
    saveEndlessResume: function (id, demo) { return set(keys(demo).endlessResume, id); },
    loadSettings: function () { return Object.assign({}, DEFAULTS, get(K.settings, {})); },
    saveSettings: function (s) { return set(K.settings, s); },
    clearAll: function () {
      Object.keys(K).forEach(function (k) { try { localStorage.removeItem(K[k]); } catch (e) {} delete mem[K[k]]; });
      try { localStorage.removeItem('sm.debug.fallback'); } catch (e) {}
      ['sm.cloud.meta', 'sm.cloud.sync', 'sm.cloud.verses', 'sm.cloud.pending'].forEach(function (k) { try { localStorage.removeItem(k); } catch (e) {} });
    },
    clearDemo: function () {
      [K.demoCards, K.demoLog, K.demoEndlessResume].forEach(function (k) { try { localStorage.removeItem(k); } catch (e) {} delete mem[k]; });
    }
  };
})(typeof self !== 'undefined' ? self : this);
