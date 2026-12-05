/* Password sign-in e2e against the live Supabase project, with ONE throw-away user (create it beforehand, delete it afterwards).
   Usage: SM_PW_EMAIL=... SM_PW_PASS=... node tests/e2e-password.js [url]
   Verifies: gate shows email+password, a wrong password is refused with a clear message, the right password signs in and opens the app,
   Settings can change the password (mismatch and too-short are refused), the new password works after sign-out and the old one does not. */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const URL_ = process.argv[2] || 'http://127.0.0.1:8765/index.html';
const EMAIL = process.env.SM_PW_EMAIL, PASS = process.env.SM_PW_PASS, NEWPASS = PASS + '-changed';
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


const fill = (dev, email, pw) => dev.ev(`(()=>{ document.querySelector("#cloud-email").value=${JSON.stringify(email)}; document.querySelector("#cloud-password").value=${JSON.stringify(pw)}; document.querySelector("#cloud-pwsignin").click(); })()`);
(async () => {
  if (!EMAIL || !PASS) { console.error('set SM_PW_EMAIL and SM_PW_PASS'); process.exit(2); }
  const A = await device('pw');
  await A.open();
  ok(await A.ev('!!document.querySelector("#cloud-email") && document.querySelector("#cloud-password").type === "password" && !!document.querySelector("#cloud-pwsignin")'), 'gate: email + password fields and a Sign in button');
  ok(await A.ev('!!document.querySelector("#cloud-send") && !!document.querySelector("#cloud-paste") && /email link/i.test(document.querySelector(".linkbox").innerText)'), 'gate: "Email me a link" and paste-link are still there below');
  await fill(A, 'nope', 'x');
  ok(await A.waitFor('/valid email/i.test(document.querySelector("#cloud-msg").textContent)', 4000), 'gate: bad email is refused');
  await fill(A, EMAIL, '');
  ok(await A.waitFor('/Enter your password/i.test(document.querySelector("#cloud-msg").textContent)', 4000), 'gate: empty password is refused');
  await fill(A, EMAIL, 'definitely-wrong-password');
  ok(await A.waitFor('/do not match/i.test(document.querySelector("#cloud-msg").textContent)', 15000), 'gate: wrong password -> clear message, still gated');
  ok(await A.ev('window.__sm.state().gated === true'), 'gate: still gated after a wrong password');
  await fill(A, EMAIL, PASS);
  ok(await A.waitFor('Cloud.state().status === "signedIn" && window.__sm.state().gated === false && window.__sm.state().cards.length >= 195', 25000), 'password sign-in opens the app with the library loaded');
  ok(await A.ev('Cloud.state().email') === EMAIL.toLowerCase(), 'signed in as the test account');
  await A.ev('window.__sm.setTab("settings")'); await sleep(400);
  ok(await A.ev('!!document.querySelector("#cloud-newpw") && !!document.querySelector("#cloud-newpw2") && /Change password/.test(document.querySelector("#cloud-setpw").textContent)'), 'Settings: Change password fields and button');
  await A.ev('(()=>{ document.querySelector("#cloud-newpw").value="short"; document.querySelector("#cloud-newpw2").value="short"; document.querySelector("#cloud-setpw").click(); })()');
  ok(await A.waitFor('/at least 8/i.test(document.querySelector("#cloud-msg").textContent)', 4000), 'Settings: too-short password is refused');
  await A.ev(`(()=>{ document.querySelector("#cloud-newpw").value=${JSON.stringify(NEWPASS)}; document.querySelector("#cloud-newpw2").value="something-else-entirely"; document.querySelector("#cloud-setpw").click(); })()`);
  ok(await A.waitFor('/do not match/i.test(document.querySelector("#cloud-msg").textContent)', 4000), 'Settings: mismatched repeat is refused');
  await A.ev(`(()=>{ document.querySelector("#cloud-newpw").value=${JSON.stringify(NEWPASS)}; document.querySelector("#cloud-newpw2").value=${JSON.stringify(NEWPASS)}; document.querySelector("#cloud-setpw").click(); })()`);
  ok(await A.waitFor('/Password changed/i.test((document.querySelector("#cloud-msg")||{}).textContent||"")', 15000), 'Settings: password changed (updateUser)');
  ok(await A.ev('Cloud.state().status') === 'signedIn', 'still signed in after changing the password');
  await A.ev('window.confirm=()=>true; document.querySelector("#cloud-signout").click()');
  ok(await A.waitFor('Cloud.state().status === "signedOut" && window.__sm.state().gated === true && !!document.querySelector("#cloud-pwsignin")', 8000), 'sign out returns to the gate');
  await fill(A, EMAIL, PASS);
  ok(await A.waitFor('/do not match/i.test((document.querySelector("#cloud-msg")||{}).textContent||"")', 15000), 'the OLD password no longer works');
  await fill(A, EMAIL.toUpperCase(), NEWPASS);
  ok(await A.waitFor('Cloud.state().status === "signedIn" && window.__sm.state().gated === false', 25000), 'the NEW password works (email is case-insensitive)');
  ok(A.errors.length === 0, 'no page exceptions ' + JSON.stringify(A.errors.slice(0, 3)));
  A.close();
  console.log(fails ? fails + ' FAILED' : 'ALL PASSED');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
