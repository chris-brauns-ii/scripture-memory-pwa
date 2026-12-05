/* Cloud sync e2e: two fresh headless-Chrome "devices" against the live Supabase project, signed in as throw-away test users.
   Usage: SM_E2E_UID=... SM_E2E_EMAIL=... SM_E2E_MAGIC_LINK=... SM_E2E_UID2=... SM_E2E_EMAIL2=... SM_E2E_SIGNUP_LINK=... node tests/e2e-cloud.js [url]
   Create throw-away users and ConfirmationURLs beforehand (token hash in auth.one_time_tokens, same value as ?token=) and delete them afterwards.
   Verifies the sign-in gate, legacy-data migration, per-user isolation, offline cached session, paste-link sign-in, sync, LWW. */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const URL_ = process.argv[2] || 'http://127.0.0.1:8765/index.html';
const EMAIL = process.env.SM_E2E_EMAIL;
const EMAIL2 = process.env.SM_E2E_EMAIL2;
const UID = process.env.SM_E2E_UID, UID2 = process.env.SM_E2E_UID2;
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
  const pasteAndEnter = async (link) => {
    await ev(`(()=>{ const el = document.querySelector("#cloud-paste"); if (!el) return { missing: true }; el.value=${JSON.stringify(link)}; const b = document.querySelector("#cloud-verify"); if (b) b.click(); return { clicked: !!b }; })()`);
    const okEnter = await waitFor('Cloud.state().status === "signedIn" && window.__sm && window.__sm.state() && window.__sm.state().gated === false && window.__sm.state().cards.length >= 195', 25000);
    if (!okEnter) {
      const snap = await ev(`({ status: Cloud.state().status, email: Cloud.state().email, error: Cloud.state().error, msg: Cloud.state().msg, gated: window.__sm && window.__sm.state().gated, n: window.__sm && window.__sm.state().cards.length, uid: window.__sm && window.__sm.state().uid, text: (document.querySelector("#cloud-msg")||{}).textContent, hasPaste: !!document.querySelector("#cloud-paste") })`);
      console.log('pasteAndEnter failed:', JSON.stringify(snap));
    }
    return okEnter;
  };
  return { name, ev, send, open, waitFor, offline, pasteAndEnter, errors, close: () => { try { ws.close(); } catch (e) {} ch.kill(); } };
}

const wipe = (dev, uid) => dev.ev(`(async()=>{ const c = Cloud._dev.client(), f = ${JSON.stringify(uid)}; const l = await c.storage.from('attempt-audio').list(f);
  if (l.data && l.data.length) await c.storage.from('attempt-audio').remove(l.data.map(o => f + '/' + o.name));
  const l2 = await c.storage.from('attempt-audio').list(f); return l2.data ? l2.data.length : -1; })()`);

(async () => {
  const A = await device('A');
  await A.open();

  // ---- gate: nothing else is reachable
  ok(await A.ev('Cloud.state().status') === 'signedOut' || await A.ev('Cloud.state().status') === 'codeSent', 'A: starts signed out');
  ok(await A.ev('window.__sm.state().gated === true && window.__sm.state().cards.length === 0'), 'A: gate is up and no cards are loaded');
  ok(await A.ev('document.getElementById("tabs").hidden === true && document.body.classList.contains("gated")'), 'A: tab bar is hidden');
  ok(await A.ev('!!document.querySelector("#cloud-email") && /Email me a link/.test(document.querySelector("#cloud-send").textContent) && !!document.querySelector("#cloud-paste")'), 'A: gate shows email, "Email me a link", and a paste-link field');
  await A.ev('(()=>{ document.querySelector("#cloud-email").value="not-an-email"; document.querySelector("#cloud-send").click(); })()');
  await sleep(300);
  ok(await A.ev('/valid email/i.test(document.querySelector("#cloud-msg").textContent)'), 'A: bad email is rejected with a message (nothing sent)');
  await A.ev('(()=>{ document.querySelector("#cloud-paste").value="not a link"; document.querySelector("#cloud-verify").click(); })()');
  await sleep(300);
  ok(await A.ev('/does not look like a sign-in link/i.test(document.querySelector("#cloud-msg").textContent)'), 'A: a junk paste is refused locally');
  await A.ev('localStorage.setItem("sm.cloud.pending", JSON.stringify({email:"nobody@example.com", at: Date.now()}))');
  await A.open();
  ok(await A.ev('window.__sm.state().gated === true && !!document.querySelector("#cloud-paste") && !!document.querySelector("#cloud-code") && document.querySelector("#cloud-code").getAttribute("autocomplete")==="one-time-code" && /Send a new link/.test(document.querySelector("#cloud-resend").textContent)'), 'A: pending state stays on the gate with paste-link, 6-digit fallback, and "Send a new link"');
  await A.ev('(()=>{ document.querySelector("#cloud-paste").value=""; document.querySelector("#cloud-code").value="12"; document.querySelector("#cloud-verify").click(); })()');
  await sleep(300);
  ok(await A.ev('/6-digit/i.test(document.querySelector("#cloud-msg").textContent)'), 'A: a short code is refused locally');
  await A.ev('(()=>{ document.querySelector("#cloud-paste").value=""; document.querySelector("#cloud-code").value="123456"; document.querySelector("#cloud-verify").click(); })()');
  ok(await A.waitFor('/wrong or has expired|invalid|expired/i.test(document.querySelector("#cloud-msg").textContent)', 15000), 'A: a wrong 6-digit code is refused by the server (verifyOtp type email)');
  ok(await A.ev('Cloud.state().status') === 'codeSent', 'A: still waiting for a link, not signed in');
  await A.ev('document.querySelector("#cloud-cancel").click()');
  ok(await A.ev('!!document.querySelector("#cloud-email") && window.__sm.state().gated === true'), 'A: "Use a different email" returns to the email form, still gated');

  // ---- plant un-keyed sm-v21 data, then first sign-in should adopt it
  await A.ev(`(()=>{
    const t = Scheduler.today();
    const card = Object.assign(Scheduler.makeCard({ id:'lib-john-8-32', ref:'John 8:32', text:'and you will know the truth, and the truth will set you free.', translation:'ESV' }, t), { phase:'review', reviewCount: 77, relearns: 1, due: t, reviewStart: t });
    localStorage.setItem('sm.cards', JSON.stringify([card]));
    localStorage.setItem('sm.log', JSON.stringify([{ id:'legacy-log', ts: new Date().toISOString(), cardId:'lib-john-8-32' }]));
    localStorage.setItem('sm.endless.resume', JSON.stringify('lib-john-8-32'));
  })()`);
  const mkRec = (suffix, extra) => `(()=>{ const t = Date.now() - 10*60000; return Object.assign({ id: 'e2e${suffix}'+Math.random().toString(36).slice(2,6), ts: new Date(t).toISOString(), tsMs: t, session: 'e2e', appVersion: 'sm-v22', demo: false,
    cardId: 'lib-proverbs-25-28', ref: 'Proverbs 25:28', translation: 'NIV', kind: 'review', engine: 'webspeech', transcript: 'like a city whose walls are broken through', refText: 'x', decision: { pass: true, why: 'ok' }, clip: { status: 'recorded' } }, ${extra}); })()`;
  const preId = await A.ev(`(async()=>{ const r = ${mkRec('pre', '{}')}; await DebugLog.add(r, Promise.resolve({ blob: new Blob([new Uint8Array(1500).fill(9)], { type: 'audio/mp4' }), mime: 'audio/mp4', ms: 1000 })); return r.id; })()`);

  ok(await A.pasteAndEnter(MAGIC_LINK), 'A: pasting a magiclink ConfirmationURL signs in and leaves the gate (verifyOtp token_hash)');
  ok(await A.ev('Cloud.state().email') === EMAIL, 'A: signed in as the first (magic) user');
  ok(await A.ev('window.__sm.state().cards.length') === 195, 'A: 195-verse library after first sign-in');
  ok(await A.ev('window.__sm.state().cards.find(c=>c.id==="lib-john-8-32").reviewCount') === 77, 'A: un-keyed progress migrated to the first account (reviewCount 77)');
  ok(await A.ev('localStorage.getItem("sm.legacy.migratedTo")') === UID, 'A: legacy flag names the first user');
  ok(await A.ev('!!localStorage.getItem("sm.cards") && !!localStorage.getItem("sm.u.' + UID + '.cards")'), 'A: original un-keyed keys were copied, not deleted');
  ok(await A.ev('JSON.parse(localStorage.getItem("sm.u.' + UID + '.endless.resume")||"null")') === 'lib-john-8-32', 'A: endless bookmark migrated');
  ok(await A.waitFor('Cloud.state().status === "signedIn" && !!Cloud.state().lastSync', 30000), 'A: first sync finished (legacy progress merges with card_state, last write wins)');
  await A.ev('document.querySelector("#tabs [data-tab=settings]").click()');
  ok(await A.waitFor('/Signed in as/.test(document.querySelector("#cloudbox").textContent) && !!document.querySelector("#cloud-signout")', 5000), 'A: Settings shows signed-in email and Sign out');
  ok(await A.ev('Cloud.state().error') === null, 'A: first sync had no errors (' + (await A.ev('Cloud.state().error')) + ')');
  ok(await A.ev('(JSON.parse(localStorage.getItem("sm.cloud.verses")||"{}").rows||[]).length') === 195, 'A: verses cached from public.verses (195 rows)');
  ok(await A.ev('!!window.__sm.state().cards.find(c=>c.id==="lib-psalm-49-5" && c.ref==="Psalm 49:5") && !window.__sm.state().cards.find(c=>c.id==="lib-psalm-46-5")'), 'A: card 31 is still Psalm 49:5 (no 46:5)');

  // ---- offline cached session: reload while offline stays signed in
  await A.offline(true);
  await A.open();
  ok(await A.ev('Cloud.state().status === "signedIn" && window.__sm.state().gated === false && window.__sm.state().cards.length === 195'), 'A: offline reload keeps the cached session and the deck');
  ok(await A.ev('window.__sm.state().cards.find(c=>c.id==="lib-john-8-32").reviewCount') === 77, 'A: migrated progress still there offline');
  await A.offline(false); await sleep(500);
  await A.ev('Cloud._dev.syncAll()'); await A.waitFor('!Cloud.state().syncing', 20000);

  // ---- progress + attempts on A
  await A.ev(`(()=>{ const st = window.__sm.state(); const c = st.cards.find(x=>x.id==="lib-john-8-32") || st.cards[5];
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
  ok(Array.isArray(r1) && r1.length === 4, 'A: server has exactly the 4 settled non-demo attempts (3 new + 1 migrated from before sign-in) (' + (r1.length ?? JSON.stringify(r1)) + ')');
  const byRec = id => (r1 || []).find(r => r.details && r.details.id === id);
  ok(!!byRec(ids.clip) && /^[0-9a-f-]{36}\.webm$/.test((byRec(ids.clip).audio_clip_url || '').split('/')[1] || ''), 'A: clip attempt row points at <uid>/<uuid>.webm');
  ok(!!byRec(ids.clip) && byRec(ids.clip).audio_clip_url.startsWith(UID + '/'), 'A: clip path is inside the user folder');
  ok(!!byRec(ids.clip) && byRec(ids.clip).verse_id === 'lib-proverbs-25-28' && byRec(ids.clip).mode === 'review' && byRec(ids.clip).graded_correct === true, 'A: clip row has verse_id, mode, graded_correct');
  ok(!!byRec(ids.noclip) && byRec(ids.noclip).graded_correct === false && byRec(ids.noclip).mode === 'block' && byRec(ids.noclip).audio_clip_url === null, 'A: no-clip failed attempt stored with graded_correct=false');
  ok(!!byRec(ids.custom) && byRec(ids.custom).verse_id === null, 'A: custom-card attempt stored with verse_id null (FK safe)');
  ok(!byRec(ids.demo) && !byRec(ids.fresh), 'A: demo record and a still-settling record were not uploaded');
  ok(!!byRec(ids.clip) && byRec(ids.clip).details.ref === 'Proverbs 25:28' && byRec(ids.clip).details.clip.status === 'recorded', 'A: details holds the full local record');
  ok(!!byRec(preId) && /\.m4a$/.test(byRec(preId).audio_clip_url || ''), 'A: the attempt recorded before sign-in was adopted and backfilled with its clip (.m4a)');
  const objs = await A.ev(`Cloud._dev.client().storage.from('attempt-audio').list(${JSON.stringify(UID)}).then(r => r.error ? {error: r.error.message} : r.data.map(o => o.name))`);
  ok(Array.isArray(objs) && objs.length === 2 && byRec(ids.clip) && objs.includes(byRec(ids.clip).audio_clip_url.split('/')[1]), 'A: two audio objects in storage under the user folder');
  const dl = await A.ev(`Cloud._dev.client().storage.from('attempt-audio').download(${JSON.stringify(byRec(ids.clip) ? byRec(ids.clip).audio_clip_url : 'x')}).then(async r => r.error ? -1 : (await r.data.arrayBuffer()).byteLength)`);
  ok(dl === 4000, 'A: the uploaded clip downloads back at its original size');

  // idempotency: forget local queue state, sync again -> no duplicates
  await A.ev('localStorage.removeItem("sm.u.' + UID + '.cloud.sync")');
  await A.ev('Cloud._dev.syncAll()'); await A.waitFor('!Cloud.state().syncing', 20000);
  const r2 = await rows(A), objs2 = await A.ev(`Cloud._dev.client().storage.from('attempt-audio').list(${JSON.stringify(UID)}).then(r => r.data.length)`);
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

  // ---- device B: fresh install starts at the gate, then receives progress
  const B = await device('B');
  await B.open();
  ok(await B.ev('window.__sm.state().gated === true && window.__sm.state().cards.length === 0'), 'B: fresh device starts at the sign-in gate');
  ok(await B.pasteAndEnter(sessUrl), 'B: signed in by pasting A\'s #access_token session URL');
  ok(await B.ev('Cloud.state().email') === EMAIL, 'B: signed in as the same user');
  const cardId = await A.ev('window.__e2eCard');
  ok(await B.waitFor(`window.__sm.state().cards.find(c=>c.id===${JSON.stringify(cardId)}).reviewCount === 41`, 30000), 'B: progress made on A arrived on B');
  ok(await B.ev('window.__sm.state().cards.length') === 195 && await B.ev('window.__sm.state().cards.find(c=>c.id==="lib-psalm-49-5").ref') === 'Psalm 49:5', 'B: still 195 cards, card 31 is Psalm 49:5');
  ok(await B.ev('Cloud.state().error') === null, 'B: no sync errors (' + (await B.ev('Cloud.state().error')) + ')');
  await B.ev(`(()=>{ const st = window.__sm.state(); const c = st.cards.find(x=>x.id===${JSON.stringify(cardId)}); c.reviewCount = 42; Store.saveCards(st.cards, false); })()`);
  await B.ev('Cloud._dev.syncAll()'); await B.waitFor('!Cloud.state().syncing', 20000);
  await sleep(1200);
  await A.ev('Cloud._dev.syncAll()'); await A.waitFor('!Cloud.state().syncing', 20000);
  ok(await A.ev(`window.__sm.state().cards.find(c=>c.id===${JSON.stringify(cardId)}).reviewCount`) === 42, 'A: later edit made on B wins on A (last write wins)');
  await B.ev(`(()=>{ const st = window.__sm.state(); const c = st.cards.find(x=>x.id===${JSON.stringify(cardId)}); c.reviewCount = 50; Store.saveCards(st.cards, false); })()`);
  await B.ev('Cloud._dev.syncAll()'); await B.waitFor('!Cloud.state().syncing', 20000);
  await A.ev('Cloud._dev.syncAll()'); await A.waitFor('!Cloud.state().syncing', 20000);
  ok(await A.ev(`window.__sm.state().cards.find(c=>c.id===${JSON.stringify(cardId)}).reviewCount`) === 50, 'A: and again (50)');
  const cs = await A.ev(`Cloud._dev.client().from('card_state').select('card_id').then(r => r.error ? -1 : r.data.length)`);
  ok(cs >= 1 && cs <= 3, 'card_state holds only touched cards, one row each (' + cs + ')');

  ok(await wipe(A, UID) === 0, 'cleanup: test clips removed from storage');

  // ---- sign out hides data but does not delete it
  await A.ev('document.querySelector("#tabs [data-tab=settings]").click()');
  await A.ev('window.confirm = () => true; document.querySelector("#cloud-signout").click()');
  ok(await A.waitFor('Cloud.state().status === "signedOut" && window.__sm.state().gated === true && !!document.querySelector("#cloud-email")', 8000), 'A: sign out returns to the sign-in gate');
  ok(await A.ev('window.__sm.state().cards.length') === 0, 'A: the deck is hidden while signed out');
  ok(await A.ev('JSON.parse(localStorage.getItem("sm.u.' + UID + '.cards")||"[]").find(c=>c.id===' + JSON.stringify(cardId) + ').reviewCount') === 50, 'A: per-user cards are still on the device after sign out');
  await A.open();
  ok(await A.ev('Cloud.state().status') === 'signedOut' && await A.ev('window.__sm.state().gated === true') && await A.ev('window.__sm.state().cards.length') === 0, 'A: after reload still gated, data still hidden');

  // ---- second user on the same device is isolated; first user's data is untouched
  ok(await A.pasteAndEnter(SIGNUP_LINK), 'A: pasting a signup ConfirmationURL signs in the second user');
  ok(await A.ev('Cloud.state().email') === EMAIL2, 'A: now signed in as the second user');
  ok(await A.ev('window.__sm.state().cards.length') === 195, 'A: second user gets the 195-verse library');
  ok(await A.ev('(window.__sm.state().cards.find(c=>c.id==="lib-john-8-32")||{}).reviewCount') !== 50, 'A: second user does not see the first user\'s reviewCount');
  ok(await A.ev('localStorage.getItem("sm.legacy.migratedTo")') === UID, 'A: second user does not steal the legacy flag');
  ok(await A.ev('JSON.parse(localStorage.getItem("sm.u.' + UID + '.cards")||"[]").find(c=>c.id===' + JSON.stringify(cardId) + ').reviewCount') === 50, 'A: first user\'s stored cards are unchanged');
  await A.ev('document.querySelector("#tabs [data-tab=settings]").click()');
  await A.ev('window.confirm = () => true; document.querySelector("#cloud-signout").click()');
  ok(await A.waitFor('window.__sm.state().gated === true', 8000), 'A: signed out the second user');
  ok(await A.pasteAndEnter(sessUrl), 'A: first user can sign back in with the cached session URL');
  ok(await A.ev('Cloud.state().email') === EMAIL && await A.ev(`window.__sm.state().cards.find(c=>c.id===${JSON.stringify(cardId)}).reviewCount`) === 50, 'A: first user\'s progress is still 50 after the second user left');

  const errs = A.errors.concat(B.errors);
  ok(errs.length === 0, 'no uncaught page exceptions' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
  A.close(); B.close();
  console.log(fails ? fails + ' FAILED' : 'All cloud e2e checks passed');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error('E2E crashed:', e); process.exit(2); });
