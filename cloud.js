/* cloud.js — optional Supabase sync. The app works fully without it (signed out, offline, or if supabase-js failed to load).
   Signed in, it: (1) uploads every debug attempt + its audio clip, (2) syncs card progress across devices (last write wins per card),
   (3) reads the verse list from public.verses. Sign-in uses the default emailed link: paste it into the app (verifyOtp token_hash), which works inside the home-screen app. A 6-digit code is also accepted if the email includes one.
   All decisions live in syncmerge.js (unit-tested); this file only does I/O and never throws into the UI. */
(function () {
  'use strict';
  var URL = 'https://jlljeasdgilcuikwrjfx.supabase.co';
  var KEY = 'sb_publishable_n3epbsovbFw-_P0SLPteag_gJwZtvep';   // publishable (anon-level) key: safe to ship; row-level security does the guarding
  var SITE = 'https://chris-brauns-ii.github.io/scripture-memory-pwa/';
  var SM = window.SyncMerge;
  var K = { meta: 'sm.cloud.meta', sync: 'sm.cloud.sync', verses: 'sm.cloud.verses', pending: 'sm.cloud.pending', who: 'sm.cloud.who', auth: 'sm.cloud.auth' };
  var mem = {};
  function lsGet(k) { try { var s = localStorage.getItem(k); return s ? JSON.parse(s) : null; } catch (e) { return mem[k] || null; } }
  function lsSet(k, v) { mem[k] = v; try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  function lsDel(k) { delete mem[k]; try { localStorage.removeItem(k); } catch (e) {} }

  var st = { available: false, status: 'signedOut', email: null, uid: null, pendingEmail: null, busy: false, msg: '', error: null, lastSync: null, syncing: false, waiting: 0, offlineSession: false };
  var sb = null, sess = null, hooks = null, quietDepth = 0, listeners = [];
  var deckChanged = false, versesAt = 0, verseIds = null, lastSentAt = 0, timers = {}, running = null, again = null, firstSyncFor = null;

  function emit() { listeners.slice().forEach(function (f) { try { f(Cloud.state()); } catch (e) {} }); }
  function setState(p) { Object.assign(st, p); emit(); }
  function errText(e) {
    var m = String((e && (e.message || e.error_description || e.msg)) || e || 'unknown error'), c = e && (e.code || e.error_code || '');
    if (!navigator.onLine || /failed to fetch|networkerror|load failed/i.test(m)) return 'You are offline or the server cannot be reached.';
    if (c === 'over_email_send_rate_limit' || /rate limit|too many|after \d+ seconds/i.test(m)) return 'Too many emails requested. Wait a minute and try again.';
    if (c === 'otp_expired' || /expired|invalid/i.test(m) && /token|otp|code/i.test(m)) return 'That code is wrong or has expired. Request a new one.';
    if (c === 'invalid_credentials' || /invalid login credentials/i.test(m)) return 'That email and password do not match. Check them, or use an email link below.';
    if (c === 'over_request_rate_limit' || /request rate limit/i.test(m)) return 'Too many attempts. Wait a minute and try again.';
    if (c === 'same_password' || /should be different from the old password/i.test(m)) return 'That is already your password. Pick a different one.';
    if (c === 'weak_password' || /password should be|weak password/i.test(m)) return 'That password is too weak. Use at least 8 characters.';
    if (c === 'email_not_confirmed' || /email not confirmed/i.test(m)) return 'This email has not been confirmed yet. Use an email link once, then you can use a password.';
    if (/signups? not allowed|signup is disabled/i.test(m)) return 'This email is not registered here.';
    return m;
  }

  // ---------- verses: cached library overrides the bundled one before app.js runs ----------
  (function bootVerses() {
    try {
      var vc = lsGet(K.verses);
      if (vc && Array.isArray(vc.rows) && vc.rows.length) {
        var lib = SM.libraryFromRows(vc.rows);
        if (lib.length) { window.LIBRARY_VERSES = lib; verseIds = {}; vc.rows.forEach(function (r) { verseIds[r.id] = true; }); }
      }
    } catch (e) {}
  })();

  // ---------- meta + queue state (per signed-in user) ----------
  function userKey(name) { return st.uid ? 'sm.u.' + st.uid + '.' + name : null; }
  function loadMeta() { var k = userKey('cloud.meta'); return (k && lsGet(k)) || { init: false, cards: {} }; }
  function saveMeta(m) { var k = userKey('cloud.meta'); if (k) lsSet(k, m); }
  function loadQ(uid) { var k = uid ? 'sm.u.' + uid + '.cloud.sync' : null, q = k && lsGet(k); return q && q.uid === uid ? q : { uid: uid, synced: {}, retry: {} }; }
  function saveQ(q) { if (q && q.uid) lsSet('sm.u.' + q.uid + '.cloud.sync', q); }

  function onCardsSaved(cards) {
    var m = loadMeta();
    if (!m.init) return;                       // not attached yet: the first baseline is taken in attach()
    var stamp = quietDepth === 0;
    saveMeta(SM.track(m, cards, Date.now(), stamp));
    if (stamp && st.status === 'signedIn') debounce('cards', 6000, { cards: true });
  }
  function quiet(fn) { quietDepth++; try { return fn(); } finally { quietDepth--; } }

  // ---------- timers ----------
  var want = {};
  function debounce(name, ms, opts) {
    Object.assign(want, opts || {});
    clearTimeout(timers[name]);
    timers[name] = setTimeout(function () { var o = want; want = {}; syncNow(o); }, ms);
  }

  // ---------- auth ----------
  var explicitSignOut = false;
  function peekStoredSession() {
    var who = lsGet(K.who), raw = false;
    try { raw = !!localStorage.getItem(K.auth); } catch (e) {}
    if (who && who.uid && raw) {
      st.status = 'signedIn'; st.email = who.email; st.uid = who.uid; st.offlineSession = true;
      return true;
    }
    return false;
  }
  function isRetryableAuth(err) {
    var m = String((err && (err.message || err.error_description)) || err || '');
    var c = err && (err.code || err.name || err.status || err.statusCode);
    if (!navigator.onLine) return true;
    if (c === 'AuthRetryableFetchError' || /failed to fetch|networkerror|load failed|timeout|temporar|503|429/i.test(m) || c === 0) return true;
    return false;
  }
  function onSession(session, event) {
    sess = session || null;
    if (session && session.user) {
      var firstTime = st.uid !== session.user.id || firstSyncFor !== session.user.id;
      explicitSignOut = false;
      lsSet(K.who, { uid: session.user.id, email: session.user.email });
      lsDel(K.pending);
      setState({ status: 'signedIn', email: session.user.email, uid: session.user.id, pendingEmail: null, offlineSession: false, error: null, msg: event === 'SIGNED_IN' && firstTime ? 'Signed in.' : st.msg });
      if (firstTime) { firstSyncFor = session.user.id; syncNow({ cards: true, verses: true, attempts: true, force: true }); }
    } else if (explicitSignOut) {
      setState({ status: 'signedOut', email: null, uid: null, offlineSession: false });
    } else {
      var who = lsGet(K.who), raw = false;
      try { raw = !!localStorage.getItem(K.auth); } catch (e) {}
      // Keep a cached session through network trouble. Only drop it when the user signs out
      // or the server has definitively rejected the refresh token (storage already cleared, and we're online).
      if (who && who.uid && (raw || !navigator.onLine || event !== 'SIGNED_OUT')) {
        setState({ status: 'signedIn', email: who.email, uid: who.uid, offlineSession: !raw || !navigator.onLine });
      } else if (event === 'SIGNED_OUT' && who && who.uid && !raw && navigator.onLine) {
        lsDel(K.who);
        setState({ status: st.pendingEmail ? 'codeSent' : 'signedOut', email: null, uid: null, offlineSession: false });
      } else if (who && who.uid) {
        setState({ status: 'signedIn', email: who.email, uid: who.uid, offlineSession: true });
      } else {
        setState({ status: st.pendingEmail ? 'codeSent' : 'signedOut', email: null, uid: null, offlineSession: false });
      }
    }
  }
  function init() {
    var test = typeof window !== 'undefined' && window.__smTestUser;
    if (test && test.uid) {
      st.available = true; st.status = 'signedIn'; st.uid = test.uid; st.email = test.email || 'test@local'; st.testUser = true;
    } else {
      var pend = lsGet(K.pending);
      if (pend && pend.email && Date.now() - pend.at < 30 * 60 * 1000) { st.pendingEmail = pend.email; st.status = 'codeSent'; lastSentAt = pend.at; }
      peekStoredSession();
    }
    if (typeof window.supabase === 'undefined' || !window.supabase.createClient) { if (!st.testUser) st.available = false; return; }
    try {
      sb = window.supabase.createClient(URL, KEY, { auth: { storageKey: K.auth, persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'implicit' } });
      st.available = true;
      if (st.testUser) return;
      sb.auth.onAuthStateChange(function (event, session) { setTimeout(function () { onSession(session, event); }, 0); });
      var h = String(location.hash || '');
      if (/error_description=/.test(h)) {
        var m = /error_description=([^&]+)/.exec(h);
        st.msg = 'Sign-in link problem: ' + decodeURIComponent((m && m[1] || '').replace(/\+/g, ' ')) + '. Request a new link and paste it here.';
        try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
      }
    } catch (e) { st.available = false; st.error = errText(e); }
  }
  async function sendCode(email) {
    email = String(email || '').trim().toLowerCase();
    if (!sb) return setState({ error: 'Sync is not available in this browser.' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return setState({ error: 'Enter a valid email address.', msg: '' });
    if (Date.now() - lastSentAt < 60000 && st.pendingEmail === email) return setState({ error: 'A link was just sent. You can ask for another in a minute. The built-in mailer only sends a few emails an hour.', msg: '' });
    setState({ busy: true, error: null, msg: '' });
    try {
      var o = { shouldCreateUser: true };
      if (/^https?:/.test(location.protocol)) o.emailRedirectTo = /github\.io/.test(location.hostname) ? SITE : location.origin + location.pathname;
      var r = await sb.auth.signInWithOtp({ email: email, options: o });
      if (r.error) throw r.error;
      lastSentAt = Date.now(); lsSet(K.pending, { email: email, at: lastSentAt });
      setState({ busy: false, status: 'codeSent', pendingEmail: email, msg: 'Check ' + email + ' for a sign-in link.' });
    } catch (e) { setState({ busy: false, error: errText(e) }); }
  }
  async function verifyCode(code) {
    code = String(code || '').replace(/\s+/g, '');
    if (!sb || !st.pendingEmail) return setState({ error: 'Request a code first.' });
    if (!/^\d{6,10}$/.test(code)) return setState({ error: 'Enter the 6-digit code from the email, or paste the sign-in link instead.' });
    setState({ busy: true, error: null, msg: '' });
    try {
      var r = await sb.auth.verifyOtp({ email: st.pendingEmail, token: code, type: 'email' });
      if (r.error) { var r2 = await sb.auth.verifyOtp({ email: st.pendingEmail, token: code, type: 'signup' }); if (r2.error) throw r.error; r = r2; }
      if (r.data && r.data.session) onSession(r.data.session, 'SIGNED_IN');
      setState({ busy: false });
    } catch (e) { setState({ busy: false, error: errText(e) }); }
  }
  /** Email + password sign-in. No email is sent, so the mailer's rate limit does not apply. */
  async function signInPassword(email, password) {
    email = String(email || '').trim().toLowerCase();
    password = String(password == null ? '' : password);
    if (!sb) return setState({ error: 'Sync is not available in this browser.' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return setState({ error: 'Enter a valid email address.', msg: '' });
    if (!password) return setState({ error: 'Enter your password.', msg: '' });
    setState({ busy: true, error: null, msg: '' });
    try {
      var r = await sb.auth.signInWithPassword({ email: email, password: password });
      if (r.error) throw r.error;
      if (r.data && r.data.session) onSession(r.data.session, 'SIGNED_IN');
      setState({ busy: false });
    } catch (e) { setState({ busy: false, error: errText(e) }); }
  }
  /** Set or change the signed-in account's password (updateUser). Returns true on success. */
  async function changePassword(password, repeat) {
    password = String(password == null ? '' : password);
    if (!sb || st.status !== 'signedIn') { setState({ error: 'Sign in first.', msg: '' }); return false; }
    if (st.testUser) { setState({ error: 'Not available in test mode.', msg: '' }); return false; }
    if (password.length < 8) { setState({ error: 'Use at least 8 characters.', msg: '' }); return false; }
    if (repeat != null && password !== String(repeat)) { setState({ error: 'The two passwords do not match.', msg: '' }); return false; }
    setState({ busy: true, error: null, msg: '' });
    try {
      var r = await sb.auth.updateUser({ password: password });
      if (r.error) throw r.error;
      setState({ busy: false, error: null, msg: 'Password changed. You can use it to sign in on any device.' });
      return true;
    } catch (e) { setState({ busy: false, error: errText(e) }); return false; }
  }
  function cancelCode() { lsDel(K.pending); setState({ pendingEmail: null, status: 'signedOut', error: null, msg: '' }); }
  async function verifyTypes(tokenHash, type) {
    var last = null, types = SM.typesToTry(type), i, r;
    for (i = 0; i < types.length; i++) {
      r = await sb.auth.verifyOtp({ token_hash: tokenHash, type: types[i] });
      if (!r.error) return r;
      last = r.error;
    }
    throw last || new Error('That sign-in link is invalid or has expired.');
  }
  async function pasteLink(text) {
    var p = SM.parseSignInLink(text);
    if (!sb) return setState({ error: 'Sync is not available in this browser.' });
    if (p.kind === 'invalid') return setState({ error: p.reason, msg: '' });
    if (p.kind === 'otp') return verifyCode(p.token);
    setState({ busy: true, error: null, msg: '' });
    try {
      var r, session = null;
      if (p.kind === 'session') {
        r = await sb.auth.setSession({ access_token: p.access_token, refresh_token: p.refresh_token });
        if (r.error) throw r.error;
        session = r.data && r.data.session;
      } else if (p.kind === 'pkce') {
        r = await sb.auth.exchangeCodeForSession(p.code);
        if (r.error) throw r.error;
        session = r.data && r.data.session;
      } else if (p.kind === 'token_hash') {
        r = await verifyTypes(p.token_hash, p.type);
        session = r && r.data && r.data.session;
      } else {
        throw new Error('That does not look like a sign-in link.');
      }
      if (session) onSession(session, 'SIGNED_IN');
      setState({ busy: false });
    } catch (e) {
      var m = errText(e);
      if (/code verifier|pkce/i.test(m)) m = 'This kind of link has to be opened in the same browser that requested it. Copy the original link from the email instead, or request a new one and paste that.';
      else if (/expired|invalid|otp/i.test(m)) m = 'That sign-in link is invalid or has expired. Request a new one and paste it here.';
      setState({ busy: false, error: m });
    }
  }
  async function signOut() {
    explicitSignOut = true;
    clearTimeout(timers.cards);
    try { if (sb) await sb.auth.signOut({ scope: 'local' }); } catch (e) {}
    lsDel(K.who); sess = null; firstSyncFor = null;
    setState({ status: 'signedOut', email: null, uid: null, offlineSession: false, msg: 'Signed out. Everything on this device is still here.', error: null, syncing: false });
  }
  async function getSess() {
    if (sess) { var exp = (sess.expires_at || 0) * 1000; if (!exp || exp - Date.now() > 30000) return sess; }
    var r = await sb.auth.getSession();
    sess = r && r.data && r.data.session || null;
    if (sess && st.offlineSession) setState({ offlineSession: false });
    return sess;
  }

  // ---------- sync ----------
  function today() { return hooks && hooks.today ? hooks.today() : window.Scheduler.today(0); }
  async function syncVerses(force) {
    if (!force && verseIds && Date.now() - versesAt < 10 * 60 * 1000) return;
    var r = await sb.from('verses').select('id,card_number,reference,text,translation,memorized,notes');
    if (r.error) throw r.error;
    var rows = r.data || [];
    if (!rows.length) return;
    versesAt = Date.now();
    var lib = SM.libraryFromRows(rows), old = lsGet(K.verses);
    verseIds = {}; rows.forEach(function (x) { verseIds[x.id] = true; });
    if (!old || SM.hashOf(old.rows) !== SM.hashOf(rows)) lsSet(K.verses, { at: Date.now(), rows: rows });
    window.LIBRARY_VERSES = lib;
    applyLibraryToDeck();
  }
  function applyLibraryToDeck() {
    var cards = hooks && hooks.getCards && hooks.getCards();
    if (!cards || !window.LIBRARY_VERSES) return false;
    var res = SM.applyVerses(cards, window.LIBRARY_VERSES, window.Scheduler, today());
    if (!res.changed) return false;
    quiet(function () { hooks.setCards(res.cards); });
    deckChanged = true;
    return true;
  }
  async function syncCards(uid, full) {
    var cards = hooks && hooks.getCards && hooks.getCards();
    if (!cards) return;                           // demo deck: never synced
    var r = await sb.from('card_state').select('card_id,state,updated_at');
    if (r.error) throw r.error;
    var meta = SM.track(loadMeta(), cards, Date.now(), false);
    var res = SM.mergeCards(cards, meta, r.data || [], window.Scheduler.LIBRARY_RENAMES, { full: !!full });
    saveMeta(res.meta);
    if (res.changed) {
      var next = res.cards;
      if (window.LIBRARY_VERSES) next = SM.applyVerses(next, window.LIBRARY_VERSES, window.Scheduler, today()).cards;
      quiet(function () { hooks.setCards(next); });
      deckChanged = true;
    }
    for (var i = 0; i < res.push.length; i += 100) {
      var rows = res.push.slice(i, i + 100).map(function (p) { return { user_id: uid, card_id: p.card_id, state: p.state, updated_at: p.updated_at }; });
      var w = await sb.from('card_state').upsert(rows, { onConflict: 'user_id,card_id' });
      if (w.error) throw w.error;
    }
  }
  // Endless bookmark: one owner-only row in public.user_prefs. Newest `at` wins; the local copy stays as the offline fallback.
  async function syncPrefs(uid) {
    var S = window.Store; if (!S || !S.loadEndlessResumeMeta) return;
    if (hooks && hooks.isDemo && hooks.isDemo()) return;
    var r = await sb.from('user_prefs').select('endless_resume,updated_at').eq('user_id', uid).maybeSingle();
    if (r.error) throw r.error;
    var res = SM.mergeBookmark(S.loadEndlessResumeMeta(), r.data, Date.now());
    if (res.apply) {
      S.saveEndlessResume(res.apply.cardId, false, { at: res.apply.at, finished: res.apply.finished, from: res.apply.from, quiet: true });
      if (hooks && hooks.resumeChanged) { try { hooks.resumeChanged(res.apply); } catch (e) {} }
    }
    if (res.push) {
      var w = await sb.from('user_prefs').upsert(SM.bookmarkRow(uid, res.push), { onConflict: 'user_id' });
      if (w.error) throw w.error;
    }
    st.bookmark = S.loadEndlessResumeMeta();
  }
  async function sendAttempt(rec, uid) {
    var clip = rec.clip && rec.clip.stored ? await window.DebugLog.getClip(rec.id) : null;
    var row = SM.attemptRow(rec, uid, clip, verseIds);
    if (clip) {
      var ct = String(clip.mime || clip.blob.type || '').split(';')[0] || 'application/octet-stream';
      var up = await sb.storage.from('attempt-audio').upload(row.audio_clip_url, clip.blob, { contentType: ct, upsert: false });
      if (up.error && !SM.isAlreadyThere(up.error)) throw up.error;
    }
    var ins = await sb.from('attempts').upsert(row, { onConflict: 'id', ignoreDuplicates: true });
    if (ins.error && ins.error.code === '23503' && row.verse_id) {      // the verse id is not in public.verses (custom card): keep the attempt, drop the link
      row.verse_id = null;
      ins = await sb.from('attempts').upsert(row, { onConflict: 'id', ignoreDuplicates: true });
    }
    if (ins.error && !SM.isAlreadyThere(ins.error)) throw ins.error;
  }
  async function syncAttempts(uid) {
    if (!window.DebugLog) return;
    var recs = await window.DebugLog.listRecords(), q = loadQ(uid), now = Date.now();
    var trimmed = SM.trimState(q, recs); q = { uid: uid, synced: trimmed.synced, retry: trimmed.retry };
    var plan = SM.planFlush(recs, q, now, 15), failed = 0, lastErr = '';
    for (var i = 0; i < plan.length; i++) {
      try { await sendAttempt(plan[i], uid); var s = SM.markSent(q, plan[i].id); q.synced = s.synced; q.retry = s.retry; }
      catch (e) { var f = SM.markFailed(q, plan[i].id, Date.now()); q.synced = f.synced; q.retry = f.retry; failed++; lastErr = errText(e); }
      saveQ(q);
    }
    saveQ(q);
    var waiting = recs.filter(function (r) { return r && !r.demo && !q.synced[r.id]; }).length;
    setState({ waiting: waiting });
    if (plan.length >= 15 && !failed) debounce('more', 1500, { attempts: true });
    if (failed) throw new Error(failed + ' attempt(s) will retry: ' + lastErr);
  }
  function syncNow(opts) {
    opts = opts || { cards: true, verses: true, attempts: true };
    if (st.testUser || !sb || st.status !== 'signedIn') return Promise.resolve();
    if (running) { again = Object.assign(again || {}, opts); return running; }
    running = (async function () {
      setState({ syncing: true });
      var s;
      try { s = await getSess(); } catch (e) { s = null; }
      if (!s || !navigator.onLine) { setState({ syncing: false }); return; }
      var uid = s.user.id, errs = [];
      async function step(name, fn) { try { await fn(); } catch (e) { errs.push(name + ': ' + errText(e)); } }
      if (opts.verses) await step('verses', function () { return syncVerses(!!opts.force); });
      if (opts.cards) await step('progress', function () { return syncCards(uid, !!opts.force); });
      if (opts.cards || opts.prefs) await step('bookmark', function () { return syncPrefs(uid); });
      if (opts.attempts) await step('attempts', function () { return syncAttempts(uid); });
      var ok = !errs.length;
      setState({ syncing: false, lastSync: ok ? Date.now() : st.lastSync, error: ok ? null : errs.join(' · ') });
      if (deckChanged && hooks && hooks.changed) { deckChanged = false; try { hooks.changed(); } catch (e) {} }
    })().catch(function (e) { setState({ syncing: false, error: errText(e) }); }).then(function () {
      running = null;
      if (again) { var o = again; again = null; debounce('again', 800, o); }
    });
    return running;
  }

  function attach(h) {
    hooks = h;
    var m = loadMeta(), cards = h.getCards && h.getCards();
    if (cards) { m = SM.track(m, cards, Date.now(), false); m.init = true; saveMeta(m); }
    if (st.status === 'signedIn' && sess) syncNow({ cards: true, verses: true, attempts: true });
  }

  window.Store && (window.Store.onCardsSaved = onCardsSaved);
  window.Store && (window.Store.onEndlessResumeSaved = function () { if (st.status === 'signedIn' && !quietDepth) debounce('prefs', 2500, { prefs: true }); });
  init();
  setInterval(function () { if (st.status === 'signedIn' && !document.hidden) syncNow({ attempts: true }); }, 30000);
  window.addEventListener('online', function () { if (st.status === 'signedIn') syncNow({ cards: true, verses: true, attempts: true }); });
  document.addEventListener('visibilitychange', function () { if (!document.hidden && st.status === 'signedIn') debounce('vis', 1500, { cards: true, verses: true, attempts: true }); });

  var Cloud = window.Cloud = {
    state: function () { return Object.assign({}, st); },
    onChange: function (f) { listeners.push(f); return function () { listeners = listeners.filter(function (x) { return x !== f; }); }; },
    attach: attach, quiet: quiet, sendCode: sendCode, signInPassword: signInPassword, changePassword: changePassword, verifyCode: verifyCode, pasteLink: pasteLink, cancelCode: cancelCode, signOut: signOut, syncNow: function () { return syncNow({ cards: true, verses: true, attempts: true, force: true }); },
    SITE: SITE, URL: URL,
    // test/diagnostic hooks (not used by the UI): a password sign-in for a throw-away test user, and the raw client
    _dev: {
      passwordSignIn: function (email, pw) { return sb.auth.signInWithPassword({ email: email, password: pw }); },
      client: function () { return sb; }, syncAll: function () { return syncNow({ cards: true, verses: true, attempts: true, force: true }); },
      meta: loadMeta, queue: function () { return loadQ(st.uid); }
    }
  };
})();
