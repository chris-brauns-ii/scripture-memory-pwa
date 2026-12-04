/* app.js — UI + glue. Grading lives in grading.js, scheduling in scheduler.js (both pure & unit-tested). */
(function () {
  'use strict';
  var G = Grading, S = Scheduler;

  // ---------- state ----------
  var settings = Store.loadSettings();
  function isDemo() { return !!settings.demoMode; }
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
  var cards = Store.loadCards(isDemo());
  var log = Store.loadLog(isDemo());
  if (isDemo() && (!cards || !cards.length || settings.demoSeedVersion !== S.DEMO_SEED_VERSION)) {
    cards = S.demoSpread(window.SEED_VERSES, today(), schedCfg());
    Store.saveCards(cards, true);
    settings.demoSeedVersion = S.DEMO_SEED_VERSION;
    Store.saveSettings(settings);
  } else if (!isDemo()) {
    var imported = applyLibraryImport(cards, today());
    if (!cards || !cards.length || imported.changed) {
      cards = imported.cards;
      Store.saveCards(cards, false);
    }
  }
  var tab = 'study';
  var view = document.getElementById('view');

  function saveCards() { Store.saveCards(cards, isDemo()); }
  function saveLog() { Store.saveLog(log, isDemo()); }
  function saveSettings() { Store.saveSettings(settings); }
  function cardById(id) { return cards.filter(function (c) { return c.id === id; })[0]; }
  function replaceCard(c) { cards = cards.map(function (x) { return x.id === c.id ? c : x; }); saveCards(); }
  function syncAll() {
    var t = today(), cfg = schedCfg(), changed = false;
    cards = cards.map(function (c) { var n = S.syncBlock(c, t, cfg); if (n.blockDay !== c.blockDay) changed = true; return n; });
    if (changed) saveCards();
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
        Store.saveCards(cards, false);
      }
      log = Store.loadLog(false);
    }
    saveSettings();
    study.cardId = null; study.lastCardId = null; study.correction = null; study.free = false; study.result = null; study.mode = 'idle'; study.inSession = false; study.endless = false; study.endlessSeen = [];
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
  var REVIEW_PASS_HOLD_MS = 800;

  function listenSoon(ms) {
    clearTimeout(study.timer);
    if (!settings.autoListen || !canListen() || tab !== 'study') return;
    study.timer = setTimeout(function () {
      if (study.mode === 'idle' && tab === 'study') startListening();
    }, ms == null ? LISTEN_GAP_MS : ms);
  }

  function mdy(d) {
    return (d.getMonth() + 1) + '-' + d.getDate() + '-' + String(d.getFullYear()).slice(-2);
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
  function tallyDayRow(date, pass, fail, pulseLast) {
    var parts = [];
    if (pass) parts.push(pass + ' correct');
    if (fail) parts.push(fail + (fail === 1 ? ' miss' : ' misses'));
    return h('div', { class: 'tally-day', 'aria-label': date + (parts.length ? ', ' + parts.join(', ') : ', no marks') },
      h('span', { class: 'tally-date' }, date),
      tallyMarks(pass, fail, pulseLast));
  }
  function todayCountsFor(card) {
    var day = mdy(new Date()), pass = 0, fail = 0;
    if (card) log.forEach(function (e) {
      if ((e.cardId && e.cardId === card.id) || (!e.cardId && e.ref === card.ref)) {
        if (mdy(new Date(e.ts)) === day) { if (e.grade === 'pass') pass++; else fail++; }
      }
    });
    return { date: day, pass: pass, fail: fail };
  }
  function liveTally(card) {
    var c = todayCountsFor(card);
    var pulse = study.tallyPulse && (Date.now() - study.tallyPulse < 700);
    return h('div', { class: 'tally-live' }, tallyDayRow(c.date, c.pass, c.fail, pulse));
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
      if (e.grade === 'pass') g.days[day].pass++; else g.days[day].fail++;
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
    endless: false, endlessSeen: [] };

  function dueCards() { var t = today(), cfg = schedCfg(); return cards.filter(function (c) { return S.isDue(c, t, cfg); }); }
  function longTermCards() {
    var t = today(), cfg = schedCfg();
    return cards.filter(function (c) { return S.isLongTermReview(c, t, cfg); });
  }
  function pickEndlessNext() {
    var r = S.pickEndless(cards, study.endlessSeen || [], study.lastCardId, today(), schedCfg());
    if (r.resetSeen) study.endlessSeen = [];
    return r.card;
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
    if (!next) study.inSession = false;
    if (next && S.inRecovery(next) && !study.correction) {
      study.correction = { needed: next.pendingCorrection.needed, done: next.pendingCorrection.done };
    }
    if (tab === 'study') renderStudy();
    if (next && settings.autoListen && !opts.noListen && tab === 'study' && canListen()) {
      listenSoon(LISTEN_GAP_MS);
    }
  }

  function canListen() { return settings.engine === 'whisper' ? Speech.whisperSupported : Speech.webSpeechSupported; }

  function startListening() {
    var card = currentCard(); if (!card || study.mode !== 'idle') return;
    unlockAudio(); study.inSession = true;
    if (!canListen()) { study.typed = true; study.msg = 'Speech recognition is not available in this browser — type the verse instead.'; renderStudy(); return; }
    clearTimeout(study.timer);
    study.mode = 'listening'; study.interim = ''; study.msg = ''; study.banner = '';
    study.sess = Speech.listen({
      engine: settings.engine, lang: settings.lang, silenceMs: settings.silenceMs, model: settings.whisperModel,
      onInterim: function (t) { study.interim = t; var n = document.getElementById('interim'); if (n) n.textContent = t || '…'; },
      onState: function (s, p) {
        if (s === 'model') {
          var pr = p && p.progress != null ? Math.round(p.progress) + '%' : (p && p.status) || '';
          study.modelMsg = 'Loading Whisper model… ' + pr; var n = document.getElementById('modelmsg'); if (n) n.textContent = study.modelMsg;
        } else if (s === 'transcribing') { study.modelMsg = 'Transcribing…'; var n2 = document.getElementById('modelmsg'); if (n2) n2.textContent = study.modelMsg; }
        else if (s === 'listening') { study.modelMsg = ''; var n3 = document.getElementById('modelmsg'); if (n3) n3.textContent = ''; }
      },
      onDone: function (text, reason) {
        study.sess = null;
        if (!text) { study.mode = 'idle'; study.msg = reason === 'no-speech' ? "I didn't hear anything. Tap the mic and try again." : 'No words recognised. Try again.'; renderStudy(); return; }
        gradeAttempt(text, settings.engine);
      },
      onError: function (m) { study.sess = null; study.mode = 'idle'; study.typed = true; study.msg = m; renderStudy(); }
    });
    renderStudy();
  }

  function stopListening() { if (study.sess) study.sess.stop(); }

  function logAttempt(e) {
    log.push(e); saveLog();
  }

  function gradeAttempt(text, via) {
    unlockAudio();
    if (study.sess) { study.sess.cancel(); study.sess = null; }
    var card = currentCard(); if (!card) return;
    var t = today();
    study.inSession = true;
    var kind = study.endless ? 'endless' : study.free ? 'practice' : study.correction ? 'correction' : card.phase === 'block' ? 'block' : 'review';
    study.mode = 'result';
    if (kind === 'block') {
      var g = G.gradeLoose(text, card.text, settings);
      var out = S.recordBlockRep(card, t, g.pass, schedCfg());
      replaceCard(out.card);
      playGradeSound(g.pass);
      logAttempt({ ts: nowIso(), cardId: card.id, ref: card.ref, phase: 'block', transcript: text, grade: g.pass ? 'pass' : 'fail',
        errors: 0, overridden: [], detail: 'day ' + card.blockDay + ' rep ' + out.card.blockReps + '/' + S.blockTarget(out.card, schedCfg()) +
          ' sim ' + g.similarity + ' len ' + g.lengthRatio + (g.reasons.length ? ' (' + g.reasons.join('; ') + ')' : ''), via: via });
      study.tallyPulse = Date.now();
      study.hint = 0;
      if (g.pass) {
        study.result = null;
        study.mode = 'idle';
        if (out.graduated) {
          toast(card.ref + ' finished the 5-day sequence (75 reps) and moves to daily review.', 2500);
          advance();
        } else if (out.dayComplete) {
          toast('Day ' + card.blockDay + ' complete for ' + card.ref + '. Day ' + (card.blockDay + 1) + ' (' + schedCfg().blockTargets[card.blockDay] + ' reps) opens tomorrow.', 2500);
          advance();
        } else {
          renderStudy();
          listenSoon(LISTEN_GAP_MS);
        }
      } else {
        study.mode = 'result';
        study.result = { kind: kind, text: text, loose: g, out: out, committed: true, day: card.blockDay };
        renderStudy();
      }
      return;
    }
    var d = G.gradeStrict(text, card.text, []);
    study.result = { kind: kind, text: text, diff: d, overridden: [], committed: false, via: via, peeked: study.hint >= 2 };
    playGradeSound(d.pass);
    renderStudy();
    if (d.pass) study.timer = setTimeout(function () { if (study.mode === 'result') nextPressed(); }, REVIEW_PASS_HOLD_MS);
  }

  function currentSummary() { var r = study.result; return G.summarize(r.diff.ops, r.overridden); }

  function toggleOverride(id) {
    var r = study.result; if (!r || r.committed) return;
    clearTimeout(study.timer);
    var before = currentSummary().pass;
    var i = r.overridden.indexOf(id);
    if (i >= 0) r.overridden.splice(i, 1); else r.overridden.push(id);
    var after = currentSummary().pass;
    if (before !== after) playGradeSound(after);
    renderStudy();
    if (after && !before) {
      study.timer = setTimeout(function () { if (study.mode === 'result') nextPressed(); }, REVIEW_PASS_HOLD_MS);
    }
  }

  function commitResult() {
    var r = study.result, card = currentCard();
    if (!r || r.committed || !card) return;
    r.committed = true;
    var sum = currentSummary(), pass = sum.pass, t = today();
    var ovWords = r.diff.ops.filter(function (o) { return r.overridden.indexOf(o.id) >= 0; })
      .map(function (o) { return (o.target || o.heard) + (o.heard && o.target && o.heard !== o.target ? ' (heard "' + o.heard + '")' : ''); });
    var detail = 'missed ' + sum.missed + ', extra ' + sum.extra + ', swapped ' + sum.sub + (r.peeked ? ', peeked' : '');
    if (r.kind === 'review') {
      var out = S.recordReview(card, t, pass, schedCfg());
      replaceCard(out.card);
      r.sched = out;
      if (!pass && !out.backToBlock && out.card.pendingCorrection) {
        study.correction = { needed: out.card.pendingCorrection.needed, done: out.card.pendingCorrection.done };
      }
      if (out.backToBlock) { study.correction = null; toast('Two misses in a row — ' + card.ref + ' goes back to the 5-day sequence (day 1).', 4000); }
      detail += pass ? '; next due ' + out.card.due + ' (' + out.stage + ', +' + out.intervalDays + 'd)' : (out.backToBlock ? '; back to block day 1' : '; reset to daily, due ' + out.card.due);
    } else if (r.kind === 'correction') {
      var cout = S.recordCorrection(card, pass);
      replaceCard(cout.card);
      if (cout.finished) { study.correction = null; r.corrDone = true; }
      else if (cout.card.pendingCorrection) study.correction = { needed: cout.card.pendingCorrection.needed, done: cout.card.pendingCorrection.done };
    }
    if (r.kind === 'endless') detail += '; endless (schedule unchanged)';
    logAttempt({ ts: nowIso(), cardId: card.id, ref: card.ref, phase: r.kind, transcript: r.text, grade: pass ? 'pass' : 'fail',
      errors: sum.errors, overridden: ovWords, detail: detail, via: r.via });
  }

  function nextPressed() {
    clearTimeout(study.timer);
    var r = study.result;
    if (r && !r.committed) commitResult();
    study.banner = study.banner; // keep banner into next card
    advance();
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
    cross: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17"/></svg>'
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
    study.inSession = true;
    if (tab !== 'study') { tab = 'study'; setTab(); } else renderStudy();
  }
  function beginSession() { study.inSession = true; study.msg = ''; renderStudy(); window.scrollTo(0, 0); }
  function startEndless() {
    if (!longTermCards().length) { toast('No long-term verses to review.'); return; }
    study.endless = true;
    study.endlessSeen = [];
    study.free = false;
    study.correction = null;
    study.cardId = null;
    study.lastCardId = null;
    study.msg = '';
    var next = pickEndlessNext();
    if (!next) { study.endless = false; toast('No long-term verses to review.'); return; }
    study.cardId = next.id;
    resetCardUi();
    study.inSession = true;
    tab = 'study';
    setTab();
    window.scrollTo(0, 0);
  }
  function stopEndless() {
    if (study.sess) { study.sess.cancel(); study.sess = null; }
    clearTimeout(study.timer); Speech.releaseStream();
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
    clearTimeout(study.timer); Speech.releaseStream();
    if (study.mode === 'listening') study.mode = 'idle';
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
    clear(view);
    var card = currentCard();
    if (isSession() && !card) study.inSession = false;
    if (isSession() && card) renderSession(card); else renderToday(card);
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
    view.appendChild(mast('Scripture', prettyDate(new Date())));

    if (!card) {
      var upcoming = cards.filter(function (c) { return c.phase === 'review'; }).map(function (c) { return c.due; })
        .concat(cards.filter(function (c) { return c.phase === 'block'; }).map(function (c) { return S.addDays(c.blockDate, 1); })).sort();
      var canEndless = longTermCards().length > 0;
      view.appendChild(h('article', { class: 'hero done' },
        h('h3', { class: 'ref' }, cards.length ? 'All done for today' : 'No verses yet'),
        cards.length ? h('p', { class: 'detail' }, 'Next verses are due ' + (upcoming[0] ? (upcoming[0] <= t ? 'now' : 'on ' + upcoming[0]) : 'later') + '.' + (canEndless ? ' You can keep going with long-term verses without changing their due dates.' : '')) : h('p', { class: 'detail' }, 'Add a verse in the Verses tab.'),
        canEndless ? h('button', { class: 'btn primary big begin', onclick: startEndless, 'aria-label': 'Start endless review' }, 'Endless review') : (cards.length ? h('button', { class: 'btn', onclick: function () { tab = 'verses'; setTab(); } }, 'Practice') : null)));
    } else {
      var d = S.describe(card, t, cfg), inBlock = card.phase === 'block' && !study.free;
      view.appendChild(h('article', { class: 'hero ' + (d.stage === 'recovery' ? 'rec' : card.phase) },
        h('p', { class: 'stage' }, study.free ? 'Free practice, ' + d.label : d.label),
        refHeading(card.ref, 'h3'),
        inBlock ? dayPips(card, cfg) : null,
        h('button', { class: 'btn primary big begin', onclick: beginSession, 'aria-label': 'Begin ' + card.ref }, 'Begin')));
    }
    view.appendChild(renderPathBar(card));
    if (isDemo()) view.appendChild(renderDemoDeck());
    else view.appendChild(h('div', { class: 'demo-cta' },
      h('button', { class: 'btn', onclick: function () { setDemoMode(true, true); } }, 'Demo')));
  }

  function renderSession(card) {
    var t = today(), cfg = schedCfg(), d = S.describe(card, t, cfg);
    var inBlock = card.phase === 'block' && !study.free;
    var prevMode = study.shownMode; study.shownMode = study.mode;
    // Never show the verse while the mic is listening. Otherwise: hint if requested; or the full text during
    // failure-recovery repeats (so you can correct it). After a miss the diff below carries the full text.
    var resting = study.mode !== 'listening' && study.mode !== 'result';
    var showText = resting && (study.hint >= 2 || !!study.correction);
    var showHint = resting && !showText && study.hint === 1;
    var s = h('section', { class: 'session' });
    s.appendChild(h('div', { class: 's-top' },
      study.mode === 'result' ? h('span', { class: 's-sp' }) : h('button', { class: 's-close', onclick: closeSession, 'aria-label': study.endless ? 'Stop endless review' : 'Close session' }, study.endless ? 'Stop' : 'Close'),
      isDemo() ? h('span', { class: 'demo-flag' }, 'Demo') : h('span', { class: 'mast-meta' }, study.endless ? 'Endless review' : study.free ? 'Free practice' : PATH_STAGES[pathRank(card, t, cfg)].label)));
    s.appendChild(refHeading(card.ref, 'h2'));
    s.appendChild(h('p', { class: 's-stage' }, study.endless ? 'Endless review. Due dates stay as they are.' : study.free ? 'Free practice, ' + d.label : d.label));
    if (study.banner) s.appendChild(h('div', { class: 'banner', role: 'status', onclick: function () { study.banner = ''; renderStudy(); } }, study.banner));

    if (inBlock) {
      if (resting || study.mode === 'result') s.appendChild(h('div', { class: 'tally' }, dayPips(card, cfg), h('p', { class: 'tallytxt' }, tallyLine(card, cfg))));
      s.appendChild(liveTally(card));
    }

    if (resting) {
      if (!inBlock && card.phase === 'review' && !study.free && !study.endless) s.appendChild(h('p', { class: 'tallytxt' }, 'Word for word. ' + d.detail.replace(' · ', ', ')));
      if (study.endless) s.appendChild(h('p', { class: 'tallytxt' }, 'Word for word. This does not change the due date.'));
      if (study.correction) s.appendChild(h('p', { class: 'corr' }, 'Say it correctly ' + study.correction.needed + (study.correction.needed === 1 ? ' time: ' : ' times: ') + study.correction.done + ' / ' + study.correction.needed));
      if (showText) s.appendChild(h('p', { class: 'verse' }, card.text));
      else if (showHint) s.appendChild(h('p', { class: 'verse hint' }, G.firstLetterHint(card.text)));
      else s.appendChild(h('p', { class: 'verse dim prompt' }, 'Recite from memory.'));
    }

    if (study.mode === 'listening') {
      s.appendChild(h('div', { class: 'stage-orb live' }, h('span', { class: 'halo', 'aria-hidden': 'true' }), h('div', { class: 'orb live', 'aria-hidden': 'true' }, icon('mic'))));
      s.appendChild(h('p', { class: 'listen-label' }, 'Listening'));
      s.appendChild(h('p', { id: 'modelmsg', class: 'modelmsg' }, study.modelMsg));
      s.appendChild(h('p', { id: 'interim', class: 'interim' }, study.interim || 'Recite aloud when you are ready.'));
      s.appendChild(h('div', { class: 'actions' }, h('button', { class: 'btn primary big', onclick: stopListening }, 'Done')));
    } else if (study.mode === 'result' && study.result) {
      renderResult(card, s);
    } else {
      if (study.msg) s.appendChild(h('p', { class: 'msg', role: 'alert' }, study.msg));
      s.appendChild(h('div', { class: 'stage-orb' }, h('span', { class: 'halo', 'aria-hidden': 'true' }),
        h('button', { class: 'btn mic orb', onclick: startListening, disabled: !canListen() && !study.typed, 'aria-label': 'Tap to recite' },
          icon('mic'), h('span', { class: 'orb-label' }, 'Tap to recite'))));
      var row = h('div', { class: 'actions row quiet' },
        h('button', { class: 'btn', onclick: function () { study.hint = Math.min(2, study.hint + 1); renderStudy(); } }, study.hint === 0 ? 'Hint' : study.hint === 1 ? 'Show verse' : 'Verse shown'),
        h('button', { class: 'btn', onclick: function () { study.typed = !study.typed; renderStudy(); } }, study.typed ? 'Hide typing' : 'Type it'),
        study.endless ? h('button', { class: 'btn', onclick: function () { advance({ noListen: true }); } }, 'Skip') :
        study.free ? h('button', { class: 'btn', onclick: function () { study.free = false; advance({ noListen: true }); } }, 'End practice') :
          h('button', { class: 'btn', onclick: function () { var n = dueCards().length; if (n > 1) { study.correction = null; advance({ noListen: true }); } else toast('No other cards are due.'); } }, 'Skip'));
      s.appendChild(row);
      if (study.typed || !canListen()) {
        var ta = h('textarea', { id: 'typed', rows: 3, placeholder: 'Type the verse from memory…', autocapitalize: 'off', spellcheck: 'false', 'aria-label': 'Type the verse from memory' });
        s.appendChild(h('div', { class: 'typed' }, ta, h('button', { class: 'btn primary', onclick: function () { var v = ta.value.trim(); if (v) gradeAttempt(v, 'typed'); } }, 'Grade')));
      }
      if (card.phase === 'review' && !study.free && !study.endless) s.appendChild(h('div', { class: 'actions row small' },
        h('button', { class: 'link', onclick: function () { restartSequence(card); } }, 'Really struggling? Restart the 5-day sequence')));
    }
    s.appendChild(h('p', { class: 'foot' }, card.translation === 'ESV' ? 'ESV® Bible text © 2001 Crossway. Personal use only.' : ''));
    view.appendChild(s);
    if (prevMode !== study.mode) window.scrollTo(0, 0);
  }

  function renderDiff(r) {
    var reveal = !r.revealed; r.revealed = true;
    var wrap = h('p', { class: 'diff' + (reveal ? ' reveal' : '') }), n = 0;
    r.diff.ops.forEach(function (o) {
      var ov = r.overridden.indexOf(o.id) >= 0, st = 'animation-delay:' + Math.min(n++, 34) * 38 + 'ms';
      if (o.type === 'match') { wrap.appendChild(h('span', { class: 'w ok', style: st }, o.target)); wrap.appendChild(document.createTextNode(' ')); return; }
      var cls = 'w bad ' + o.type + (ov ? ' ov' : '');
      var label = o.type === 'missed' ? 'Missed: ' + o.target : o.type === 'extra' ? 'Extra word: ' + o.heard : 'Said "' + o.heard + '" instead of "' + o.target + '"';
      var span = h('button', { class: cls, style: st, title: label + (ov ? ' — marked as recognizer error' : ' — tap to mark as recognizer error'), 'aria-label': label,
        'aria-pressed': ov ? 'true' : 'false', onclick: function () { toggleOverride(o.id); } });
      if (o.type === 'sub') { span.appendChild(h('small', null, o.heard)); span.appendChild(document.createTextNode(o.target)); }
      else if (o.type === 'missed') span.appendChild(document.createTextNode(o.target));
      else span.appendChild(document.createTextNode(o.heard));
      wrap.appendChild(span); wrap.appendChild(document.createTextNode(' '));
    });
    return wrap;
  }

  function verdictOrb(ok) { return h('div', { class: 'stage-orb small' }, h('span', { class: 'halo', 'aria-hidden': 'true' }), h('div', { class: 'orb verdict ' + (ok ? 'ok' : 'bad'), 'aria-hidden': 'true' }, icon(ok ? 'check' : 'cross'))); }

  function renderResult(card, host) {
    var r = study.result;
    if (r.kind === 'block') {
      if (r.loose && r.loose.pass) return;
      host.appendChild(h('div', { class: 'result fail compact' },
        h('p', { class: 'fail-reason' }, shortReason(r.loose && r.loose.reasons))));
      host.appendChild(h('div', { class: 'actions row' },
        h('button', { class: 'btn primary big', onclick: function () { retryNoCount(); listenSoon(LISTEN_GAP_MS); } }, 'Try again')));
      return;
    }
    var sum = currentSummary();
    if (sum.pass) {
      host.appendChild(verdictOrb(true));
      return;
    }
    var title = r.kind === 'correction' ? 'Not yet' : (r.kind === 'practice' || r.kind === 'endless') ? 'Not perfect' : 'Not verbatim';
    host.appendChild(verdictOrb(false));
    host.appendChild(h('div', { class: 'result fail' },
      h('h3', { class: 'verdict' }, title),
      h('p', { class: 'metrics' }, sum.errors + ' error' + (sum.errors > 1 ? 's' : '') + ': ' + sum.missed + ' missed, ' + sum.extra + ' extra, ' + sum.sub + ' swapped'),
      renderDiff(r)));
    if (!r.committed && r.kind === 'review') host.appendChild(h('p', { class: 'note' }, 'You’ll then repeat it correctly ' + schedCfg().correctRepeats + (schedCfg().correctRepeats === 1 ? ' time' : ' times') + ' before moving on.'));
    host.appendChild(h('div', { class: 'actions row' },
      h('button', { class: 'btn', onclick: retryNoCount }, 'Retry (don’t count)'),
      h('button', { class: 'btn primary big', onclick: nextPressed }, r.kind === 'review' ? 'Continue: correct it' : r.kind === 'endless' ? 'Next verse' : 'Try again')));
    if (r.kind === 'review' && !r.committed) host.appendChild(h('div', { class: 'actions row small' },
      h('button', { class: 'link', onclick: function () { restartSequence(card); } }, 'Really struggling? Restart the 5-day sequence')));
  }

  // ---------- Verses view ----------
  var editing = null;
  function renderVerses() {
    clear(view);
    var t = today();
    view.appendChild(h('h2', { class: 'page-title' }, 'Verses'));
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
        h('div', { class: 'vhead' }, h('h3', { class: 'vref' }, c.ref), c.translation ? h('span', { class: 'tr' }, c.translation) : null, due ? h('span', { class: 'due' }, 'Due') : null),
        h('p', { class: 'vstage' }, d.label, h('span', { class: 'vmeta' },
          (c.cardNumber ? ' · Card ' + c.cardNumber + '. ' : ' · ') +
          (c.memorized ? 'Memorized ' + c.memorized + '. ' : '') +
          d.detail.replace(' · ', ', '))),
        h('p', { class: 'vtext' }, c.text),
        h('div', { class: 'actions row vact' },
          h('button', { class: 'btn', onclick: function () { study.free = true; study.cardId = c.id; study.correction = null; resetCardUi(); study.inSession = true; tab = 'study'; setTab(); } }, 'Practice'),
          h('button', { class: 'btn', onclick: function () { editing = c.id; renderVerses(); window.scrollTo(0, 0); } }, 'Edit'),
          h('button', { class: 'btn', onclick: function () { if (confirm('Restart ' + c.ref + ' at day 1?')) { replaceCard(S.toBlock(c, today())); renderVerses(); } } }, 'Restart'),
          h('button', { class: 'btn danger', onclick: function () { if (confirm('Delete ' + c.ref + '? (Its log entries are kept.)')) { cards = cards.filter(function (x) { return x.id !== c.id; }); saveCards(); if (study.cardId === c.id) study.cardId = null; renderVerses(); } } }, 'Delete'))));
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

  function renderLog() {
    clear(view);
    var t = today(), cfg = schedCfg();
    var n = log.length, passes = log.filter(function (e) { return e.grade === 'pass'; }).length, info = streakInfo();
    view.appendChild(mast('Progress', streakText(info.run)));
    view.appendChild(h('section', { class: 'panel rhythm' },
      weekRow(info),
      h('dl', { class: 'figures' },
        h('div', null, h('dt', null, 'Attempts'), h('dd', null, String(n))),
        h('div', null, h('dt', null, 'Passed'), h('dd', null, n ? pct(passes / n) : '—')))));
    var counts = { remember: 0, daily: 0, longterm: 0 };
    cards.forEach(function (c0) { counts[pathId(S.syncBlock(c0, t, cfg), t, cfg)]++; });
    var ladder = h('ol', { class: 'ladder' });
    PATH_STAGES.forEach(function (st) {
      ladder.appendChild(h('li', { class: counts[st.id] ? 'on' : '' },
        h('span', { class: 'rung', 'aria-hidden': 'true' }, String(counts[st.id])),
        h('span', { class: 'rname' }, st.label),
        h('span', { class: 'sr' }, ': ' + counts[st.id] + (counts[st.id] === 1 ? ' verse' : ' verses'))));
    });
    view.appendChild(h('section', { class: 'panel' }, h('h3', null, 'Where your verses are'), ladder));

    var mode = h('select', { 'aria-label': 'Import mode' }, h('option', { value: 'replace' }, 'Import: replace everything'), h('option', { value: 'merge' }, 'Import: merge into current'));
    var file = h('input', { type: 'file', accept: 'application/json,.json', 'aria-label': 'Choose a backup file to import', onchange: function () { if (file.files[0]) importBackup(file.files[0], mode.value); } });
    view.appendChild(h('section', { class: 'panel' }, h('h3', null, 'Backup'),
      h('div', { class: 'actions row' },
        h('button', { class: 'btn', onclick: function () { download('scripture-memory-backup-' + today() + '.json', 'application/json', JSON.stringify(backupObject(), null, 2)); } }, 'Export JSON (backup)'),
        h('button', { class: 'btn', onclick: function () { download('scripture-memory-log-' + today() + '.csv', 'text/csv', logToCsv()); } }, 'Export CSV (log)')),
      h('div', { class: 'actions row' }, mode, file)));
    var groups = groupHistory(log);
    view.appendChild(h('div', { class: 'hist-head' }, h('h3', null, 'History'),
      log.length ? h('button', { class: 'btn danger', onclick: function () { if (confirm('Delete the entire results log?')) { log = []; saveLog(); renderLog(); } } }, 'Clear log') : null));
    if (!groups.length) view.appendChild(h('p', { class: 'dim' }, 'No attempts yet. Recite a verse from Today and it will show up here.'));
    var hist = h('div', { class: 'tally-log' });
    groups.forEach(function (v) {
      var days = h('div', { class: 'tally-days' });
      v.days.forEach(function (day) { days.appendChild(tallyDayRow(day.date, day.pass, day.fail, false)); });
      hist.appendChild(h('article', { class: 'tally-entry' },
        h('h2', { class: 'tally-ref' }, v.ref),
        v.text ? h('p', { class: 'tally-text' }, v.text) : null,
        days));
    });
    if (groups.length) view.appendChild(hist);
  }

  function renderSettings() {
    clear(view);
    view.appendChild(h('h2', { class: 'page-title' }, 'Settings'));
    var cur = view;
    function group(title) { cur = h('section', { class: 'group' }, h('h3', null, title)); view.appendChild(cur); }
    function row(label, input, note) { return h('label', { class: 'srow' }, h('span', null, label), input, note ? h('small', null, note) : null); }
    function num(key, min, max, step) {
      return h('input', { type: 'number', min: min, max: max, step: step, value: settings[key], onchange: function (e) { var v = parseFloat(e.target.value); if (!isNaN(v)) { settings[key] = v; saveSettings(); } } });
    }
    function sel(key, opts) {
      return h('select', { onchange: function (e) { var v = e.target.value; settings[key] = (typeof settings[key] === 'number') ? parseFloat(v) : v; saveSettings(); } },
        opts.map(function (o) { var op = h('option', { value: o[0] }, o[1]); if (String(settings[key]) === String(o[0])) op.selected = true; return op; }));
    }
    function chk(key) { return h('input', { type: 'checkbox', checked: settings[key], onchange: function (e) { settings[key] = e.target.checked; saveSettings(); } }); }

    group('Speech recognition');
    cur.appendChild(h('p', { class: 'dim small' }, 'Web Speech API: ' + (Speech.webSpeechSupported ? 'available ✓' : 'NOT available in this browser (e.g. Firefox) — use Whisper or typing') +
      ' · Whisper (in-browser): ' + (Speech.whisperSupported ? 'can record ✓' : 'no microphone API')));
    cur.appendChild(row('Engine', sel('engine', [['webspeech', 'Browser speech (Web Speech API)'], ['whisper', 'Whisper in browser (transformers.js)']]),
      'Whisper downloads ~40–150 MB from a CDN on first use, then runs offline. Audio never leaves your device.'));
    cur.appendChild(row('Whisper model', sel('whisperModel', [['Xenova/whisper-tiny.en', 'tiny.en (fast, ~40 MB)'], ['Xenova/whisper-base.en', 'base.en (more accurate, ~75 MB)']])));
    var st = h('span', { class: 'dim small', id: 'wstat' });
    cur.appendChild(h('div', { class: 'actions row' }, h('button', { class: 'btn', onclick: function () {
      st.textContent = 'Loading…';
      Speech.preloadWhisper(settings.whisperModel, function (p) { st.textContent = 'Loading model… ' + (p && p.progress != null ? Math.round(p.progress) + '%' : (p && p.status) || ''); })
        .then(function () { st.textContent = 'Whisper model ready ✓'; }, function (e) { st.textContent = 'Failed: ' + (e && e.message || e) + ' (needs internet the first time)'; });
    } }, 'Preload Whisper model'), st));
    cur.appendChild(row('Silence that ends a recitation (ms)', num('silenceMs', 600, 5000, 100)));
    cur.appendChild(row('Auto-start listening on next card', chk('autoListen')));
    cur.appendChild(row('Auto-advance delay after a pass (ms)', num('autoAdvanceMs', 500, 6000, 100)));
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
        cards = imported.cards; saveCards(); study.cardId = null;
        toast(imported.changed ? ('Library updated: ' + imported.added + ' added, ' + imported.removed + ' placeholders removed.') : 'Library already up to date.');
        renderSettings();
      } }, 'Re-run library import')));

    group('Data');
    cur.appendChild(h('div', { class: 'actions row' }, h('button', { class: 'btn danger', onclick: function () {
      if (confirm('Erase ALL local data (verses, progress, log, settings)?')) { Store.clearAll(); location.reload(); } } }, 'Erase all data')));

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
        h('li', null, 'The verse text is hidden while you recite (including day 1). Use Hint for first letters or the full verse. After a miss, and during failure-recovery repeats, the correct text is shown so you can fix it.'),
        h('li', null, 'When the day’s queue is done, Endless review keeps serving long-term verses with no cap. Attempts are logged and may count toward a streak day, but they never change due dates, review counts, or day-complete logic. Stop returns you to Today.'),

        h('li', null, 'Demo mode keeps a separate card deck and log. Turning it on (or Reset, or a demo-version change) reseeds Philippians 2:3–10 into hardcoded stages. Every required count is 1, and finishing a card jumps to the next due card. Audio plays a short chime on pass and a lower tone on fail.'))),
      h('p', { class: 'dim small' }, 'The memorized library and the optional demo verses use ESV® Bible text, © 2001 Crossway, and four early verses in NIV®, © Biblica, included for personal use only — not for redistribution. Add other verses by pasting your own text. English only in v1. All data stays on this device (localStorage).')));
  }

  // ---------- tabs ----------
  function setTab() {
    Array.prototype.forEach.call(document.querySelectorAll('#tabs button'), function (b) { var on = b.getAttribute('data-tab') === tab; b.classList.toggle('on', on); if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
    if (tab !== 'study') {
      if (study.sess) { study.sess.cancel(); study.sess = null; if (study.mode === 'listening') study.mode = 'idle'; }
      Speech.releaseStream(); clearTimeout(study.timer); study.inSession = false;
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
  }
  Array.prototype.forEach.call(document.querySelectorAll('#tabs button'), function (b) {
    b.addEventListener('click', function () { tab = b.getAttribute('data-tab'); setTab(); });
  });
  document.addEventListener('visibilitychange', function () { if (!document.hidden && tab === 'study' && study.mode === 'idle') { syncAll(); setTab(); } });

  // ---------- boot ----------
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    navigator.serviceWorker.register('sw.js').catch(function (e) { console.warn('SW registration failed', e); });
  }
  // test hook (harmless): lets headless tests drive the app without a microphone
  window.__sm = {
    gradeAttempt: function (t) { return gradeAttempt(t, 'typed'); },
    state: function () { return { cards: cards, log: log, study: study, settings: settings, demo: isDemo() }; },
    // 'study' opens the focused recite session for the current card; goToday() shows the Today screen instead
    setTab: function (t) { tab = t; if (t === 'study') study.inSession = true; setTab(); },
    goToday: function () { if (study.endless) { study.endless = false; study.endlessSeen = []; study.cardId = null; } tab = 'study'; study.inSession = false; study.mode = 'idle'; study.result = null; setTab(); },
    nextPressed: nextPressed, toggleOverride: toggleOverride,
    setDemoMode: setDemoMode, playGradeSound: playGradeSound,
    startEndless: startEndless, stopEndless: stopEndless
  };
  setTab();
})();
