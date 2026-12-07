/* app.js — UI + glue. Grading lives in grading.js, scheduling in scheduler.js (both pure & unit-tested). */
(function () {
  'use strict';
  var G = Grading, S = Scheduler;

  // ---------- state ----------
  // settings/cards/log are filled in boot() once we know who is signed in. Until then the sign-in gate is shown.
  var settings = Object.assign({}, Store.DEFAULTS);
  function isDemo() { return !!settings.demoMode; }
  function signedIn() { return !!(window.Cloud && Cloud.state().status === 'signedIn' && Cloud.state().uid); }
  function today() { return S.today(isDemo() ? (settings.demoDayOffset || 0) : (settings.dayOffset || 0)); }
  function schedCfg() {
    return Object.assign({}, S.CFG, {
      correctRepeats: isDemo() ? S.DEMO_CORRECT_REPEATS : settings.correctRepeats,
      blockTargets: isDemo() ? S.DEMO_BLOCK_TARGETS : S.BLOCK_TARGETS
    });
  }
  function seedReal(t) {
    return S.migrateLibrary([], window.LIBRARY_VERSES || [], window.SEED_VERSES || [], t).cards;
  }
  function applyLibraryImport(existing, t) {
    return S.migrateLibrary(existing || [], window.LIBRARY_VERSES || [], window.SEED_VERSES || [], t);
  }
  // Cloud sync (cloud.js) is optional; changes the app makes by itself (library import, day roll-over) must not look like progress edits.
  function quietly(fn) { return window.Cloud ? window.Cloud.quiet(fn) : fn(); }
  var cards = [];
  var log = [];
  var tab = 'study';
  var view = document.getElementById('view');
  var gated = false;

  function hydrateDeck() {
    settings = Store.loadSettings();
    cards = Store.loadCards(isDemo());
    log = Store.loadLog(isDemo());
    if (isDemo() && (!cards || !cards.length || settings.demoSeedVersion !== S.DEMO_SEED_VERSION)) {
      cards = S.demoSpread(window.SEED_VERSES, today(), schedCfg());
      Store.saveCards(cards, true);
      settings.demoSeedVersion = S.DEMO_SEED_VERSION;
      Store.saveSettings(settings);
    } else if (!isDemo()) {
      var imported = applyLibraryImport(cards, today());
      if (!cards || !cards.length || imported.changed) {
        cards = imported.cards;
        quietly(function () { Store.saveCards(cards, false); });
      }
    }
  }

  function saveCards() { Store.saveCards(cards, isDemo()); }
  function saveLog() { Store.saveLog(log, isDemo()); }

  // ---------- debug log (on-device, IndexedDB) ----------
  // One record per recite attempt, written at the same moments the existing results log is. Recording never touches grading,
  // scheduling or the UI: every write is asynchronous, queued and failure-tolerant.
  var APP_VERSION = 'sm-v26.2';
  var SESSION_ID = Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  var VOICE_RMS = 0.02;
  var clipState = { off: false, reason: '', suspects: 0 };   // off: a recorder failure turned clip capture off for this session
  var CLIP_SUSPECT_LIMIT = 3;   // consecutive loud no-result listens before clips are paused (one is usually just a recogniser stall)
  var lastDebugId = null, lastDebugAt = 0;
  // Whisper grading of strict attempts (Review, Endless, Practice, Correction) reuses the per-attempt recorder clip. Web Speech keeps
  // giving the live words; Whisper only re-reads the finished clip. Any failure falls back to what Web Speech heard.
  var whisperState = { phase: 'idle', pct: 0, fails: 0, failed: false, err: '' };
  var WHISPER_TIMEOUT_MS = 25000, asrStub = null;
  // sm-v26 close-miss checker: when the best transcript is off by 1..CHECK_MAX_ERRORS words, a larger Whisper (small.en) re-reads the
  // clip and its transcript decides. Loaded once, weights kept in Cache Storage; any failure keeps the verdict it already had.
  var CHECK_MAX_ERRORS = 5, CHECK_TIMEOUT_MS = 30000, checkStub = null;
  var checkState = { phase: 'idle', pct: 0, fails: 0, failed: false, err: '', bytes: null, crashes: 0 };
  var CHECK_INFLIGHT_KEY = 'sm.closeCheck.inflight', CHECK_CRASH_KEY = 'sm.closeCheck.crashes';
  // If the page died while the larger model was loading or running (iOS kills a tab that uses too much memory), the marker is still
  // there on the next launch. One such death pauses the checker on this device until it is switched back on in Settings
  // (a second crash would cost another attempt and a reload mid-session).
  try {
    var inflight = JSON.parse(localStorage.getItem(CHECK_INFLIGHT_KEY) || 'null');
    checkState.crashes = +(localStorage.getItem(CHECK_CRASH_KEY) || 0);
    if (inflight) {
      checkState.crashes++; localStorage.setItem(CHECK_CRASH_KEY, String(checkState.crashes)); localStorage.removeItem(CHECK_INFLIGHT_KEY);
      checkState.lastCrash = inflight; localStorage.setItem('sm.closeCheck.lastCrash', JSON.stringify(inflight));
    } else { try { checkState.lastCrash = JSON.parse(localStorage.getItem('sm.closeCheck.lastCrash') || 'null'); } catch (e) {} }
    if (checkState.crashes >= 1) { checkState.failed = true; checkState.phase = 'paused'; checkState.err = 'the app closed while the larger model was ' + ((checkState.lastCrash || inflight || {}).what === 'infer' ? 'running' : 'loading') + ' (probably out of memory)'; }
  } catch (e) {}
  // Leaving the app (switching away, swiping it closed) is not a crash: drop the marker when the page is hidden.
  try { document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') markInflight(null); }); window.addEventListener('pagehide', function () { markInflight(null); }); } catch (e) {}
  function markInflight(what) { try { if (what) localStorage.setItem(CHECK_INFLIGHT_KEY, JSON.stringify({ what: what, at: new Date().toISOString(), model: settings.closeCheckModel })); else localStorage.removeItem(CHECK_INFLIGHT_KEY); } catch (e) {} }
  function checkOn() { return settings.closeCheck !== false && hybridOn() && !checkState.failed && (Speech.whisperSupported || !!checkStub); }
  function checkReady() { return !!checkStub || Speech.whisperReady(settings.closeCheckModel); }
  function hybridOn() { return settings.engine !== 'whisper' && settings.strictAsr !== 'webspeech' && (Speech.whisperSupported || !!asrStub) && !whisperState.failed; }
  function keepClip() { return settings.saveClips !== false && DebugLog.supported(); }
  function clipWanted() {
    return (keepClip() || hybridOn()) && (settings.engine === 'whisper' || !clipState.off);
  }
  /** Loud audio but nothing recognised. Only a run of these (no recognised attempt between) pauses clips: one is usually a recogniser stall. */
  // ---------- sm-v26.1 session recording (rrweb; test-only, setting off by default) ----------
  // One continuous recording per Endless session. begin/endStudySession sit next to startEndless/stopEndless. rrweb is only fetched when the
  // setting is on and a session starts, never on the Verses tab, never opens a mic: attempts are linked to their audio clips by id.
  var lastMarkedCard = null;
  function recOn() { return !!(settings.recordSessions && window.SessionRec); }
  function beginStudySession(kind) {
    lastMarkedCard = null;
    if (!recOn() || tab !== 'study') return;
    SessionRec.begin({ kind: kind || 'endless', tab: tab, allowed: function () { return tab === 'study' && study.endless; },
      meta: { appVersion: APP_VERSION, userAgent: navigator.userAgent, engine: settings.engine, strictAsr: settings.strictAsr, demo: isDemo(), startDay: today() } });
    markVerse();
  }
  function endStudySession(reason) {
    lastMarkedCard = null;
    if (window.SessionRec && SessionRec.active()) SessionRec.end(reason || 'stopped');
  }
  function recMark(tag, data) { if (window.SessionRec && SessionRec.active()) SessionRec.mark(tag, data); }
  /** One 'verse' marker each time the Endless session moves to a different card. */
  function markVerse() {
    if (!window.SessionRec || !SessionRec.active() || !study.endless || !study.cardId || study.cardId === lastMarkedCard) return;
    var c = cardById(study.cardId); if (!c) return;
    lastMarkedCard = study.cardId;
    recMark('verse', { cardId: c.id, ref: c.ref, translation: c.translation, phase: c.phase, index: (study.endlessSeen ? study.endlessSeen.length : 0) });
  }

  function noteClipSuspect(why) {
    if (settings.engine === 'whisper' || clipState.off) return;
    clipState.suspects++;
    var note = 'loud audio but nothing recognised (' + clipState.suspects + ' of ' + CLIP_SUSPECT_LIMIT + ' in a row before clip capture is paused)';
    if (lastDebugId && lastDebugAt >= (study.listenStartedAt || 0)) DebugLog.update(lastDebugId, function (rec) { rec.notes = (rec.notes || []).concat(note); });
    if (clipState.suspects >= CLIP_SUSPECT_LIMIT) noteClipFailure(why + ', ' + CLIP_SUSPECT_LIMIT + ' times in a row (possible mic conflict)');
  }
  function noteClipFailure(why) {
    if (settings.engine === 'whisper' || clipState.off) return;
    clipState.off = true; clipState.reason = why; clipState.at = Date.now();
    // If this attempt's record is already written, annotate it; otherwise the record opened next picks the failure up.
    if (lastDebugId && lastDebugAt >= (study.listenStartedAt || 0)) DebugLog.update(lastDebugId, function (rec) {
      rec.notes = (rec.notes || []).concat('audio clip capture turned off during this attempt: ' + why);
    });
    if (tab === 'settings') renderSettings();
  }
  function stageText(card) {
    try { var d = S.describe(card, today(), schedCfg()); return d.stage + ' (' + d.detail + ')'; } catch (e) { return card.phase || ''; }
  }
  function sumOps(ops) { return ops.map(function (o) { var x = { id: o.id, type: o.type, target: o.target, heard: o.heard }; if (o.kind) x.kind = o.kind; return x; }); }
  function stripAudio(c) { return c && c.blob ? { blob: c.blob, mime: c.mime, ms: c.ms, startOffsetMs: c.startOffsetMs, peakRms: c.peakRms } : c; }
  /** Starts the debug record for an attempt that was just heard/typed; returns its id (also stored on the results-log entry). */
  function openDebugRecord(card, kind, text, via, meta, extra) {
    var m = meta || {}, now = new Date(), typed = via === 'typed';
    var rec = Object.assign({
      id: now.getTime().toString(36) + Math.random().toString(36).slice(2, 6), ts: now.toISOString(), tsMs: now.getTime(),
      session: SESSION_ID, appVersion: APP_VERSION, userAgent: navigator.userAgent, demo: isDemo(),
      cardId: card.id, ref: card.ref, translation: card.translation || '', kind: kind, stage: stageText(card),
      engine: typed ? 'typed' : (m.engine || via), lang: settings.lang, refText: card.text, transcript: text,
      interim: m.interims || [], alternatives: m.alternatives || null, confidence: m.confidence || null, recognizerReason: m.reason || null,
      hint: { level: study.hint, peeked: study.hint >= 2 }, typed: typed,
      durations: { listenMs: m.listenMs == null ? null : m.listenMs, firstResultMs: m.firstResultMs == null ? null : m.firstResultMs, transcribeMs: m.transcribeMs == null ? null : m.transcribeMs,
        timeToResultMs: typed || !study.listenStartedAt ? null : Date.now() - study.listenStartedAt },
      clip: { status: typed ? 'none (typed)' : settings.saveClips === false ? 'off (setting)' : (m.engine !== 'whisper' && clipState.off) ? 'off (disabled after failure)' : (m.clipStatus || 'off') },
      overrides: [], notes: []
    }, extra);
    if (!typed && settings.saveClips !== false && m.engine !== 'whisper' && clipState.off) {
      var thisAttempt = (clipState.at || 0) >= (study.listenStartedAt || 0);
      rec.notes.push(thisAttempt ? 'audio clip capture turned off during this attempt: ' + clipState.reason : 'audio clip capture is off for this session: ' + clipState.reason);
      if (thisAttempt) rec.clip.status = 'failed: ' + clipState.reason;
    }
    lastDebugId = rec.id; lastDebugAt = Date.now();
    if (m.asr) rec.asr = m.asr;
    DebugLog.add(rec, typed || !keepClip() ? null : (m.clip ? Promise.resolve(m.clip).then(stripAudio) : m.clip));
    recMark('attempt', { attemptId: rec.id, cardId: rec.cardId, ref: rec.ref, kind: rec.kind, typed: !!typed, transcript: rec.transcript });
    return rec.id;
  }

  /** Called when the recogniser returned nothing: a lightweight record (plus the clip only if it holds speech-level audio). */
  function openNoResultRecord(card, meta) {
    if (!card) return;
    var kind = study.endless ? 'endless' : study.free ? 'practice' : study.correction ? 'correction' : card.phase === 'block' ? 'block' : 'review';
    var m = Object.assign({}, meta || {});
    if (m.clip) m.clip = Promise.resolve(m.clip).then(function (c) { return c && c.peakRms > VOICE_RMS ? c : { note: 'silent (not kept)' }; });
    openDebugRecord(card, kind, '', settings.engine, m, { outcome: 'no-result', decision: { pass: null, why: 'no speech recognised (' + (m.reason || 'no result') + ')' } });
  }
  function saveSettings() { Store.saveSettings(settings); }
  function cardById(id) { return cards.filter(function (c) { return c.id === id; })[0]; }
  function replaceCard(c) { cards = cards.map(function (x) { return x.id === c.id ? c : x; }); saveCards(); }
  function syncAll() {
    var t = today(), cfg = schedCfg(), changed = false;
    cards = cards.map(function (c) { var n = S.syncBlock(c, t, cfg); if (n.blockDay !== c.blockDay) changed = true; return n; });
    if (changed) quietly(saveCards);
  }

  /** Switch decks. Turning demo on (or Reset) reseeds the 8 hardcoded stage cards. Real progress is untouched. */
  function setDemoMode(on, reset) {
    Store.saveCards(cards, isDemo());
    Store.saveLog(log, isDemo());
    settings.demoMode = !!on;
    if (on) {
      // Always reseed the hardcoded stages when demo is turned on or reset.
      cards = S.demoSpread(window.SEED_VERSES, S.today(settings.demoDayOffset || 0), schedCfg());
      Store.saveCards(cards, true);
      settings.demoSeedVersion = S.DEMO_SEED_VERSION;
      log = Store.loadLog(true);
    } else {
      cards = Store.loadCards(false);
      var tReal = S.today(settings.dayOffset || 0);
      var imported = applyLibraryImport(cards, tReal);
      if (!cards || !cards.length || imported.changed) {
        cards = imported.cards;
        quietly(function () { Store.saveCards(cards, false); });
      }
      log = Store.loadLog(false);
    }
    saveSettings();
    study.cardId = null; study.lastCardId = null; study.correction = null; study.free = false; study.result = null; study.mode = 'idle'; study.inSession = false; study.endless = false; study.endlessSeen = []; study.marks = [];
    study.banner = on ? 'Demo mode is on. Every count is 1 (one recitation per block day, one correct repeat after a miss) so you can walk through all 8 cards. Your real progress is saved separately.' : 'Back to your real progress.';
    if (tab !== 'study') tab = 'study';
    setTab();
  }

  // Pass/fail chime. Unlocked on the first user gesture (mic tap / type / button).
  var audioCtx = null;
  function unlockAudio() {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === 'suspended') audioCtx.resume();
    } catch (e) {}
  }
  function playGradeSound(pass) {
    if (settings.sound === false) return;
    try {
      unlockAudio();
      if (!audioCtx) return;
      var ctx = audioCtx, now = ctx.currentTime;
      function beep(freq, start, dur, type, vol) {
        var o = ctx.createOscillator(), g = ctx.createGain();
        o.type = type || 'sine'; o.frequency.value = freq;
        g.gain.setValueAtTime(0.0001, now + start);
        g.gain.exponentialRampToValueAtTime(vol || 0.16, now + start + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, now + start + dur);
        o.connect(g); g.connect(ctx.destination);
        o.start(now + start); o.stop(now + start + dur + 0.03);
      }
      // Soft bell-like tones (sine only): a rising major triad for right, two low falling notes for wrong.
      if (pass) { beep(523.25, 0, 0.55, 'sine', 0.11); beep(659.25, 0.13, 0.6, 'sine', 0.09); beep(783.99, 0.26, 0.95, 'sine', 0.08); }
      else { beep(246.94, 0, 0.45, 'sine', 0.10); beep(196.0, 0.2, 0.7, 'sine', 0.10); }
    } catch (e) {}
  }

  // ---------- tiny DOM helper ----------
  function h(tag, props) {
    var e = document.createElement(tag);
    props = props || {};
    Object.keys(props).forEach(function (k) {
      var v = props[k];
      if (v == null || v === false) return;
      if (k === 'class') e.className = v;
      else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), v);
      else if (k === 'value') e.value = v;
      else if (v === true) e.setAttribute(k, '');
      else e.setAttribute(k, v);
    });
    for (var i = 2; i < arguments.length; i++) add(e, arguments[i]);
    return e;
  }
  function add(e, k) {
    if (k == null || k === false) return;
    if (Array.isArray(k)) { k.forEach(function (x) { add(e, x); }); return; }
    e.appendChild(typeof k === 'object' ? k : document.createTextNode(String(k)));
  }
  var SVG_NS = 'http://www.w3.org/2000/svg';
  function svgEl(tag, attrs) {
    var e = document.createElementNS(SVG_NS, tag);
    Object.keys(attrs || {}).forEach(function (k) { e.setAttribute(k, attrs[k]); });
    for (var i = 2; i < arguments.length; i++) if (arguments[i]) e.appendChild(arguments[i]);
    return e;
  }
  function iconSvg(kind) {
    var a = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.75', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' };
    if (kind === 'practice') {
      return svgEl('svg', Object.assign({}, a, { fill: 'currentColor', stroke: 'none' }), svgEl('path', { d: 'M8 5.2v13.6L19.5 12z' }));
    }
    if (kind === 'edit') {
      return svgEl('svg', a, svgEl('path', { d: 'M12 20h9' }), svgEl('path', { d: 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z' }));
    }
    if (kind === 'restart') {
      return svgEl('svg', a, svgEl('path', { d: 'M3 12a9 9 0 1 0 3-6.7' }), svgEl('path', { d: 'M3 4v5h5' }));
    }
    return svgEl('svg', a, svgEl('path', { d: 'M4 7h16' }), svgEl('path', { d: 'M9 7V5h6v2' }), svgEl('path', { d: 'M18 7l-1 14H7L6 7' }), svgEl('path', { d: 'M10 11v6M14 11v6' }));
  }
  function iconBtn(kind, label, props) {
    props = props || {};
    var danger = !!props.danger;
    var next = {};
    Object.keys(props).forEach(function (k) { if (k !== 'danger' && k !== 'class') next[k] = props[k]; });
    next.type = next.type || 'button';
    next.class = 'icon-btn' + (danger ? ' danger' : '') + (props.class ? ' ' + props.class : '');
    next['aria-label'] = label;
    next.title = label;
    return h('button', next, iconSvg(kind));
  }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
  function pct(x) { return Math.round(x * 100) + '%'; }
  function pad(n) { return (n < 10 ? '0' : '') + n; }

  function prettyDate(d) {
    var months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    return d.getDate() + ' ' + months[d.getMonth()] + ' ' + d.getFullYear();
  }
  function mast(title, meta) {
    return h('header', { class: 'mast' },
      h('span', { class: 'wordmark' }, title),
      meta ? h('span', { class: 'mast-meta' }, meta) : null);
  }
  function refHeading(ref, tag) {
    var m = /^(.*\S)\s+(\d+:\d+(?:[-–]\d+)?)$/.exec(ref || '');
    if (!m) return h(tag || 'h3', { class: 'ref' }, ref);
    return h(tag || 'h3', { class: 'ref ref-split' },
      h('span', { class: 'book' }, m[1]),
      ' ',
      h('span', { class: 'cite' }, m[2]));
  }

  function nowIso() { return new Date().toISOString(); }
  function toast(msg, ms) {
    var t = h('div', { class: 'toast', role: 'status' }, msg); document.body.appendChild(t);
    setTimeout(function () { t.classList.add('out'); setTimeout(function () { t.remove(); }, 400); }, ms || 2600);
  }
  var LISTEN_GAP_MS = 150;
  var REVIEW_PASS_HOLD_MS = 700;
  var FAIL_HOLD_MS = 3500;        // word-diff stays inline this long after a strict miss
  var ACCEPTED_HOLD_MS = 1800;   // extra time to read an accepted sound-alike after a pass
  var BLOCK_FAIL_HOLD_MS = 1800;  // short reason stays inline this long after a New Verses miss
  var FLASH_MS = 650;             // orb shows the verdict this long after a New Verses rep
  var MARK_CAP = 48;              // newest marks kept in the session tally row

  function listenSoon(ms) {
    clearTimeout(study.timer);
    if (!settings.autoListen || !canListen() || tab !== 'study' || study.paused) return;
    study.timer = setTimeout(function () {
      if (study.mode === 'idle' && tab === 'study') startListening();
    }, ms == null ? LISTEN_GAP_MS : ms);
  }

  // Dates are written the way they are on the cards and the 1991 sheet: m/d/yy, forward slashes, no leading zeros.
  function mdy(d) {
    return (d.getMonth() + 1) + '/' + d.getDate() + '/' + String(d.getFullYear()).slice(-2);
  }
  function mdyIso(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
    return m ? (+m[2]) + '/' + (+m[3]) + '/' + m[1].slice(-2) : '';
  }
  function svgMark(cls, viewBox, inner) {
    var s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', viewBox);
    s.setAttribute('class', cls);
    s.setAttribute('aria-hidden', 'true');
    s.innerHTML = inner;
    return s;
  }
  function tallyFive() {
    return svgMark('tally-five', '0 0 22 16',
      '<line x1="3" y1="2" x2="3" y2="14"/>' +
      '<line x1="7.5" y1="2" x2="7.5" y2="14"/>' +
      '<line x1="12" y1="2" x2="12" y2="14"/>' +
      '<line x1="16.5" y1="2" x2="16.5" y2="14"/>' +
      '<line class="slash" x1="1.2" y1="13.2" x2="20.2" y2="2.6"/>');
  }
  function tallyOne() {
    return svgMark('tally-one', '0 0 4 16', '<line x1="2" y1="2" x2="2" y2="14"/>');
  }
  function tallyMiss() {
    return svgMark('tally-miss', '0 0 15 15',
      '<circle cx="7.5" cy="7.5" r="5.6"/><path d="M5.3 5.3l4.4 4.4M9.7 5.3l-4.4 4.4"/>');
  }
  function tallyMarks(pass, fail, pulseLast) {
    var wrap = h('span', { class: 'tally-marks' }), n = pass || 0, f = fail || 0, i, marks = [];
    for (i = 0; i < Math.floor(n / 5); i++) marks.push(tallyFive());
    for (i = 0; i < (n % 5); i++) marks.push(tallyOne());
    for (i = 0; i < f; i++) marks.push(tallyMiss());
    marks.forEach(function (m, idx) {
      if (pulseLast && idx === marks.length - 1) m.classList.add('tally-new');
      wrap.appendChild(m);
    });
    return wrap;
  }
  /** Pad tally: groups of five (four uprights + one diagonal), partial groups uprights only. Passes only: misses are never marked. */
  function padTally(n, seed) {
    var wrap = h('span', { class: 'tally-marks pad-marks' }), i, k, idx = 0;
    function jit(a, b) { return lerpJ(idx, seed, a, b); }
    for (i = 0; i < n; i += 5) {
      // tokens.json: 14px tall strokes, ~3px pitch, 1.3px ink, slight hand jitter
      var cnt = Math.min(5, n - i), w = cnt === 5 ? 13 : 1.5 + Math.min(cnt, 4) * 3;
      var svg = svgNode('svg', { class: cnt === 5 ? 'tally-five' : 'tally-one', viewBox: '0 0 ' + w.toFixed(1) + ' 16', width: w.toFixed(1), height: '16', 'aria-hidden': 'true' });
      for (k = 0; k < Math.min(cnt, 4); k++) {
        var x = 1.7 + k * 3 + jit(-0.25, 0.25); idx++;
        svg.appendChild(svgNode('path', { d: qPath(x, 1.4 + jit(-0.3, 0.3), x + jit(-0.4, 0.4), 15 + jit(-0.3, 0.3), idx, seed) }));
      }
      if (cnt === 5) { idx++; svg.appendChild(svgNode('path', { class: 'slash', d: qPath(0.3, 12.6 + jit(-0.4, 0.4), 12.7, 3.6 + jit(-0.4, 0.4), idx, seed + 3) })); }
      wrap.appendChild(svg);
    }
    return wrap;
  }
  function tallyDayRow(date, pass, fail, pulseLast) {
    var parts = [];
    if (pass) parts.push(pass + ' correct');
    if (fail) parts.push(fail + (fail === 1 ? ' miss' : ' misses'));
    return h('div', { class: 'tally-day', 'aria-label': date + (parts.length ? ', ' + parts.join(', ') : ', no marks') },
      h('span', { class: 'tally-date' }, date),
      tallyMarks(pass, fail, pulseLast));
  }
  function groupHistory(entries) {
    var map = {}, order = [];
    (entries || []).forEach(function (e) {
      var key = e.cardId || e.ref, g = map[key], card, i;
      if (!g) {
        card = e.cardId ? cardById(e.cardId) : null;
        if (!card) for (i = 0; i < cards.length; i++) if (cards[i].ref === e.ref) { card = cards[i]; break; }
        g = map[key] = { ref: e.ref, text: card ? card.text : '', lastTs: e.ts || '', days: {}, dayOrder: [] };
        order.push(g);
      }
      if ((e.ts || '') > g.lastTs) { g.lastTs = e.ts; g.ref = e.ref; }
      var day = mdy(new Date(e.ts));
      if (!g.days[day]) { g.days[day] = { date: day, pass: 0, fail: 0, firstTs: e.ts }; g.dayOrder.push(day); }
      if (e.grade === 'ignored') return; if (e.grade === 'pass') g.days[day].pass++; else g.days[day].fail++;
    });
    order.sort(function (a, b) { return a.lastTs < b.lastTs ? 1 : -1; });
    return order.map(function (g) {
      g.dayOrder.sort(function (a, b) { return g.days[a].firstTs < g.days[b].firstTs ? -1 : 1; });
      return { ref: g.ref, text: g.text, days: g.dayOrder.map(function (d) { return g.days[d]; }) };
    });
  }
  function shortReason(reasons) {
    var r = (reasons && reasons[0]) || 'Try again';
    return r.charAt(0).toUpperCase() + r.slice(1);
  }

  // ---------- study session ----------
  var study = { cardId: null, lastCardId: null, mode: 'idle', result: null, correction: null, hint: 0, sess: null,
    interim: '', msg: '', typed: false, timer: null, free: false, banner: '', modelMsg: '', inSession: false,
    endless: false, endlessSeen: [], marks: [], paused: false, idleRetries: 0, flashUntil: 0, flashKind: '', note: '', noteTimer: null };

  function dueCards() { var t = today(), cfg = schedCfg(); return cards.filter(function (c) { return S.isDue(c, t, cfg); }); }
  function longTermCards() {
    var t = today(), cfg = schedCfg();
    return cards.filter(function (c) { return S.isLongTermReview(c, t, cfg); });
  }
  function pickEndlessNext() {
    return S.nextEndless(cards, study.lastCardId, today(), schedCfg());
  }
  /** Remember where Endless should pick up next time. Survives reloads; does not touch due dates. */
  function bookmarkEndless(cardId, finished) {
    if (!cardId) return;
    var id = finished ? ((S.nextEndless(cards, cardId, today(), schedCfg()) || {}).id) : cardId;
    if (!id) return;
    // sm-v26: the bookmark syncs between devices. If another device moved it after this verse came up here,
    // stopping on this verse without reciting it must not drag the bookmark back.
    if (!finished && !isDemo() && Store.loadEndlessResumeMeta) {
      var m = Store.loadEndlessResumeMeta();
      if (m && m.cardId !== id && m.at && study.cardShownAt && m.at > study.cardShownAt) return;
    }
    Store.saveEndlessResume(id, isDemo(), { finished: !!finished, from: cardId });
  }
  /** A newer bookmark arrived from another device (cloud.js). An idle Endless session hops to it; otherwise it is used next time. */
  function remoteResume(meta) {
    if (!meta || !meta.cardId || isDemo()) return;
    if (!study.endless) return;
    if (study.cardId === meta.cardId || study.sess || study.result || study.mode !== 'idle') return;
    var c = cardById(meta.cardId);
    if (!c || !S.isLongTermReview(c, today(), schedCfg())) return;
    study.cardId = c.id; study.cardShownAt = Date.now(); resetCardUi();
    if (tab === 'study') renderStudy();
    note('Picked up at ' + c.ref + ' from your other device', 2800);
  }

  function pickNext() {
    if (study.endless) return pickEndlessNext();
    var due = dueCards();
    if (study.correction) { var cc = cardById(study.cardId); if (cc) return cc; study.correction = null; }
    if (study.free) { var f = cardById(study.cardId); if (f) return f; study.free = false; }
    if (!due.length) return null;
    var cur = study.cardId && due.filter(function (c) { return c.id === study.cardId; })[0];
    // Real mode can stay on one block verse until its day is done. In demo, one pass finishes the
    // card's session, so we always move to the next due card (Philippians 2:3–10 order).
    if (!isDemo() && cur && cur.phase === 'block' && settings.blockMode === 'stay') return cur;
    var t = today(), cfg = schedCfg();
    var ordered = due.slice().sort(function (a, b) {
      var ra = pathRank(a, t, cfg), rb = pathRank(b, t, cfg);
      if (ra !== rb) return ra - rb;
      var na = S.verseNum(a.ref), nb = S.verseNum(b.ref);
      if (na != null && nb != null && na !== nb) return na - nb;
      return (a.ref || '').localeCompare(b.ref || '');
    });
    var others = ordered.filter(function (c) { return c.id !== study.lastCardId; });
    return others[0] || ordered[0];
  }

  function currentCard() { return study.cardId ? cardById(study.cardId) : null; }

  // ---------- note-card helpers ----------
  function reviewedToday() { var t = today(), cfg = schedCfg(); return cards.filter(function (c) { return c.phase === 'review' && c.lastAttempt === t && !S.isDue(c, t, cfg); }).length; }
  /** The small-caps line above the card: what kind of card this is (left) and where you are (right). */
  function queueLine(card) {
    var t = today(), cfg = schedCfg(), c = card ? S.syncBlock(card, t, cfg) : null;
    if (study.endless) return { label: 'Endless review', pos: ((study.endlessSeen || []).length + 1) + ' of ' + longTermCards().length };
    if (study.free) return { label: 'Free practice', pos: '' };
    if (!c) return { label: '', pos: '' };
    if (study.correction) return { label: 'Review', pos: '' };
    if (c.phase === 'block') return { label: 'New verse \u00b7 day ' + c.blockDay + ' of 5', pos: c.blockReps + ' of ' + S.blockTarget(c, cfg) };
    var due = dueCards().length, done = reviewedToday();
    return { label: 'Review', pos: due ? (done + 1) + ' of ' + (done + due) : '' };
  }
  function fillCorner(el, card) {
    clear(el);
    var date = card ? mdyIso(card.memorized || card.created) : '';
    var num = card && card.cardNumber != null && card.cardNumber !== '' ? String(card.cardNumber).replace(/^No\.?\s*/i, '') : '';
    if (date) el.appendChild(h('span', { class: 'nc-date' }, date));
    if (num) el.appendChild(h('span', { class: 'nc-num' }, num));
    return el;
  }
  function stackOf(cardEl) {
    return h('div', { class: 'nc-stack' }, cardEl, h('i', { class: 'nc-lip l1', 'aria-hidden': 'true' }), h('i', { class: 'nc-lip l2', 'aria-hidden': 'true' }), h('i', { class: 'nc-lip l3', 'aria-hidden': 'true' }));
  }
  var NUM_WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
  function differsText(n) { return n === 1 ? 'One word differs.' : (NUM_WORDS[n] || String(n)) + ' words differ.'; }

  function resetCardUi() {
    clearTimeout(study.timer); study.result = null; study.hint = 0; study.interim = ''; study.msg = ''; study.mode = 'idle'; study.banner = study.banner || '';
  }

  function advance(opts) {
    opts = opts || {};
    if (study.sess) { study.sess.cancel(); study.sess = null; }
    clearTimeout(study.timer);
    if (study.endless && study.cardId) {
      if (!study.endlessSeen) study.endlessSeen = [];
      if (study.endlessSeen.indexOf(study.cardId) < 0) study.endlessSeen.push(study.cardId);
    }
    study.lastCardId = study.cardId;
    syncAll();
    var next = pickNext();
    resetCardUi();
    study.cardId = next ? next.id : null;
    if (study.endless && study.cardId) { study.cardShownAt = Date.now(); bookmarkEndless(study.cardId, false); }
    if (!next) {
      study.inSession = false; study.paused = false; study.typed = false; study.idleRetries = 0;
      if (study.note) { toast(study.note, 3500); study.note = ''; clearTimeout(study.noteTimer); }
      if (study.pendingReload) { study.pendingReload = false; location.reload(); }
    }
    if (next && S.inRecovery(next) && !study.correction) {
      study.correction = { needed: next.pendingCorrection.needed, done: next.pendingCorrection.done };
    }
    if (tab === 'study') renderStudy();
    if (next && settings.autoListen && !opts.noListen && tab === 'study' && canListen()) {
      listenSoon(LISTEN_GAP_MS);
    }
  }

  function attemptKind(card) {
    return study.endless ? 'endless' : study.free ? 'practice' : study.correction ? 'correction' : card.phase === 'block' ? 'block' : 'review';
  }
  function wordCount(t) { return G.normalize(t, { dropFillers: true }).length; }
  function setChecking(msg) {
    study.modelMsg = msg || ''; study.checking = !!msg;
    var n = document.getElementById('modelmsg'); if (n) n.textContent = study.modelMsg;
    if (tab === 'study' && rvAttached() && currentCard()) updateRecite(currentCard());
  }
  /** Loads the grading model in the background (idle, after launch / when the setting changes). Never blocks an attempt. */
  function preloadGradingModel(force) {
    if (!hybridOn() || whisperState.phase === 'loading' || (asrStub || Speech.whisperReady(settings.strictModel))) { if (asrStub || Speech.whisperReady(settings.strictModel)) whisperState.phase = 'ready'; return; }
    try { if (!force && navigator.connection && navigator.connection.saveData) { whisperState.phase = 'idle'; return; } } catch (e) {}
    whisperState.phase = 'loading'; whisperState.err = '';
    Speech.preloadWhisper(settings.strictModel, function (p) {
      if (p && p.progress != null) whisperState.pct = Math.round(p.progress);
      var n = document.getElementById('wgstat'); if (n) n.textContent = whisperStatusText();
    }).then(function () { whisperState.phase = 'ready'; setTimeout(function () { warmChecker('after grading model'); }, 8000); }, function (e) { whisperState.phase = 'failed'; whisperState.err = String(e && e.message || e); })
      .then(function () { var n = document.getElementById('wgstat'); if (n) n.textContent = whisperStatusText(); });
  }
  /**
   * Loads the close-miss checker in the background. Without force it waits for the grading model, skips Save-Data and known cellular
   * connections, and only starts when the weights are already cached, the connection reports Wi-Fi, or the app has been used this
   * session (iPhone Safari cannot tell Wi-Fi from cellular, so "after first use" is the trigger there).
   */
  function warmChecker(why, force) {
    if (window.__smNoPreload && !checkStub) return;   // headless tests never download the real model
    if (!checkOn() || checkReady() || checkState.phase === 'loading') { if (checkReady()) checkState.phase = 'ready'; return; }
    if (!force) {
      if (!asrStub && !Speech.whisperReady(settings.strictModel)) return;
      try { var c = navigator.connection; if (c && (c.saveData || c.type === 'cellular')) return; } catch (e) {}
    }
    var go = function () {
      checkState.phase = 'loading'; checkState.err = ''; checkState.why = why || ''; markInflight('load');
      var t0 = Date.now();
      Speech.preloadWhisper(settings.closeCheckModel, function (p) {
        if (p && p.progress != null && p.file && /decoder/.test(p.file)) checkState.pct = Math.round(p.progress);
        var n = document.getElementById('ccstat'); if (n) n.textContent = checkStatusText();
      }).then(function () {
        markInflight(null); checkState.phase = 'ready'; checkState.loadMs = Date.now() - t0;
        try { localStorage.setItem(CHECK_CRASH_KEY, '0'); } catch (e) {} checkState.crashes = 0;
        try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch (e) {}
      }, function (e) {
        markInflight(null); checkState.phase = 'failed'; checkState.err = String(e && (e.message || e.name) || e); checkState.loadMs = Date.now() - t0;
        if (++checkState.fails >= 2) checkState.failed = true;
      }).then(function () { refreshCheckStatus(); });
    };
    if (force || study.checkUsed) { go(); return; }
    Speech.cachedModelBytes(settings.closeCheckModel).then(function (b) {
      var wifi = false; try { wifi = navigator.connection && navigator.connection.type === 'wifi'; } catch (e) {}
      if (b > 50e6 || wifi) go();
    });
  }
  function refreshCheckStatus() {
    var n = document.getElementById('ccstat'); if (!n) return;
    n.textContent = checkStatusText();
    Speech.cachedModelBytes(settings.closeCheckModel).then(function (b) { checkState.bytes = b; var m = document.getElementById('ccstat'); if (m) m.textContent = checkStatusText(); });
  }
  function checkStatusText() {
    var size = checkState.bytes ? ' ' + Math.round(checkState.bytes / 1e6) + ' MB stored on this device.' : '';
    if (settings.closeCheck === false) return 'Off.' + size;
    if (!hybridOn()) return 'Needs Whisper grading (above) to be on.';
    if (checkState.phase === 'paused') return 'Paused on this device: ' + checkState.err + '. Switch it off and on to try again.' + size;
    if (checkState.failed) return 'Paused this session after it failed (' + (checkState.err || 'unknown') + '). Close misses keep their first verdict.' + size;
    if (checkReady()) return 'Ready' + (checkState.loadMs ? ' (loaded in ' + (checkState.loadMs / 1000).toFixed(1) + ' s)' : '') + '.' + size;
    if (checkState.phase === 'loading') return 'Downloading whisper-small.en' + (checkState.pct ? ': ' + checkState.pct + '%' : '…') + ' (about 250 MB, once). Close misses keep their first verdict until it is ready.';
    if (checkState.phase === 'failed') return 'Could not load (' + checkState.err + '). It will try again later.' + size;
    return 'Not loaded yet. It downloads in the background after your first attempt (about 250 MB, once; best on Wi-Fi).' + size;
  }
  function whisperStatusText() {
    if (settings.strictAsr === 'webspeech') return 'Off: grading with browser speech only.';
    if (whisperState.failed) return 'Paused this session after repeated Whisper failures (' + (whisperState.err || 'unknown') + '). Using browser speech.';
    if (whisperState.phase === 'ready') return 'Whisper model ready.';
    if (whisperState.phase === 'loading') return 'Downloading the Whisper model' + (whisperState.pct ? ': ' + whisperState.pct + '%' : '…') + ' Until it finishes, browser speech grades.';
    if (whisperState.phase === 'failed') return 'Could not load the Whisper model (' + whisperState.err + '). Using browser speech. It needs internet the first time.';
    return 'Not loaded yet. Browser speech grades until it is.';
  }
  /**
   * Strict attempts: Web Speech already gave the live words and a clip was recorded alongside. Re-read the clip with Whisper and
   * grade that. Policy 'whisper': Whisper's words. 'either': whichever of the two transcripts has fewer errors.
   * Anything that goes wrong (model not ready, error, timeout, suspiciously short) grades what Web Speech heard, as before.
   */
  function hybridGrade(card, wsText, meta) {
    var model = settings.strictModel, tok = study.asrTok = (study.asrTok || 0) + 1;
    var asr = { policy: settings.strictAsr, model: model, webspeechText: wsText, whisperText: null, whisperMs: null, webspeechErrors: null, whisperErrors: null, skipped: false, winner: null, used: 'webspeech', why: '' };
    function stale() { return tok !== study.asrTok || study.mode !== 'listening' || study.sess || !currentCard() || currentCard().id !== card.id; }
    function go(text, used) {
      if (stale()) { if (tok === study.asrTok) setChecking(''); return; }   // skipped meanwhile
      asr.used = used; setChecking('');
      // load timings ride on every strict attempt so the first real attempts on a phone show how long each model took to load
      try {
        var lt = function (m) { var x = Speech.whisperStats(m); return x ? { loadMs: x.loadMs, fromNetwork: x.fromNetwork, netBytes: x.netBytes || 0, totalBytes: x.totalBytes || 0, error: x.error, at: x.at } : null; };
        asr.loads = { base: lt(model), checker: lt(settings.closeCheckModel), checkerPhase: checkState.phase, checkerCrashes: checkState.crashes || 0, checkerLastCrash: checkState.lastCrash || null };
      } catch (e) {}
      meta.asr = asr;
      if (used === 'whisper') { meta.engine = 'webspeech+whisper'; meta.transcribeMs = asr.whisperMs; }
      if (used === 'checker') { meta.engine = 'webspeech+checker'; meta.transcribeMs = asr.check && asr.check.ms; }
      gradeAttempt(text, used === 'whisper' ? 'webspeech+whisper' : used === 'checker' ? 'webspeech+checker' : 'webspeech', meta);
    }
    /** The verdict so far is text/used with `errors` errors. A close miss goes to the larger model, whose transcript then decides. */
    function settle(text, used, errors) {
      if (errors < 1 || errors > CHECK_MAX_ERRORS || settings.closeCheck === false) return go(text, used);
      var chk = asr.check = { model: settings.closeCheckModel, ran: false, before: { used: used, errors: errors }, prompt: settings.closeCheckPrompt || 'off' };
      if (!checkOn()) { chk.why = checkState.failed ? 'checker paused: ' + checkState.err : 'checker unavailable'; return go(text, used); }
      if (!checkReady()) { chk.why = 'checker not ready (' + checkState.phase + ')'; warmChecker('close miss', true); return go(text, used); }
      var st = Speech.whisperStats(settings.closeCheckModel);
      if (st) { chk.loadMs = st.loadMs; chk.fromNetwork = st.fromNetwork; chk.downloadBytes = st.netBytes || null; chk.modelBytes = st.totalBytes || null; chk.loadedAt = st.at; }
      try { chk.deviceMemoryGB = navigator.deviceMemory || null; if (performance && performance.memory) chk.jsHeapMB = Math.round(performance.memory.usedJSHeapSize / 1e6); } catch (e) {}
      setChecking('Double-checking…');
      var run = function (clip, prompt) {
        if (checkStub) return Promise.resolve(checkStub(clip, prompt ? { prompt: prompt } : {})).catch(function (e) { return { error: String(e && e.message || e) }; });
        return Speech.transcribeClip(settings.closeCheckModel, clip, CHECK_TIMEOUT_MS, prompt ? { prompt: prompt } : {});
      };
      var clipRef = null;
      Promise.resolve(meta.clip).then(function (clip) {
        if (!clip || !clip.blob) return { error: 'no clip' };
        clipRef = clip; markInflight('infer');
        return run(clip, null);
      }).then(function (r) {
        markInflight(null);
        r = r || { error: 'no result' };
        chk.ms = r.ms; chk.inferMs = r.inferMs; chk.audioMs = r.audioMs;
        if (r.error || !r.text) {
          chk.error = r.error || 'no text'; chk.why = 'checker failed; kept the first verdict';
          if (r.error && r.error !== 'no clip' && ++checkState.fails >= 2) { checkState.failed = true; checkState.err = r.error; }
          return go(text, used);
        }
        checkState.fails = 0; chk.ran = true; chk.text = r.text;
        if (wordCount(r.text) < 0.5 * wordCount(text)) { chk.why = 'checker heard far fewer words; kept the first verdict'; return go(text, used); }
        var ce = chk.errors = G.gradeStrict(r.text, card.text).summary.errors;
        // Optional prompt seeding (Settings). 'guarded': the verse is given to the model as a prompt only when the plain run is already
        // within one word, and the prompted pass is only accepted when every word it fixed was heard right by browser speech or
        // base.en on their own (so a slip every recogniser heard, like "faint" for "fear", stays a miss).
        if (settings.closeCheckPrompt === 'guarded' && ce === 1 && !stale()) {
          markInflight('infer');
          return run(clipRef, card.text).then(function (q) {
            markInflight(null);
            chk.promptMs = q && q.ms; chk.promptTokens = q && q.promptTokens;
            if (!q || q.error || !q.text) { chk.promptError = (q && q.error) || 'no text'; chk.why = 'checker decided (prompted run failed)'; return go(r.text, 'checker'); }
            chk.promptText = q.text;
            var qe = chk.promptErrors = G.gradeStrict(q.text, card.text).summary.errors;
            var ok = qe === 0 && G.corroborated(r.text, card.text, [asr.webspeechText, asr.whisperText]);
            chk.promptAccepted = ok;
            chk.why = ok ? 'checker 1 error; prompted run fixed it and another recogniser heard that word right -> prompted' : 'checker decided (prompted fix not corroborated)';
            return go(ok ? q.text : r.text, 'checker');
          });
        }
        chk.why = 'checker decided: ' + ce + ' error(s) (first verdict ' + errors + ')';
        go(r.text, 'checker');
      });
    }
    // "after first use": the first strict attempt of a session starts the background download of the checker (if it is on)
    if (!study.checkUsed) { study.checkUsed = true; setTimeout(function () { try { warmChecker('first use'); } catch (e) {} }, 4000); }
    var policy = settings.strictAsr === 'whisper' ? 'whisper' : 'either';
    var wsErrors = G.gradeStrict(wsText, card.text).summary.errors;
    asr.webspeechErrors = wsErrors;
    // 'either': browser speech already matches every word (after sound-alikes) -> grade now, no Whisper wait.
    if (policy === 'either' && wsErrors === 0) { asr.skipped = true; asr.winner = 'webspeech'; asr.why = 'browser speech was already a perfect match; Whisper skipped'; go(wsText, 'webspeech'); return; }
    var ready = asrStub ? true : Speech.whisperReady(model);
    if (!ready) { preloadGradingModel(); asr.why = 'Whisper model not ready (' + whisperState.phase + ')'; settle(wsText, 'webspeech', wsErrors); return; }
    setChecking('Checking with Whisper…');
    Promise.resolve(meta.clip).then(function (clip) {
      if (!clip || !clip.blob) return { error: 'no clip' };
      return asrStub ? Promise.resolve(asrStub(clip)).catch(function (e) { return { error: String(e && e.message || e) }; }) : Speech.transcribeClip(model, clip, WHISPER_TIMEOUT_MS);
    }).then(function (r) {
      r = r || { error: 'no result' };
      if (r.error || !r.text) {
        asr.why = r.error || 'Whisper returned no text';
        if (r.error && r.error !== 'no clip' && ++whisperState.fails >= 3) { whisperState.failed = true; whisperState.err = r.error; }
        return settle(wsText, 'webspeech', wsErrors);
      }
      whisperState.fails = 0; asr.whisperText = r.text; asr.whisperMs = r.ms; asr.whisperInferMs = r.inferMs;
      if (wordCount(r.text) < 0.5 * wordCount(wsText)) { asr.winner = 'webspeech'; asr.why = 'Whisper heard far fewer words than browser speech; used browser speech'; return settle(wsText, 'webspeech', wsErrors); }
      var ew = G.gradeStrict(r.text, card.text).summary.errors;
      asr.whisperErrors = ew;
      if (policy === 'either') {
        // fewer errors wins; a tie keeps browser speech (the words already shown live)
        var useWs = wsErrors <= ew;
        asr.winner = useWs ? 'webspeech' : 'whisper';
        asr.why = 'either: Whisper ' + ew + ' error(s), browser speech ' + wsErrors + ' -> ' + (useWs ? 'browser speech' : 'Whisper');
        return settle(useWs ? wsText : r.text, useWs ? 'webspeech' : 'whisper', useWs ? wsErrors : ew);
      }
      asr.winner = 'whisper';
      settle(r.text, 'whisper', ew);
    });
  }

  function canListen() { return settings.engine === 'whisper' ? Speech.whisperSupported : Speech.webSpeechSupported; }

  function startListening() {
    var card = currentCard(); if (!card || study.mode !== 'idle') return;
    unlockAudio(); study.inSession = true;
    if (!canListen()) { study.typed = true; study.msg = 'Speech recognition is not available in this browser — type the verse instead.'; renderStudy(); return; }
    clearTimeout(study.timer);
    study.mode = 'listening'; study.interim = ''; study.msg = ''; study.banner = '';
    study.listenStartedAt = Date.now();
    study.sess = Speech.listen({
      engine: settings.engine, lang: settings.lang, silenceMs: settings.silenceMs, model: settings.whisperModel,
      recordClip: clipWanted(), onClipFailure: noteClipFailure, onClipSuspect: noteClipSuspect,
      onInterim: function (t) { study.interim = t; },   // kept for the debug log only: live words are not shown (no judging mid-verse)
      onState: function (s, p) {
        if (s === 'model') {
          var pr = p && p.progress != null ? Math.round(p.progress) + '%' : (p && p.status) || '';
          study.modelMsg = 'Loading Whisper model… ' + pr; var n = document.getElementById('modelmsg'); if (n) n.textContent = study.modelMsg;
        } else if (s === 'transcribing') { study.modelMsg = 'Transcribing…'; var n2 = document.getElementById('modelmsg'); if (n2) n2.textContent = study.modelMsg; }
        else if (s === 'listening') { study.modelMsg = ''; var n3 = document.getElementById('modelmsg'); if (n3) n3.textContent = ''; }
      },
      onDone: function (text, reason, meta) {
        study.sess = null;
        if (!text) {
          study.mode = 'idle';
          try { openNoResultRecord(currentCard(), meta); } catch (e) {}
          // Hands-free: quietly listen again a few times, then pause so a silent car does not loop forever.
          if (++study.idleRetries >= 3) { study.paused = true; study.msg = 'Paused after a few quiet tries. Tap to continue.'; }
          else study.msg = '';
          renderStudy();
          if (!study.paused) listenSoon(900);
          return;
        }
        study.idleRetries = 0;
        clipState.suspects = 0;   // a recognised attempt: the earlier quiet listens were stalls, not a mic conflict
        var hc = currentCard();
        if (hc && settings.engine !== 'whisper' && meta && meta.clip && hybridOn() && attemptKind(hc) !== 'block') { hybridGrade(hc, text, meta); return; }
        gradeAttempt(text, settings.engine, meta);
      },
      onError: function (m, info) {
        study.sess = null; study.mode = 'idle';
        // The clip recorder upset the recogniser: clip capture is now off, so quietly listen again without it.
        if (info && info.clipConflict) { renderStudy(); listenSoon(300); return; }
        study.typed = true; study.paused = true; study.msg = m; renderStudy();
      }
    });
    renderStudy();
  }

  function stopListening() { if (study.sess) study.sess.stop(); }

  /** Results log entry (history, CSV) + the matching debug record (same id) gets its committed outcome. */
  function logAttempt(e, debugPatch) {
    log.push(e); saveLog();
    if (e.id) recMark('outcome', { attemptId: e.id, ref: e.ref, grade: e.grade, errors: e.errors });
    if (e.id) DebugLog.update(e.id, function (rec) {
      rec.committed = true; rec.outcome = e.grade; rec.detail = e.detail; rec.errors = e.errors;
      if (debugPatch) Object.keys(debugPatch).forEach(function (k) { rec[k] = debugPatch[k]; });
    });
  }

  function markKind(card) { return card && card.phase === 'block' ? 'new' : 'review'; }
  function addMark(kind) { study.marks.push({ k: kind }); study.markPulse = true; return study.marks.length - 1; }
  function flash(kind) {
    study.flashUntil = Date.now() + FLASH_MS; study.flashKind = kind;
    setTimeout(function () { if (study.flashUntil && Date.now() >= study.flashUntil) { study.flashUntil = 0; if (tab === 'study' && rvAttached() && study.mode !== 'result') updateRecite(currentCard()); } }, FLASH_MS + 20);
  }
  // Session events (day complete, back to day 1) show in the status slot instead of a toast that would cover the controls.
  function note(msg, ms) {
    study.note = msg; clearTimeout(study.noteTimer);
    study.noteTimer = setTimeout(function () { study.note = ''; if (tab === 'study' && rvAttached() && currentCard()) updateRecite(currentCard()); }, ms || 2500);
    if (tab === 'study' && rvAttached() && currentCard() && study.mode !== 'result') updateRecite(currentCard());
  }
  function autoAdvance() { if (study.mode === 'result') nextPressed(); }
  /** Passes wait for Next when autoAdvanceMs is 0 (the default). A positive value in Advanced is honored, including Endless. */
  function schedulePassAdvance(extraMs) {
    clearTimeout(study.timer);
    var hold = settings.autoAdvanceMs || 0;
    if (hold > 0) study.timer = setTimeout(autoAdvance, hold + (extraMs || 0));
  }
  /** Misses wait for a tap (Say it again / Next card). There is no Advanced delay for misses. */
  function scheduleMissAdvance() {
    clearTimeout(study.timer);
  }
  function resumeAfterBlockFail() {
    if (study.mode !== 'result') return;
    study.result = null; study.mode = 'idle'; study.msg = '';
    renderStudy();
    listenSoon(LISTEN_GAP_MS);
  }

  function gradeAttempt(text, via, meta) {
    unlockAudio();
    if (study.sess) { study.sess.cancel(); study.sess = null; }
    var card = currentCard(); if (!card) return;
    clearTimeout(study.timer);
    var t = today();
    study.inSession = true;
    study.idleRetries = 0;
    study.flashUntil = 0;
    var kind = study.endless ? 'endless' : study.free ? 'practice' : study.correction ? 'correction' : card.phase === 'block' ? 'block' : 'review';
    study.mode = 'result';
    if (kind === 'block') {
      var g = G.gradeLoose(text, card.text, settings);
      // Stray noise like "No" or "Melbourne" is far too short to be a recitation: log it, do not count it as a fail.
      // sm-v26: a block attempt that starts (or is) another verse says so; a short one is still ignored as noise, not counted.
      var wvB = g.pass ? null : wrongVerseFor(card, text);
      if (!g.pass && G.isNoise(g)) {
        if (wvB) note('That sounded like ' + wvB.ref + '.', 3500);
        var dbgId = openDebugRecord(card, kind, text, via, meta, {
          wrongVerse: wvB || undefined,
          score: { mode: 'loose', similarity: g.similarity, lengthRatio: g.lengthRatio, heardWords: g.heardWords, targetWords: g.targetWords },
          thresholds: { mode: 'loose', simMin: settings.simMin, lenMin: settings.lenMin, lenMax: settings.lenMax, noiseMaxLengthRatio: 0.25 },
          outcome: 'ignored-noise',
          decision: { pass: null, why: 'ignored as noise: heard only ' + g.heardWords + ' of ' + g.targetWords + ' words (' + g.lengthRatio + ' of the verse length)' } });
        logAttempt({ id: dbgId, ts: nowIso(), cardId: card.id, ref: card.ref, phase: 'block', transcript: text, grade: 'ignored',
          errors: 0, overridden: [], detail: 'ignored as noise; sim ' + g.similarity + ' len ' + g.lengthRatio + (wvB ? ', sounded like ' + wvB.ref : ''), via: via }, { outcome: 'ignored-noise' });
        study.result = null; study.mode = 'idle'; study.msg = '';
        renderStudy();
        listenSoon(LISTEN_GAP_MS);
        return;
      }
      var dbgId = openDebugRecord(card, kind, text, via, meta, {
        wrongVerse: wvB || undefined,
        score: { mode: 'loose', similarity: g.similarity, lengthRatio: g.lengthRatio, heardWords: g.heardWords, targetWords: g.targetWords },
        thresholds: { mode: 'loose', simMin: settings.simMin, lenMin: settings.lenMin, lenMax: settings.lenMax },
        decision: { pass: g.pass, why: g.reasons.length ? g.reasons.join('; ') : 'word match and length are within the thresholds' } });
      var out = S.recordBlockRep(card, t, g.pass, schedCfg());
      replaceCard(out.card);
      playGradeSound(g.pass);
      logAttempt({ id: dbgId, ts: nowIso(), cardId: card.id, ref: card.ref, phase: 'block', transcript: text, grade: g.pass ? 'pass' : 'fail',
        errors: 0, overridden: [], detail: 'day ' + card.blockDay + ' rep ' + out.card.blockReps + '/' + S.blockTarget(out.card, schedCfg()) +
          ' sim ' + g.similarity + ' len ' + g.lengthRatio + (g.reasons.length ? ' (' + g.reasons.join('; ') + ')' : '') + (wvB ? ', sounded like ' + wvB.ref : ''), via: via });
      if (g.pass) addMark('new');
      study.hint = 0;
      if (g.pass) {
        study.result = null;
        study.mode = 'idle';
        flash('ok');
        if (out.graduated) {
          note(card.ref + ' finished the 5-day sequence (75 reps) and moves to daily review.', 3500);
          advance();
        } else if (out.dayComplete) {
          note('Day ' + card.blockDay + ' complete for ' + card.ref + '. Day ' + (card.blockDay + 1) + ' (' + schedCfg().blockTargets[card.blockDay] + ' reps) opens tomorrow.', 3500);
          advance();
        } else {
          renderStudy();
          listenSoon(LISTEN_GAP_MS);
        }
      } else {
        study.result = { kind: kind, text: text, loose: g, out: out, committed: true, day: card.blockDay, soundedLike: wvB };
        renderStudy();
        scheduleMissAdvance();   // wait for Say it again; New Verses passes still move on by themselves
      }
      return;
    }
    // Strict kinds (review, correction, endless, practice): one result, shown on the turned-over card.
    // A pass holds until Next (or auto-advances after autoAdvanceMs, if that is set in Advanced). A miss holds until Say it again or Next card.
    var d = G.gradeStrict(text, card.text, []);
    var r = { kind: kind, text: text, diff: d, overridden: [], committed: false, via: via, peeked: study.hint >= 2, stamp: Date.now(), taps: 0 };
    r.trNotes = translationNotesFor(card, d.ops);
    r.soundedLike = d.pass ? null : wrongVerseFor(card, text);
    if (r.soundedLike) r.trNotes = [];   // a different verse: word-level notes would be noise
    var acc = d.summary.accepted;
    r.dbgId = openDebugRecord(card, kind, text, via, meta, {
      diff: sumOps(d.ops),
      translationNotes: r.trNotes.length ? r.trNotes : undefined,
      wrongVerse: r.soundedLike || undefined,
      score: { mode: 'strict', errors: d.summary.errors, flagged: d.summary.flagged, accepted: acc, missed: d.summary.missed, extra: d.summary.extra, sub: d.summary.sub, heardWords: d.heardWords, targetWords: d.targetWords },
      thresholds: { mode: 'strict', maxErrors: 0 },
      decision: { pass: d.pass, why: d.pass ? (acc ? 'every word matched; ' + acc + ' sound-alike or differently-split word(s) counted as correct' : 'every word matched') : d.summary.errors + ' word(s) off: missed ' + d.summary.missed + ', extra ' + d.summary.extra + ', swapped ' + d.summary.sub + (acc ? '; ' + acc + ' sound-alike(s) counted as correct' : '') } });
    study.result = r;
    playGradeSound(d.pass);
    if (d.pass) { commitResult(); r.markIdx = addMark(markKind(card)); }
    renderStudy();
    if (d.pass) schedulePassAdvance(acc ? ACCEPTED_HOLD_MS : 0);
    else scheduleMissAdvance();
  }

  /** A badly failed strict attempt that matches another verse much better (deck cards + EXTRA_VERSES). Still a miss for this card. */
  function wrongVerseFor(card, text) {
    try {
      var corpus = cards.map(function (c) { return { ref: c.ref, text: c.text, translation: c.translation }; }).concat(window.EXTRA_VERSES || []);
      return G.findWrongVerse(text, card, corpus);
    } catch (e) { return null; }
  }
  /** Misses that are the other translation's wording (NIV vs ESV). Informational only: they still count as misses. */
  function translationNotesFor(card, ops) {
    try {
      var tn = window.TRANSLATION_NOTES || {}, entry = tn[card.ref];
      return G.translationNotes(ops, entry, card.translation);
    } catch (e) { return []; }
  }

  function currentSummary() { var r = study.result; return G.summarize(r.diff.ops, r.overridden); }

  function toggleOverride(id) {
    var r = study.result; if (!r || r.committed || !r.diff) return;
    clearTimeout(study.timer);
    var before = currentSummary().pass;
    var i = r.overridden.indexOf(id);
    r.taps = (r.taps || 0) + 1;
    if (i >= 0) r.overridden.splice(i, 1); else r.overridden.push(id);
    var after = currentSummary().pass;
    if (before !== after) playGradeSound(after);
    if (after) {
      var card = currentCard();
      commitResult();
      r.markIdx = addMark(markKind(card));
      renderStudy();
      schedulePassAdvance(0);
    } else {
      renderStudy();
      scheduleMissAdvance();
    }
  }

  function commitResult() {
    var r = study.result, card = currentCard();
    if (!r || r.committed || !card) return;
    r.committed = true;
    var sum = currentSummary(), pass = sum.pass, t = today();
    var ovWords = r.diff.ops.filter(function (o) { return r.overridden.indexOf(o.id) >= 0; })
      .map(function (o) { return (o.target || o.heard) + (o.heard && o.target && o.heard !== o.target ? ' (heard "' + o.heard + '")' : ''); });
    var detail = 'missed ' + sum.missed + ', extra ' + sum.extra + ', swapped ' + sum.sub + (sum.accepted ? ', accepted ' + sum.accepted : '') + (r.peeked ? ', peeked' : '') + (r.soundedLike ? ', sounded like ' + r.soundedLike.ref : '');
    if (r.kind === 'review') {
      var out = S.recordReview(card, t, pass, schedCfg());
      replaceCard(out.card);
      r.sched = out;
      if (!pass && !out.backToBlock && out.card.pendingCorrection) {
        study.correction = { needed: out.card.pendingCorrection.needed, done: out.card.pendingCorrection.done };
      }
      if (out.backToBlock) { study.correction = null; note('Two misses in a row — ' + card.ref + ' goes back to the 5-day sequence (day 1).', 4000); }
      detail += pass ? '; next due ' + out.card.due + ' (' + out.stage + ', +' + out.intervalDays + 'd)' : (out.backToBlock ? '; back to block day 1' : '; reset to daily, due ' + out.card.due);
    } else if (r.kind === 'correction') {
      var cout = S.recordCorrection(card, pass);
      replaceCard(cout.card);
      if (cout.finished) { study.correction = null; r.corrDone = true; }
      else if (cout.card.pendingCorrection) study.correction = { needed: cout.card.pendingCorrection.needed, done: cout.card.pendingCorrection.done };
    }
    if (r.kind === 'endless') detail += '; endless (schedule unchanged)';
    var ovOps = r.diff.ops.filter(function (o) { return r.overridden.indexOf(o.id) >= 0; }).map(function (o) { return { id: o.id, type: o.type, target: o.target, heard: o.heard }; });
    logAttempt({ id: r.dbgId, ts: nowIso(), cardId: card.id, ref: card.ref, phase: r.kind, transcript: r.text, grade: pass ? 'pass' : 'fail',
      errors: sum.errors, overridden: ovWords, detail: detail, via: r.via }, {
      overrides: ovOps, overrideTaps: r.taps || 0,
      final: { pass: pass, errors: sum.errors, overridden: sum.overridden },
      decision: { pass: pass, why: pass ? (ovOps.length ? 'passed after ' + ovOps.length + ' flagged word(s) were marked as recognizer mistakes' : sum.accepted ? 'every word matched; ' + sum.accepted + ' sound-alike or differently-split word(s) counted as correct' : 'every word matched') : sum.errors + ' word(s) off: missed ' + sum.missed + ', extra ' + sum.extra + ', swapped ' + sum.sub + (sum.accepted ? '; ' + sum.accepted + ' sound-alike(s) counted as correct' : '') } });
  }

  function nextPressed() {
    clearTimeout(study.timer);
    var r = study.result;
    if (r && !r.committed) commitResult();
    study.banner = study.banner; // keep banner into next card
    advance();
  }

  /** Save an attempt that is still being shown (miss word-diff) before the session is left. */
  function settlePending() {
    clearTimeout(study.timer);
    var r = study.result;
    if (r && !r.committed && r.diff && currentCard()) commitResult();
    study.result = null;
  }

  function retryNoCount() {
    if (study.sess) { study.sess.cancel(); study.sess = null; }
    clearTimeout(study.timer); study.result = null; study.mode = 'idle'; study.interim = ''; study.msg = ''; renderStudy();
  }

  function restartSequence(card) {
    if (!confirm('Restart the 5-day "repeat to remember" sequence for ' + card.ref + '?')) return;
    replaceCard(S.toBlock(card, today()));
    study.correction = null; study.free = false;
    study.banner = card.ref + ' restarted at day 1 of the 5-day sequence.';
    advance({ noListen: true });
  }

  // ---------- chrome helpers (sky, header, session state) ----------
  var ICONS = {
    close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    mic: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3"/></svg>',
    check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
    cross: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17"/></svg>',
    stop: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="7" width="10" height="10" class="fill"/></svg>',
    arrow: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h13M13 7l5 5-5 5"/></svg>',
    again: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3"/><path d="M4.5 4.5v4h4"/></svg>'
  };
  function icon(name, cls) { var s = document.createElement('span'); s.className = 'ico' + (cls ? ' ' + cls : ''); s.innerHTML = ICONS[name]; return s; }
  function localDate(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function skyNow() { var hr = new Date().getHours(); return hr >= 5 && hr < 10 ? 'dawn' : hr >= 10 && hr < 17 ? 'day' : hr >= 17 && hr < 21 ? 'dusk' : 'night'; }
  // Stage groups for the single-entry progress bar. Keep labels in this one constant.
  var PATH_STAGES = [
    { id: 'remember', label: 'New Verses' },
    { id: 'daily', label: 'Daily' },
    { id: 'longterm', label: 'Long Term' }
  ];
  function pathId(card, t, cfg) {
    var d = S.describe(card, t, cfg);
    if (d.phase === 'block') return 'remember';
    if (d.stage === 'daily' || d.stage === 'recovery') return 'daily';
    return 'longterm';
  }
  function pathRank(card, t, cfg) {
    var id = pathId(card, t, cfg), i;
    for (i = 0; i < PATH_STAGES.length; i++) if (PATH_STAGES[i].id === id) return i;
    return PATH_STAGES.length;
  }
  function isSession() { return !!study.inSession || study.mode === 'listening' || study.mode === 'result'; }
  function resultPass() {
    var r = study.result; if (!r) return false;
    return r.kind === 'block' ? r.loose.pass : currentSummary().pass;
  }
  function applyChrome() {
    var b = document.body, sess = tab === 'study' && isSession() && !!currentCard(), mood = 'idle';
    if (sess) { if (study.mode === 'listening') mood = 'listening'; else if (study.mode === 'result' && study.result) mood = resultPass() ? 'pass' : 'fail'; }
    b.setAttribute('data-sky', skyNow());
    b.setAttribute('data-mood', mood);
    b.classList.toggle('in-session', sess);
    var flag = document.getElementById('demoflag');
    if (flag) flag.hidden = !isDemo() || sess;
  }

  // streak = consecutive calendar days (ending today, or yesterday if nothing yet today) with at least one attempt
  function streakInfo() {
    var seen = {}, now = new Date(), week = [], i, d, run = 0;
    log.forEach(function (e) { seen[localDate(new Date(e.ts))] = 1; });
    for (i = 6; i >= 0; i--) { d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i); week.push({ day: d, done: !!seen[localDate(d)], now: i === 0 }); }
    for (i = seen[localDate(now)] ? 0 : 1; i < 4000; i++) {
      d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      if (seen[localDate(d)]) run++; else break;
    }
    return { run: run, week: week };
  }
  function streakText(run) { return run === 0 ? 'Nothing yet today. A few minutes is enough.' : run === 1 ? '1 day so far.' : run + ' days in a row.'; }
  function weekRow(info) {
    var names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    return h('ol', { class: 'week', 'aria-label': 'Last seven days' }, info.week.map(function (w) {
      var n = names[w.day.getDay()];
      return h('li', { class: (w.done ? 'done' : '') + (w.now ? ' now' : ''), 'aria-label': n + (w.done ? ', practiced' : ', no practice') + (w.now ? ' (today)' : '') },
        h('i', { 'aria-hidden': 'true' }), h('span', { 'aria-hidden': 'true' }, n.charAt(0)));
    }));
  }

  // ---------- Today + recite session ----------
  function jumpToCard(c) {
    if (study.sess) { study.sess.cancel(); study.sess = null; }
    clearTimeout(study.timer);
    study.free = !S.isDue(c, today(), schedCfg());
    study.cardId = c.id;
    study.correction = S.inRecovery(c) ? { needed: c.pendingCorrection.needed, done: c.pendingCorrection.done } : null;
    resetCardUi();
    if (!study.inSession) { study.marks = []; study.paused = false; }
    study.inSession = true;
    if (tab !== 'study') { tab = 'study'; setTab(); } else renderStudy();
  }
  function beginSession() {
    study.inSession = true; study.msg = ''; study.marks = []; study.paused = false; study.idleRetries = 0;
    renderStudy(); window.scrollTo(0, 0);
    // Start listening inside the tap so the browser lets the mic open; the rest of the session runs itself.
    if (settings.autoListen && canListen()) startListening();
  }
  function startEndless() {
    if (!longTermCards().length) { toast('No long-term verses to review.'); return; }
    study.endless = true;
    study.endlessSeen = [];
    study.free = false;
    study.correction = null;
    study.cardId = null;
    study.lastCardId = null;
    study.msg = '';
    var pool = S.endlessPool(cards, today(), schedCfg());
    var resumeId = Store.loadEndlessResume(isDemo());
    var next = resumeId ? cardById(resumeId) : null;
    if (!next || !S.isLongTermReview(next, today(), schedCfg())) next = pool[0] || null;
    if (!next) { study.endless = false; toast('No long-term verses to review.'); return; }
    var resuming = !!(resumeId && next.id === resumeId && pool[0] && pool[0].id !== next.id);
    study.cardId = next.id;
    study.cardShownAt = Date.now();
    bookmarkEndless(next.id, false);
    resetCardUi();
    study.inSession = true;
    study.marks = []; study.paused = false; study.idleRetries = 0;
    tab = 'study';
    setTab();
    window.scrollTo(0, 0);
    if (resuming) note('Resuming at ' + next.ref, 2800);
    beginStudySession('endless');
    if (settings.autoListen && canListen()) startListening();
  }
  function stopEndless() {
    endStudySession('stopped');
    if (study.sess) { study.sess.cancel(); study.sess = null; }
    var cur = study.cardId, hadResult = !!study.result;
    bookmarkEndless(cur, hadResult);
    settlePending(); Speech.releaseStream();
    study.paused = false; study.typed = false;
    study.endless = false;
    study.endlessSeen = [];
    study.free = false;
    study.correction = null;
    study.inSession = false;
    study.mode = 'idle';
    study.result = null;
    study.cardId = null;
    study.lastCardId = null;
    study.msg = '';
    study.hint = 0;
    if (tab === 'study') setTab();
  }
  function closeSession() {
    if (study.endless) { stopEndless(); return; }
    if (study.sess) { study.sess.cancel(); study.sess = null; }
    settlePending(); Speech.releaseStream();
    study.paused = false; study.typed = false; study.mode = 'idle';
    study.inSession = false; study.msg = ''; study.hint = 0;
    if (study.free) { study.free = false; study.cardId = null; }
    setTab();
  }

  function dayPips(card, cfg) {
    var dots = h('ol', { class: 'daydots', 'aria-label': 'Five-day sequence' });
    cfg.blockTargets.forEach(function (n, i) {
      var st = i + 1 < card.blockDay ? 'done' : i + 1 === card.blockDay ? 'cur' : '';
      dots.appendChild(h('li', { class: 'dd ' + st, 'aria-label': 'Day ' + (i + 1) + (st === 'done' ? ', done' : st === 'cur' ? ', today' : ', later') + ', ' + n + (n === 1 ? ' rep' : ' reps') }, h('span', { 'aria-hidden': 'true' }, String(i + 1))));
    });
    return dots;
  }
  function tallyLine(card, cfg) {
    var tgt = S.blockTarget(card, cfg), reps = card.blockReps, tgts = cfg.blockTargets, total = S.blockTotal(cfg);
    var sofar = tgts.slice(0, card.blockDay - 1).reduce(function (a, b) { return a + b; }, 0) + reps;
    return reps + ' / ' + tgt + ' today, total ' + sofar + ' / ' + total + (isDemo() ? ' (1-rep demo days)' : '');
  }
  function detailLine(card, d, cfg) {
    if (card.phase === 'block') return 'Repeat to remember. ' + card.blockReps + ' of ' + S.blockTarget(card, cfg) + ' today.';
    var t = d.detail.replace(' · ', ', '); return 'Review to retain. ' + t.charAt(0).toUpperCase() + t.slice(1) + '.';
  }

  function renderDemoDeck() {
    var t = today(), cfg = schedCfg();
    var list = h('div', { class: 'demo-list' });
    cards.forEach(function (c0) {
      var c = S.syncBlock(c0, t, cfg), d = S.describe(c, t, cfg);
      list.appendChild(h('button', {
        class: 'demo-item' + (c.id === study.cardId ? ' on' : '') + (d.stage === 'recovery' ? ' rec' : ''),
        onclick: function () { jumpToCard(c); },
        title: c.ref + ' — ' + d.label
      }, h('span', { class: 'di-ref' }, c.ref.replace('Philippians ', 'Phil ')), h('span', { class: 'di-stage' }, d.label)));
    });
    return h('section', { class: 'demo-bar' },
      list,
      h('div', { class: 'actions row' },
        h('button', { class: 'btn', onclick: function () { if (confirm('Reseed the demo deck to the hardcoded stages? Demo log is kept.')) setDemoMode(true, true); } }, 'Reset'),
        h('button', { class: 'btn', onclick: function () { setDemoMode(false); } }, 'Exit demo')));
  }

  function renderStudy() {
    if (tab !== 'study') return;
    if (window.SessionRec && SessionRec.active() && !study.endless) endStudySession('ended'); else markVerse();
    var card = currentCard();
    if (isSession() && !card) study.inSession = false;
    if (isSession() && card) {
      // One persistent recite view: mount once, then update text, marks and orb in place between verses.
      if (!rvAttached()) { clear(view); rv = mountRecite(); view.appendChild(rv.root); }
      updateRecite(card);
    } else {
      rv = null; clear(view); renderToday(card);
    }
    applyChrome();
  }

  function renderPathBar(current) {
    var t = today(), cfg = schedCfg(), due = dueCards(), curId = current ? pathId(current, t, cfg) : null;
    var counts = { remember: 0, daily: 0, longterm: 0 };
    due.forEach(function (c0) { counts[pathId(S.syncBlock(c0, t, cfg), t, cfg)]++; });
    var ol = h('ol', { class: 'path', 'aria-label': 'Stage progress' });
    PATH_STAGES.forEach(function (st, i) {
      ol.appendChild(h('li', { class: (st.id === curId ? 'on' : '') + (counts[st.id] ? '' : ' empty') },
        h('span', { class: 'path-dot', 'aria-hidden': 'true' }),
        h('span', { class: 'path-label' }, st.label),
        h('span', { class: 'path-count' }, String(counts[st.id]))));
    });
    return h('section', { class: 'path-wrap' }, ol);
  }

  function renderToday(card) {
    var t = today(), cfg = schedCfg();
    if (study.banner) view.appendChild(h('div', { class: 'banner', role: 'status', onclick: function () { study.banner = ''; renderStudy(); } }, study.banner));
    var mic = h('span', { class: 'ico', 'aria-hidden': 'true' }); mic.innerHTML = ICONS.mic;

    if (!card) {
      var upcoming = cards.filter(function (c) { return c.phase === 'review'; }).map(function (c) { return c.due; })
        .concat(cards.filter(function (c) { return c.phase === 'block'; }).map(function (c) { return S.addDays(c.blockDate, 1); })).sort();
      var canEndless = longTermCards().length > 0;
      var goVerses = function () { tab = 'verses'; setTab(); };
      view.appendChild(h('section', { class: 'hero done nc-screen' },
        h('div', { class: 'nc-count' }, h('span', { class: 'nc-label' }, 'Today'), h('span', { class: 'nc-pos' }, mdy(new Date()))),
        stackOf(h('article', { class: 'nc-card' }, h('div', { class: 'nc-face nc-front nc-done' },
          h('h3', { class: 'ref' }, cards.length ? 'All done for today' : 'No verses yet')))),
        h('p', { class: 'detail nc-note' }, cards.length ? 'Next verses are due ' + (upcoming[0] ? (upcoming[0] <= t ? 'now' : 'on ' + mdyIso(upcoming[0])) : 'later') + '.' + (canEndless ? ' Endless review keeps going with long-term verses and leaves their due dates alone.' : '') : 'Add a verse in the Verses tab.'),
        sessionTallyBlock(),
        h('div', { class: 'nc-dock' },
          canEndless ? h('button', { class: 'btn primary big begin', onclick: startEndless, 'aria-label': 'Start endless review' }, 'Endless review')
            : h('button', { class: 'btn primary big', onclick: goVerses }, cards.length ? 'Practice' : 'Add a verse'))));
    } else {
      var c = S.syncBlock(card, t, cfg), q = queueLine(c), d = S.describe(card, t, cfg);
      view.appendChild(h('section', { class: 'hero nc-screen ' + (d.stage === 'recovery' ? 'rec' : card.phase) },
        h('div', { class: 'nc-count' }, h('span', { class: 'nc-label stage' }, q.label), h('span', { class: 'nc-pos' }, q.pos)),
        stackOf(h('article', { class: 'nc-card' }, h('div', { class: 'nc-face nc-front' }, fillCorner(h('p', { class: 'nc-corner' }), c), refHeading(card.ref, 'h3')))),
        h('div', { class: 'nc-dock' }, h('button', { class: 'btn primary big begin', onclick: beginSession, 'aria-label': 'Begin ' + card.ref }, mic, h('span', null, 'Recite')))));
    }
    if (isDemo()) view.appendChild(renderDemoDeck());
  }

  // ---------- persistent recite view ----------
  var rv = null;
  function rvAttached() { return !!(rv && rv.root && rv.root.parentNode === view); }

  function orbPressed() {
    if (study.mode === 'result' && study.result) { if (study.result.kind === 'block') resumeAfterBlockFail(); else nextPressed(); return; }
    if (study.mode === 'listening') stopListening();
    else if (study.mode === 'idle') { study.paused = false; study.idleRetries = 0; study.msg = ''; startListening(); }
  }
  function pauseAuto() {
    study.paused = true;
    clearTimeout(study.timer);
    if (study.sess) { study.sess.cancel(); study.sess = null; }
    if (study.mode === 'listening') study.mode = 'idle';
  }
  function togglePause() {
    if (study.paused) { study.paused = false; study.idleRetries = 0; study.msg = ''; renderStudy(); if (study.mode === 'idle') startListening(); return; }
    if (study.mode === 'result') { study.paused = true; nextPressed(); return; }
    pauseAuto(); renderStudy();
  }
  /** "Next card" under a miss: keep the result, leave the correct repeats for later and move on (they come back with the card). */
  function nextCardPressed() {
    clearTimeout(study.timer);
    var r = study.result;
    if (r && !r.committed && r.diff && currentCard()) commitResult();
    study.result = null; study.mode = 'idle';
    var others = dueCards().filter(function (c) { return c.id !== study.cardId; }).length;
    if (study.free) study.free = false;
    if (study.endless || others) study.correction = null;
    advance();
  }
  function skipCard() {
    if (study.mode === 'result') return;
    if (study.endless) { advance(); return; }
    if (study.free) { study.free = false; advance(); return; }
    if (dueCards().length > 1) { study.correction = null; advance(); } else toast('No other cards are due.');
  }

  function mountRecite() {
    var n = {};
    n.stop = h('button', { class: 's-close', onclick: closeSession, 'aria-label': 'Stop session' }, 'Stop');
    n.demo = h('span', { class: 'demo-flag', hidden: true }, 'Demo');
    n.meta = h('span', { class: 'mast-meta' });
    n.pos = h('span', { class: 'nc-pos' });
    n.refWrap = h('div', { class: 's-ref' });
    n.corner = h('p', { class: 'nc-corner' });
    n.bref = h('p', { class: 'nc-bref' });
    n.stage = h('p', { class: 's-stage sr-only' });
    n.banner = h('div', { class: 'banner', role: 'status', hidden: true, onclick: function () { study.banner = ''; updateRecite(currentCard()); } });
    n.pips = h('div', { class: 's-pips off' });
    n.count = h('p', { class: 's-count', 'aria-live': 'polite' });
    n.marks = h('div', { class: 'tm-row', role: 'img' });   // session tally: kept for the all-done pad strip, never drawn on the card
    n.prompt = h('div', { class: 's-prompt' });
    n.verdict = h('div', { class: 'nc-verdict', hidden: true });
    n.notes = h('div', { class: 'nc-notes' });
    n.listen = h('p', { class: 'nc-listen' }, h('i', { 'aria-hidden': 'true' }), h('span', null, 'Listening'), h('i', { 'aria-hidden': 'true' }));
    n.modelmsg = h('p', { id: 'modelmsg', class: 'modelmsg' });
    n.status = h('p', { id: 'interim', class: 's-status', 'aria-live': 'polite' });
    n.orbIco = h('span', { class: 'rorb-ico', 'aria-hidden': 'true' });
    n.orbLabel = h('span', { class: 'orb-label' });
    n.orb = h('button', { class: 'btn mic orb rorb is-idle', onclick: orbPressed }, n.orbIco, n.orbLabel);
    n.hint = h('button', { class: 'btn', onclick: function () { pauseAuto(); study.hint = Math.min(2, study.hint + 1); renderStudy(); } });
    n.type = h('button', { class: 'btn', onclick: function () {
      study.typed = !study.typed;
      if (study.typed) pauseAuto(); else { study.paused = false; study.idleRetries = 0; }
      renderStudy();
      if (!study.typed && study.mode === 'idle') listenSoon(LISTEN_GAP_MS);
    } });
    n.skip = h('button', { class: 'btn', onclick: skipCard });
    n.pause = h('button', { class: 'btn', onclick: togglePause });
    n.actions = h('div', { class: 'actions row quiet' }, n.hint, n.type, n.skip, n.pause);
    n.typedHost = h('div', { class: 'typed-host' });
    n.restartBtn = h('button', { class: 'link', onclick: function () { var c = currentCard(); if (c) restartSequence(c); } }, 'Really struggling? Restart the 5-day sequence');
    n.restart = h('div', { class: 'actions row small s-restart' }, n.restartBtn);
    n.help = h('p', { class: 'nc-help' }, 'Tap when you have said the whole verse');
    n.next = h('button', { class: 'nc-link nc-next', onclick: nextCardPressed }, 'Next card');
    n.more = h('button', { class: 'nc-link nc-more', 'aria-expanded': 'false', onclick: function () { var on = n.root.classList.toggle('more-open'); n.more.setAttribute('aria-expanded', on ? 'true' : 'false'); n.more.textContent = on ? 'Less' : 'More'; } }, 'More');
    n.foot = h('p', { class: 'foot' });
    n.back = h('div', { class: 'nc-face nc-back' }, n.bref, n.prompt);
    n.card = h('article', { class: 'nc-card' }, h('div', { class: 'nc-face nc-front' }, n.corner, n.refWrap), n.back);
    n.root = h('section', { class: 'session nc-screen', id: 'recite' },
      h('div', { class: 's-top' }, n.demo, n.stop),
      h('div', { class: 'nc-count' }, n.meta, n.pos),
      n.banner, stackOf(n.card), n.stage, n.pips,
      n.listen, n.verdict, n.notes, n.count, n.status, n.modelmsg, n.marks, n.typedHost,
      h('div', { class: 'nc-more-panel' }, n.actions, n.restart),
      h('div', { class: 'nc-dock stage-orb' }, n.orb, n.help, n.next, n.more), n.foot);
    n.cardId = null; n.marksKey = ''; n.promptKey = ''; n.notesKey = ''; n.markCount = 0;
    return n;
  }

  function setRefIn(host, ref) {
    var m = /^(.*\S)\s+(\d+:\d+(?:[-–]\d+)?)$/.exec(ref || '');
    var h2 = host.firstChild;
    if (!h2) { h2 = document.createElement('h2'); host.appendChild(h2); }
    clear(h2);
    if (!m) { h2.className = 'ref'; h2.appendChild(document.createTextNode(ref || '')); return; }
    h2.className = 'ref ref-split';
    h2.appendChild(h('span', { class: 'book' }, m[1]));
    h2.appendChild(document.createTextNode(' '));
    h2.appendChild(h('span', { class: 'cite' }, m[2]));
  }

  function marksSummary() {
    var c = { new: 0, review: 0 };
    study.marks.forEach(function (m) { if (c[m.k] != null) c[m.k]++; });
    var parts = [];
    if (c.new) parts.push(c.new + ' new verse' + (c.new === 1 ? '' : 's') + ' correct');
    if (c.review) parts.push(c.review + ' review' + (c.review === 1 ? '' : 's') + ' correct');
    return parts.length ? 'This session: ' + parts.join(', ') : 'No marks yet this session';
  }

  function hash01(i, salt) {
    var x = ((i + 1) * 374761393 + (salt + 3) * 668265263) >>> 0;
    x = Math.imul(x ^ (x >>> 13), 1274126177) >>> 0;
    return (x & 65535) / 65535;
  }
  function lerpJ(i, salt, a, b) { return a + (b - a) * hash01(i, salt); }
  function qPath(x0, y0, x1, y1, i, salt) {
    var mx = (x0 + x1) / 2 + lerpJ(i, salt, -0.85, 0.85);
    var my = (y0 + y1) / 2 + lerpJ(i, salt + 9, -0.55, 0.55);
    return 'M' + x0.toFixed(2) + ' ' + y0.toFixed(2) + ' Q' + mx.toFixed(2) + ' ' + my.toFixed(2) + ' ' + x1.toFixed(2) + ' ' + y1.toFixed(2);
  }
  function svgNode(name, attrs) {
    var e = document.createElementNS('http://www.w3.org/2000/svg', name), k;
    for (k in attrs) if (Object.prototype.hasOwnProperty.call(attrs, k)) e.setAttribute(k, attrs[k]);
    return e;
  }
  function ensurePencilDefs() {
    if (document.getElementById('pencil-defs')) return;
    var svg = svgNode('svg', { id: 'pencil-defs', width: '0', height: '0', 'aria-hidden': 'true' });
    svg.innerHTML = '<defs><filter id="pencil-grain" x="-25%" y="-25%" width="150%" height="150%">' +
      '<feTurbulence type="fractalNoise" baseFrequency="1.15" numOctaves="2" seed="3" result="n"/>' +
      '<feDisplacementMap in="SourceGraphic" in2="n" scale="0.55" xChannelSelector="R" yChannelSelector="G"/>' +
      '</filter></defs>';
    document.body.appendChild(svg);
  }
  function addPencilStroke(parent, d, kind, isSlash, pop) {
    var g = svgNode('g', { class: 'tm-' + kind + (isSlash ? ' tm-slash' : '') + (pop ? ' tm-pop' : ''),
      'data-kind': kind });
    g.appendChild(svgNode('path', { class: 'tm-ghost', d: d }));
    g.appendChild(svgNode('path', { class: 'tm-stroke', d: d }));
    parent.appendChild(g);
    return g;
  }
  function pencilGroup(slice, startIndex, pulseIdx) {
    var n = slice.length, w = n === 5 ? 30 : 5 + n * 5.2;
    var svg = svgNode('svg', {
      class: 'tm-group' + (n === 5 ? ' is-five' : ''),
      viewBox: '0 0 ' + w.toFixed(1) + ' 22',
      width: String(w), height: '22',
      'data-n': String(n), 'aria-hidden': 'true'
    });
    var xs = [5, 10, 15, 20];
    slice.forEach(function (m, local) {
      var idx = startIndex + local, d, x, tilt, top, bot;
      if (n === 5 && local === 4) {
        d = qPath(lerpJ(idx, 1, 1.8, 2.6), lerpJ(idx, 2, 18.6, 20.1),
                  lerpJ(idx, 3, 27.0, 28.4), lerpJ(idx, 4, 2.5, 3.9), idx, 5);
        addPencilStroke(svg, d, m.k, true, pulseIdx === idx);
        return;
      }
      x = xs[local] + lerpJ(idx, 6, -0.35, 0.35);
      tilt = lerpJ(idx, 7, -0.85, 0.85);
      top = lerpJ(idx, 8, 2.3, 3.5);
      bot = lerpJ(idx, 9, 18.5, 20.1);
      d = qPath(x, top, x + tilt, bot, idx, 10);
      addPencilStroke(svg, d, m.k, false, pulseIdx === idx);
    });
    return svg;
  }
  function fillMarkRow(row, marks, pulseLast) {
    ensurePencilDefs();
    clear(row);
    var total = marks.length, start = 0, i, slice, pulseIdx;
    if (total > MARK_CAP) {
      start = total - MARK_CAP;
      start = start - (start % 5);
    }
    if (start > 0) row.appendChild(h('span', { class: 'tm-more' }, '+' + start));
    pulseIdx = pulseLast && total ? total - 1 : -1;
    for (i = start; i < total; i += 5) {
      slice = marks.slice(i, i + 5);
      row.appendChild(pencilGroup(slice, i, pulseIdx));
    }
    row.setAttribute('aria-label', marksSummary());
  }
  function sessionTallyBlock() {
    if (!study.marks || !study.marks.length) return null;
    var row = h('div', { class: 'tm-row', role: 'img' });
    fillMarkRow(row, study.marks, false);
    return h('div', { class: 'session-tally' },
      h('p', { class: 'tallytxt' }, marksSummary()),
      row);
  }
  function updateMarks(n) {
    var key = study.marks.map(function (m) { return m.k.charAt(0); }).join('');
    if (key === n.marksKey) return;
    var grew = study.marks.length > n.markCount;
    n.marksKey = key; n.markCount = study.marks.length;
    fillMarkRow(n.marks, study.marks, grew);
  }

  function promptFor(card, r, failing, passed) {
    if (failing) return { key: 'diff:' + r.stamp + ':' + r.overridden.join(','), build: function () { return renderDiff(r); } };
    if (study.hint >= 2 && study.mode !== 'listening') return { key: 'text:' + card.id, build: function () { return h('p', { class: 'verse' }, card.text); } };
    if (study.hint === 1 || study.correction) return { key: 'hint:' + card.id, build: function () { return h('p', { class: 'verse hint' }, G.firstLetterHint(card.text)); } };
    if (passed) return { key: 'pass:' + card.id, build: function () { return h('p', { class: 'verse' }, card.text); } };
    // The verse stays hidden while you recite: the card shows its front only.
    return { key: 'prompt', build: function () { return h('p', { class: 'verse dim prompt', 'aria-hidden': 'true' }); } };
  }

  function acceptedText(r) {
    var list = r.diff.ops.filter(function (o) { return o.type === 'accepted' && !o.part; }).map(function (o) { return '\u201c' + o.heard + '\u201d for \u201c' + String(o.target).replace(/[^\p{L}\p{N}' -]/gu, '') + '\u201d'; });
    return 'Counted as correct: ' + list.join(', ') + '. Sounds the same.';
  }

  function updateRecite(card) {
    var n = rv, t = today(), cfg = schedCfg();
    var settling = study.mode === 'result' && !!study.result;
    var inBlock = card.phase === 'block' && !study.free;
    var r = study.result, sum = null, failing = false, blockFail = false;
    if (settling) {
      if (r.kind === 'block') { blockFail = !(r.loose && r.loose.pass); failing = blockFail; }
      else { sum = currentSummary(); failing = !sum.pass; }
    }

    // Card-level text changes only when the verse changes (and never while a result is settling).
    if (!settling && (n.cardId !== card.id || n.inBlock !== inBlock)) {
      var d0 = S.describe(card, t, cfg);
      n.cardId = card.id; n.inBlock = inBlock;
      setRefIn(n.refWrap, card.ref);
      fillCorner(n.corner, S.syncBlock(card, t, cfg));
      n.bref.textContent = card.ref;
      n.back.classList.toggle('long', (card.text || '').length > 250);
      n.stage.textContent = study.endless ? 'Endless review. ' + d0.label : study.free ? 'Free practice, ' + d0.label : d0.label;
      n.foot.textContent = card.translation === 'ESV' ? 'ESV\u00ae Bible text \u00a9 2001 Crossway. Personal use only.' : card.translation === 'NIV' ? 'NIV\u00ae Bible text \u00a9 Biblica. Personal use only.' : '';
      n.restart.classList.toggle('off', !(card.phase === 'review' && !study.free && !study.endless));
      n.root.classList.remove('more-open'); n.more.textContent = 'More'; n.more.setAttribute('aria-expanded', 'false');
    }
    if (!settling) {
      var q = queueLine(card);
      n.meta.textContent = q.label; n.pos.textContent = q.pos;
      // Correction progress is the only extra line; everything else is on the card or in the line above it.
      if (study.correction) { n.count.className = 's-count corr'; n.count.textContent = 'Say it correctly ' + study.correction.needed + (study.correction.needed === 1 ? ' time: ' : ' times: ') + study.correction.done + ' / ' + study.correction.needed; }
      else { n.count.className = 's-count'; n.count.textContent = ''; }
    }
    n.demo.hidden = !isDemo();

    if (study.banner) { n.banner.textContent = study.banner; n.banner.hidden = false; } else { n.banner.hidden = true; }

    updateMarks(n);

    // Card back: the word-diff after a miss (or a pass that leaned on a sound-alike), the verse after a pass, or a hint you asked for.
    // Never the verse while listening.
    var showDiff = (failing && !blockFail) || (settling && !!sum && sum.accepted > 0);
    var pr = promptFor(card, r, showDiff, settling && !failing && !blockFail && r.kind !== 'block');
    if (pr.key !== n.promptKey) { n.promptKey = pr.key; clear(n.prompt); n.prompt.appendChild(pr.build()); }
    var showBack = pr.key !== 'prompt';
    if (n.card.classList.contains('is-back') !== showBack) n.card.classList.toggle('is-back', showBack);

    // Verdict under the card, only once the verse is finished.
    var flashing = study.flashUntil && Date.now() < study.flashUntil;
    var vtxt = '', vright = '';
    if (settling) {
      if (blockFail) vtxt = 'Not counted.';
      else if (failing) { vtxt = r.soundedLike ? 'A different verse.' : differsText(sum.errors); vright = 'Not tallied'; }
      else vtxt = 'Word for word.';
    } else if (flashing) vtxt = study.flashKind === 'bad' ? 'Not counted.' : 'Word for word.';
    var vkey = vtxt + '|' + vright;
    if (n.verdictKey !== vkey) {
      n.verdictKey = vkey; clear(n.verdict);
      if (vtxt) n.verdict.appendChild(h('b', null, vtxt));
      if (vright) n.verdict.appendChild(h('span', null, vright));
      n.verdict.hidden = !vtxt;
    }

    // Footnotes for a miss: one per marked word, then translation / wrong-verse notes.
    var nkey = showDiff && r ? 'n:' + r.stamp + ':' + r.overridden.join(',') : '';
    if (nkey !== n.notesKey) { n.notesKey = nkey; clear(n.notes); if (nkey) renderFootnotes(r, n.notes); }

    // Primary button: one fixed control; only its style, icon and label change.
    var st, label, icn;
    if (settling) {
      if (blockFail) { st = 'bad'; label = 'Say it again'; icn = 'again'; }
      else if (failing) { st = 'bad'; label = 'Say it again'; icn = 'again'; }
      else { st = 'ok'; label = 'Next card'; icn = 'arrow'; }
    } else if (study.mode === 'listening' && study.checking) { st = 'live'; label = 'Checking\u2026'; icn = 'stop'; }
    else if (study.mode === 'listening') { st = 'live'; label = 'Finished'; icn = 'stop'; }
    else if (study.paused) { st = 'paused'; label = 'Continue'; icn = 'mic'; }
    else { st = 'idle'; label = 'Recite'; icn = 'mic'; }
    if (flashing && !settling) st += ' is-flash-' + (study.flashKind === 'bad' ? 'bad' : 'ok');
    n.orb.className = 'btn mic orb rorb is-' + st + (icn === 'arrow' ? ' ico-after' : '');
    n.orb.disabled = !settling && !canListen() && !study.typed;
    n.orb.setAttribute('aria-label', label);
    if (n.orbIcn !== icn) { n.orbIcn = icn; n.orbIco.innerHTML = ICONS[icn]; }
    n.orbLabel.textContent = label;
    var state = settling ? (failing ? 'miss' : 'pass') : study.mode === 'listening' ? 'listening' : study.paused ? 'paused' : 'idle';
    n.root.setAttribute('data-state', state);
    n.root.classList.toggle('show-next', settling && failing && !blockFail);

    // Status line (fixed slot): a short reason or a message. Live words are never shown: no judging before the verse is finished.
    var sc = 's-status', stext = '';
    if (study.mode === 'listening') { if (study.note) { stext = study.note; sc += ' note'; } }
    else if (blockFail) { stext = r.soundedLike ? 'That sounded like ' + r.soundedLike.ref + '.' : shortReason(r.loose && r.loose.reasons); sc += ' bad'; }
    else if (failing) { stext = ''; }
    else if (settling && sum && sum.accepted > 0) { stext = acceptedText(r); sc += ' note'; }
    else if (study.note) { stext = study.note; sc += ' note'; }
    else if (study.msg) { stext = study.msg; sc += ' msg'; }
    n.status.className = sc; n.status.textContent = stext;
    n.modelmsg.textContent = study.modelMsg || '';

    // Quiet actions (behind More)
    n.hint.textContent = study.hint === 0 ? 'Hint' : study.hint === 1 ? 'Show verse' : 'Verse shown';
    n.hint.disabled = settling;
    n.type.textContent = study.typed ? 'Hide typing' : 'Type it';
    n.type.disabled = settling;
    n.skip.textContent = study.free && !study.endless ? 'End practice' : 'Skip';
    n.skip.disabled = settling;
    n.pause.textContent = study.paused ? 'Resume' : 'Pause';

    var wantTyped = study.typed || !canListen();
    if (wantTyped && !n.typedHost.firstChild) {
      var ta = h('textarea', { id: 'typed', rows: 3, placeholder: 'Type the verse from memory\u2026', autocapitalize: 'off', spellcheck: 'false', 'aria-label': 'Type the verse from memory' });
      n.typedHost.appendChild(h('div', { class: 'typed' }, ta, h('button', { class: 'btn primary', onclick: function () { var v = ta.value.trim(); if (v) { ta.value = ''; gradeAttempt(v, 'typed'); } } }, 'Grade')));
    } else if (!wantTyped && n.typedHost.firstChild) clear(n.typedHost);
  }

  /** Word-diff on the card back: marked words are underlined with a footnote number; everything else reads as the verse. */
  function footnoteOps(r) {
    var k = 0;
    return r.diff.ops.map(function (o) {
      if (o.type === 'match' || o.type === 'accepted') return null;
      if (r.overridden.indexOf(o.id) >= 0) return { op: o, n: 0 };
      return { op: o, n: ++k };
    });
  }
  function renderFootnotes(r, box) {
    var fn = footnoteOps(r).filter(function (x) { return x && x.n; }), MAX = 4;
    var q = function (w) { return '\u201c' + String(w).replace(/[^\p{L}\p{N}' -]/gu, '') + '.\u201d'; };
    if (r.soundedLike) box.appendChild(h('p', { class: 'trnote wrongverse', role: 'status' }, 'That sounded like ', h('b', null, r.soundedLike.ref), '. It still counts as a miss for ' + ((currentCard() && currentCard().ref) || 'this card') + '.'));
    fn.slice(0, MAX).forEach(function (x) {
      var o = x.op, txt = o.type === 'missed' ? 'Left out.' : o.type === 'extra' ? 'You added ' + q(o.heard) : 'You said ' + q(o.heard);
      if (fn.length === 1) txt += ' Tap the word if you said it right.';
      box.appendChild(h('p', { class: 'fn' }, h('sup', null, String(x.n)), txt));
    });
    if (fn.length > MAX) box.appendChild(h('p', { class: 'fn more' }, 'And ' + (fn.length - MAX) + ' more marked on the card.'));
    if (fn.length > 1) box.appendChild(h('p', { class: 'fn tap' }, 'Tap a marked word if you said it right.'));
    var seen = {}, notes = (r.trNotes || []).filter(function (x) { var key = x.kind + '|' + x.word; return r.overridden.indexOf(x.id) < 0 && !seen[key] && (seen[key] = 1); });
    var cardTr = currentCard() && currentCard().translation || 'the other translation';
    notes.forEach(function (x) { box.appendChild(h('p', { class: 'trnote' }, noteText(x, cardTr))); });
  }

  function renderDiff(r) {
    var reveal = !r.revealed; r.revealed = true;
    var wrap = h('p', { class: 'diff verse-diff' + (reveal ? ' reveal' : '') }), fns = footnoteOps(r);
    r.diff.ops.forEach(function (o, i) {
      var ov = r.overridden.indexOf(o.id) >= 0;
      if (o.type === 'match') { wrap.appendChild(h('span', { class: 'w ok' }, o.target)); wrap.appendChild(document.createTextNode(' ')); return; }
      if (o.type === 'accepted') {
        // Counted as correct, but never hidden: the label says what was heard so a wrong acceptance is easy to spot.
        var alabel = 'Heard "' + o.heard + '", counted as "' + String(o.target).replace(/[^\p{L}\p{N}' -]/gu, '') + '"' + (o.kind === 'compound' ? ' (same sounds, split differently)' : ' (sounds the same)');
        var as = h('span', { class: 'w ok acc', title: alabel, 'aria-label': alabel });
        if (!o.part) as.appendChild(h('small', null, o.heard));
        else as.classList.add('part');
        as.appendChild(document.createTextNode(o.target));
        wrap.appendChild(as); wrap.appendChild(document.createTextNode(' ')); return;
      }
      var num = fns[i] && fns[i].n;
      var cls = 'w bad ' + o.type + (ov ? ' ov' : '');
      var label = o.type === 'missed' ? 'Missed: ' + o.target : o.type === 'extra' ? 'Extra word: ' + o.heard : 'Said "' + o.heard + '" instead of "' + o.target + '"';
      var span = h('button', { class: cls, title: label + (ov ? ' \u2014 marked as recognizer error' : ' \u2014 tap to mark as recognizer error'), 'aria-label': label,
        'aria-pressed': ov ? 'true' : 'false', onclick: function () { toggleOverride(o.id); } });
      if (o.type === 'sub') { span.appendChild(h('small', null, o.heard)); span.appendChild(h('u', null, o.target)); }
      else if (o.type === 'missed') span.appendChild(h('u', null, o.target));
      else span.appendChild(h('small', null, o.heard));
      if (num) span.appendChild(h('sup', null, String(num)));
      wrap.appendChild(span); wrap.appendChild(document.createTextNode(' '));
    });
    return wrap;
  }

  function noteText(x, cardTr) {
    var q = function (w) { return '\u201c' + String(w).replace(/[^\p{L}\p{N}' -]/gu, '') + '\u201d'; };
    if (x.kind === 'variant') return q(x.word) + ' is the ' + x.label + ' wording' + (x.target ? ' for ' + q(x.target) : '') + '. This card is ' + cardTr + ', so it still counts as a miss.';
    if (x.kind === 'form') return q(x.word) + ' is a different form of ' + q(x.target) + '. The verse says ' + q(x.target) + ', so it still counts as a miss.';
    return q(x.word) + ' is the ' + x.translation + ' wording. This card is ' + cardTr + ', so it still counts as a miss.';
  }

  // ---------- Verses view ----------
  var editing = null;
  function renderVerses() {
    clear(view);
    var t = today();
    view.appendChild(h('div', { class: 'nc-count page-head' }, h('h2', { class: 'nc-label page-title' }, 'Verses'), h('span', { class: 'nc-pos' }, String(cards.length))));
    var form = h('form', { class: 'form', onsubmit: function (e) {
      e.preventDefault();
      var ref = f.ref.value.trim(), text = G.cleanPastedText(f.text.value), tr = f.tr.value.trim();
      if (!ref || !text) { toast('Reference and text are both required.'); return; }
      if (editing) {
        var c = cardById(editing); c.ref = ref; c.text = text; c.translation = tr; replaceCard(c); editing = null; toast('Saved');
      } else { cards.push(S.makeCard({ ref: ref, text: text, translation: tr }, today())); saveCards(); toast('Added. It starts at day 1.'); }
      renderVerses();
    } });
    var ec = editing ? cardById(editing) : null;
    var f = {
      ref: h('input', { placeholder: 'Reference, e.g. Colossians 1:9', value: ec ? ec.ref : '', required: true, 'aria-label': 'Verse reference' }),
      tr: h('input', { placeholder: 'Translation (e.g. ESV, KJV)', value: ec ? ec.translation : '', size: 8, 'aria-label': 'Translation' }),
      text: h('textarea', { rows: 4, placeholder: 'Paste the verse text here (your own copy; respect the translation\'s copyright)', value: ec ? ec.text : '', required: true, 'aria-label': 'Verse text' })
    };
    form.appendChild(h('div', { class: 'two' }, f.ref, f.tr));
    form.appendChild(f.text);
    form.appendChild(h('div', { class: 'actions row' }, h('button', { class: 'btn primary', type: 'submit' }, ec ? 'Save' : 'Add verse'),
      ec ? h('button', { class: 'btn', type: 'button', onclick: function () { editing = null; renderVerses(); } }, 'Cancel') : null));
    form.appendChild(h('p', { class: 'dim small' }, 'Verse numbers, [footnote] marks and extra spaces are cleaned up automatically. Personal use: respect the copyright of the translation you paste (e.g. ESV © Crossway).'));
    view.appendChild(h('details', { class: 'addbox', open: ec ? true : null }, h('summary', null, h('span', null, ec ? 'Edit verse' : 'Add a verse'), h('i', { 'aria-hidden': 'true' })), form));
    var list = h('div', { class: 'vlist' });
    cards.forEach(function (c0) {
      var c = S.syncBlock(c0, t, schedCfg()), d = S.describe(c, t, schedCfg()), due = S.isDue(c, t, schedCfg());
      list.appendChild(h('article', { class: 'vrow' },
        h('div', { class: 'vtop' },
          h('div', { class: 'vhead' }, h('h3', { class: 'vref' }, c.ref), c.translation ? h('span', { class: 'tr' }, c.translation) : null, due ? h('span', { class: 'due' }, 'Due') : null),
          h('div', { class: 'vact' },
            iconBtn('practice', 'Practice', { onclick: function () { study.free = true; study.cardId = c.id; study.correction = null; resetCardUi(); study.inSession = true; tab = 'study'; setTab(); } }),
            iconBtn('edit', 'Edit', { onclick: function () { editing = c.id; renderVerses(); window.scrollTo(0, 0); } }),
            iconBtn('restart', 'Restart', { onclick: function () { if (confirm('Restart ' + c.ref + ' at day 1?')) { replaceCard(S.toBlock(c, today())); renderVerses(); } } }),
            iconBtn('delete', 'Delete', { danger: true, onclick: function () { if (confirm('Delete ' + c.ref + '? (Its log entries are kept.)')) { cards = cards.filter(function (x) { return x.id !== c.id; }); saveCards(); if (study.cardId === c.id) study.cardId = null; renderVerses(); } } }))),
        h('p', { class: 'vstage' }, d.label, h('span', { class: 'vmeta' },
          (c.phase === 'block' ? ', ' + d.detail : c.due ? (due ? ', due today' : ', next ' + mdyIso(c.due)) : ''))),
        h('p', { class: 'vcorner' }, (c.memorized || c.created) ? h('span', null, mdyIso(c.memorized || c.created)) : null, c.cardNumber ? h('span', null, String(c.cardNumber)) : null),
        h('p', { class: 'vtext' }, c.text)));
    });
    view.appendChild(list);
  }

  function csvEscape(v) { v = v == null ? '' : String(v); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
  function logToCsv() {
    var cols = ['timestamp', 'ref', 'phase', 'transcript', 'grade', 'errors', 'overridden', 'detail', 'via'];
    return cols.join(',') + '\n' + log.map(function (e) {
      return [e.ts, e.ref, e.phase, e.transcript, e.grade, e.errors, (e.overridden || []).join(' | '), e.detail, e.via].map(csvEscape).join(',');
    }).join('\n') + '\n';
  }
  function download(name, mime, data) {
    var url = URL.createObjectURL(new Blob([data], { type: mime }));
    var a = h('a', { href: url, download: name }); document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 500);
  }
  function backupObject() { return { app: 'scripture-memory', version: 1, exported: nowIso(), settings: settings, cards: cards, log: log }; }

  function importBackup(file, mode) {
    var rd = new FileReader();
    rd.onload = function () {
      try {
        var o = JSON.parse(rd.result);
        if (!o || !Array.isArray(o.log) && !Array.isArray(o.cards)) throw new Error('Not a Scripture Memory backup.');
        if (mode === 'replace') {
          if (Array.isArray(o.cards)) cards = o.cards;
          if (Array.isArray(o.log)) log = o.log;
          if (o.settings) settings = Object.assign({}, Store.DEFAULTS, o.settings);
          saveCards(); saveLog(); saveSettings();
        } else {
          var seen = {}; log.forEach(function (e) { seen[e.ts + '|' + e.ref + '|' + e.transcript] = 1; });
          (o.log || []).forEach(function (e) { if (!seen[e.ts + '|' + e.ref + '|' + e.transcript]) log.push(e); });
          log.sort(function (a, b) { return a.ts < b.ts ? -1 : 1; }); saveLog();
          var have = {}; cards.forEach(function (c) { have[c.id] = 1; });
          (o.cards || []).forEach(function (c) { if (!have[c.id]) cards.push(c); }); saveCards();
        }
        toast('Imported (' + mode + ')'); study.cardId = null; renderLog();
      } catch (e) { toast('Import failed: ' + e.message); }
    };
    rd.readAsText(file);
  }

  // ---------- Pad: the 1991 tally sheet ----------
  var padCap = 12;
  /** Dated cells in the 1991 order: day 1, 3, 5 on the first line, day 2, 4 under them (same columns); then the next pair of lines. */
  function padGrid(days, seed) {
    var grid = h('div', { class: 'pad-grid' });
    days.forEach(function (d, i) {
      var band = Math.floor(i / 6), k = i % 6;
      grid.appendChild(h('span', { class: 'tally-day pad-cell', style: 'grid-row:' + (band * 2 + (k % 2) + 1) + ';grid-column:' + (Math.floor(k / 2) + 1), 'aria-label': d.date + ', ' + d.pass + ' correct' },
        h('span', { class: 'tally-date' }, d.date), padTally(d.pass, seed + i)));
    });
    return grid;
  }
  function renderLog() {
    clear(view);
    var t = today(), cfg = schedCfg();
    var groups = groupHistory(log), sheet = h('div', { class: 'pad-sheet tally-log' });
    if (groups.length > padCap) view.appendChild(h('button', { class: 'nc-link pad-more', onclick: function () { padCap += 12; renderLog(); } }, 'Earlier verses'));
    // The newest verses, written down the page in the order they were started (like the sheet: newest at the bottom).
    groups.slice(0, padCap).reverse().forEach(function (v, gi) {
      var days = v.days.filter(function (d) { return d.pass > 0; }).slice(-6);
      var entry = h('article', { class: 'tally-entry pad-entry' },
        h('p', { class: 'pad-vs' }, h('b', { class: 'tally-ref' }, v.ref), v.text ? ' ' + v.text : ''));
      if (days.length) entry.appendChild(padGrid(days, gi * 7 + 1));
      sheet.appendChild(entry);
    });
    if (!groups.length) sheet.appendChild(h('p', { class: 'pad-empty' }, 'Nothing on the pad yet. Recite a card and its passes are tallied here.'));
    view.appendChild(sheet);
    view.appendChild(h('p', { class: 'pad-foot' }, 'Passes are tallied in groups of five. Misses are never marked.'));


    // Card box: backup and the plain record, kept off the main screens.
    var counts = { remember: 0, daily: 0, longterm: 0 };
    cards.forEach(function (c0) { counts[pathId(S.syncBlock(c0, t, cfg), t, cfg)]++; });
    var mode = h('select', { 'aria-label': 'Import mode' }, h('option', { value: 'replace' }, 'Replace everything'), h('option', { value: 'merge' }, 'Merge into current'));
    var file = h('input', { type: 'file', class: 'sr-only', accept: 'application/json,.json', 'aria-label': 'Choose a backup file to import', onchange: function () { if (file.files[0]) importBackup(file.files[0], mode.value); } });
    view.appendChild(h('section', { class: 'cardbox' },
      h('h3', { class: 'sc' }, 'Card box'),
      h('p', { class: 'cb-counts' }, cards.length + (cards.length === 1 ? ' card' : ' cards') + ': ' + counts.remember + ' new, ' + counts.daily + ' daily, ' + counts.longterm + ' long term. ' + log.length + ' recitations on record.'),
      h('div', { class: 'cb-links' },
        h('button', { class: 'nc-link', onclick: function () { download('scripture-memory-backup-' + today() + '.json', 'application/json', JSON.stringify(backupObject(), null, 2)); } }, 'Export backup'),
        h('button', { class: 'nc-link', onclick: function () { download('scripture-memory-log-' + today() + '.csv', 'text/csv', logToCsv()); } }, 'Export CSV'),
        h('button', { class: 'nc-link', onclick: function () { file.click(); } }, 'Import backup'),
        log.length ? h('button', { class: 'nc-link danger', onclick: function () { if (confirm('Delete the entire results log?')) { log = []; saveLog(); renderLog(); } } }, 'Clear log') : null),
      h('label', { class: 'cb-mode' }, h('span', null, 'Import'), mode), file));
  }

  function fmtBytes(n) { return n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB'; }
  function refreshDebugStats(el) {
    DebugLog.stats().then(function (st) {
      if (!st.supported) { el.textContent = 'This browser cannot keep a debug log (no IndexedDB).'; return; }
      el.textContent = st.attempts + ' attempt' + (st.attempts === 1 ? '' : 's') + ' · ' + st.clips + ' audio clip' + (st.clips === 1 ? '' : 's') + ' · ' + fmtBytes(st.bytes) + ' used' +
        (st.lastError ? ' · last error: ' + st.lastError : '');
    });
  }
  function exportMeta() {
    return { appVersion: APP_VERSION, userAgent: navigator.userAgent, engine: settings.engine, strictAsr: settings.strictAsr, strictModel: settings.strictModel, closeCheck: settings.closeCheck !== false, closeCheckModel: settings.closeCheckModel, closeCheckPrompt: settings.closeCheckPrompt, closeCheckState: checkState, lang: settings.lang, saveClips: settings.saveClips !== false, resultsLog: log,
      clipsOffThisSession: clipState.off ? clipState.reason : null,
      thresholds: { simMin: settings.simMin, lenMin: settings.lenMin, lenMax: settings.lenMax, silenceMs: settings.silenceMs, correctRepeats: settings.correctRepeats },
      retention: DebugLog.LIMITS };
  }
  function refreshRecStats(el) {
    if (!window.SessionRec) { el.textContent = 'Session recording is not available here.'; return; }
    SessionRec.stats().then(function (st) {
      if (!st.supported) { el.textContent = 'This browser cannot keep session recordings (no IndexedDB).'; return; }
      el.textContent = st.recordings + ' session recording' + (st.recordings === 1 ? '' : 's') + ' · ' + fmtBytes(st.bytes) + ' used' + (st.active ? ' · recording now' : '') + (st.lastError ? ' · last error: ' + st.lastError : '');
    });
  }
  /** Same flow as exportDebug: one zip (README, sessions-index.json, sessions/<time>_<id>.json), share sheet or a download. */
  function exportRecordings(msgEl, readyEl) {
    msgEl.textContent = 'Building the export…'; readyEl.textContent = '';
    return SessionRec.flush().then(function () { return SessionRec.exportData(null, { appVersion: APP_VERSION, userAgent: navigator.userAgent, retention: SessionRec.LIMITS }); }).then(function (x) {
      if (!x.count) { msgEl.textContent = 'No session recordings yet. Turn the switch on, then run an Endless session.'; return x; }
      var when = new Date(), p2 = function (n) { return (n < 10 ? '0' : '') + n; };
      var name = 'scripture-memory-sessions-' + when.getFullYear() + p2(when.getMonth() + 1) + p2(when.getDate()) + '-' + p2(when.getHours()) + p2(when.getMinutes()) + '.zip';
      var bytes = DebugLog.buildZip(x.files, when), blob = new Blob([bytes], { type: 'application/zip' }), file = null;
      var summary = x.count + ' recording' + (x.count === 1 ? '' : 's') + ', ' + fmtBytes(bytes.length);
      try { file = new File([blob], name, { type: 'application/zip' }); } catch (e) {}
      var canShare = !!(file && navigator.share && navigator.canShare && navigator.canShare({ files: [file] }));
      x.name = name; x.bytes = bytes;
      function showReady(why) {
        msgEl.textContent = why + ' ' + summary + '.'; readyEl.textContent = '';
        if (canShare) readyEl.appendChild(h('button', { class: 'btn primary', onclick: function () { navigator.share({ files: [file], title: 'Scripture Memory session recordings' }).catch(function () {}); } }, 'Share export'));
        readyEl.appendChild(h('button', { class: 'btn', onclick: function () { download(name, 'application/zip', blob); } }, 'Save to Files / Downloads'));
      }
      if (!canShare) { download(name, 'application/zip', blob); msgEl.textContent = 'Downloaded ' + name + ' (' + summary + ').'; return x; }
      return navigator.share({ files: [file], title: 'Scripture Memory session recordings' }).then(function () { msgEl.textContent = 'Shared ' + name + ' (' + summary + ').'; return x; }, function (e) {
        showReady(e && e.name === 'AbortError' ? 'Share cancelled.' : 'The share sheet needs a fresh tap.'); return x;
      });
    }).catch(function (e) { msgEl.textContent = 'Export failed: ' + (e && e.message || e); });
  }
  /** Builds the zip, then opens the share sheet (AirDrop, Messages, Files...) or falls back to a download. */
  function exportDebug(msgEl, readyEl) {
    msgEl.textContent = 'Building the export…'; readyEl.textContent = '';
    return DebugLog.buildExport(exportMeta()).then(function (x) {
      var blob = new Blob([x.bytes], { type: 'application/zip' }), file = null;
      var summary = x.attempts + ' attempt' + (x.attempts === 1 ? '' : 's') + ', ' + x.clips + ' clip' + (x.clips === 1 ? '' : 's') + ', ' + fmtBytes(x.bytes.length);
      try { file = new File([blob], x.name, { type: 'application/zip' }); } catch (e) {}
      var canShare = !!(file && navigator.share && navigator.canShare && navigator.canShare({ files: [file] }));
      function showReady(why) {
        msgEl.textContent = why + ' ' + summary + '.';
        readyEl.textContent = '';
        if (canShare) readyEl.appendChild(h('button', { class: 'btn primary', onclick: function () { navigator.share({ files: [file], title: 'Scripture Memory debug log' }).catch(function () {}); } }, 'Share export'));
        readyEl.appendChild(h('button', { class: 'btn', onclick: function () { download(x.name, 'application/zip', blob); } }, 'Save to Files / Downloads'));
      }
      if (!canShare) { download(x.name, 'application/zip', blob); msgEl.textContent = 'Downloaded ' + x.name + ' (' + summary + ').'; return x; }
      return navigator.share({ files: [file], title: 'Scripture Memory debug log' }).then(function () { msgEl.textContent = 'Shared ' + x.name + ' (' + summary + ').'; return x; }, function (e) {
        showReady(e && e.name === 'AbortError' ? 'Share cancelled.' : 'The share sheet needs a fresh tap.');   // some browsers expire the tap while the zip is building
        return x;
      });
    }).catch(function (e) { msgEl.textContent = 'Export failed: ' + (e && e.message || e); });
  }


  // ---------- Sync & backup (Settings) ----------
  var cloudOff = null;
  function agoText(ms) {
    if (!ms) return 'not yet';
    var s = Math.round((Date.now() - ms) / 1000);
    if (s < 45) return 'just now';
    if (s < 3600) return Math.round(s / 60) + ' min ago';
    if (s < 86400) return Math.round(s / 3600) + ' h ago';
    return Math.round(s / 86400) + ' d ago';
  }
  function renderCloud(box) {
    var C = window.Cloud, s = C && C.state();
    var prevEmail = box.querySelector('#cloud-email'), prevCode = box.querySelector('#cloud-code'), prevPaste = box.querySelector('#cloud-paste'), prevPw = box.querySelector('#cloud-password');
    var keepEmail = prevEmail ? prevEmail.value : '', keepCode = prevCode ? prevCode.value : '', keepPaste = prevPaste ? prevPaste.value : '', keepPw = prevPw ? prevPw.value : '';
    clear(box);
    if (!C || !s.available) {
      box.appendChild(h('p', { class: 'dim small' }, 'Sync is not available here. Everything still works on this device.'));
      return;
    }
    var msgPlaced = false;
    var msg = h('p', { class: 'cloud-msg' + (s.error ? ' err' : ' dim small'), id: 'cloud-msg', role: 'status', 'aria-live': 'polite' }, s.error || s.msg || '');
    if (s.status === 'signedIn') {
      box.appendChild(h('p', { class: 'cloud-who' }, 'Signed in as ', h('b', { id: 'cloud-email-shown' }, s.email || '')));
      var parts = [];
      parts.push(s.offlineSession ? 'Waiting to reconnect' : s.syncing ? 'Syncing…' : 'Last synced ' + agoText(s.lastSync));
      parts.push(s.waiting ? s.waiting + ' attempt' + (s.waiting === 1 ? '' : 's') + ' waiting to upload' : 'all attempts uploaded');
      box.appendChild(h('p', { class: 'dim small', id: 'cloud-status' }, parts.join(' · ')));
      box.appendChild(h('p', { class: 'dim small' }, 'Attempts and their recordings upload automatically, your card progress follows you between devices, and the verse list comes from your Supabase table.'));
      box.appendChild(h('div', { class: 'actions row' },
        h('button', { class: 'btn primary', id: 'cloud-sync', onclick: function () { C.syncNow(); } }, 'Sync now'),
        h('button', { class: 'btn', id: 'cloud-signout', onclick: function () { if (confirm('Sign out on this device? Your verses and progress stay here, and you will need to sign in again to see them.')) C.signOut(); } }, 'Sign out')));
      var np = h('input', { type: 'password', id: 'cloud-newpw', autocomplete: 'new-password', autocapitalize: 'none', spellcheck: 'false', minlength: '8', placeholder: 'At least 8 characters', 'aria-label': 'New password' });
      var np2 = h('input', { type: 'password', id: 'cloud-newpw2', autocomplete: 'new-password', autocapitalize: 'none', spellcheck: 'false', minlength: '8', placeholder: 'Repeat the new password', 'aria-label': 'Repeat the new password' });
      var setPw = function () { C.changePassword(np.value, np2.value).then(function (okPw) { if (okPw) { np.value = ''; np2.value = ''; } }); };
      np2.addEventListener('keydown', function (e) { if (e.key === 'Enter') setPw(); });
      box.appendChild(h('div', { class: 'pwbox' },
        h('h4', { class: 'pwtitle' }, 'Password'),
        h('p', { class: 'dim small' }, 'Set or change the password you sign in with, so you do not need an email each time.'),
        h('div', { class: 'srow' }, np), h('div', { class: 'srow' }, np2),
        h('div', { class: 'actions row' }, h('button', { class: 'btn', id: 'cloud-setpw', disabled: s.busy, onclick: setPw }, s.busy ? 'Saving…' : 'Change password'))));
    } else if (s.status === 'codeSent' && s.pendingEmail) {
      box.appendChild(h('p', { class: 'cloud-who' }, 'A sign-in link was sent to ', h('b', null, s.pendingEmail), '.'));
      var paste = h('textarea', { id: 'cloud-paste', rows: '3', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: 'https://…/auth/v1/verify?token=…', 'aria-label': 'Paste the sign-in link', value: keepPaste });
      var code = h('input', { type: 'text', id: 'cloud-code', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '10', pattern: '[0-9]*', placeholder: '123456', 'aria-label': '6-digit code, if the email includes one', value: keepCode });
      var go = function () { if ((paste.value || '').trim()) C.pasteLink(paste.value); else C.verifyCode(code.value); };
      paste.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); go(); } });
      code.addEventListener('keydown', function (e) { if (e.key === 'Enter') go(); });
      box.appendChild(h('label', { class: 'srow' }, h('span', null, 'Paste the sign-in link'), paste, h('small', null, 'In Mail, long-press the link, copy it, and paste it here. Do not tap the link: it opens your browser, not this app.')));
      box.appendChild(h('label', { class: 'srow' }, h('span', null, 'Or a 6-digit code'), code, h('small', null, 'Only if the email includes a code. Default emails do not.')));
      box.appendChild(h('div', { class: 'actions row' },
        h('button', { class: 'btn primary', id: 'cloud-verify', disabled: s.busy, onclick: go }, s.busy ? 'Checking…' : 'Sign in'),
        h('button', { class: 'btn', id: 'cloud-resend', disabled: s.busy, onclick: function () { C.sendCode(s.pendingEmail); } }, 'Send a new link'),
        h('button', { class: 'btn', id: 'cloud-cancel', onclick: function () { C.cancelCode(); } }, 'Use a different email')));
    } else {
      var em = h('input', { type: 'email', id: 'cloud-email', name: 'username', inputmode: 'email', autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false', placeholder: 'you@example.com', 'aria-label': 'Email address', value: keepEmail });
      var pw = h('input', { type: 'password', id: 'cloud-password', name: 'password', autocomplete: 'current-password', autocapitalize: 'none', spellcheck: 'false', placeholder: 'Password', 'aria-label': 'Password', value: keepPw });
      var paste0 = h('textarea', { id: 'cloud-paste', rows: '3', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: 'https://…/auth/v1/verify?token=…', 'aria-label': 'Paste the sign-in link', value: keepPaste });
      var send = function () { C.sendCode(em.value); };
      var goPw = function () { C.signInPassword(em.value, pw.value); };
      var goPaste = function () { C.pasteLink(paste0.value); };
      paste0.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); goPaste(); } });
      box.appendChild(h('form', { class: 'pwform', novalidate: 'novalidate', onsubmit: function (e) { e.preventDefault(); goPw(); } },
        h('label', { class: 'srow' }, h('span', null, 'Email'), em),
        h('label', { class: 'srow' }, h('span', null, 'Password'), pw),
        h('div', { class: 'actions row' }, h('button', { class: 'btn primary', type: 'submit', id: 'cloud-pwsignin', disabled: s.busy }, s.busy ? 'Signing in…' : 'Sign in'))));
      box.appendChild(msg); msgPlaced = true;
      box.appendChild(h('div', { class: 'linkbox' },
        h('h4', { class: 'pwtitle' }, 'No password? Use an email link'),
        h('p', { class: 'dim small' }, 'We\'ll email you a sign-in link to the address above. Then long-press the link in Mail, copy it, and paste it below. Don\'t tap the link: it opens your browser, not this app. The mailer only sends a few emails an hour.'),
        h('div', { class: 'actions row' }, h('button', { class: 'btn', id: 'cloud-send', disabled: s.busy, onclick: send }, 'Email me a link')),
        h('label', { class: 'srow' }, h('span', null, 'Already have the email? Paste the sign-in link'), paste0, h('small', null, 'In Mail, long-press the link, copy it, and paste it here.')),
        h('div', { class: 'actions row' }, h('button', { class: 'btn', id: 'cloud-verify', disabled: s.busy, onclick: goPaste }, 'Sign in with the link'))));
    }
    if (!msgPlaced) box.appendChild(msg);
  }


  function renderGate() {
    gated = true;
    document.body.classList.add('gated');
    var tabs = document.getElementById('tabs');
    if (tabs) tabs.hidden = true;
    var flag = document.getElementById('demoflag');
    if (flag) flag.hidden = true;
    clear(view);
    var box = h('div', { id: 'cloudbox', class: 'gate-form' });
    view.appendChild(h('div', { class: 'gate' },
      h('h1', { class: 'page-title gate-title' }, 'Scripture Memory'),
      h('p', { class: 'gate-lead' }, 'Sign in to open your verses and progress on this device.'),
      box
    ));
    renderCloud(box);
    if (cloudOff) cloudOff();
    cloudOff = window.Cloud ? window.Cloud.onChange(function () {
      if (Cloud.state().status === 'signedIn' && Cloud.state().uid) { enterSession(); return; }
      if (document.body.contains(box)) renderCloud(box);
    }) : null;
  }
  function enterSession() {
    var uid = Cloud.state().uid;
    if (!uid || !gated) return;
    try { Store.setUser(uid); Store.adoptLegacy(uid); } catch (e) {}
    var started = false;
    function start() {
      if (started || !gated) return;
      started = true;
      if (window.DebugLog && DebugLog.useUser) { try { DebugLog.useUser(uid); } catch (e) {} }
      if (window.SessionRec) { try { SessionRec.useUser(uid); } catch (e) {} }
      hydrateDeck();
      gated = false;
      document.body.classList.remove('gated');
      var tabsEl = document.getElementById('tabs');
      if (tabsEl) tabsEl.hidden = false;
      if (cloudOff) { cloudOff(); cloudOff = null; }
      try { DebugLog.prune(); } catch (e) {}
      setTab();
      if (window.Cloud) {
        window.Cloud.attach({
          today: today,
          getCards: function () { return isDemo() ? null : cards; },
          setCards: function (next) { if (isDemo()) return; cards = next; Store.saveCards(cards, false); },
          changed: function () { if (tab !== 'settings' && study.mode === 'idle' && !study.result) setTab(); },
          isDemo: isDemo, resumeChanged: remoteResume
        });
        window.Cloud.onChange(function (s) { if (s.status !== 'signedIn') location.reload(); });
      }
    }
    if (window.DebugLog && DebugLog.useUser) {
      try { DebugLog.useUser(uid); } catch (e) {}
      if (window.SessionRec) { try { SessionRec.useUser(uid); } catch (e) {} }
      if (DebugLog.adoptLegacyIfNeeded) {
        var fallback = setTimeout(start, 4000);
        DebugLog.adoptLegacyIfNeeded(uid).then(function () { clearTimeout(fallback); start(); }, function () { clearTimeout(fallback); start(); });
        return;
      }
    }
    start();
  }

  var advOpen = false;
  function renderSettings() {
    clear(view);
    function onOff(on, set, label) {
      return h('div', { class: 'oo', role: 'group', 'aria-label': label },
        h('button', { class: on ? 'on' : '', 'aria-pressed': on ? 'true' : 'false', onclick: function () { set(true); } }, 'On'),
        h('button', { class: on ? '' : 'on', 'aria-pressed': on ? 'false' : 'true', onclick: function () { set(false); } }, 'Off'));
    }
    function setCloseCheck(on) {
      settings.closeCheck = on; saveSettings();
      checkState.failed = false; checkState.fails = 0; checkState.err = '';
      if (on) { checkState.crashes = 0; checkState.phase = checkReady() ? 'ready' : 'idle'; try { localStorage.setItem(CHECK_CRASH_KEY, '0'); } catch (e) {} }
      renderSettings();
    }
    view.appendChild(h('section', { class: 'scard' },
      h('h2', { class: 'sc bref page-title' }, 'Settings'),
      h('div', { class: 'nrow' }, h('div', null, h('b', null, 'Double-check near misses'), h('p', null, 'A second, on-device listen before a close miss is marked. Downloads once.')),
        onOff(settings.closeCheck !== false, setCloseCheck, 'Double-check near misses')),
      h('div', { class: 'nrow' }, h('div', null, h('b', null, 'Sound'), h('p', null, 'A soft tone for a pass, a lower one for a miss.')),
        onOff(!!settings.sound, function (on) { settings.sound = on; saveSettings(); renderSettings(); }, 'Sound')),
      h('p', { class: 'sfoot' }, 'Everything else is automatic.')));
    var adv = h('details', { class: 'advanced', id: 'advanced', open: advOpen ? true : null, ontoggle: function () { advOpen = adv.open; } }, h('summary', null, 'Advanced'));
    view.appendChild(adv);
    view.appendChild(h('p', { class: 'sver' }, 'Scripture Memory ' + APP_VERSION));
    var cur = adv;
    function group(title) { cur = h('section', { class: 'group' }, h('h3', null, title)); adv.appendChild(cur); }
    function row(label, input, note) { return h('label', { class: 'srow' }, h('span', null, label), input, note ? h('small', null, note) : null); }
    function num(key, min, max, step) {
      return h('input', { type: 'number', min: min, max: max, step: step, value: settings[key], onchange: function (e) { var v = parseFloat(e.target.value); if (!isNaN(v)) { settings[key] = v; saveSettings(); } } });
    }
    function sel(key, opts) {
      return h('select', { onchange: function (e) { var v = e.target.value; settings[key] = (typeof settings[key] === 'number') ? parseFloat(v) : v; if (key === 'strictAsr') settings.strictAsrChosen = true; saveSettings();
        if (key === 'strictAsr' || key === 'strictModel' || key === 'engine') { whisperState.failed = false; whisperState.fails = 0; whisperState.phase = Speech.whisperReady(settings.strictModel) ? 'ready' : 'idle'; preloadGradingModel(true); if (key !== 'strictModel') renderSettings(); } } },
        opts.map(function (o) { var op = h('option', { value: o[0] }, o[1]); if (String(settings[key]) === String(o[0])) op.selected = true; return op; }));
    }
    function chk(key, after) { return h('input', { type: 'checkbox', checked: key === 'saveClips' ? settings[key] !== false : settings[key], onchange: function (e) { settings[key] = e.target.checked; saveSettings(); if (after) after(e.target.checked); } }); }

    group('Speech recognition');
    cur.appendChild(h('p', { class: 'dim small' }, 'Web Speech API: ' + (Speech.webSpeechSupported ? 'available ✓' : 'NOT available in this browser (e.g. Firefox) — use Whisper or typing') +
      ' · Whisper (in-browser): ' + (Speech.whisperSupported ? 'can record ✓' : 'no microphone API')));
    cur.appendChild(row('Engine', sel('engine', [['webspeech', 'Browser speech (Web Speech API)'], ['whisper', 'Whisper in browser (transformers.js)']]),
      'Whisper downloads ~40–150 MB from a CDN on first use, then runs offline. Audio never leaves your device.'));
    if (settings.engine !== 'whisper') {
      cur.appendChild(row('Grade Review and Endless with', sel('strictAsr', [['either', 'Whichever is cleaner (recommended)'], ['whisper', 'Whisper only (re-reads the recording)'], ['webspeech', 'Browser speech only']]),
        'Browser speech shows your words live. Recommended: if it already matched every word, you are graded at once; otherwise Whisper re-reads the recording on your device and the transcript with fewer mistakes counts. Whisper only always waits for Whisper. If Whisper is not ready or fails, browser speech grades. New Verses (the 5-day sequence) always uses browser speech.'));
      cur.appendChild(row('Whisper model for grading', sel('strictModel', [['Xenova/whisper-base.en', 'base.en (accurate, ~75 MB)'], ['Xenova/whisper-tiny.en', 'tiny.en (faster, ~40 MB, less accurate)']])));
      cur.appendChild(h('p', { class: 'dim small', id: 'wgstat' }, whisperStatusText()));
      cur.appendChild(row('Double-check close misses with a larger model', chk('closeCheck', function (on) {
        checkState.failed = false; checkState.fails = 0; checkState.err = '';
        if (on) { checkState.crashes = 0; checkState.phase = checkReady() ? 'ready' : 'idle'; try { localStorage.setItem(CHECK_CRASH_KEY, '0'); } catch (e) {} }
        renderSettings();
      }), 'When a Review or Endless attempt is off by 1 to 5 words, whisper-small.en re-reads the recording on your device and its transcript decides. About 250 MB, downloaded once and kept; adds a few seconds on close misses only.'));
      if (settings.closeCheck !== false) {
        cur.appendChild(row('Experimental: give the double-check the verse text', sel('closeCheckPrompt', [['off', 'Off (recommended)'], ['guarded', 'Guarded (experimental, can pass real slips)']]),
          'Warning: in testing on your recordings, telling Whisper which verse to expect made it "hear" the verse when you had slipped (for example "fallen" in Romans 3:23 and "for me" in Galatians 6:14), and it cut some recitations short. Leave this off. Guarded only uses it when one word is off and another recogniser heard that word right.'));
        var ccst = h('p', { class: 'dim small', id: 'ccstat' }, checkStatusText());
        cur.appendChild(ccst);
        if (!checkReady() && checkState.phase !== 'loading' && !checkState.failed) cur.appendChild(h('div', { class: 'actions row' }, h('button', { class: 'btn', onclick: function () { warmChecker('settings', true); refreshCheckStatus(); } }, 'Download now')));
        setTimeout(refreshCheckStatus, 0);
      }
    }
    cur.appendChild(row('Whisper model', sel('whisperModel', [['Xenova/whisper-tiny.en', 'tiny.en (fast, ~40 MB)'], ['Xenova/whisper-base.en', 'base.en (more accurate, ~75 MB)']])));
    var st = h('span', { class: 'dim small', id: 'wstat' });
    cur.appendChild(h('div', { class: 'actions row' }, h('button', { class: 'btn', onclick: function () {
      st.textContent = 'Loading…';
      Speech.preloadWhisper(settings.whisperModel, function (p) { st.textContent = 'Loading model… ' + (p && p.progress != null ? Math.round(p.progress) + '%' : (p && p.status) || ''); })
        .then(function () { st.textContent = 'Whisper model ready ✓'; }, function (e) { st.textContent = 'Failed: ' + (e && e.message || e) + ' (needs internet the first time)'; });
    } }, 'Preload Whisper model'), st));
    cur.appendChild(row('Silence that ends a recitation (ms)', num('silenceMs', 600, 5000, 100)));
    cur.appendChild(row('Auto-start listening on next card', chk('autoListen')));
    cur.appendChild(row('Auto-advance delay after a pass (ms)', num('autoAdvanceMs', 0, 6000, 100), '0 waits for Next card. Misses always wait for a tap. Does not apply to New Verses reps, which still move on by themselves after a pass.'));
    cur.appendChild(row('Language', sel('lang', [['en-US', 'English (US)'], ['en-GB', 'English (UK)']]), 'English only in v1.'));

    group('Grading');
    cur.appendChild(row('Block phase: min word match (0–1)', num('simMin', 0.3, 0.95, 0.05)));
    cur.appendChild(row('Block phase: min length ratio', num('lenMin', 0.4, 1, 0.05)));
    cur.appendChild(row('Block phase: max length ratio', num('lenMax', 1, 2, 0.05)));
    cur.appendChild(row('Correct repeats required after a miss', sel('correctRepeats', [[2, '2'], [3, '3']])));
    cur.appendChild(row('Block-phase card order', sel('blockMode', [['stay', 'Stay on one verse until its day is done'], ['cycle', 'Cycle between verses each rep']])));

    group('Sound');
    cur.appendChild(row('Play a sound on pass / fail', chk('sound')));

    group('Demo mode');
    cur.appendChild(h('p', { class: 'dim small' },
      isDemo() ? ('Demo is ON. App date: ' + today() + (settings.demoDayOffset ? ' (shifted +' + settings.demoDayOffset + ' days)' : '') +
        '. The 8 Philippians cards are hardcoded into different stages (2:3 day 1, 2:4 day 3, 2:5 day 5, 2:6 daily, 2:7 weekly, 2:8 monthly, 2:9 For life, 2:10 failure recovery). Every required count is 1, so you can walk through all 8 cards in a row. Your real progress is stored separately and is not changed.')
        : 'Demo mode is off. Turning it on reseeds a separate 8-card deck so you can try every stage immediately, without touching your real progress. Every required count is 1 (not 25 or 3).'));
    cur.appendChild(h('div', { class: 'actions row' },
      isDemo()
        ? [h('button', { class: 'btn', onclick: function () { setDemoMode(false); } }, 'Exit demo (back to real progress)'),
           h('button', { class: 'btn primary', onclick: function () { if (confirm('Reseed the demo deck to the hardcoded stages? The demo log is kept.')) setDemoMode(true, true); } }, 'Reset demo deck')]
        : h('button', { class: 'btn primary', onclick: function () { setDemoMode(true, true); } }, 'Enter Demo mode')));
    if (isDemo()) {
      cur.appendChild(h('div', { class: 'actions row' },
        h('button', { class: 'btn', onclick: function () { settings.demoDayOffset = (settings.demoDayOffset || 0) + 1; saveSettings(); syncAll(); renderSettings(); toast('Demo date ' + today()); } }, '+1 day'),
        h('button', { class: 'btn', onclick: function () { settings.demoDayOffset = (settings.demoDayOffset || 0) + 7; saveSettings(); syncAll(); renderSettings(); toast('Demo date ' + today()); } }, '+7 days'),
        h('button', { class: 'btn', onclick: function () { settings.demoDayOffset = (settings.demoDayOffset || 0) + 60; saveSettings(); syncAll(); renderSettings(); toast('Demo date ' + today()); } }, '+60 days'),
        h('button', { class: 'btn', onclick: function () { settings.demoDayOffset = 0; saveSettings(); renderSettings(); toast('Demo date reset'); } }, 'Reset demo date')));
    }
    group('Memorized library');
    cur.appendChild(h('p', { class: 'dim small' }, 'Your already-memorized verses are kept in Long Term review. This import only adds missing verses and removes unused placeholder seeds; it does not reset progress you already have.'));
    cur.appendChild(h('div', { class: 'actions row' },
      h('button', { class: 'btn', onclick: function () {
        if (isDemo()) { toast('Exit demo first to update your real verses.'); return; }
        if (!confirm('Re-run the library import? Missing verses will be added and placeholder Philippians seeds removed. Progress on verses already in the app is kept.')) return;
        var imported = applyLibraryImport(cards, today());
        cards = imported.cards; quietly(saveCards); study.cardId = null;
        toast(imported.changed ? ('Library updated: ' + imported.added + ' added, ' + imported.removed + ' placeholders removed.') : 'Library already up to date.');
        renderSettings();
      } }, 'Re-run library import')));

    group('Debug log');
    cur.appendChild(h('p', { class: 'dim small' }, 'Every recite attempt is saved on this phone with what was heard, how it was graded and why, so the grading can be checked later. Nothing leaves this phone unless you export it or sign in to sync (below).'));
    cur.appendChild(row('Save audio clips for debugging', chk('saveClips', function (on) { if (on) { clipState.off = false; clipState.reason = ''; } renderSettings(); }), 'A short clip of each spoken attempt, kept for the newest 14 days or 300 clips.'));
    if (settings.saveClips !== false && clipState.off && settings.engine !== 'whisper') {
      cur.appendChild(h('p', { class: 'dim small', id: 'clipoff' }, 'Audio clips are paused for now because recording seemed to interfere with listening (' + clipState.reason + '). Attempts are still logged. Turn the switch off and on to try again.'));
    }
    var dstat = h('p', { class: 'dim small', id: 'dbgstats' }, 'Counting…');
    var dmsg = h('p', { class: 'dim small', id: 'dbgmsg', 'aria-live': 'polite' });
    var dready = h('div', { class: 'actions row', id: 'dbgready' });
    cur.appendChild(dstat);
    cur.appendChild(h('div', { class: 'actions row' },
      h('button', { class: 'btn primary', id: 'dbgexport', onclick: function () { exportDebug(dmsg, dready); } }, 'Export log + audio'),
      h('button', { class: 'btn danger', id: 'dbgclear', onclick: function () {
        if (!confirm('Delete every saved debug record and audio clip from this phone?')) return;
        DebugLog.clear().then(function () { dready.textContent = ''; dmsg.textContent = 'Debug log cleared.'; refreshDebugStats(dstat); });
      } }, 'Clear debug log')));
    cur.appendChild(dmsg); cur.appendChild(dready);
    refreshDebugStats(dstat);
    DebugLog.prune();

    // sm-v26.1: test-only rrweb session recording (default off)
    cur.appendChild(row('Record sessions for debugging', chk('recordSessions', function (on) { if (!on) endStudySession('setting-off'); renderSettings(); }),
      'Test only. Records the screen of each Endless session (no audio, no mic) with a marker for every verse and attempt, linked by id to the audio clips above. Takes effect the next time you start Endless. Kept on this phone for 14 days or 300 recordings (and at most ~150 MB).'));
    var rstat = h('p', { class: 'dim small', id: 'recstats' }, 'Counting…');
    var rmsg = h('p', { class: 'dim small', id: 'recmsg', 'aria-live': 'polite' });
    var rready = h('div', { class: 'actions row', id: 'recready' });
    cur.appendChild(rstat);
    cur.appendChild(h('div', { class: 'actions row' },
      h('button', { class: 'btn primary', id: 'recexport', onclick: function () { exportRecordings(rmsg, rready); } }, 'Export session recordings'),
      h('button', { class: 'btn danger', id: 'recclear', onclick: function () {
        if (!confirm('Delete every saved session recording from this phone?')) return;
        SessionRec.clear().then(function () { rready.textContent = ''; rmsg.textContent = 'Session recordings cleared.'; refreshRecStats(rstat); });
      } }, 'Clear recordings')));
    cur.appendChild(rmsg); cur.appendChild(rready);
    refreshRecStats(rstat);
    SessionRec.prune();

    group('Sync & backup');
    var cloudBox = h('div', { id: 'cloudbox' });
    cur.appendChild(cloudBox);
    renderCloud(cloudBox);
    if (cloudOff) cloudOff();
    cloudOff = window.Cloud ? window.Cloud.onChange(function () { if (!document.body.contains(cloudBox)) { if (cloudOff) cloudOff(); cloudOff = null; return; } renderCloud(cloudBox); }) : null;

    group('Data');
    cur.appendChild(h('div', { class: 'actions row' }, h('button', { class: 'btn danger', onclick: function () {
      if (confirm('Erase ALL local data (verses, progress, log, settings)?')) { Store.clearAll(); Promise.all([DebugLog.clear(), window.SessionRec ? SessionRec.clear() : null]).then(function () { location.reload(); }); } } }, 'Erase all data')));

    group('About & method');
    cur.appendChild(h('div', { class: 'about' },
      h('p', null, 'Follows Chris Brauns’s “', h('a', { href: 'https://chrisbrauns.com/2015/11/system-long-term-scripture-memorization/', target: '_blank', rel: 'noopener' }, 'The System I Use for Long Term Scripture Memorization'), '” (Nov 2015).'),
      h('p', null, h('b', null, 'Repeat to remember: '), 'say the verse aloud 25 / 20 / 15 / 10 / 5 times on five consecutive days (75 total), tallying each rep. Graded loosely: the right verse, roughly the right length.'),
      h('p', null, h('b', null, 'Review to retain: '), 'then review on a “3×5 card” — daily (60 days), weekly (to one year), monthly (3 years), then a few times a year for life. Graded strictly, word for word.'),
      h('p', null, h('b', null, 'Mistakes: '), 'a miss is corrected and then repeated correctly several times; two misses in a row (or tapping “really struggling”) re-runs the 5-day sequence.'),
      h('details', null, h('summary', null, 'Judgment calls where the article is vague'), h('ul', null,
        h('li', null, 'Daily review = 60 days (article: 45–60); monthly = 3 years (2–3); “2–3 times a year” = every 120 days.'),
        h('li', null, 'Stages are measured in days since entering review: daily 0–59, weekly 60–424, monthly 425–1519, then every 120 days.'),
        h('li', null, 'A day of block reps is never skipped: an unfinished day continues next time; the next day opens only on a new calendar day. Finishing day 5 moves the card to review immediately (first review the next day).'),
        h('li', null, 'Failed block attempts (wrong verse/length) don’t count toward the tally.'),
        h('li', null, 'Review miss: due again tomorrow; if the verse was past the daily stage it drops back to the daily stage; the correct repeats are graded strictly but never change the schedule.'),
        h('li', null, 'The verse text is hidden while you recite (including day 1). Use Hint for first letters or the full verse. After a review miss the word-diff shows inline for a few seconds; the correct repeats that follow show first letters as a cue.'),
        h('li', null, 'A session runs itself: Begin starts the mic, every pass is a tone plus a pencil mark in the tally row (green new verse, ochre review) and the next verse follows with no taps. Misses are not tallied. Pause holds the mic; Stop ends the session. A miss keeps the usual rule: due tomorrow, then the correct repeats come straight back, hands-free.'),
        h('li', null, 'When the day’s queue is done, Endless review keeps serving long-term verses with no cap. Attempts are logged and may count toward a streak day, but they never change due dates, review counts, or day-complete logic. Stop returns you to Today.'),

        h('li', null, 'Demo mode keeps a separate card deck and log. Turning it on (or Reset, or a demo-version change) reseeds Philippians 2:3–10 into hardcoded stages. Every required count is 1, and finishing a card jumps to the next due card. Audio plays a short chime on pass and a lower tone on fail.'))),
      h('p', { class: 'dim small' }, 'The memorized library and the optional demo verses use ESV® Bible text, © 2001 Crossway, and four early verses in NIV®, © Biblica, included for personal use only — not for redistribution. Add other verses by pasting your own text. English only in v1. All data stays on this device (localStorage).')));
  }

  // ---------- tabs ----------
  function setTab() {
    if (!signedIn()) { renderGate(); return; }
    Array.prototype.forEach.call(document.querySelectorAll('#tabs button'), function (b) { var on = b.getAttribute('data-tab') === tab; b.classList.toggle('on', on); if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
    if (tab !== 'study') {
      endStudySession('left-today-tab');
      if (study.sess) { study.sess.cancel(); study.sess = null; if (study.mode === 'listening') study.mode = 'idle'; }
      if (study.endless) bookmarkEndless(study.cardId, !!study.result);
      if (study.result && !study.result.committed) { settlePending(); study.mode = 'idle'; }
      Speech.releaseStream(); clearTimeout(study.timer); study.inSession = false; study.paused = false;
      if (study.endless) { study.endless = false; study.endlessSeen = []; study.cardId = null; study.correction = null; study.result = null; study.mode = 'idle'; }
    }
    window.scrollTo(0, 0);
    if (tab === 'study') {
      syncAll();
      if (!study.cardId || !cardById(study.cardId)) { var n = pickNext(); study.cardId = n ? n.id : null; }
      renderStudy();
    } else {
      if (tab === 'verses') renderVerses();
      else if (tab === 'log') renderLog();
      else renderSettings();
      applyChrome();
    }
    if (study.pendingReload && !isSession()) { study.pendingReload = false; location.reload(); }
  }
  Array.prototype.forEach.call(document.querySelectorAll('#tabs button'), function (b) {
    b.addEventListener('click', function () { tab = b.getAttribute('data-tab'); setTab(); });
  });
  document.addEventListener('visibilitychange', function () { if (!document.hidden && tab === 'study' && study.mode === 'idle') { syncAll(); setTab(); if (isSession() && currentCard()) listenSoon(400); } });

  // ---------- boot ----------
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    var swRefreshing = false;
    function reloadIfIdle() {
      if (swRefreshing) return;
      if (typeof isSession === 'function' && isSession()) { study.pendingReload = true; return; }
      swRefreshing = true; location.reload();
    }
    navigator.serviceWorker.register('sw.js').then(function (reg) { try { reg.update(); } catch (e) {} }).catch(function (e) { console.warn('SW registration failed', e); });
    navigator.serviceWorker.addEventListener('controllerchange', reloadIfIdle);
  }
  // test hook (harmless): lets headless tests drive the app without a microphone
  window.__sm = {
    gradeAttempt: function (t) { return gradeAttempt(t, 'typed'); },
    state: function () { return { cards: cards, log: log, study: study, settings: settings, demo: isDemo(), gated: !signedIn(), uid: Store.userId && Store.userId() }; },
    // 'study' opens the focused recite session for the current card; goToday() shows the Today screen instead
    setTab: function (t) { tab = t; if (t === 'study') study.inSession = true; setTab(); },
    goToday: function () { if (study.endless) { bookmarkEndless(study.cardId, !!study.result); study.endless = false; study.endlessSeen = []; study.cardId = null; } tab = 'study'; study.inSession = false; study.mode = 'idle'; study.result = null; setTab(); },
    nextPressed: nextPressed, toggleOverride: toggleOverride,
    setDemoMode: setDemoMode, playGradeSound: playGradeSound,
    startEndless: startEndless, stopEndless: stopEndless,
    endlessResume: function () { return Store.loadEndlessResume(isDemo()); },
    endlessResumeMeta: function () { return Store.loadEndlessResumeMeta ? Store.loadEndlessResumeMeta() : null; },
    remoteResume: function (m) { remoteResume(m); return study.cardId; },
    debug: {
      clipState: clipState, whisperState: whisperState, fakeWhisper: function (fn) { asrStub = fn || null; whisperState.failed = false; whisperState.fails = 0; }, fakeChecker: function (fn) { checkStub = fn || null; checkState.failed = false; checkState.fails = 0; checkState.phase = fn ? 'ready' : 'idle'; }, checkState: checkState,
      suspect: noteClipSuspect, version: APP_VERSION, lastError: function () { return DebugLog.lastError(); },
      buildExport: function () { return DebugLog.buildExport(exportMeta()); },
      exportRecordings: function () { var m = document.createElement('p'), r = document.createElement('div'); return exportRecordings(m, r).then(function (x) { return { msg: m.textContent, count: x && x.count, name: x && x.name, bytes: x && x.bytes }; }); },
      exportDebug: function () { var m = document.createElement('p'), r = document.createElement('div'); return exportDebug(m, r).then(function () { return m.textContent; }); }
    }
  };
  if (signedIn()) {
    Store.setUser(Cloud.state().uid);
    Store.adoptLegacy(Cloud.state().uid);
    if (window.DebugLog && DebugLog.useUser) DebugLog.useUser(Cloud.state().uid);
    if (window.SessionRec) SessionRec.useUser(Cloud.state().uid);
    hydrateDeck();
    gated = false;
    document.body.classList.remove('gated');
    var tabsEl = document.getElementById('tabs');
    if (tabsEl) tabsEl.hidden = false;
    DebugLog.prune();
    if (window.SessionRec) SessionRec.prune();
    setTab();
    if (window.Cloud) {
      window.Cloud.attach({
        today: today,
        getCards: function () { return isDemo() ? null : cards; },
        setCards: function (next) { if (isDemo()) return; cards = next; Store.saveCards(cards, false); },
        changed: function () { if (tab !== 'settings' && study.mode === 'idle' && !study.result) setTab(); },
        isDemo: isDemo, resumeChanged: remoteResume
      });
      window.Cloud.onChange(function (s) { if (s.status !== 'signedIn') location.reload(); });
    }
    if (!window.__smNoPreload) setTimeout(function () { try { preloadGradingModel(false); } catch (e) {} }, 4000);
  } else {
    renderGate();
  }
})();
