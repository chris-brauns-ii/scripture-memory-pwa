/* syncmerge.js — pure logic behind cloud sync (no network, no DOM): attempt queue + idempotency, card-state merge, verse merge.
   Loads in the browser (window.SyncMerge) and in Node for unit tests. cloud.js does the I/O; everything decided here is tested. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(root);
  else root.SyncMerge = factory(root);
})(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';

  var SETTLE_MS = 90 * 1000;          // an attempt record can still be edited (word overrides, clip) for a bit; upload once it is final
  var BACKOFF_BASE_MS = 30 * 1000, BACKOFF_MAX_MS = 60 * 60 * 1000;

  // ---------- hashing / ids ----------
  function stable(v) {
    if (v === null || typeof v !== 'object') return JSON.stringify(v === undefined ? null : v);
    if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
    return '{' + Object.keys(v).sort().filter(function (k) { return v[k] !== undefined; }).map(function (k) { return JSON.stringify(k) + ':' + stable(v[k]); }).join(',') + '}';
  }
  function cyrb53(str, seed) {
    var h1 = 0xdeadbeef ^ (seed || 0), h2 = 0x41c6ce57 ^ (seed || 0), i, ch;
    for (i = 0; i < str.length; i++) {
      ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return 4294967296 * (2097151 & h2) + (h1 >>> 0);
  }
  function hashOf(v) { return cyrb53(stable(v)).toString(36); }
  function hex(n, len) { var s = (n >>> 0).toString(16); while (s.length < 8) s = '0' + s; return s.slice(0, len || 8); }
  /** Deterministic UUID (version-5 shaped) from the user id + the on-device record id: the same attempt always gets the same row id. */
  function attemptUuid(uid, recId) {
    var s = 'sm-attempt:' + uid + ':' + recId;
    var a = hex(cyrb53(s, 1) % 4294967296), b = hex(cyrb53(s, 2) % 4294967296), c = hex(cyrb53(s, 3) % 4294967296), d = hex(cyrb53(s, 4) % 4294967296);
    var p3 = '5' + b.slice(5, 8), p4 = ((parseInt(c.slice(0, 2), 16) & 0x3f) | 0x80).toString(16) + c.slice(2, 4);
    return a + '-' + b.slice(0, 4) + '-' + p3 + '-' + p4 + '-' + c.slice(4, 8) + d;
  }
  function extFor(mime) {
    mime = String(mime || '').toLowerCase();
    if (mime.indexOf('webm') >= 0) return 'webm'; if (mime.indexOf('mp4') >= 0 || mime.indexOf('aac') >= 0) return 'm4a';
    if (mime.indexOf('ogg') >= 0) return 'ogg'; if (mime.indexOf('wav') >= 0) return 'wav'; if (mime.indexOf('mpeg') >= 0) return 'mp3';
    return 'bin';
  }
  /** Storage object path: <uid>/<attempt uuid>.<ext> (the bucket policies require the uid folder). */
  function clipPath(uid, uuid, mime) { return uid + '/' + uuid + '.' + extFor(mime); }

  // ---------- attempts: what to send, when, and retry bookkeeping ----------
  function recTime(r) { return r.tsMs || Date.parse(r.ts) || 0; }
  function isSettled(rec, now) { return now - recTime(rec) >= SETTLE_MS; }
  /** state: {synced:{recId:1}, retry:{recId:{tries,next}}}. Returns up to `limit` records to send now, oldest first. Demo records never leave the device. */
  function planFlush(records, state, now, limit) {
    var st = state || {}, synced = st.synced || {}, retry = st.retry || {};
    return (records || []).filter(function (r) {
      if (!r || !r.id || r.demo) return false;
      if (synced[r.id]) return false;
      if (!isSettled(r, now)) return false;
      var q = retry[r.id];
      return !q || q.next <= now;
    }).sort(function (a, b) { return recTime(a) - recTime(b); }).slice(0, limit || 20);
  }
  function markSent(state, recId) {
    var st = { synced: Object.assign({}, state && state.synced), retry: Object.assign({}, state && state.retry) };
    st.synced[recId] = 1; delete st.retry[recId];
    return st;
  }
  function markFailed(state, recId, now) {
    var st = { synced: Object.assign({}, state && state.synced), retry: Object.assign({}, state && state.retry) };
    var tries = ((st.retry[recId] && st.retry[recId].tries) || 0) + 1;
    st.retry[recId] = { tries: tries, next: now + Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * Math.pow(2, tries - 1)) };
    return st;
  }
  /** Drop bookkeeping for records that no longer exist on the device (pruned), so the lists do not grow forever. */
  function trimState(state, records) {
    var have = {}; (records || []).forEach(function (r) { have[r.id] = true; });
    var st = { synced: {}, retry: {} };
    Object.keys((state && state.synced) || {}).forEach(function (k) { if (have[k]) st.synced[k] = 1; });
    Object.keys((state && state.retry) || {}).forEach(function (k) { if (have[k]) st.retry[k] = state.retry[k]; });
    return st;
  }
  /** The row for public.attempts. verseIds: set (object) of ids in public.verses, or null if unknown (then verse_id is left null: FK safe). */
  function attemptRow(rec, uid, clip, verseIds) {
    var uuid = attemptUuid(uid, rec.id), pass = rec.decision && rec.decision.pass;
    return {
      id: uuid, user_id: uid,
      verse_id: verseIds && rec.cardId && verseIds[rec.cardId] ? rec.cardId : null,
      mode: rec.kind || null, recognized_text: rec.transcript == null ? null : String(rec.transcript),
      graded_correct: pass == null ? null : !!pass,
      audio_clip_url: clip ? clipPath(uid, uuid, clip.mime) : null,
      details: rec, created_at: rec.ts || new Date(recTime(rec)).toISOString()
    };
  }
  /** Storage / PostgREST "already there" responses mean an earlier try got through: count as success. */
  function isAlreadyThere(err) {
    if (!err) return false;
    var s = String(err.statusCode || err.status || ''), m = String(err.message || err.error || '');
    return s === '409' || err.code === '23505' || /already exists|duplicate/i.test(m);
  }

  // ---------- card state merge (last write wins, per card) ----------
  function isLib(id) { return /^lib-/.test(String(id || '')); }
  function dayMs(s) { var t = Date.parse(s); return isNaN(t) ? 0 : t; }
  function baseStamp(c) {
    if (c.lastAttempt) return dayMs(c.lastAttempt);
    return isLib(c.id) ? 0 : (dayMs(c.created) || 1);
  }
  var VERSE_FIELDS = ['ref', 'text', 'translation', 'cardNumber', 'notes'];
  /** Hash of the card's own state. For library cards the verse fields belong to public.verses, so they are left out (a verse fix is not a progress edit). */
  function cardHash(c) {
    if (!c || !isLib(c.id)) return hashOf(c);
    var o = Object.assign({}, c); VERSE_FIELDS.forEach(function (k) { delete o[k]; });
    return hashOf(o);
  }
  /**
   * Bring the per-card meta ({init, cards:{id:{h,t,del}}}) in line with the deck. stamp=true: a changed card gets t=now (a user edit);
   * stamp=false: only re-record the hash (library import, day roll-over, applying remote data), so derived changes never beat real progress.
   * Cards that vanished get a tombstone (custom cards only: library cards are re-imported on every launch).
   */
  function track(meta, cards, now, stamp) {
    var m = { init: !!(meta && meta.init), cards: Object.assign({}, meta && meta.cards) }, seen = {};
    (cards || []).forEach(function (c) {
      seen[c.id] = true;
      var h = cardHash(c), e = m.cards[c.id];
      if (!e) m.cards[c.id] = { h: h, t: m.init && stamp ? now : baseStamp(c) };
      else if (e.del) m.cards[c.id] = { h: h, t: stamp ? now : e.t };
      else if (e.h !== h) m.cards[c.id] = { h: h, t: stamp ? now : e.t };
    });
    Object.keys(m.cards).forEach(function (id) {
      if (!seen[id] && !m.cards[id].del && !isLib(id) && stamp) m.cards[id] = { del: true, t: now };
      else if (!seen[id] && !m.cards[id].del) delete m.cards[id];
    });
    return m;
  }
  function remoteTime(r) { return Date.parse(r.updated_at) || 0; }
  function normRef(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ''); }
  /**
   * cards: local deck. meta: from track(). rows: [{card_id, state, updated_at}] from the server. renames: {oldId:{id}}.
   * Returns {cards, meta, push:[{card_id,state,updated_at}], pulled, pushed, removed, changed}.
   * Rules: the newer side wins per card (ties go to the server copy so every device converges); a card only one side has is copied over,
   * except a never-touched library card (t=0), which is only uploaded when opts.full is set (stamped at the epoch); remote tombstones remove the card.
   */
  function mergeCards(cards, meta, rows, renames, opts) {
    renames = renames || {}; opts = opts || {};
    var out = [], push = [], pulled = 0, removed = 0, m = { init: true, cards: Object.assign({}, meta && meta.cards) };
    var remote = {}, localById = {}, refSeen = {};
    (rows || []).forEach(function (r) {
      var rn = renames[r.card_id], id = rn ? rn.id : r.card_id, state = r.state;
      if (rn && state && !state._deleted) state = Object.assign({}, state, { id: rn.id }, rn.ref ? { ref: rn.ref } : {});
      if (!remote[id] || remoteTime(r) > remoteTime(remote[id])) remote[id] = { card_id: id, state: state, updated_at: r.updated_at };
    });
    (cards || []).forEach(function (c) { localById[c.id] = c; refSeen[normRef(c.ref)] = c.id; });
    var ids = {}; Object.keys(localById).concat(Object.keys(remote), Object.keys(m.cards).filter(function (id) { return m.cards[id].del; })).forEach(function (id) { ids[id] = true; });
    var order = (cards || []).map(function (c) { return c.id; });
    Object.keys(ids).forEach(function (id) { if (order.indexOf(id) < 0) order.push(id); });
    order.forEach(function (id) {
      var L = localById[id], e = m.cards[id], R = remote[id], lt = e ? e.t : 0, rt = R ? remoteTime(R) : -1;
      var rDel = R && R.state && R.state._deleted, lDel = e && e.del;
      if (L && !R) {
        out.push(L);
        if (lt > 0) push.push({ card_id: id, state: L, updated_at: new Date(lt).toISOString() });
        // full: also upload never-practised cards the server does not have yet, stamped at the epoch so any real progress
        // on another device (or already on the server) always wins
        else if (opts.full) push.push({ card_id: id, state: L, updated_at: new Date(0).toISOString() });
      } else if (!L && R) {
        if (lDel && lt > rt) { push.push({ card_id: id, state: { _deleted: true }, updated_at: new Date(lt).toISOString() }); return; }
        if (rDel) { m.cards[id] = { del: true, t: rt }; return; }
        if (refSeen[normRef(R.state && R.state.ref)] && refSeen[normRef(R.state.ref)] !== id) return;   // same verse under another id: keep the local one
        out.push(R.state); m.cards[id] = { h: cardHash(R.state), t: rt }; pulled++;
      } else if (L && R) {
        var rh = rDel ? null : cardHash(R.state), same = !rDel && e && e.h === rh;
        if (same) { out.push(L); }
        else if (lt > rt) { out.push(L); push.push({ card_id: id, state: L, updated_at: new Date(lt).toISOString() }); }
        else if (rDel) { removed++; m.cards[id] = { del: true, t: rt }; }
        else { out.push(R.state); m.cards[id] = { h: rh, t: rt }; pulled++; }
      } else if (lDel && !R) {
        push.push({ card_id: id, state: { _deleted: true }, updated_at: new Date(lt).toISOString() });
      }
    });
    var changed = pulled > 0 || removed > 0;
    return { cards: out, meta: m, push: push, pulled: pulled, pushed: push.length, removed: removed, changed: changed };
  }
  /** After a successful push the server copy equals ours: nothing to record beyond what merge already holds. */

  // ---------- verses from public.verses ----------
  function libraryFromRows(rows) {
    return (rows || []).filter(function (r) { return r && r.id && r.reference && r.text; }).sort(function (a, b) { return (a.card_number == null ? 1e9 : a.card_number) - (b.card_number == null ? 1e9 : b.card_number); })
      .map(function (r) {
        var o = { id: r.id, ref: r.reference, translation: r.translation || '', text: r.text, memorized: r.memorized || '' };
        if (r.card_number != null) o.cardNumber = String(r.card_number);
        if (r.notes) o.notes = r.notes;
        return o;
      });
  }
  /**
   * Make the deck follow the verse table: add verses it lacks (as memorized reviews), apply renames, and refresh ref/text/translation/number
   * on cards whose id is a verse id. Schedule and history are never touched. Cards the table does not know are kept.
   */
  function applyVerses(cards, library, S, todayStr) {
    var res = S.migrateLibrary(cards, library, [], todayStr), by = {}, changed = res.changed, n = 0;
    library.forEach(function (v) { by[v.id] = v; });
    var next = res.cards.map(function (c) {
      var v = by[c.id];
      if (!v) return c;
      var u = Object.assign({}, c);
      u.ref = v.ref; u.text = v.text; u.translation = v.translation || c.translation || '';
      if (v.cardNumber != null) u.cardNumber = v.cardNumber;
      if (v.notes) u.notes = v.notes;
      if (stable(u) !== stable(c)) { n++; changed = true; return u; }
      return c;
    });
    return { cards: next, changed: changed, added: res.added, renamed: res.renamed, updated: n };
  }


  // ---------- sign-in link paste (default emails contain only {{ .ConfirmationURL }}, not a 6-digit code) ----------
  var LINK_TYPES = { signup: 1, magiclink: 1, email: 1, recovery: 1, invite: 1, email_change: 1 };
  function decodeComp(s) {
    try { return decodeURIComponent(String(s).replace(/\+/g, ' ')); } catch (e) { return String(s); }
  }
  function parseQuery(qs) {
    var o = {}, i, k, v;
    String(qs || '').replace(/^\?/, '').split('&').forEach(function (p) {
      if (!p) return;
      i = p.indexOf('=');
      k = decodeComp(i < 0 ? p : p.slice(0, i));
      v = decodeComp(i < 0 ? '' : p.slice(i + 1));
      o[k] = v;
    });
    return o;
  }
  function trimUrl(u) { return String(u || '').replace(/[.,;:)\]}>'"]+$/, ''); }
  function urlsIn(text) {
    var out = [], re = /https?:\/\/[^\s<>"'{}|\\^`\[\]]+/g, m;
    while ((m = re.exec(text))) out.push(trimUrl(m[0].replace(/&amp;/g, '&')));
    return out;
  }
  function firstHash(text) {
    var i = text.lastIndexOf('#');
    return i >= 0 ? parseQuery(text.slice(i + 1)) : {};
  }
  /** Order of verifyOtp types to try for a ConfirmationURL. The URL's type is tried first; `email` is the current official type and searches both token columns; signup/magiclink remain in the list because default templates still use them. */
  function typesToTry(type) {
    var t = String(type || '').toLowerCase(), out = [], seen = {};
    function add(x) { if (x && LINK_TYPES[x] && !seen[x]) { seen[x] = 1; out.push(x); } }
    add(t); add('email'); add('magiclink'); add('signup'); add('recovery'); add('invite'); add('email_change');
    return out;
  }
  function fromParams(q, hash) {
    q = q || {}; hash = hash || {};
    if (hash.access_token && hash.refresh_token) return { kind: 'session', access_token: hash.access_token, refresh_token: hash.refresh_token };
    if (q.access_token && q.refresh_token && !q.token) return { kind: 'session', access_token: q.access_token, refresh_token: q.refresh_token };
    var tok = q.token || q.token_hash || hash.token || hash.token_hash;
    var typ = (q.type || hash.type || '').toLowerCase();
    var isVerify = /\/auth\/v1\/verify(?:\?|$|#)/.test(String(q._url || ''));
    if (tok && (isVerify || LINK_TYPES[typ] || !typ)) {
      return { kind: 'token_hash', token_hash: tok, type: LINK_TYPES[typ] ? typ : 'email', redirect_to: q.redirect_to || hash.redirect_to || null };
    }
    if (q.code && !tok) return { kind: 'pkce', code: q.code };
    return null;
  }
  function parseOneUrl(u) {
    u = trimUrl(u);
    var hash = {}, q = {}, pathq = u.split('#');
    hash = parseQuery(pathq[1] || '');
    var base = pathq[0], qi = base.indexOf('?');
    q = qi >= 0 ? parseQuery(base.slice(qi + 1)) : {};
    q._url = u;
    // a page that wraps the ConfirmationURL, e.g. ?confirmation_url=https://.../verify?token=...
    var nested = q.confirmation_url || q.confirmationUrl;
    if (nested && /^https?:/i.test(nested)) {
      var inner = parseOneUrl(nested);
      if (inner) return inner;
    }
    return fromParams(q, hash);
  }
  /**
   * Read a pasted ConfirmationURL, a finished redirect (hash tokens), or a PKCE ?code= URL.
   * GoTrue's GET /auth/v1/verify?token=... uses that `token` as the token hash (it assigns TokenHash = Token).
   */
  function parseSignInLink(text) {
    var raw = String(text || '').trim();
    if (!raw) return { kind: 'invalid', reason: 'Paste the sign-in link from the email.' };
    var digits = raw.replace(/\s+/g, '');
    if (/^\d{6,10}$/.test(digits)) return { kind: 'otp', token: digits };
    raw = raw.replace(/^[<\s]+|[>\s]+$/g, '').replace(/&amp;/g, '&');
    var found = urlsIn(raw), i, p, firstInvalid = null;
    // Prefer a verify URL or a hash-session URL over a bare Site URL that happened to be in the same paste
    var ranked = found.slice().sort(function (a, b) {
      function score(u) {
        if (/\/auth\/v1\/verify/i.test(u)) return 0;
        if (/access_token=/.test(u)) return 1;
        if (/[?&]code=/.test(u)) return 2;
        return 3;
      }
      return score(a) - score(b);
    });
    for (i = 0; i < ranked.length; i++) {
      p = parseOneUrl(ranked[i]);
      if (p && p.kind !== 'invalid') return p;
    }
    // bare query or hash, or the whole string is a URL-encoded ConfirmationURL
    p = parseOneUrl(raw);
    if (p && p.kind !== 'invalid') return p;
    p = fromParams(parseQuery(raw), firstHash(raw));
    if (p) return p;
    return { kind: 'invalid', reason: 'That does not look like a sign-in link. Long-press the link in the email, copy it, and paste it here.' };
  }

  // ---------- endless bookmark (public.user_prefs.endless_resume) ----------
  /** local: Store.loadEndlessResumeMeta() ({cardId, finished, from, at ms} or null; at 0 = saved before sm-v26).
      remote: the user_prefs row ({endless_resume: {cardId, finished, from, at}, updated_at}) or null.
      Newest `at` wins. Returns { apply: meta to save locally | null, push: meta to upsert | null }. */
  function mergeBookmark(local, remote, now) {
    var r = remote && remote.endless_resume && remote.endless_resume.cardId ? remote.endless_resume : null;
    var rAt = r ? (Number(r.at) || Date.parse(remote.updated_at) || 0) : 0;
    var l = local && local.cardId ? local : null, lAt = l ? Number(l.at) || 0 : 0;
    if (!l && !r) return { apply: null, push: null };
    if (!r) return { apply: null, push: { cardId: l.cardId, finished: !!l.finished, from: l.from || l.cardId, at: lAt || now || Date.now() } };
    if (!l || rAt > lAt) {
      if (l && l.cardId === r.cardId && lAt) return { apply: null, push: null };     // same spot, nothing to do
      return { apply: { cardId: r.cardId, finished: !!r.finished, from: r.from || r.cardId, at: rAt || 1 }, push: null };
    }
    if (lAt > rAt) return { apply: null, push: { cardId: l.cardId, finished: !!l.finished, from: l.from || l.cardId, at: lAt } };
    return { apply: null, push: null };
  }
  function bookmarkRow(uid, meta) {
    return { user_id: uid, endless_resume: { cardId: meta.cardId, finished: !!meta.finished, from: meta.from || meta.cardId, at: meta.at }, updated_at: new Date(meta.at).toISOString() };
  }

  return {
    mergeBookmark: mergeBookmark, bookmarkRow: bookmarkRow,
    SETTLE_MS: SETTLE_MS, hashOf: hashOf, stable: stable, attemptUuid: attemptUuid, extFor: extFor, clipPath: clipPath,
    isSettled: isSettled, planFlush: planFlush, markSent: markSent, markFailed: markFailed, trimState: trimState, attemptRow: attemptRow, isAlreadyThere: isAlreadyThere,
    baseStamp: baseStamp, cardHash: cardHash, track: track, mergeCards: mergeCards, libraryFromRows: libraryFromRows, applyVerses: applyVerses,
    parseSignInLink: parseSignInLink, typesToTry: typesToTry
  };
});
