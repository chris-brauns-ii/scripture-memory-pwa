/* Headless Chrome smoke/e2e test (no deps; talks CDP over Node's built-in WebSocket).
   Usage: node tests/e2e-headless.js [url]   (serve the folder first, e.g. python3 -m http.server 8765) */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const URL_ = process.argv[2] || 'http://127.0.0.1:8765/index.html';
const CHROME = ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(p => fs.existsSync(p));
const PORT = 9333 + Math.floor(Math.random() * 500);
const sleep = ms => new Promise(r => setTimeout(r, ms));
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };

(async () => {
  const dir = fs.mkdtempSync('/tmp/sm-chrome-');
  const ch = spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${PORT}`, `--user-data-dir=${dir}`, 'about:blank'], { stdio: 'ignore' });
  let targets;
  for (let i = 0; i < 50; i++) { try { targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if (targets.length) break; } catch (e) {} await sleep(200); }
  const ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r));
  let id = 0; const pending = {}; const errors = [];
  ws.addEventListener('message', m => {
    const d = JSON.parse(m.data);
    if (d.id && pending[d.id]) { pending[d.id](d); delete pending[d.id]; }
    if (d.method === 'Runtime.exceptionThrown') errors.push('exception: ' + (d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text));
    if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') errors.push('console.error: ' + d.params.args.map(a => a.value || a.description).join(' '));
    if (d.method === 'Log.entryAdded' && d.params.entry.level === 'error') errors.push('log: ' + d.params.entry.text + ' ' + (d.params.entry.url || ''));
  });
  const send = (method, params = {}) => new Promise(r => { const i = ++id; pending[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async expr => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails)); return r.result.result.value; };
  await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.__fakeSpeech = { say: null, started: 0 };
    window.SpeechRecognition = window.webkitSpeechRecognition = function () {
      const r = this; r.start = () => { __fakeSpeech.started++; setTimeout(() => r.onstart && r.onstart(), 10);
        const words = (__fakeSpeech.say || '').split(' '); let acc = [];
        words.forEach((w, i) => setTimeout(() => { if (r._stop) return; acc.push(w);
          const res = [{ 0: { transcript: acc.join(' ') }, isFinal: i === words.length - 1, length: 1 }]; res.length = 1;
          r.onresult && r.onresult({ results: res, resultIndex: 0 }); }, 50 + i * 20)); };
      r.stop = () => { r._stop = true; setTimeout(() => r.onend && r.onend(), 20); };
      r.abort = () => { r._stop = true; };
    };` });
  await send('Page.navigate', { url: URL_ }); await sleep(1500);

  const V = { 3: 'Do nothing from selfish ambition or conceit, but in humility count others more significant than yourselves.' };
  ok(await ev('document.querySelectorAll("#tabs button").length') === 4, 'tabs rendered');
  ok(await ev('window.__sm.state().cards.length') === 195, '195 library verses loaded');
  ok(await ev('window.__sm.state().cards.every(c=>c.phase==="review")'), 'library cards start in long-term review, not New Verses');
  ok(await ev('!window.__sm.state().cards.some(c=>/^seed-phil2-/.test(c.id))'), 'placeholder Philippians seed ids are gone');
  ok(await ev('window.__sm.state().cards.filter(c=>c.translation==="NIV").length') === 4, 'four early verses stay NIV');
  ok(await ev('window.__sm.state().cards.filter(c=>c.translation==="ESV").length') === 191, 'remaining library verses are ESV');
  ok(await ev('!!window.__sm.state().cards.find(c=>c.ref==="Philippians 2:3" && c.id==="lib-philippians-2-3" && c.memorized==="2014-01-16")'), 'Chris\'s Philippians 2:3 is in the library as a memorized card');
  const dueToday = await ev('window.__sm.state().cards.filter(c=>Scheduler.isDue(c, Scheduler.today(window.__sm.state().settings.dayOffset||0))).length');
  ok(dueToday <= 8, 'not flooded: only a few long-term reviews due today (' + dueToday + ')');
  ok(await ev('/New Verses/.test(document.body.innerText) && /Daily/.test(document.body.innerText) && /Long Term/.test(document.body.innerText) && !!document.querySelector(".path")'), 'today: vertical path bar shows New Verses, Daily, Long Term');
  // Insert a throwaway block-phase card so the 25-rep real-mode flow can still be tested.
  await ev(`(()=>{
    const t = Scheduler.today();
    const c = Scheduler.makeCard({ id:'e2e-block', ref:'E2E 1:1', text:${JSON.stringify('Do nothing from selfish ambition or conceit, but in humility count others more significant than yourselves.')}, translation:'ESV' }, t);
    const st = window.__sm.state();
    st.cards.unshift(c);
    Store.saveCards(st.cards, false);
    st.study.cardId = 'e2e-block';
    st.study.lastCardId = null;
    st.study.inSession = false;
    window.__sm.goToday();
  })()`);
  await sleep(200);
  ok(await ev('!!document.querySelector(".hero .begin")') && !(await ev('document.body.classList.contains("in-session")')), 'today: hero card with Begin, tab bar visible');
  ok(/E2E 1:1/.test(await ev('document.querySelector(".ref").textContent')), 'block test card is first on Today');
  await ev('window.__sm.state().settings.autoListen=false');   // the classic tests below drive the mic by hand
  await ev('document.querySelector(".hero .begin").click()');
  ok(await ev('document.body.classList.contains("in-session")') && !!(await ev('document.querySelector(".btn.mic.orb")')), 'Begin opens the full-screen session with the orb button');
  ok(!(await ev('document.querySelector(".verse") && !document.querySelector(".verse").classList.contains("prompt") && !document.querySelector(".verse").classList.contains("hint")')), 'day-1 block hides the verse text while reciting');
  ok(/Recite from memory/.test(await ev('document.body.innerText')), 'hidden-verse prompt is shown');
  await ev('[...document.querySelectorAll("button")].find(b=>/Hint/.test(b.textContent)).click()');
  ok(await ev('document.querySelector(".verse.hint") && document.querySelector(".verse.hint").textContent.startsWith("D n f")'), 'hint reveals first letters only');
  await ev('[...document.querySelectorAll("button")].find(b=>/Show verse/.test(b.textContent)).click()');
  ok(/selfish ambition/.test(await ev('document.querySelector(".verse") && document.querySelector(".verse").textContent')), 'second hint reveals the full verse');
  // hide it again for the recitation tests
  await ev('window.__sm.state().study.hint=0; window.__sm.setTab("study")');
  ok(/Recite from memory/.test(await ev('document.body.innerText')), 'verse hidden again after clearing the hint');


  // ---- real mic button path through speech.js (fake Web Speech API, 1.5 s silence timer)
  await ev('window.__fakeSpeech.say = ' + JSON.stringify(V[3].toLowerCase().replace(/[,.]/g, '')));
  await ev('window.__sm.state().settings.autoListen=false; document.querySelector(".btn.mic").click()');
  await sleep(600);
  ok(await ev('window.__sm.state().study.mode') === 'listening', 'speech: listening state after tapping mic (interim results streaming)');
  ok(!(await ev('!!document.querySelector(".verse:not(.prompt)")')) && /Listening/.test(await ev('document.body.innerText')), 'speech: verse text is hidden and the listening orb is shown');
  await sleep(2600);
  ok(await ev('window.__sm.state().cards[0].blockReps') === 1 && await ev('window.__sm.state().study.mode') !== 'result' && !(await ev('!!document.querySelector(".result")')), 'speech: ends on ~1.5 s silence, graded and counted, no result panel');
  await ev('window.__sm.state().cards[0].blockReps=0; window.__sm.nextPressed()');
  ok(await ev('window.__fakeSpeech.started') === 1, 'speech: recognizer started once');
  await ev('window.__sm.state().settings.autoListen=true');

  // ---- block phase: loose grading + live tally, no pass result panel
  const marksBeforeMiss = await ev('(window.__sm.state().study.marks||[]).length');
  await ev('window.__sm.gradeAttempt("let each of you look not only")');                       // wrong verse
  ok(await ev('window.__sm.state().cards[0].blockReps') === 0, 'block: wrong verse not counted');
  ok(!(await ev('!!document.querySelector(".result")')) && /Too short|Wrong or too-different|Nothing heard/.test(await ev('document.querySelector(".s-status").textContent')), 'block: miss shows a short reason inline, no result screen');
  ok(!(/Match |Heard:/.test(await ev('document.body.innerText'))), 'block: fail has no percent line or heard quote');
    ok(await ev('(window.__sm.state().study.marks||[]).length') === marksBeforeMiss && await ev('document.querySelectorAll(".tm-row .tm-fail").length') === 0, 'block: a miss adds no tally mark');
  await sleep(2100);
  ok(await ev('window.__sm.state().study.mode') === 'listening', 'block: after a miss the mic restarts by itself (no Try again tap)');
  await ev(`window.__sm.gradeAttempt(${JSON.stringify(V[3].toLowerCase().replace(/[,.]/g, ''))})`);
  ok(await ev('window.__sm.state().cards[0].blockReps') === 1, 'block: correct recitation counted (1/25)');
  await sleep(250);
  ok(await ev('window.__sm.state().study.mode') === 'listening', 'block: pass skips the result panel and restarts listening');
  ok(!(await ev('!!document.querySelector(".result")')), 'block: no result panel after a pass');
  ok(!(/Match |Counted/.test(await ev('document.body.innerText'))), 'block: no percent-match or Counted copy after a pass');
  ok(await ev('document.querySelectorAll(".tm-row .tm-new").length') >= 1, 'block: the tally row shows a green new-verse mark');
  const newInk = await ev('getComputedStyle(document.querySelector(".tm-new")).color');
  const accentInk = await ev('(()=>{const e=document.createElement("i");e.style.color="var(--color-accent)";document.body.appendChild(e);const c=getComputedStyle(e).color;e.remove();return c})()');
  ok(newInk === accentInk, 'tally: new-verse marks use the Garden accent green (' + newInk + ')');
  ok(await ev('!!document.querySelector(".tm-group .tm-stroke")'), 'tally: marks are pencil strokes, not bars');
  for (let i = 0; i < 24; i++) { await ev(`window.__sm.gradeAttempt(${JSON.stringify(V[3])})`); }
  ok(await ev('window.__sm.state().cards[0].blockReps') === 25, 'block: 25 reps reached on day 1');
  ok(await ev('(window.__sm.state().study.marks||[]).length') === marksBeforeMiss + 25 && await ev('document.querySelectorAll(".tm-row .tm-fail").length') === 0, 'tally: 25 passes add 25 marks; the miss is not counted');
  ok(await ev('document.querySelectorAll(".tm-row .tm-group.is-five").length') === Math.floor((marksBeforeMiss + 25) / 5) && await ev('document.querySelectorAll(".tm-row .tm-group.is-five .tm-slash").length') === Math.floor((marksBeforeMiss + 25) / 5), 'tally: groups of five count passes only');
  ok(await ev('document.querySelector(".tm-group.is-five").getAttribute("data-n")') === '5', 'tally: a finished group reports five strokes');
  ok(/Day 1 complete/.test(await ev('document.body.innerText')), 'block: day-complete toast');
  await sleep(200);
  ok(await ev('window.__sm.state().study.cardId') !== 'e2e-block', 'block: queue moved on to next card after day complete');

  // ---- demo mode via the real Settings UI, then review phase
  // real-mode 25-rep progress must survive entering demo
  const realReps = await ev('window.__sm.state().cards.find(c=>c.id==="e2e-block").blockReps');
  ok(realReps === 25, 'pre-demo: real e2e block card still at 25 reps');

  await ev('window.__sm.setTab("settings")');
  ok(/Demo mode/.test(await ev('document.body.innerText')), 'settings: demo section present');
  await ev('window.confirm=()=>true; window.__sm.setDemoMode(true, true)');
  await sleep(200);
  const stages = await ev(`(()=>{const sm=window.__sm;const t=sm.state();return t.cards.map(c=>{const d=Scheduler.describe(c, Scheduler.today(t.settings.demoDayOffset||0), Object.assign({},Scheduler.CFG,{blockTargets:Scheduler.DEMO_BLOCK_TARGETS}));return c.ref.replace("Philippians ","")+":"+d.stage;}).join(",")})()`);
  ok(stages === '2:3:block-day-1,2:4:block-day-3,2:5:block-day-5,2:6:daily,2:7:weekly,2:8:monthly,2:9:lifetime,2:10:recovery', 'demo: hardcoded stages: ' + stages);
  ok(await ev('window.__sm.state().demo') === true, 'demo flag is on');
  ok(/Block day 1 of 5/.test(await ev('document.body.innerText')) && /Failure recovery/.test(await ev('document.body.innerText')), 'demo: stage labels listed in the demo deck');
  const rec = await ev('window.__sm.state().cards.find(c=>c.ref==="Philippians 2:10")');
  ok(rec.pendingCorrection && rec.pendingCorrection.needed === 1 && rec.consecutiveFails === 1, 'demo: 2:10 is in failure recovery and needs 1 correct repeat');
  // short demo days: 1 rep completes a block day, then auto-advance to the next due card
  await ev(`(()=>{const c=window.__sm.state().cards.find(x=>x.ref==="Philippians 2:3"); window.__sm.state().study.cardId=c.id; window.__sm.state().study.correction=null; window.__sm.state().study.free=false; window.__sm.setTab("study")})()`);
  await ev(`window.__sm.gradeAttempt(${JSON.stringify('Do nothing from selfish ambition or conceit, but in humility count others more significant than yourselves.')})`);
  ok(await ev('window.__sm.state().cards.find(c=>c.ref==="Philippians 2:3").blockReps') === 1, 'demo: day completes after 1 rep, not 25 or 2');
  ok(/Day 1 complete/.test(await ev('document.body.innerText')), 'demo: day-complete toast after short target');
  await sleep(200);
  ok(await ev('window.__sm.state().cards.find(c=>c.id===window.__sm.state().study.cardId).ref') === 'Philippians 2:4', 'demo: after a finished session, queue moves to the next staged card (2:4)');

  // exit demo: real 25-rep progress is still there
  await ev('window.__sm.setDemoMode(false)');
  ok(await ev('window.__sm.state().demo') === false, 'exited demo');
  ok(await ev('window.__sm.state().cards.find(c=>c.id==="e2e-block").blockReps') === 25, 'real progress preserved after leaving demo');
  await ev('window.__sm.setDemoMode(true, true)'); // back into a fresh demo for the review tests
  await sleep(200);
  ok(await ev('window.__sm.state().cards.find(c=>c.id===window.__sm.state().study.cardId).ref') === 'Philippians 2:3', 'demo queue starts at 2:3 and walks the 8 cards in order');
  // jump to a daily-review card (2:6) for the strict-grading tests
  await ev(`(()=>{const c=window.__sm.state().cards.find(x=>x.ref==="Philippians 2:6"); window.__sm.state().study.cardId=c.id; window.__sm.state().study.correction=null; window.__sm.state().study.free=false; window.__sm.setTab("study")})()`);
  const rc = await ev('window.__sm.state().cards.find(c=>c.id===window.__sm.state().study.cardId)');
  ok(rc.ref === 'Philippians 2:6' && rc.phase === 'review', 'review tests run on the daily-review card (2:6)');
  ok(await ev('!!document.querySelector(".tm-row")') && !(await ev('!!document.querySelector(".result")')), 'review: same persistent recite view, no result screen');
  const target = await ev(`window.SEED_VERSES.find(v=>v.id===${JSON.stringify(rc.id)}).text`);
  // fail with a swapped word
  const words = target.split(' '); words[2] = 'banana';
  await ev(`window.__sm.gradeAttempt(${JSON.stringify(words.join(' '))})`);
  ok(await ev('!!document.querySelector(".w.bad")'), 'review: flagged word rendered in colour');
  ok(/Not verbatim/.test(await ev('document.body.innerText')), 'review: strict fail shown');
  // tap-to-override the flagged word
  await ev('document.querySelector("button.w.bad").click()');
  ok(await ev('document.body.getAttribute("data-mood")') === 'pass' && await ev('!!document.querySelector(".stage-orb, .orb")') && !(await ev('!!document.querySelector(".legend, .heard")')), 'review: override of all flagged words => pass orb only, no heard quote or legend');
  await sleep(1000);
  const after = await ev(`window.__sm.state().cards.find(c=>c.id===${JSON.stringify(rc.id)})`);
  ok(after.due > rc.due && after.consecutiveFails === 0, 'review: pass reschedules (due ' + after.due + ')');
  const l = await ev('window.__sm.state().log.slice(-1)[0]');
  ok(l.phase === 'review' && l.grade === 'pass' && l.overridden.length === 1, 'log: entry has phase/grade/overridden');

  // fail twice in a row -> back to block (use 2:7, weekly review, still due)
  await ev(`(()=>{const c=window.__sm.state().cards.find(x=>x.ref==="Philippians 2:7"); window.__sm.state().study.cardId=c.id; window.__sm.state().study.correction=null; window.__sm.state().study.free=false; window.__sm.setTab("study")})()`);
  const rc2 = await ev('window.__sm.state().cards.find(c=>c.ref==="Philippians 2:7")');
  const t2 = await ev(`window.SEED_VERSES.find(v=>v.id===${JSON.stringify(rc2.id)}).text`);
  await ev('window.__sm.gradeAttempt("totally wrong words here")'); await ev('window.__sm.nextPressed()');
  ok(await ev('!!window.__sm.state().study.correction' ) && await ev('window.__sm.state().study.correction.needed') === 1, 'review fail: demo requires 1 correct repeat');
  await ev(`window.__sm.gradeAttempt(${JSON.stringify(t2)})`); await ev('window.__sm.nextPressed()');
  ok(await ev('window.__sm.state().study.correction') === null, 'review fail: 1 correct repeat clears the correction in demo');
  const c2 = await ev(`window.__sm.state().cards.find(c=>c.id===${JSON.stringify(rc2.id)})`);
  ok(c2.consecutiveFails === 1 && c2.phase === 'review', 'review fail: stays in review with 1 consecutive fail');
  await ev('window.__sm.setTab("settings")'); await ev('[...document.querySelectorAll("button")].find(b=>b.textContent==="+1 day").click()');
  await ev('window.__sm.setTab("study")');
  await ev(`(()=>{const sm=window.__sm; return sm.state().study.cardId})()`);
  let cur = await ev(`(()=>{const sm=window.__sm; sm.state().study.cardId=${JSON.stringify(rc2.id)}; sm.setTab("study"); return sm.state().study.cardId})()`);
  ok(await ev(`window.__sm.state().cards.find(c=>c.id===${JSON.stringify(rc2.id)}).due`) <= await ev('window.__sm.state().cards[0] && (()=>{const d=new Date();d.setDate(d.getDate()+1);return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0")})()'), 'card is due after fast-forward');
  await ev('window.__sm.gradeAttempt("nope")'); await ev('window.__sm.nextPressed()');
  const c3 = await ev(`window.__sm.state().cards.find(c=>c.id===${JSON.stringify(rc2.id)})`);
  ok(c3.phase === 'block' && c3.blockDay === 1, '2 consecutive review fails -> back to block day 1 (cur=' + cur + ')');

  // ---- other tabs render, export, SW, manifest
  for (const t of ['verses', 'log', 'settings']) { await ev(`window.__sm.setTab(${JSON.stringify(t)})`); ok(await ev('document.getElementById("view").children.length') > 2, 'tab renders: ' + t); }
  await ev('window.__sm.setTab("log")');
  ok(await ev('!!document.querySelector(".tally-log")') && await ev('document.querySelectorAll(".tally-entry").length') > 0, 'log: history is grouped into tally entries');
  ok(/History/.test(await ev('document.body.innerText')) && await ev('!![...document.querySelectorAll("button")].find(b=>/Clear log/.test(b.textContent))'), 'log: Clear log is still available');
  ok(await ev('!!document.querySelector(".tally-five, .tally-one, .tally-miss")'), 'log: dated tally marks render from the demo history');
  await ev('window.__sm.setTab("verses")');
  await ev(`(()=>{const i=document.querySelectorAll("form input");i[0].value="Psalm 1:1";i[1].value="KJV";document.querySelector("form textarea").value="1 Blessed is the man [a] that walketh not";document.querySelector("form").dispatchEvent(new Event("submit",{cancelable:true}));})()`);
  const added = await ev('window.__sm.state().cards.find(c=>c.ref==="Psalm 1:1")');
  ok(added && added.text === 'Blessed is the man that walketh not' && added.phase === 'block', 'paste-your-own verse added & cleaned');
  ok(await ev('JSON.parse(localStorage.getItem("sm.log")).length') > 10, 'log persisted to localStorage');
  if (await ev('!!document.querySelector("link[rel=manifest]")')) { const mf = await ev('fetch("manifest.json").then(r=>r.json()).then(j=>j.icons.length)'); ok(mf >= 3, 'manifest.json loads with icons'); }
  if (/^http:\/\/(127|localhost)/.test(URL_)) {
    // offline reload
    await sleep(1200);
    await send('Network.enable'); await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    await send('Page.reload'); await sleep(2000);
    ok(await ev('document.querySelectorAll("#tabs button").length') === 4 && await ev('typeof window.__sm') === 'object', 'offline: app reloads from service-worker cache');
    await send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await sleep(1000);
    ok(await ev('navigator.serviceWorker.getRegistration().then(r=>!!r)'), 'service worker registered');
    await sleep(500);
    ok(await ev('caches.keys().then(k=>k.length>0)'), 'app shell cached for offline');
  }
  // ---- redesign checks: close session, demo flag, self-hosted fonts, SW cache version
  await ev('window.__sm.setDemoMode(true, true)'); await sleep(150);
  ok(await ev('!document.getElementById("demoflag").hidden') && /Demo/.test(await ev('document.getElementById("demoflag").textContent')), 'demo: DEMO indicator visible when demo is on');
  await ev('window.__sm.setTab("study")'); await sleep(100);
  ok(await ev('!!document.querySelector(".session .demo-flag")'), 'demo: DEMO indicator visible inside the session too');
  await ev('document.querySelector(".s-close").click()'); await sleep(100);
  ok(!(await ev('document.body.classList.contains("in-session")')) && await ev('!!document.querySelector(".hero .begin")'), 'closing the session returns to Today');
  await ev('window.__sm.setDemoMode(false)');

  // ---- autonomous practice: start once, keep reciting; one persistent view; scheduling unchanged
  const AP = await ev(`(()=>{
    const sm=window.__sm, t=sm.state(), today=Scheduler.today(t.settings.dayOffset||0);
    const lt=t.cards.filter(c=>c.phase==='review');
    lt.forEach((c,i)=>{ c.due = i<2 ? today : '2099-12-01'; });
    Store.saveCards(t.cards, false);
    t.settings.autoListen=true; t.study.cardId=null; t.study.lastCardId=null; t.study.endless=false; t.study.endlessSeen=[];
    t.study.inSession=false; t.study.correction=null; t.study.result=null; t.study.mode='idle'; t.study.paused=false; t.study.marks=[];
    sm.goToday();
    const A=t.cards.find(c=>c.id===t.study.cardId);
    const B=t.cards.filter(c=>c.phase==='review' && Scheduler.isDue(c,today) && c.id!==A.id)[0];
    return { today, A: JSON.parse(JSON.stringify(A)), B: JSON.parse(JSON.stringify(B)), dueIds: t.cards.filter(c=>Scheduler.isDue(c,today)).map(c=>c.id) };
  })()`);
  ok(AP.dueIds.length === 2 && AP.A && AP.B, 'autopilot: setup has exactly two verses due (' + AP.A.ref + ', ' + AP.B.ref + ')');
  const startedBefore = await ev('window.__fakeSpeech.started');
  await ev('window.__fakeSpeech.say = ' + JSON.stringify(AP.A.text));
  await ev('document.querySelector(".hero .begin").click()');
  await sleep(300);
  ok(await ev('window.__sm.state().study.mode') === 'listening' && await ev('window.__fakeSpeech.started') === startedBefore + 1, 'autopilot: Begin starts listening by itself');
  await ev(`(()=>{ document.getElementById('recite').__tag = 'same-node'; window.__viewMut = 0; new MutationObserver(m => { window.__viewMut += m.length; }).observe(document.getElementById('view'), { childList: true }); })()`);
  // pause / resume
  await ev('[...document.querySelectorAll(".actions button")].find(b=>b.textContent==="Pause").click()');
  await sleep(150);
  ok(await ev('window.__sm.state().study.mode') === 'idle' && await ev('window.__sm.state().study.paused') === true && await ev('document.querySelector(".rorb").classList.contains("is-paused")'), 'autopilot: Pause stops the mic and shows a paused control');
  await sleep(600);
  ok(await ev('window.__sm.state().study.mode') === 'idle', 'autopilot: stays paused (no surprise listening)');
  await ev('[...document.querySelectorAll(".actions button")].find(b=>b.textContent==="Resume").click()');
  await sleep(150);
  ok(await ev('window.__sm.state().study.mode') === 'listening' && await ev('window.__sm.state().study.paused') === false, 'autopilot: Resume listens again');
  // the real mic path grades A on its own and moves to B with no taps
  let moved = false;
  for (let i = 0; i < 60 && !moved; i++) { await sleep(150); moved = (await ev('window.__sm.state().study.cardId')) !== AP.A.id; }
  ok(moved, 'autopilot: a correct recitation auto-advances to the next verse');
  await ev('window.__fakeSpeech.say = ""');
  const Aafter = await ev(`window.__sm.state().cards.find(c=>c.id===${JSON.stringify(AP.A.id)})`);
  const Aexp = await ev(`Scheduler.recordReview(${JSON.stringify(AP.A)}, ${JSON.stringify(AP.today)}, true).card.due`);
  ok(Aafter.due === Aexp && Aafter.due > AP.today, 'autopilot: the pass rescheduled the first verse exactly as recordReview does (' + Aafter.due + ')');
  ok(await ev('window.__sm.state().study.cardId') === AP.B.id && /\d/.test(await ev('document.querySelector(".session .cite").textContent')), 'autopilot: the next verse is up');
  ok(await ev('document.querySelectorAll(".tm-row .tm-review").length') === 1 && await ev('document.querySelectorAll(".tm-row .tm-new").length') === 0, 'autopilot: the pass added one review mark');
  const revInk = await ev('getComputedStyle(document.querySelector(".tm-review")).color');
  const warnInk = await ev('(()=>{const e=document.createElement("i");e.style.color="var(--color-warn)";document.body.appendChild(e);const c=getComputedStyle(e).color;e.remove();return c})()');
  ok(revInk === warnInk && revInk !== newInk, 'tally: review marks use the Garden ochre, not the new-verse green (' + revInk + ')');
  await sleep(400);
  ok(await ev('window.__sm.state().study.mode') === 'listening', 'autopilot: the mic is already listening for the next verse');
  // a miss on B: inline diff, outlined mark, tone only, then the correction rule runs hands-free
  await ev('window.__sm.gradeAttempt("totally wrong words here")');
  await sleep(150);
  ok(await ev('!!document.querySelector(".s-prompt .diff .w.bad")') && !(await ev('!!document.querySelector(".result, .verdict")')), 'autopilot: a miss shows the word-diff inline, no report screen');
  ok(await ev('window.__sm.state().study.marks.length') === 1 && await ev('document.querySelectorAll(".tm-row .tm-fail").length') === 0 && await ev('document.querySelectorAll(".tm-row .tm-review").length') === 1, 'tally: a miss adds no mark; the earlier pass stays');
  ok(await ev('document.querySelector(".rorb").classList.contains("is-bad")'), 'autopilot: the orb shows the miss without leaving the view');
  await sleep(3700);
  const Bafter = await ev(`window.__sm.state().cards.find(c=>c.id===${JSON.stringify(AP.B.id)})`);
  const Bexp = await ev(`Scheduler.recordReview(${JSON.stringify(AP.B)}, ${JSON.stringify(AP.today)}, false).card`);
  ok(Bafter.due === Bexp.due && Bafter.consecutiveFails === 1 && JSON.stringify(Bafter.pendingCorrection) === JSON.stringify(Bexp.pendingCorrection), 'autopilot: the miss is scheduled exactly as recordReview does (due ' + Bafter.due + ')');
  ok(await ev('window.__sm.state().study.cardId') === AP.B.id && await ev('window.__sm.state().study.correction.needed') === 3, 'autopilot: after the diff the same verse returns for the correct repeats, no tap');
  ok(/Say it correctly 3 times: 0 \/ 3/.test(await ev('document.querySelector(".s-count").textContent')), 'autopilot: correction progress is shown in the same slot');
  ok(await ev('window.__sm.state().study.mode') === 'listening' || await ev('window.__sm.state().study.mode') === 'idle', 'autopilot: listening resumes for the repeats');
  const mutBeforeEnd = await ev('window.__viewMut');
  ok(await ev('document.getElementById("recite").__tag') === 'same-node', 'no flicker: the same recite view node is still mounted after verse 1 -> verse 2 and the miss');
  await ev(`window.__sm.gradeAttempt(${JSON.stringify(AP.B.text)})`); await sleep(950);
  ok(await ev('document.getElementById("recite").__tag') === 'same-node', 'no flicker: still the same view node during the correct repeats');
  for (let i = 0; i < 2; i++) { await ev(`window.__sm.gradeAttempt(${JSON.stringify(AP.B.text)})`); await sleep(950); }
  ok(await ev('!!document.querySelector(".hero.done")') && await ev('!document.querySelector("#recite")'), 'autopilot: when the queue is done it flows straight to the all-done screen');
  ok(await ev('[...document.querySelectorAll(".hero.done button")].some(b=>b.textContent==="Endless review")'), 'autopilot: all-done offers Endless review');
  ok(await ev('!!document.querySelector(".hero.done .tm-row")') && await ev('document.querySelectorAll(".hero.done .tm-review").length') === 4 && await ev('document.querySelectorAll(".hero.done .tm-fail").length') === 0, 'autopilot: all-done shows the four passes and no miss marks');
  ok(!/miss/i.test(await ev('(document.querySelector(".session-tally .tallytxt")||{}).textContent||""')), 'tally: the session summary does not mention misses');
  const Bend = await ev(`window.__sm.state().cards.find(c=>c.id===${JSON.stringify(AP.B.id)})`);
  ok(Bend.due === Bexp.due && Bend.consecutiveFails === 1 && Bend.pendingCorrection == null, 'autopilot: correct repeats cleared the recovery without moving the due date');
  const corrLog = await ev(`window.__sm.state().log.filter(e=>e.cardId===${JSON.stringify(AP.B.id)} && e.phase==='correction' && e.grade==='pass').length`);
  ok(corrLog === 3, 'autopilot: three correction passes were logged');
  ok(mutBeforeEnd === 0, 'no flicker: #view children were never replaced between verses (' + mutBeforeEnd + ' changes)');
  await ev('window.__sm.state().settings.autoListen=false');

  // ---- endless mode: entry after the day's queue is done; dues never move; stop; no repeats
  await ev(`(()=>{
    const sm=window.__sm, t=sm.state();
    t.settings.autoListen=false;
    t.cards.forEach(c=>{ if(c.phase==='review') c.due='2099-12-01'; });
    t.study.cardId=null; t.study.lastCardId=null; t.study.endless=false; t.study.endlessSeen=[];
    t.study.inSession=false; t.study.correction=null; t.study.result=null; t.study.mode='idle';
    sm.goToday();
  })()`);
  await sleep(150);
  ok(await ev('!!document.querySelector(".hero.done")') && /All done for today/.test(await ev('document.querySelector(".hero.done h3").textContent')), 'endless: Today shows all done once the queue is empty');
  ok(await ev('[...document.querySelectorAll(".hero.done button")].some(b=>b.textContent==="Endless review")'), 'endless: a single Endless review control is on Today');
  const dueSnap = await ev('JSON.stringify(window.__sm.state().cards.map(c=>({id:c.id,due:c.due,lastAttempt:c.lastAttempt||null,reviewCount:c.reviewCount||0,consecutiveFails:c.consecutiveFails||0,phase:c.phase,pending:c.pendingCorrection||null})))');
  await ev('document.querySelector(".hero.done .begin").click()');
  await sleep(200);
  ok(await ev('!!document.querySelector(".session")') && await ev('document.querySelector(".s-close").textContent') === 'Stop', 'endless: session shows a Stop control');
  ok(await ev('document.querySelector(".s-close").getAttribute("aria-label")') === 'Stop session', 'endless: Stop is labeled for assistive tech');
  ok(await ev('/Endless review/.test((document.querySelector(".mast-meta")||{}).textContent||"")'), 'endless: session is labeled Endless review');
  ok(await ev('!!document.querySelector(".verse.prompt")') && !(await ev('!!document.querySelector(".session .verse:not(.dim):not(.hint)")')), 'endless: verse text stays hidden while reciting');

  const firstText = await ev('window.__sm.state().cards.find(c=>c.id===window.__sm.state().study.cardId).text');
  await ev('window.__sm.gradeAttempt(' + JSON.stringify(firstText) + ')');
  await sleep(1100);
  ok(await ev('window.__sm.state().study.mode') !== 'result', 'endless: a pass auto-advances to the next verse');
  ok(await ev('window.__sm.state().study.endless') === true, 'endless: still in endless mode after a pass');
  ok(await ev('window.__sm.state().log.slice(-1)[0].phase') === 'endless', 'endless: the attempt is logged as phase endless');
  ok(await ev('JSON.stringify(window.__sm.state().cards.map(c=>({id:c.id,due:c.due,lastAttempt:c.lastAttempt||null,reviewCount:c.reviewCount||0,consecutiveFails:c.consecutiveFails||0,phase:c.phase,pending:c.pendingCorrection||null})))') === dueSnap, 'endless: a pass does not change due dates or review fields');

  await ev('window.__sm.gradeAttempt("totally wrong words here")');
  await sleep(200);
  ok(await ev('window.__sm.state().study.mode') === 'result', 'endless: a miss shows the word-diff result');
  ok(await ev('!window.__sm.state().study.correction'), 'endless: a miss does not start a correction loop');
  ok(await ev('!!document.querySelector(".s-prompt .diff")') && !(await ev('!!document.querySelector(".result")')), 'endless: miss shows the word-diff inline in the same view');
  await ev('window.__sm.nextPressed()');
  await sleep(200);
  ok(await ev('JSON.stringify(window.__sm.state().cards.map(c=>({id:c.id,due:c.due,lastAttempt:c.lastAttempt||null,reviewCount:c.reviewCount||0,consecutiveFails:c.consecutiveFails||0,phase:c.phase,pending:c.pendingCorrection||null})))') === dueSnap, 'endless: a miss does not change due dates or review fields');
  ok(await ev('window.__sm.state().log.slice(-1)[0].phase') === 'endless' && await ev('window.__sm.state().log.slice(-1)[0].grade') === 'fail', 'endless: a miss is logged without rescheduling');

  const ids = await ev(`(()=>{
    const sm=window.__sm, seen=[];
    // include the two already served this session
    (sm.state().study.endlessSeen||[]).forEach(id=>{ if(seen.indexOf(id)<0) seen.push(id); });
    if(sm.state().study.cardId && seen.indexOf(sm.state().study.cardId)<0) seen.push(sm.state().study.cardId);
    for(let i=0;i<12;i++){
      const c=sm.state().cards.find(x=>x.id===sm.state().study.cardId);
      if(!c) break;
      sm.gradeAttempt(c.text);
      sm.nextPressed();
    }
    (sm.state().study.endlessSeen||[]).forEach(id=>{ if(seen.indexOf(id)<0) seen.push(id); });
    if(sm.state().study.cardId && seen.indexOf(sm.state().study.cardId)<0) seen.push(sm.state().study.cardId);
    return seen;
  })()`);
  await sleep(200);
  ok(Array.isArray(ids) && ids.length >= 10 && new Set(ids).size === ids.length, 'endless: no repeats until the long-term pool has been cycled (got ' + (Array.isArray(ids)?ids.length:ids) + ')');
  ok(await ev('JSON.stringify(window.__sm.state().cards.map(c=>({id:c.id,due:c.due,lastAttempt:c.lastAttempt||null,reviewCount:c.reviewCount||0,consecutiveFails:c.consecutiveFails||0,phase:c.phase,pending:c.pendingCorrection||null})))') === dueSnap, 'endless: a run of reviews still leaves every due date untouched');

  await ev('document.querySelector(".s-close").click()');
  await sleep(200);
  ok(await ev('!document.body.classList.contains("in-session")') && await ev('!!document.querySelector(".hero.done .begin")') && await ev('document.querySelector(".hero.done .begin").textContent') === 'Endless review', 'endless: Stop returns to the all-done Today screen');
  ok(await ev('window.__sm.state().study.endless') === false, 'endless: Stop clears endless state');
  ok(await ev('JSON.stringify(window.__sm.state().cards.map(c=>({id:c.id,due:c.due,lastAttempt:c.lastAttempt||null,reviewCount:c.reviewCount||0,consecutiveFails:c.consecutiveFails||0,phase:c.phase,pending:c.pendingCorrection||null})))') === dueSnap, 'endless: Stop does not touch due dates');

  ok(await ev('document.fonts.ready.then(()=>document.fonts.check("16px Newsreader") && document.fonts.check("16px Vollkorn") && document.fonts.check("16px Hanken Grotesk"))'), 'self-hosted Newsreader, Vollkorn and Hanken Grotesk are loaded');
  if (/^http:\/\/(127|localhost)/.test(URL_)) ok(await ev('caches.keys().then(k=>k.includes("sm-v14"))'), 'service worker cache is sm-v14 (includes fonts)');
  ok(errors.length === 0, 'no JS errors/console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  console.log(fails ? `\n${fails} FAILED` : '\nAll e2e checks passed');
  ws.close(); ch.kill(); await sleep(300); try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
