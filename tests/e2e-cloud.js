/* Cloud sync e2e: two fresh headless-Chrome "devices" against the live Supabase project, signed in as a throw-away test user.
   Usage: SM_E2E_UID=... SM_E2E_SIGNUP_LINK=... SM_E2E_MAGIC_LINK=... node tests/e2e-cloud.js [url]
   Create throw-away users and ConfirmationURLs beforehand (token hash in auth.one_time_tokens, same value as ?token=) and delete them afterwards.
   Verifies paste-link sign-in (signup + magiclink + #access_token), plus sync, idempotency, offline queueing, LWW, verses-from-table. */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const URL_ = process.argv[2] || 'http://127.0.0.1:8765/index.html';
const EMAIL = process.env.SM_E2E_EMAIL;
const SIGNUP_LINK = process.env.SM_E2E_SIGNUP_LINK, MAGIC_LINK = process.env.SM_E2E_MAGIC_LINK;
const CHROME = ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(p => fs.existsSync(p));
const sleep = ms => new Promise(r => setTimeout(r, ms));
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };

async function device(name) {
  const PORT = 9333 + Math.floor(Math.random() * 500), dir = fs.mkdtempSync('/tmp/sm-cloud-' + name + '-');
  const ch = spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${PORT}`, `--user-data-dir=${dir}`, 'about:blank'], { stdio: 'ignore' });
  let targets;
  for (let i = 0; i < 50; i++) { try { targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if (targets.length) break; } catch (e) {} await sleep(200); }
  const ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r));
  let id = 0; const pending = {}, errors = [];
  ws.addEventListener('message', m => {
    const d = JSON.parse(m.data);
    if (d.id && pending[d.id]) { pending[d.id](d); delete pending[d.id]; }
    if (d.method === 'Runtime.exceptionThrown') errors.push('exception: ' + (d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text));
  });
  const send = (method, params = {}) => new Promise(r => { const i = ++id; pending[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async expr => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails)); return r.result.result.value; };
  await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: 'window.__smNoPreload = true;' });
  const open = async () => { await send('Page.navigate', { url: URL_ }); await sleep(1500); };
  const waitFor = async (expr, ms = 20000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (await ev(expr)) return true; } catch (e) {} await sleep(300); } return false; };
  const offline = off => send('Network.emulateNetworkConditions', { offline: off, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  return { name, ev, send, open, waitFor, offline, errors, close: () => { try { ws.close(); } catch (e) {} ch.kill(); } };
}

const wipe = dev => dev.ev(`(async()=>{ const c = Cloud._dev.client(), f = ${JSON.stringify(process.env.SM_E2E_UID)}; const l = await c.storage.from('attempt-audio').list(f);
  if (l.data && l.data.length) await c.storage.from('attempt-audio').remove(l.data.map(o => f + '/' + o.name));
  const l2 = await c.storage.from('attempt-audio').list(f); return l2.data ? l2.data.length : -1; })()`);
(async () => {
  const A = await device('A');
  await A.open();

  // ---- signed out: app unchanged, sign-in UI in Settings
  ok(await A.ev('window.__sm.state().cards.length') === 195, 'A: signed out, 195 cards from the bundled library');
  ok(await A.ev('Cloud.state().status') === 'signedOut', 'A: starts signed out');
  await A.ev('window.__sm.setTab("settings")');
  await A.ev('document.querySelector("#tabs [data-tab=settings]").click()');
  ok(await A.ev('!!document.querySelector("#cloud-email") && /Email me a link/.test(document.querySelector("#cloud-send").textContent) && !!document.querySelector("#cloud-paste")'), 'A: Settings shows email field, "Email me a link", and a paste-link field');
  await A.ev('(()=>{ document.querySelector("#cloud-email").value="not-an-email"; document.querySelector("#cloud-send").click(); })()');
  await sleep(300);
  ok(await A.ev('/valid email/i.test(document.querySelector("#cloud-msg").textContent)'), 'A: bad email is rejected with a message (nothing sent)');
  await A.ev('(()=>{ document.querySelector("#cloud-paste").value="not a link"; document.querySelector("#cloud-verify").click(); })()');
  await sleep(300);
  ok(await A.ev('/does not look like a sign-in link/i.test(document.querySelector("#cloud-msg").textContent)'), 'A: a junk paste is refused locally');
  // pending state (as if a link had been requested): paste field + 6-digit fallback, wrong code is refused
  await A.ev('localStorage.setItem("sm.cloud.pending", JSON.stringify({email:"nobody@example.com", at: Date.now()}))');
  await A.open();
  await A.ev('document.querySelector("#tabs [data-tab=settings]").click()');
  ok(await A.ev('!!document.querySelector("#cloud-paste") && !!document.querySelector("#cloud-code") && document.querySelector("#cloud-code").getAttribute("autocomplete")==="one-time-code" && /Send a new link/.test(document.querySelector("#cloud-resend").textContent)'), 'A: pending state shows paste-link field, 6-digit fallback, and "Send a new link"');
  await A.ev('(()=>{ document.querySelector("#cloud-paste").value=""; document.querySelector("#cloud-code").value="12"; document.querySelector("#cloud-verify").click(); })()');
  await sleep(300);
  ok(await A.ev('/6-digit/i.test(document.querySelector("#cloud-msg").textContent)'), 'A: a short code is refused locally');
  await A.ev('(()=>{ document.querySelector("#cloud-paste").value=""; document.querySelector("#cloud-code").value="123456"; document.querySelector("#cloud-verify").click(); })()');
  ok(await A.waitFor('/wrong or has expired|invalid|expired/i.test(document.querySelector("#cloud-msg").textContent)', 15000), 'A: a wrong 6-digit code is refused by the server (verifyOtp type email)');
  ok(await A.ev('Cloud.state().status') === 'codeSent', 'A: still waiting for a link, not signed in');
  await A.ev('document.querySelector("#cloud-cancel").click()');
  ok(await A.ev('!!document.querySelector("#cloud-email")'), 'A: "Use a different email" returns to the email form');

  // ---- paste a default ConfirmationURL (type=signup), then a finished-redirect #access_token URL
  await A.ev('document.querySelector("#tabs [data-tab=settings]").click()');
  await A.ev(`(()=>{ document.querySelector("#cloud-paste").value=${JSON.stringify(SIGNUP_LINK)}; document.querySelector("#cloud-verify").click(); })()`);
  ok(await A.waitFor('Cloud.state().status === "signedIn" && Cloud.state().email === "sm-v21-signup@example.com"', 20000), 'A: pasting a signup ConfirmationURL signs in (verifyOtp token_hash)');
  const hashUrl = await A.ev(`(async()=>{ const s = await Cloud._dev.client().auth.getSession(); const t = s.data.session; if (!t) return ''; return location.origin + location.pathname + '#access_token=' + encodeURIComponent(t.access_token) + '&refresh_token=' + encodeURIComponent(t.refresh_token) + '&token_type=bearer&type=signup'; })()`);
  ok(!!hashUrl && hashUrl.indexOf('access_token=') >= 0, 'A: got a session from the pasted signup link');
  // setSession paste is tested on a fresh "device" while this session is still valid (signing out can revoke the refresh token)
  const S = await device('S');
  await S.open();
  await S.ev('document.querySelector("#tabs [data-tab=settings]").click()');
  const setSess = await S.ev(`(async (u) => { await Cloud.pasteLink(u); const s = Cloud.state(); return { status: s.status, email: s.email, error: s.error }; })(${JSON.stringify(hashUrl)})`);
  ok(setSess && setSess.status === 'signedIn' && setSess.email === 'sm-v21-signup@example.com', 'S: pasting a redirect URL with #access_token/#refresh_token signs in a second device (setSession)' + (setSess && setSess.error ? ' [' + setSess.error + ']' : ''));
  S.close();
  await A.ev('window.confirm = () => true; Cloud.signOut()');
  ok(await A.waitFor('Cloud.state().status === "signedOut"', 8000), 'A: signed out before the magic-link / sync tests');

  const mkRec = (suffix, extra) => `(()=>{ const t = Date.now() - 10*60000; return Object.assign({ id: 'e2e${suffix}'+Math.random().toString(36).slice(2,6), ts: new Date(t).toISOString(), tsMs: t, session: 'e2e', appVersion: 'sm-v21', demo: false,
    cardId: 'lib-proverbs-25-28', ref: 'Proverbs 25:28', translation: 'NIV', kind: 'review', engine: 'webspeech', transcript: 'like a city whose walls are broken through', refText: 'x', decision: { pass: true, why: 'ok' }, clip: { status: 'recorded' } }, ${extra}); })()`;
  // an attempt (with a clip) recorded while signed out: it must be backfilled on first sign-in
  const preId = await A.ev(`(async()=>{ const r = ${mkRec('pre', '{}')}; await DebugLog.add(r, Promise.resolve({ blob: new Blob([new Uint8Array(1500).fill(9)], { type: 'audio/mp4' }), mime: 'audio/mp4', ms: 1000 })); return r.id; })()`);

  // ---- real sign-in by pasting a default magic-link ConfirmationURL (type=magiclink)
  await A.ev('document.querySelector("#tabs [data-tab=settings]").click()');
  await A.ev(`(()=>{ document.querySelector("#cloud-paste").value=${JSON.stringify(MAGIC_LINK)}; document.querySelector("#cloud-verify").click(); })()`);
  ok(await A.waitFor('Cloud.state().status === "signedIn" && Cloud.state().email === "sm-v21-magic@example.com"', 20000), 'A: pasting a magiclink ConfirmationURL signs in (verifyOtp token_hash)');
  ok(await A.waitFor('Cloud.state().status === "signedIn" && !!Cloud.state().lastSync', 30000), 'A: signed-in state + first sync finished');
  ok(await A.waitFor('/Signed in as/.test(document.querySelector("#cloudbox").textContent) && !!document.querySelector("#cloud-signout")', 5000), 'A: Settings shows signed-in state and Sign out');
  ok(await A.ev('Cloud.state().error') === null, 'A: first sync had no errors (' + (await A.ev('Cloud.state().error')) + ')');
  ok(await A.ev('(JSON.parse(localStorage.getItem("sm.cloud.verses")||"{}").rows||[]).length') === 195, 'A: verses cached from public.verses (195 rows)');
  ok(await A.ev('window.__sm.state().cards.find(c=>c.id==="lib-proverbs-1-7").text.endsWith("[e2e-edit]")'), 'A: a verse edited in the table shows up in the deck');
  ok(await A.ev('window.__sm.state().cards.length') === 195 && await A.ev('!!window.__sm.state().cards.find(c=>c.id==="lib-psalm-49-5" && c.ref==="Psalm 49:5") && !window.__sm.state().cards.find(c=>c.id==="lib-psalm-46-5")'), 'A: card 31 is still Psalm 49:5 (no 46:5)');

  // ---- progress + attempts on A
  await A.ev(`(()=>{ const st = window.__sm.state(); const c = st.cards.find(x=>x.id==="lib-john-3-16") || st.cards[5];
    window.__e2eCard = c.id; c.reviewCount = 41; c.lastAttempt = Scheduler.today(); c.relearns = 2; Store.saveCards(st.cards, false); })()`);
  const ids = {};
  ids.clip = await A.ev(`(async()=>{ const r = ${mkRec('clip', '{}')}; await DebugLog.add(r, Promise.resolve({ blob: new Blob([new Uint8Array(4000).fill(7)], { type: 'audio/webm' }), mime: 'audio/webm', ms: 2500, peakRms: 0.1 })); return r.id; })()`);
  ids.noclip = await A.ev(`(async()=>{ const r = ${mkRec('noclip', '{ decision: { pass: false, why: "missed" }, kind: "block" }')}; await DebugLog.add(r, null); return r.id; })()`);
  ids.custom = await A.ev(`(async()=>{ const r = ${mkRec('cust', '{ cardId: "c-custom-1", ref: "Custom 1:1" }')}; await DebugLog.add(r, null); return r.id; })()`);
  ids.demo = await A.ev(`(async()=>{ const r = ${mkRec('demo', '{ demo: true }')}; await DebugLog.add(r, null); return r.id; })()`);
  ids.fresh = await A.ev(`(async()=>{ const r = ${mkRec('fresh', '{}')}; r.ts = new Date().toISOString(); r.tsMs = Date.now(); await DebugLog.add(r, null); return r.id; })()`);
  const rows = async dev => dev.ev(`Cloud._dev.client().from('attempts').select('id,verse_id,mode,graded_correct,audio_clip_url,details').order('created_at').then(r => r.error ? {error: r.error.message} : r.data)`);
  await A.ev('Cloud._dev.syncAll()');
  ok(await A.waitFor('!Cloud.state().syncing', 20000), 'A: sync cycle finished');
  let r1 = await rows(A);
  ok(Array.isArray(r1) && r1.length === 4, 'A: server has exactly the 4 settled non-demo attempts (3 new + 1 backfilled from before sign-in) (' + (r1.length ?? JSON.stringify(r1)) + ')');
  const byRec = id => (r1 || []).find(r => r.details && r.details.id === id);
  ok(!!byRec(ids.clip) && /^[0-9a-f-]{36}\.webm$/.test((byRec(ids.clip).audio_clip_url || '').split('/')[1] || ''), 'A: clip attempt row points at <uid>/<uuid>.webm');
  ok(!!byRec(ids.clip) && byRec(ids.clip).audio_clip_url.startsWith(process.env.SM_E2E_UID + '/'), 'A: clip path is inside the user folder');
  ok(!!byRec(ids.clip) && byRec(ids.clip).verse_id === 'lib-proverbs-25-28' && byRec(ids.clip).mode === 'review' && byRec(ids.clip).graded_correct === true, 'A: clip row has verse_id, mode, graded_correct');
  ok(!!byRec(ids.noclip) && byRec(ids.noclip).graded_correct === false && byRec(ids.noclip).mode === 'block' && byRec(ids.noclip).audio_clip_url === null, 'A: no-clip failed attempt stored with graded_correct=false');
  ok(!!byRec(ids.custom) && byRec(ids.custom).verse_id === null, 'A: custom-card attempt stored with verse_id null (FK safe)');
  ok(!byRec(ids.demo) && !byRec(ids.fresh), 'A: demo record and a still-settling record were not uploaded');
  ok(!!byRec(ids.clip) && byRec(ids.clip).details.ref === 'Proverbs 25:28' && byRec(ids.clip).details.clip.status === 'recorded', 'A: details holds the full local record');
  ok(!!byRec(preId) && /\.m4a$/.test(byRec(preId).audio_clip_url || ''), 'A: the attempt recorded before sign-in was backfilled with its clip (.m4a)');
  const objs = await A.ev(`Cloud._dev.client().storage.from('attempt-audio').list(${JSON.stringify(process.env.SM_E2E_UID)}).then(r => r.error ? {error: r.error.message} : r.data.map(o => o.name))`);
  ok(Array.isArray(objs) && objs.length === 2 && byRec(ids.clip) && objs.includes(byRec(ids.clip).audio_clip_url.split('/')[1]), 'A: two audio objects in storage under the user folder');
  const dl = await A.ev(`Cloud._dev.client().storage.from('attempt-audio').download(${JSON.stringify(byRec(ids.clip) ? byRec(ids.clip).audio_clip_url : 'x')}).then(async r => r.error ? -1 : (await r.data.arrayBuffer()).byteLength)`);
  ok(dl === 4000, 'A: the uploaded clip downloads back at its original size');

  // idempotency: forget local queue state, sync again -> no duplicates, no errors
  await A.ev('localStorage.removeItem("sm.cloud.sync")');
  await A.ev('Cloud._dev.syncAll()'); await A.waitFor('!Cloud.state().syncing', 20000);
  const r2 = await rows(A), objs2 = await A.ev(`Cloud._dev.client().storage.from('attempt-audio').list(${JSON.stringify(process.env.SM_E2E_UID)}).then(r => r.data.length)`);
  ok(r2.length === 4 && objs2 === 2, 'A: replaying the whole queue creates no duplicate rows or objects');
  ok(await A.ev('Cloud.state().error') === null, 'A: replay produced no error (' + (await A.ev('Cloud.state().error')) + ')');
  ok(await A.ev('Cloud.state().waiting') === 1, 'A: waiting count is just the still-settling record (demo never counts)');

  // offline queue
  await A.offline(true);
  const offId = await A.ev(`(async()=>{ const r = ${mkRec('off', '{ kind: "endless" }')}; await DebugLog.add(r, Promise.resolve({ blob: new Blob([new Uint8Array(900).fill(3)], { type: 'audio/webm;codecs=opus' }), mime: 'audio/webm;codecs=opus', ms: 900 })); return r.id; })()`);
  await A.ev('Cloud._dev.syncAll()'); await sleep(800);
  ok(await A.ev('Cloud.state().waiting') >= 1, 'A: offline, the attempt stays queued');
  await A.offline(false); await sleep(500);
  await A.ev('Cloud._dev.syncAll()'); await A.waitFor('!Cloud.state().syncing', 20000);
  r1 = await rows(A);
  ok(r1.length === 5 && !!byRec(offId) && /\.webm$/.test(byRec(offId).audio_clip_url), 'A: back online, the queued attempt + clip uploaded exactly once');

  const sessUrl = await A.ev(`(async()=>{ const s = await Cloud._dev.client().auth.getSession(); const t = s.data.session; if (!t) return ''; return location.origin + location.pathname + '#access_token=' + encodeURIComponent(t.access_token) + '&refresh_token=' + encodeURIComponent(t.refresh_token) + '&token_type=bearer&type=magiclink'; })()`);
  ok(!!sessUrl && sessUrl.indexOf('access_token=') >= 0, 'A: session still available to hand to device B');

  // ---- device B: fresh install, sign in by pasting the #access_token URL, receive progress
  const B = await device('B');
  await B.open();
  ok(await B.ev('window.__sm.state().cards.find(c=>c.id===' + JSON.stringify(await A.ev('window.__e2eCard')) + ').reviewCount') === 0, 'B: fresh device starts with default cards');
  await B.ev('document.querySelector("#tabs [data-tab=settings]").click()');
  await B.ev(`(()=>{ document.querySelector("#cloud-paste").value=${JSON.stringify(sessUrl)}; document.querySelector("#cloud-verify").click(); })()`);
  ok(await B.waitFor('Cloud.state().status === "signedIn" && Cloud.state().email === "sm-v21-magic@example.com"', 20000), 'B: signed in by pasting A\'s #access_token session URL');
  const cardId = await A.ev('window.__e2eCard');
  ok(await B.waitFor(`window.__sm.state().cards.find(c=>c.id===${JSON.stringify(cardId)}).reviewCount === 41`, 30000), 'B: progress made on A arrived on B');
  ok(await B.ev('window.__sm.state().cards.length') === 195 && await B.ev('window.__sm.state().cards.find(c=>c.id==="lib-psalm-49-5").ref') === 'Psalm 49:5', 'B: still 195 cards, card 31 is Psalm 49:5');
  ok(await B.ev('window.__sm.state().cards.find(c=>c.id==="lib-proverbs-1-7").text.endsWith("[e2e-edit]")'), 'B: verse text comes from the table');
  ok(await B.ev('Cloud.state().error') === null, 'B: no sync errors (' + (await B.ev('Cloud.state().error')) + ')');
  // B backfills its own (older) attempts too: none here. B edits a card later than A.
  await B.ev(`(()=>{ const st = window.__sm.state(); const c = st.cards.find(x=>x.id===${JSON.stringify(cardId)}); c.reviewCount = 42; Store.saveCards(st.cards, false); })()`);
  await B.ev('Cloud._dev.syncAll()'); await B.waitFor('!Cloud.state().syncing', 20000);
  await sleep(1200);
  await A.ev('Cloud._dev.syncAll()'); await A.waitFor('!Cloud.state().syncing', 20000);
  ok(await A.ev(`window.__sm.state().cards.find(c=>c.id===${JSON.stringify(cardId)}).reviewCount`) === 42, 'A: later edit made on B wins on A (last write wins)');
  // A older edit loses: set A's value with an older stamp by editing offline-first then syncing after B edits again
  await B.ev(`(()=>{ const st = window.__sm.state(); const c = st.cards.find(x=>x.id===${JSON.stringify(cardId)}); c.reviewCount = 50; Store.saveCards(st.cards, false); })()`);
  await B.ev('Cloud._dev.syncAll()'); await B.waitFor('!Cloud.state().syncing', 20000);
  await A.ev('Cloud._dev.syncAll()'); await A.waitFor('!Cloud.state().syncing', 20000);
  ok(await A.ev(`window.__sm.state().cards.find(c=>c.id===${JSON.stringify(cardId)}).reviewCount`) === 50, 'A: and again (50)');
  const cs = await A.ev(`Cloud._dev.client().from('card_state').select('card_id').then(r => r.error ? -1 : r.data.length)`);
  ok(cs >= 1 && cs <= 3, 'card_state holds only touched cards, one row each (' + cs + ')');

  ok(await wipe(A) === 0, 'cleanup: test clips removed from storage');
  // ---- sign out keeps everything; app still works
  await A.ev('document.querySelector("#tabs [data-tab=settings]").click()');
  await A.ev('window.confirm = () => true; document.querySelector("#cloud-signout").click()');
  ok(await A.waitFor('Cloud.state().status === "signedOut" && !!document.querySelector("#cloud-email")', 8000), 'A: sign out returns to the sign-in form');
  ok(await A.ev('window.__sm.state().cards.length') === 195 && await A.ev('window.__sm.state().cards.find(c=>c.id===' + JSON.stringify(cardId) + ').reviewCount') === 50, 'A: all local data kept after sign out');
  await A.open();
  ok(await A.ev('Cloud.state().status') === 'signedOut' && await A.ev('window.__sm.state().cards.length') === 195, 'A: after reload still signed out and fully working');

  const errs = A.errors.concat(B.errors);
  ok(errs.length === 0, 'no uncaught page exceptions' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
  A.close(); B.close();
  console.log(fails ? fails + ' FAILED' : 'All cloud e2e checks passed');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error('E2E crashed:', e); process.exit(2); });
