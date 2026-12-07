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
  const ch = spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--remote-debugging-port=${PORT}`, `--user-data-dir=${dir}`, 'about:blank'], { stdio: 'ignore' });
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
    window.__smNoPreload = true;
    window.__fakeSpeech = { say: null, started: 0 };
    window.SpeechRecognition = window.webkitSpeechRecognition = function () {
      const r = this; r.start = () => { __fakeSpeech.started++; setTimeout(() => r.onstart && r.onstart(), 10);
        if (__fakeSpeech.error) { const er = __fakeSpeech.error; __fakeSpeech.error = null; setTimeout(() => r.onerror && r.onerror({ error: er }), 60); return; }
        if (__fakeSpeech.silent) return;   // a recogniser that stalls: never returns anything
        const words = (__fakeSpeech.say || '').split(' '); let acc = [];
        words.forEach((w, i) => setTimeout(() => { if (r._stop) return; acc.push(w);
          const res = [{ 0: { transcript: acc.join(' ') }, isFinal: i === words.length - 1, length: 1 }]; res.length = 1;
          r.onresult && r.onresult({ results: res, resultIndex: 0 }); }, 50 + i * 20)); };
      r.stop = () => { r._stop = true; setTimeout(() => r.onend && r.onend(), 20); };
      r.abort = () => { r._stop = true; };
    };` });
  await send('Page.navigate', { url: URL_ }); await sleep(1500);

  ok(await ev('!!document.querySelector("#cloud-email") && /Email me a link/i.test(document.body.innerText) && !!document.querySelector("#cloud-paste")'), 'gate: email field, Email me a link, and paste-link field');
  ok(await ev('document.getElementById("tabs").hidden === true && document.body.classList.contains("gated")'), 'gate: tab bar is hidden');
  ok(await ev('window.__sm.state().gated === true && window.__sm.state().cards.length === 0'), 'gate: no session means no cards and no Today');
  ok(await ev('!document.querySelector(".path") && !document.querySelector(".hero")'), 'gate: practice / Today UI is not reachable');

  await send('Page.addScriptToEvaluateOnNewDocument', { source: "window.__smTestUser = { uid: 'e2e-local', email: 'e2e@local' };" });
  await send('Page.navigate', { url: URL_ }); await sleep(1500);

  const V = { 3: 'Do nothing from selfish ambition or conceit, but in humility count others more significant than yourselves.' };
  ok(await ev('document.querySelectorAll("#tabs button").length') === 4 && !(await ev('document.getElementById("tabs").hidden')), 'tabs rendered after test sign-in');
  ok(await ev('window.__sm.state().cards.length') === 195, '195 library verses loaded');
  ok(await ev('window.__sm.state().cards.every(c=>c.phase==="review")'), 'library cards start in long-term review, not New Verses');
  ok(await ev('!window.__sm.state().cards.some(c=>/^seed-phil2-/.test(c.id))'), 'placeholder Philippians seed ids are gone');
  ok(await ev('window.__sm.state().cards.filter(c=>c.translation==="NIV").length') === 4, 'four early verses stay NIV');
  ok(await ev('window.__sm.state().cards.filter(c=>c.translation==="ESV").length') === 191, 'remaining library verses are ESV');
  ok(await ev('!!window.__sm.state().cards.find(c=>c.ref==="Philippians 2:3" && c.id==="lib-philippians-2-3" && c.memorized==="2014-01-16")'), 'Chris\'s Philippians 2:3 is in the library as a memorized card');
  const dueToday = await ev('window.__sm.state().cards.filter(c=>Scheduler.isDue(c, Scheduler.today(window.__sm.state().settings.dayOffset||0))).length');
  ok(dueToday <= 8, 'not flooded: only a few long-term reviews due today (' + dueToday + ')');
  // sm-v26.2: the stage path bar is gone; the card and one small-caps line ("Review  1 of 4") carry the queue.
  ok(await ev('!document.querySelector(".path") && !!document.querySelector(".hero .nc-card .ref") && /\\d+ of \\d+/.test(document.querySelector(".hero .nc-pos").textContent)'), 'today (notecard): one card with a "1 of N" line, no stage path bar');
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
  ok(await ev("window.__sm.state().settings.silenceMs") === 4000, "notecard: default silence before grading is 4 s (no verdict on a mid-verse breath)");
  ok(await ev("window.__sm.state().settings.autoAdvanceMs") === 0, "notecard: a pass waits for Next by default");
  await ev("(()=>{const s=window.__sm.state().settings; s.silenceMs=1500; Store.saveSettings(s);})()");   // keep the scripted recitations below quick; the fake recogniser never pauses mid-verse
  await ev('document.querySelector(".hero .begin").click()');
  ok(await ev('document.body.classList.contains("in-session")') && !!(await ev('document.querySelector(".btn.mic.orb")')), 'Begin opens the full-screen session with the orb button');
  ok(!(await ev('document.querySelector(".verse") && !document.querySelector(".verse").classList.contains("prompt") && !document.querySelector(".verse").classList.contains("hint")')), 'day-1 block hides the verse text while reciting');
  ok(await ev('!!document.querySelector(".verse.prompt") && !document.querySelector("#recite .nc-card").classList.contains("is-back")'), 'verse is hidden: the card shows its front only');
  await ev('[...document.querySelectorAll("button")].find(b=>/Hint/.test(b.textContent)).click()');
  ok(await ev('document.querySelector(".verse.hint") && document.querySelector(".verse.hint").textContent.startsWith("D n f")'), 'hint reveals first letters only');
  await ev('[...document.querySelectorAll("button")].find(b=>/Show verse/.test(b.textContent)).click()');
  ok(/selfish ambition/.test(await ev('document.querySelector(".verse") && document.querySelector(".verse").textContent')), 'second hint reveals the full verse');
  // hide it again for the recitation tests
  await ev('window.__sm.state().study.hint=0; window.__sm.setTab("study")');
  ok(await ev('!!document.querySelector(".verse.prompt") && !document.querySelector("#recite .nc-card").classList.contains("is-back")'), 'verse hidden again after clearing the hint (card front)');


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
  ok(!(await ev('!!document.querySelector(".result")')) && /Too short|Wrong or too-different|Nothing heard|That sounded like/.test(await ev('document.querySelector(".s-status").textContent')), 'block: miss shows a short reason inline, no result screen');
  ok(/That sounded like Philippians 2:4/.test(await ev('document.querySelector(".s-status").textContent')), 'block (sm-v26): the opening words of another verse are named ("That sounded like Philippians 2:4")');
  ok(!(/Match |Heard:/.test(await ev('document.body.innerText'))), 'block: fail has no percent line or heard quote');
    ok(await ev('(window.__sm.state().study.marks||[]).length') === marksBeforeMiss && await ev('document.querySelectorAll(".tm-row .tm-fail").length') === 0, 'block: a miss adds no tally mark');
  await sleep(2100);
  ok(await ev('window.__sm.state().study.mode') === 'result', 'block: after a miss the card holds until Say it again');
  await ev('document.querySelector(".rorb").click()');
  await sleep(200);
  ok(await ev('window.__sm.state().study.mode') === 'listening', 'block: Say it again restarts the mic');
  await ev(`window.__sm.gradeAttempt(${JSON.stringify(V[3].toLowerCase().replace(/[,.]/g, ''))})`);
  ok(await ev('window.__sm.state().cards[0].blockReps') === 1, 'block: correct recitation counted (1/25)');
  await sleep(250);
  ok(await ev('window.__sm.state().study.mode') === 'listening', 'block: pass skips the result panel and restarts listening');
  ok(!(await ev('!!document.querySelector(".result")')), 'block: no result panel after a pass');
  ok(!(/Match |Counted/.test(await ev('document.body.innerText'))), 'block: no percent-match or Counted copy after a pass');
  ok(await ev('document.querySelectorAll(".tm-row .tm-new").length') >= 1, 'block: the session tally records a new-verse mark (kept for the pad strip, not drawn on the card)');
  const newInk = await ev('getComputedStyle(document.querySelector(".tm-new")).color');
  const accentInk = await ev('(()=>{const e=document.createElement("i");e.style.color="var(--color-accent)";document.body.appendChild(e);const c=getComputedStyle(e).color;e.remove();return c})()');
  ok(newInk === await ev('getComputedStyle(document.querySelector("#recite .tm-row")).color') && accentInk !== 'rgb(0, 128, 0)', 'tally (notecard): marks are ink, no accent colour (' + newInk + ')');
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
  ok(await ev('[...document.querySelectorAll("#advanced .group h3")].some(h=>h.textContent==="Demo mode")'), 'settings: demo section present (under Advanced)');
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
  ok(/words? differs?\.|A different verse\./.test(await ev('document.querySelector(".nc-verdict").textContent')) && /Not tallied/.test(await ev('document.querySelector(".nc-verdict").textContent')), 'review: strict fail shown under the card ("... differ." / Not tallied)');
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
  ok(/Card box/.test(await ev('document.getElementById("view").textContent')) && await ev('!![...document.querySelectorAll("button")].find(b=>/Clear log/.test(b.textContent))'), 'log: Clear log is still available (Card box under the pad)');
  ok(await ev('!!document.querySelector(".tally-five, .tally-one, .tally-miss")'), 'log: dated tally marks render from the demo history');
  await ev('window.__sm.setTab("verses")');
  const icons = await ev(`(()=>{ const row=document.querySelector(".vrow"); const btns=[...row.querySelectorAll(".icon-btn")].map(b=>({label:b.getAttribute("aria-label"), title:b.title, danger:b.classList.contains("danger"), w:Math.round(b.getBoundingClientRect().width), h:Math.round(b.getBoundingClientRect().height), hasSvg:!!b.querySelector("svg")})); const vact=row.querySelector(".vact").getBoundingClientRect(); const vref=row.querySelector(".vref").getBoundingClientRect(); return {n:btns.length, btns, rightOfRef: vact.left >= vref.right - 8, labels: btns.map(b=>b.label)}; })()`);
  ok(icons.n === 4 && icons.labels.join(',') === 'Practice,Edit,Restart,Delete', 'verses: four icon buttons Practice, Edit, Restart, Delete');
  ok(icons.btns.every(b => b.hasSvg && b.title === b.label && b.w >= 40 && b.h >= 40), 'verses: icon buttons have an svg, a tooltip, and a 40px touch target');
  ok(icons.btns[3].danger && !icons.btns[0].danger, 'verses: Delete is the red danger icon');
  ok(icons.rightOfRef, 'verses: actions sit to the right of the reference');
  await ev(`(()=>{const i=document.querySelectorAll("form input");i[0].value="Psalm 1:1";i[1].value="KJV";document.querySelector("form textarea").value="1 Blessed is the man [a] that walketh not";document.querySelector("form").dispatchEvent(new Event("submit",{cancelable:true}));})()`);
  const added = await ev('window.__sm.state().cards.find(c=>c.ref==="Psalm 1:1")');
  ok(added && added.text === 'Blessed is the man that walketh not' && added.phase === 'block', 'paste-your-own verse added & cleaned');
  ok(await ev('JSON.parse(localStorage.getItem("sm.u.e2e-local.log")).length') > 10, 'log persisted to localStorage');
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
  // the real mic path grades A and holds on the turned-over card until Next
  let held = false;
  for (let i = 0; i < 60 && !held; i++) { await sleep(150); held = (await ev('window.__sm.state().study.mode')) === 'result'; }
  ok(held && await ev('window.__sm.state().study.cardId') === AP.A.id, 'autopilot: a correct recitation holds on the turned-over card (no auto-advance)');
  ok(/Word for word/.test(await ev('(document.querySelector(".nc-verdict")||{}).textContent||""')), 'autopilot: the pass verdict stays on screen until Next');
  await ev('window.__sm.nextPressed()');
  await sleep(200);
  await ev('window.__fakeSpeech.say = ""');
  const Aafter = await ev(`window.__sm.state().cards.find(c=>c.id===${JSON.stringify(AP.A.id)})`);
  const Aexp = await ev(`Scheduler.recordReview(${JSON.stringify(AP.A)}, ${JSON.stringify(AP.today)}, true).card.due`);
  ok(Aafter.due === Aexp && Aafter.due > AP.today, 'autopilot: the pass rescheduled the first verse exactly as recordReview does (' + Aafter.due + ')');
  ok(await ev('window.__sm.state().study.cardId') === AP.B.id && /\d/.test(await ev('document.querySelector(".session .cite").textContent')), 'autopilot: the next verse is up');
  ok(await ev('document.querySelectorAll(".tm-row .tm-review").length') === 1 && await ev('document.querySelectorAll(".tm-row .tm-new").length') === 0, 'autopilot: the pass added one review mark');
  const revInk = await ev('getComputedStyle(document.querySelector(".tm-review")).color');
  const warnInk = await ev('(()=>{const e=document.createElement("i");e.style.color="var(--color-warn)";document.body.appendChild(e);const c=getComputedStyle(e).color;e.remove();return c})()');
  // sm-v26.2: all ink, no accent. Tallies are never drawn on the card screen; where they show (the pad strip) they are ink.
  ok(await ev('getComputedStyle(document.querySelector("#recite .tm-row")).display') === 'none', 'tally (notecard): no tally marks on the card screen (' + revInk + ', ' + warnInk + ', ' + newInk + ')');
  await sleep(400);
  ok(await ev('window.__sm.state().study.mode') === 'listening', 'autopilot: the mic is already listening for the next verse');
  // a miss on B: inline diff, holds until Say it again (so a marked word can still be tapped)
  await ev('window.__sm.gradeAttempt("totally wrong words here")');
  await sleep(150);
  ok(await ev('!!document.querySelector(".s-prompt .diff .w.bad")') && !(await ev('!!document.querySelector(".result, .verdict")')), 'autopilot: a miss shows the word-diff inline, no report screen');
  ok(await ev('window.__sm.state().study.marks.length') === 1 && await ev('document.querySelectorAll(".tm-row .tm-fail").length') === 0 && await ev('document.querySelectorAll(".tm-row .tm-review").length') === 1, 'tally: a miss adds no mark; the earlier pass stays');
  ok(await ev('document.querySelector(".rorb").classList.contains("is-bad")'), 'autopilot: the orb shows the miss without leaving the view');
  await sleep(4000);
  ok(await ev('window.__sm.state().study.mode') === 'result' && await ev('window.__sm.state().study.cardId') === AP.B.id && !await ev('window.__sm.state().study.result.committed'), 'autopilot: a miss holds on the turned-over card (no auto-advance, including past the old 3.5 s)');
  await ev('document.querySelector(".rorb").click()');   // Say it again
  await sleep(200);
  const Bafter = await ev(`window.__sm.state().cards.find(c=>c.id===${JSON.stringify(AP.B.id)})`);
  const Bexp = await ev(`Scheduler.recordReview(${JSON.stringify(AP.B)}, ${JSON.stringify(AP.today)}, false).card`);
  ok(Bafter.due === Bexp.due && Bafter.consecutiveFails === 1 && JSON.stringify(Bafter.pendingCorrection) === JSON.stringify(Bexp.pendingCorrection), 'autopilot: the miss is scheduled exactly as recordReview does (due ' + Bafter.due + ')');
  ok(await ev('window.__sm.state().study.cardId') === AP.B.id && await ev('window.__sm.state().study.correction.needed') === 3, 'autopilot: Say it again starts the correct repeats on the same verse');
  ok(/Say it correctly 3 times: 0 \/ 3/.test(await ev('document.querySelector(".s-count").textContent')), 'autopilot: correction progress is shown in the same slot');
  ok(await ev('window.__sm.state().study.mode') === 'listening' || await ev('window.__sm.state().study.mode') === 'idle', 'autopilot: listening resumes for the repeats');
  const mutBeforeEnd = await ev('window.__viewMut');
  ok(await ev('document.getElementById("recite").__tag') === 'same-node', 'no flicker: the same recite view node is still mounted after verse 1 -> verse 2 and the miss');
  await ev(`window.__sm.gradeAttempt(${JSON.stringify(AP.B.text)})`);
  ok(await ev('window.__sm.state().study.mode') === 'result', 'autopilot: a correction pass also holds until Next');
  await ev('window.__sm.nextPressed()'); await sleep(200);
  ok(await ev('document.getElementById("recite").__tag') === 'same-node', 'no flicker: still the same view node during the correct repeats');
  for (let i = 0; i < 2; i++) { await ev(`window.__sm.gradeAttempt(${JSON.stringify(AP.B.text)})`); await ev('window.__sm.nextPressed()'); await sleep(200); }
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
  await sleep(200);
  const endlessFirstId = await ev('window.__sm.state().study.cardId');
  ok(await ev('window.__sm.state().study.mode') === 'result', 'endless: a pass holds on the turned-over card until Next');
  await ev('window.__sm.nextPressed()');
  await sleep(200);
  ok(await ev('window.__sm.state().study.cardId') !== endlessFirstId, 'endless: Next card moves to the next verse');
  ok(await ev('window.__sm.state().study.endless') === true, 'endless: still in endless mode after a pass');
  ok(await ev('window.__sm.state().log.slice(-1)[0].phase') === 'endless', 'endless: the attempt is logged as phase endless');
  ok(await ev('JSON.stringify(window.__sm.state().cards.map(c=>({id:c.id,due:c.due,lastAttempt:c.lastAttempt||null,reviewCount:c.reviewCount||0,consecutiveFails:c.consecutiveFails||0,phase:c.phase,pending:c.pendingCorrection||null})))') === dueSnap, 'endless: a pass does not change due dates or review fields');

  await ev('window.__sm.gradeAttempt("totally wrong words here")');
  await sleep(200);
  ok(await ev('window.__sm.state().study.mode') === 'result', 'endless: a miss shows the word-diff result');
  await sleep(4000);
  ok(await ev('window.__sm.state().study.mode') === 'result', 'endless: a miss holds until a tap (no auto-advance)');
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

  // ---- endless resume: pick up at the next verse after Stop, even after a "reload"
  const firstEndlessId = await ev('window.__sm.endlessResume()');
  // The session just stopped after a long run, so the bookmark should already be set to the next verse.
  ok(!!firstEndlessId, 'endless resume: Stop leaves a bookmark (' + firstEndlessId + ')');
  await ev('window.__sm.startEndless()');
  await sleep(250);
  const resumedId = await ev('window.__sm.state().study.cardId');
  const resumedRef = await ev('window.__sm.state().cards.find(c=>c.id===window.__sm.state().study.cardId).ref');
  ok(resumedId === firstEndlessId, 'endless resume: a new session starts on the bookmarked verse (' + resumedRef + ')');
  ok(await ev('/Resuming at /.test(document.body.innerText) && document.body.innerText.indexOf(' + JSON.stringify(resumedRef) + ') >= 0'), 'endless resume: shows a Resuming at <ref> cue (' + resumedRef + ')');
  // complete this verse, stop on the following one, simulate reload by clearing in-memory endless state (bookmark is in localStorage)
  await ev('window.__sm.gradeAttempt(window.__sm.state().cards.find(c=>c.id===window.__sm.state().study.cardId).text)');
  await ev('window.__sm.nextPressed()');
  await sleep(200);
  const afterAdvance = await ev('window.__sm.state().study.cardId');
  ok(afterAdvance && afterAdvance !== resumedId, 'endless resume: after a recitation the bookmark moves to the next verse');
  ok(await ev('window.__sm.endlessResume()') === afterAdvance, 'endless resume: the bookmark is persisted as the verse now on screen');
  await ev('window.__sm.stopEndless()');
  await sleep(150);
  ok(await ev('window.__sm.endlessResume()') === afterAdvance, 'endless resume: Stop on an unrecited verse keeps that verse as the bookmark');
  // "reload": drop in-memory session state, keep storage
  await ev(`(()=>{ const sm=window.__sm, t=sm.state(); t.study.endless=false; t.study.endlessSeen=[]; t.study.cardId=null; t.study.lastCardId=null; t.study.inSession=false; t.study.mode='idle'; t.study.result=null; sm.goToday(); })()`);
  await sleep(150);
  await ev('window.__sm.startEndless()');
  await sleep(250);
  ok(await ev('window.__sm.state().study.cardId') === afterAdvance, 'endless resume: after a reload the session picks up at the same bookmarked verse');
  ok(await ev('JSON.stringify(window.__sm.state().cards.map(c=>({id:c.id,due:c.due,lastAttempt:c.lastAttempt||null,reviewCount:c.reviewCount||0,consecutiveFails:c.consecutiveFails||0,phase:c.phase,pending:c.pendingCorrection||null})))') === dueSnap, 'endless resume: dues are still unchanged');
  // ---- sm-v26: the bookmark carries a timestamp for cross-device sync; a newer bookmark from another device wins
  if (!(await ev('window.__sm.state().settings.demoMode === true'))) {
    const bm = await ev('window.__sm.endlessResumeMeta()');
    ok(bm && bm.cardId === afterAdvance && bm.at > 0, 'bookmark sync: the bookmark is saved with its time (' + (bm && bm.at) + ')');
    const other = await ev(`(()=>{ const t=Scheduler.today(window.__sm.state().settings.dayOffset||0); return Scheduler.endlessPool(window.__sm.state().cards, t).map(c=>c.id).filter(id=>id!==${JSON.stringify(afterAdvance)}).slice(0,2); })()`);
    // another device moved the bookmark after this verse came up: an idle session hops to it
    await ev(`Store.saveEndlessResume(${JSON.stringify(other[0])}, false, { at: Date.now() + 1000, quiet: true })`);
    ok(await ev(`window.__sm.remoteResume(window.__sm.endlessResumeMeta())`) === other[0], 'bookmark sync: an idle Endless session picks up a newer bookmark from the other device');
    ok(await ev('/from your other device/.test(document.body.innerText)'), 'bookmark sync: says it picked up from the other device');
    // the other device moves on again while this one sits on a verse: Stop here must not drag the bookmark back
    await ev(`Store.saveEndlessResume(${JSON.stringify(other[1])}, false, { at: Date.now() + 5000, quiet: true })`);
    await ev('window.__sm.stopEndless()');
    await sleep(150);
    ok(await ev('window.__sm.endlessResume()') === other[1], 'bookmark sync: stopping on an unrecited verse keeps the newer bookmark from the other device');
    await ev('window.__sm.startEndless()');
    await sleep(250);
    ok(await ev('window.__sm.state().study.cardId') === other[1], 'bookmark sync: the next session starts at the other device\'s bookmark');
    const atBefore = await ev('window.__sm.endlessResumeMeta().at');
    ok(atBefore >= Date.now(), 'bookmark sync: starting at a synced bookmark does not restamp it');
  }
  // wrap: bookmark the last card in the pool, then finishing it should start at the first
  await ev('window.__sm.stopEndless()');
  const wrap = await ev(`(()=>{
    const t = Scheduler.today(window.__sm.state().settings.dayOffset||0);
    const pool = Scheduler.endlessPool(window.__sm.state().cards, t);
    Store.saveEndlessResume(pool[pool.length-1].id, false);
    return { last: pool[pool.length-1].id, first: pool[0].id, n: pool.length };
  })()`);
  await ev('window.__sm.startEndless()');
  await sleep(200);
  // startEndless with resume=last card starts AT the last card; wrapping happens when that card is finished.
  ok(await ev('window.__sm.state().study.cardId') === wrap.last, 'endless resume: a bookmark on the last verse starts there, not at the first');
  await ev('window.__sm.gradeAttempt(window.__sm.state().cards.find(c=>c.id===window.__sm.state().study.cardId).text)');
  await ev('window.__sm.nextPressed()');
  await sleep(200);
  ok(await ev('window.__sm.state().study.cardId') === wrap.first, 'endless resume: finishing the last verse wraps around to the first');
  await ev('window.__sm.stopEndless()');
  await ev('Store.saveEndlessResume(null, false)');
  ok(await ev('JSON.stringify(window.__sm.state().cards.map(c=>({id:c.id,due:c.due,lastAttempt:c.lastAttempt||null,reviewCount:c.reviewCount||0,consecutiveFails:c.consecutiveFails||0,phase:c.phase,pending:c.pendingCorrection||null})))') === dueSnap, 'endless resume: wrapping still leaves due dates untouched');



  // ================= debug log (sm-v21) =================
  const pyCheck = (file) => require('node:child_process').execFileSync('python3', ['-c', 'import zipfile,sys,json;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;print(json.dumps(z.namelist()))', file]).toString().trim();
  const DBG = 'window.__sm.debug', DL = 'DebugLog';
  const records = async () => JSON.parse(await ev(`${DL}.buildExport({}).then(async x=>JSON.stringify(DebugLog.readZip(x.bytes).filter(f=>f.name==='attempts.json').map(f=>JSON.parse(new TextDecoder().decode(f.data)).attempts)[0]))`));
  // 1) the attempts made so far by every earlier flow are all in the debug log, under the same id as the results-log entry
  {
    const logIds = await ev('window.__sm.state().log.map(e=>e.id)');
    const recs = await records();
    const recIds = new Set(recs.map(r => r.id));
    ok(logIds.length > 40 && logIds.every(Boolean), 'debug log: every results-log entry carries an attempt id (' + logIds.length + ' entries)');
    ok(logIds.every(i => recIds.has(i)), 'debug log: every logged attempt has a matching debug record (' + recs.length + ' records)');
    const real = recs.filter(r => r.engine === 'webspeech' && r.kind === 'review' && r.transcript);
    ok(real.length >= 1, 'debug log: the real mic path (fake recogniser) wrote a webspeech review record');
    const r0 = real[0];
    const need = ['id', 'ts', 'cardId', 'ref', 'translation', 'kind', 'stage', 'engine', 'refText', 'transcript', 'interim', 'score', 'thresholds', 'decision', 'overrides', 'hint', 'typed', 'durations', 'appVersion', 'userAgent', 'clip', 'session'];
    ok(need.every(k => k in r0), 'debug log: a record has every field (' + need.filter(k => !(k in r0)).join(',') + ' missing)');
    ok(r0.appVersion === 'sm-v26.2' && /HeadlessChrome|Chrome/.test(r0.userAgent), 'debug log: app version and user agent are recorded');
    ok(r0.decision.pass === true && r0.thresholds.mode === 'strict' && r0.score.errors === 0 && r0.final && r0.final.pass === true && r0.committed === true, 'debug log: strict decision, thresholds, score and committed outcome recorded');
    ok(r0.interim.length >= 1 && r0.durations.listenMs > 0 && r0.durations.firstResultMs > 0 && r0.durations.timeToResultMs > 0, 'debug log: interim transcripts and listen / result timings recorded');
    ok(r0.clip.stored === true && r0.clip.bytes > 500 && /webm|mp4|ogg/.test(r0.clip.mime) && r0.clip.status === 'recorded', 'debug log: the fake mic clip is linked to the record (' + r0.clip.bytes + ' bytes, ' + r0.clip.mime + ')');
    const typedRec = recs.find(r => r.engine === 'typed');
    ok(typedRec && typedRec.typed === true && typedRec.clip.stored === false && typedRec.clip.status === 'none (typed)', 'debug log: typed attempts are logged without audio');
    const blockRec = recs.find(r => r.kind === 'block');
    ok(blockRec && blockRec.thresholds.mode === 'loose' && blockRec.thresholds.simMin === 0.6 && blockRec.score.similarity != null && typeof blockRec.decision.why === 'string', 'debug log: block reps record the loose thresholds, similarity/length and a reason');
    const miss = recs.find(r => r.kind === 'review' && r.decision.pass === false && r.diff);
    ok(miss && miss.diff.some(o => o.type !== 'match') && /word\(s\) off/.test(miss.decision.why), 'debug log: a miss records the word diff and why it failed');
    ok(['block', 'review', 'correction', 'endless'].every(k => recs.some(r => r.kind === k)), 'debug log: records exist for new-verse reps, reviews, correct repeats and endless');
    ok(recs.some(r => r.kind === 'endless' && r.final), 'debug log: endless attempts are logged too');
  }
  // 2) overrides + hint are recorded
  await ev(`(()=>{ const sm=window.__sm, t=sm.state(); t.settings.autoListen=false; t.study.cardId=null; t.study.endless=false; t.study.correction=null; t.study.result=null; t.study.mode='idle';
    const today=Scheduler.today(t.settings.dayOffset||0); const c=t.cards.find(x=>x.phase==='review'); c.due=today; Store.saveCards(t.cards,false); t.study.cardId=c.id; t.study.inSession=true; t.study.hint=1; sm.setTab('study'); })()`);
  await sleep(150);
  const ovCard = await ev('window.__sm.state().study.cardId');
  const ovText = await ev(`window.__sm.state().cards.find(c=>c.id===${JSON.stringify(ovCard)}).text`);
  await ev(`window.__sm.gradeAttempt(${JSON.stringify(ovText.split(' ').slice(0, -1).join(' ') + ' zzzz')})`);
  await sleep(100);
  const flaggedIds = await ev('window.__sm.state().study.result.diff.ops.filter(o=>o.type!=="match").map(o=>o.id)');
  for (const i of flaggedIds) await ev(`window.__sm.toggleOverride(${i})`);
  await sleep(150);
  {
    const recs = await records();
    const r = recs.filter(x => x.cardId === ovCard).slice(-1)[0];
    ok(r && r.decision.pass === true && r.overrides.length === flaggedIds.length && r.overrideTaps === flaggedIds.length && r.score.errors > 0 && r.final.pass === true && /marked as recognizer mistakes/.test(r.decision.why), 'debug log: tapped mic-error words are recorded as overrides and flip the decision, raw score kept');
    ok(r && r.hint.level === 1, 'debug log: hint use is recorded');
  }
  await ev('window.__sm.nextPressed()'); await sleep(100);

  // helper: exactly one review verse due, hands-free on, fresh session state, Today showing; returns the verse text
  const prepOne = async (idx) => ev(`(()=>{ const sm=window.__sm, t=sm.state(); t.settings.autoListen=true;
    const today=Scheduler.today(t.settings.dayOffset||0); t.cards.forEach(c=>{ if(c.phase==='review') c.due='2099-12-01'; });
    const c=t.cards.filter(x=>x.phase==='review')[${idx}]; c.due=today; c.consecutiveFails=0; c.pendingCorrection=null; Store.saveCards(t.cards,false);
    t.study.cardId=null; t.study.lastCardId=null; t.study.endless=false; t.study.correction=null; t.study.result=null; t.study.mode='idle'; t.study.paused=false; t.study.typed=false; t.study.marks=[];
    t.study.inSession=false; sm.goToday(); return c.text; })()`);
  // 3) a clean slate: clip capture with the fake mic, per-attempt clip, no-result record
  await ev('DebugLog.clear()');
  await ev(`(()=>{ const t=window.__sm.state(); t.settings.saveClips=true; window.__sm.debug.clipState.off=false; window.__sm.debug.clipState.reason=''; })()`);
  const clipCardText = await prepOne(3);
  await sleep(150);
  await ev('window.__fakeSpeech.say = ""');
  await ev('document.querySelector(".hero .begin").click()'); await sleep(900);
  await ev('document.querySelector(".rorb").click()'); await sleep(1500);
  await ev('[...document.querySelectorAll(".actions button")].find(b=>b.textContent==="Pause")?.click()'); await sleep(200);
  {
    const recs = await records();
    const nr = recs.find(r => r.outcome === 'no-result');
    ok(nr && nr.decision.pass === null && /no speech recognised/.test(nr.decision.why) && nr.transcript === '', 'debug log: a listen with no result writes a no-result record');
    ok(nr && nr.clip && (nr.clip.stored || /silent|no audio/.test(nr.clip.status) || nr.clip.status === 'recorded'), 'debug log: no-result record states its clip status (' + (nr && nr.clip.status) + ')');
  }
  ok(await ev('window.__sm.debug.clipState.off') === false, 'debug log: a short quiet listen does not switch clip capture off');
  await ev('DebugLog.clear()');
  await ev(`window.__fakeSpeech.say = ${JSON.stringify(clipCardText)}`);
  await ev('[...document.querySelectorAll(".actions button")].find(b=>b.textContent==="Resume").click()');
  let got = null;
  for (let i = 0; i < 60 && !got; i++) { await sleep(150); const st = await ev('DebugLog.stats()'); if (st.attempts >= 1 && st.clips >= 1) got = st; }
  ok(!!got, 'debug log: a clip was saved for the spoken attempt (stats ' + JSON.stringify(got) + ')');
  await ev('window.__fakeSpeech.say = ""'); await ev('window.__sm.state().settings.autoListen=false');
  await sleep(300);

  // 4) export: zip has attempts.json, attempts.csv, audio/<timestamp>_<ref>.<ext>; python's zipfile (CRC-checked) opens it
  const exp = await ev(`DebugLog.buildExport({appVersion:'sm-v21'}).then(x=>({name:x.name,files:x.files,attempts:x.attempts,clips:x.clips,b64:btoa(String.fromCharCode(...x.bytes))}))`);
  fs.mkdirSync('/tmp/sm-debug-e2e', { recursive: true });
  const zipPath = '/tmp/sm-debug-e2e/' + exp.name;
  fs.writeFileSync(zipPath, Buffer.from(exp.b64, 'base64'));
  const names = JSON.parse(pyCheck(zipPath));
  ok(names.includes('attempts.json') && names.includes('attempts.csv') && names.some(n => /^audio\/\d{8}T\d{9}Z_.+\.(webm|m4a|ogg)$/.test(n)), 'export: zip has attempts.json, attempts.csv and audio/<timestamp>_<ref>.<ext> (' + names.join(', ') + ')');
  {
    const zr = require('node:child_process').execFileSync('python3', ['-c', 'import zipfile,sys,json;z=zipfile.ZipFile(sys.argv[1]);j=json.loads(z.read("attempts.json"));c=z.read("attempts.csv").decode();a=[n for n in z.namelist() if n.startswith("audio/")];print(json.dumps({"n":len(j["attempts"]),"file":j["attempts"][0]["clip"].get("file"),"csvlines":len(c.strip().split("\\n")),"asize":len(z.read(a[0])),"exp":j["export"]["appVersion"]}))', zipPath]).toString();
    const z = JSON.parse(zr);
    ok(z.n === exp.attempts && z.csvlines === exp.attempts + 1 && z.asize > 500 && exp.files.includes(z.file), 'export: JSON parses, CSV has a row per attempt, the audio file is non-empty and referenced from its record (' + zr.trim() + ')');
  }
  fs.mkdirSync('/workspace/scripture-memory-shots', { recursive: true });
  fs.copyFileSync(zipPath, '/workspace/scripture-memory-shots/sample-debug-export.zip');

  // 5) a recorder that throws never breaks recognition; clips switch off for the session and say so in the log
  await ev(`(()=>{ window.__RealMR = window.MediaRecorder; window.MediaRecorder = function () { throw new Error('boom'); }; window.MediaRecorder.isTypeSupported = () => true; })()`);
  const t4 = await prepOne(4);
  await ev(`window.__fakeSpeech.say = ${JSON.stringify(t4)}`);
  await ev('DebugLog.clear()');
  const startsBefore = await ev('window.__fakeSpeech.started');
  await ev('document.querySelector(".hero .begin").click()');
  let gr = false; for (let i = 0; i < 40 && !gr; i++) { await sleep(150); gr = (await ev('DebugLog.stats()')).attempts >= 1; }
  ok(gr && await ev('window.__fakeSpeech.started') === startsBefore + 1, 'recorder failure: recognition still ran and the attempt was graded and logged');
  ok(await ev('window.__sm.debug.clipState.off') === true && /recorder could not start/.test(await ev('window.__sm.debug.clipState.reason')), 'recorder failure: clip capture is switched off for the session');
  {
    const recs = await records();
    ok(recs.length >= 1 && recs.every(r => r.clip.stored === false) && recs.some(r => r.notes.some(n => /clip capture turned off/.test(n))), 'recorder failure: the log records that clip capture was turned off, and why');
  }
  await ev('window.__sm.nextPressed && window.__sm.state().study.result && window.__sm.nextPressed()'); await sleep(200);
  await ev(`window.__sm.state().study.mode='idle'`);
  await ev('window.MediaRecorder = window.__RealMR');
  // recogniser 'audio-capture' error while the recorder is active: quiet retry without the recorder, no error screen
  await ev('window.__sm.nextPressed && window.__sm.state().study.result && window.__sm.nextPressed()');
  const t5 = await prepOne(5);
  await ev(`(()=>{ const sm=window.__sm; sm.debug.clipState.off=false; sm.debug.clipState.reason=''; })()`);
  await ev('DebugLog.clear()');
  await ev('window.__fakeSpeech.error = "audio-capture"');
  await ev(`window.__fakeSpeech.say = ${JSON.stringify(t5)}`);
  const s2 = await ev('window.__fakeSpeech.started');
  await ev('document.querySelector(".hero .begin").click()');
  for (let i = 0; i < 40; i++) { await sleep(150); if ((await ev('DebugLog.stats()')).attempts >= 1) break; }
  ok(await ev('window.__fakeSpeech.started') >= s2 + 2 && await ev('window.__sm.debug.clipState.off') === true && !(await ev('window.__sm.state().study.typed')) && !(await ev('window.__sm.state().study.paused')), 'recorder conflict: an audio-capture error turns clips off and listening restarts by itself (no error, not paused)');
  await ev('window.__sm.state().settings.autoListen=false'); await ev('window.__fakeSpeech.say = ""'); await sleep(200);
  await ev('window.__sm.goToday()'); await sleep(100);

  // 6) pruning in the real IndexedDB: 305 recent clips + old records
  await ev('DebugLog.clear()');
  await ev(`(async()=>{ const now=Date.now(); const mk=(i,ts,clip)=>DebugLog.add({id:'p'+i,ts:new Date(ts).toISOString(),tsMs:ts,ref:'Test 1:'+i,clip:{status:'recorded'}}, clip?{blob:new Blob([new Uint8Array(64)],{type:'audio/webm'}),mime:'audio/webm',ms:100}:null);
    for(let i=0;i<305;i++) await mk(i, now-i*1000, true);
    await mk('old1', now-15*86400000, true); await mk('old2', now-30*86400000, false); })()`);
  const pr = await ev('DebugLog.prune().then(()=>DebugLog.stats())');
  ok(pr.clips === 300 && pr.attempts === 305, 'prune: 305 recent clips -> newest 300 kept, records older than 14 days removed (' + JSON.stringify(pr) + ')');
  const kept = await ev(`DebugLog.buildExport({}).then(x=>DebugLog.readZip(x.bytes).filter(f=>f.name.startsWith('audio/')).length)`);
  ok(kept === 300, 'prune: exactly 300 clip files remain in an export');
  const pruned = await ev(`DebugLog.buildExport({}).then(x=>JSON.parse(new TextDecoder().decode(DebugLog.readZip(x.bytes).find(f=>f.name==='attempts.json').data)).attempts.filter(a=>a.clip.pruned).length)`);
  ok(pruned === 5, 'prune: the 5 records whose clips were pruned stay, flagged clip.pruned');

  // 7) Settings: Debug log section, toggle default, export via the share sheet, clear
  ok(await ev('window.__sm.state().settings.saveClips') === true, 'settings: "Save audio clips for debugging" defaults on');
  await ev(`(()=>{ window.__shared=null; navigator.canShare = (d) => !!(d && d.files && d.files.length); navigator.share = async (d) => { window.__shared = { name: d.files[0].name, type: d.files[0].type, size: d.files[0].size }; }; })()`);
  await ev('window.__sm.setTab("settings")'); await sleep(500);
  ok(await ev('[...document.querySelectorAll(".group h3")].some(h=>h.textContent==="Debug log")'), 'settings: a Debug log section exists');
  ok(await ev('[...document.querySelectorAll(".srow span")].some(s=>s.textContent==="Save audio clips for debugging")') && await ev('(()=>{const r=[...document.querySelectorAll(".srow")].find(s=>/Save audio clips/.test(s.textContent)); return r.querySelector("input").checked})()'), 'settings: the clip switch is shown, on by default');
  ok(/305 attempts · 300 audio clips · [\d.]+ (KB|MB|B) used/.test(await ev('document.getElementById("dbgstats").textContent')), 'settings: shows attempt and clip counts and storage used (' + await ev('document.getElementById("dbgstats").textContent') + ')');
  await ev('document.getElementById("dbgexport").click()');
  let shared = null; for (let i = 0; i < 40 && !shared; i++) { await sleep(150); shared = await ev('window.__shared'); }
  ok(shared && /^scripture-memory-debug-\d{8}-\d{4}\.zip$/.test(shared.name) && shared.type === 'application/zip' && shared.size > 1000, 'export: the button hands a .zip File to navigator.share (' + JSON.stringify(shared) + ')');
  ok(/Shared scripture-memory-debug/.test(await ev('document.getElementById("dbgmsg").textContent')), 'export: confirmation shown after sharing');
  // no share support: falls back to a download
  await ev(`(()=>{ navigator.share = undefined; window.__dl=[]; const oc = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function(){ if(this.download) window.__dl.push(this.download); else oc.call(this); }; })()`);
  await ev('document.getElementById("dbgexport").click()');
  let dl = null; for (let i = 0; i < 40 && !dl; i++) { await sleep(150); dl = await ev('window.__dl[0]'); }
  ok(/\.zip$/.test(dl || ''), 'export: without a share sheet it downloads the zip (' + dl + ')');
  // share rejects (tap expired): shows buttons to retry, never throws
  await ev(`(()=>{ navigator.share = async () => { const e = new Error('no gesture'); e.name = 'NotAllowedError'; throw e; }; })()`);
  await ev('document.getElementById("dbgexport").click()'); await sleep(1500);
  ok(await ev('document.querySelectorAll("#dbgready button").length') === 2, 'export: if the share sheet refuses, a Share button and a Save button appear');
  // clear
  await ev('window.confirm = () => true');
  await ev('document.getElementById("dbgclear").click()'); await sleep(600);
  ok(/^0 attempts · 0 audio clips/.test(await ev('document.getElementById("dbgstats").textContent')), 'settings: Clear debug log empties the log and clips');
  // toggle off: no clip, record still written
  await ev(`(()=>{ const r=[...document.querySelectorAll(".srow")].find(s=>/Save audio clips/.test(s.textContent)).querySelector("input"); r.checked=false; r.dispatchEvent(new Event('change')); })()`);
  await sleep(300);
  ok(await ev('window.__sm.state().settings.saveClips') === false, 'settings: the switch turns clip capture off');
  const t6 = await prepOne(6);
  await ev(`window.__fakeSpeech.say = ${JSON.stringify(t6)}`);
  await sleep(200);
  await ev('document.querySelector(".hero .begin").click()');
  let off1 = null; for (let i = 0; i < 40 && !off1; i++) { await sleep(150); const st = await ev('DebugLog.stats()'); if (st.attempts >= 1) off1 = st; }
  ok(off1 && off1.clips === 0, 'settings: with the switch off the attempt is logged but no clip is stored (' + JSON.stringify(off1) + ')');
  await ev('window.__fakeSpeech.say = ""'); await ev('window.__sm.state().settings.autoListen=false'); await ev('window.__sm.state().settings.saveClips=true'); await sleep(200);
  await ev('window.__sm.goToday()');


  // 8) dedicated review + endless logging, independent of earlier leftover records
  await ev('DebugLog.clear()');
  const reIds = await ev(`(()=>{ const sm=window.__sm, t=sm.state(); t.settings.autoListen=false;
    const today=Scheduler.today(t.settings.dayOffset||0);
    t.cards.forEach(c=>{ if(c.phase==='review') c.due='2099-12-01'; });
    const rev=t.cards.filter(c=>c.phase==='review')[0], end=t.cards.filter(c=>c.phase==='review')[1];
    rev.due=today; end.due=today; Store.saveCards(t.cards,false);
    t.study.endless=false; t.study.correction=null; t.study.result=null; t.study.mode='idle'; t.study.inSession=true; t.study.hint=0;
    t.study.cardId=rev.id; sm.setTab('study'); sm.gradeAttempt(rev.text); sm.nextPressed();
    t.study.endless=true; t.study.cardId=end.id; t.study.mode='idle'; t.study.result=null; sm.gradeAttempt(end.text); sm.nextPressed();
    return {rev:rev.id, end:end.id};
  })()`);
  await sleep(400);
  {
    const recs = await records();
    const r = recs.find(x => x.cardId === reIds.rev), e = recs.find(x => x.cardId === reIds.end);
    ok(r && r.kind === 'review' && r.committed === true && r.decision.pass === true && r.engine === 'typed', 'debug log: a review attempt writes a committed debug record');
    ok(e && e.kind === 'endless' && e.committed === true && e.decision.pass === true && /schedule unchanged|endless/.test((e.detail||'') + (e.decision && e.decision.why || '')), 'debug log: an endless attempt writes a committed debug record');
  }

  // 9) hanging clip: the text record is stored immediately and appears in an export
  await ev('DebugLog.clear()');
  const hangIds = await ev(`(()=>{ DebugLog.add({id:'hang1',ts:new Date().toISOString(),tsMs:Date.now(),ref:'John 1:1',kind:'endless',transcript:'in the beginning',decision:{pass:true,why:'t'},clip:{status:'recorded'}}, new Promise(function(){})); return JSON.stringify(DebugLog.fallbackLoad().map(r=>r.id)); })()`);
  ok(JSON.parse(hangIds).includes('hang1'), 'hanging clip: the record is in the fallback store before the clip arrives');
  ok((await records()).some(r => r.id === 'hang1'), 'hanging clip: export includes the record without waiting for the clip');

  // 10) a failed clip put must not drop the attempt record
  await ev('DebugLog.clear()');
  await ev(`(()=>{ window.__origPut = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function(v){ if(this.name==='clips') throw new Error('forced clip put fail'); return window.__origPut.apply(this, arguments); }; })()`);
  await ev(`DebugLog.add({id:'clipfail1',ts:new Date().toISOString(),tsMs:Date.now(),ref:'John 1:1',kind:'review',transcript:'in the beginning',decision:{pass:true,why:'t'},clip:{status:'recorded'}}, {blob:new Blob([new Uint8Array(2048)],{type:'audio/webm'}),mime:'audio/webm',ms:500})`);
  await sleep(400);
  {
    const cf = (await records()).find(r => r.id === 'clipfail1');
    ok(cf && cf.transcript === 'in the beginning' && cf.clip && cf.clip.stored === false, 'clip fail: the attempt record is kept when the clip cannot be stored (' + (cf && JSON.stringify(cf.clip)) + ')');
  }
  await ev('IDBObjectStore.prototype.put = window.__origPut');

  // 11) export also includes the Progress results log
  {
    const files = await ev('DebugLog.buildExport({resultsLog: window.__sm.state().log}).then(x=>x.files)');
    ok(files.includes('results-log.json') && files.includes('results-log.csv') && files.includes('attempts.json'), 'export: zip includes results-log.json and results-log.csv alongside attempts.* (' + files.join(', ') + ')');
  }

  // 12) block-mode noise ("No", "Melbourne") is logged as ignored, not a failed rep
  await ev(`(()=>{
    const t = Scheduler.today();
    const c = Scheduler.makeCard({ id:'e2e-noise', ref:'E2E Noise 1:1', text:${JSON.stringify('Do nothing from selfish ambition or conceit, but in humility count others more significant than yourselves.')}, translation:'ESV' }, t);
    c.blockReps = 10;
    const st = window.__sm.state();
    st.cards.unshift(c); Store.saveCards(st.cards, false);
    st.settings.autoListen=false; st.study.endless=false; st.study.correction=null; st.study.result=null;
    st.study.cardId='e2e-noise'; st.study.inSession=true; st.study.mode='idle';
    window.__sm.setTab('study');
  })()`);
  await ev('window.__sm.gradeAttempt("No")');
  await ev('window.__sm.gradeAttempt("Melbourne")');
  await sleep(200);
  ok(await ev('window.__sm.state().cards.find(c=>c.id==="e2e-noise").blockReps') === 10, 'noise: "No" and "Melbourne" do not change the rep count');
  ok(await ev('window.__sm.state().log.filter(e=>e.cardId==="e2e-noise" && e.grade==="ignored").length') === 2 && await ev('window.__sm.state().log.filter(e=>e.cardId==="e2e-noise" && e.grade==="fail").length') === 0, 'noise: both are logged as ignored, not fail');
  {
    const nr = (await records()).filter(r => r.cardId === 'e2e-noise');
    ok(nr.length === 2 && nr.every(r => r.outcome === 'ignored-noise' && r.decision.pass === null), 'noise: debug records are marked ignored-noise');
  }
  await ev(`window.__sm.gradeAttempt(${JSON.stringify('Do nothing from selfish ambition or conceit, but in humility count others more significant than yourselves.')})`);
  await sleep(200);
  ok(await ev('window.__sm.state().cards.find(c=>c.id==="e2e-noise").blockReps') === 11, 'noise: a real recitation still counts as a rep');

  // ================= sm-v21: sound-alikes, translation notes, Whisper grading, clip heuristic =================
  await ev(`(()=>{ if (window.__RealMR) window.MediaRecorder = window.__RealMR; const sm=window.__sm; sm.debug.clipState.off=false; sm.debug.clipState.reason=''; sm.debug.clipState.suspects=0; sm.state().settings.saveClips=true; sm.state().settings.autoListen=false; const cs=sm.state().cards; cs.forEach(c=>{ if (c.phase !== 'review') { c.phase='review'; c.due='2099-12-01'; } }); Store.saveCards(cs,false); })()`);
  const openCard = (ref) => ev(`(()=>{ const sm=window.__sm, t=sm.state(); const c=t.cards.find(x=>x.ref===${JSON.stringify(ref)}); t.study.cardId=c.id; t.study.endless=false; t.study.free=false; t.study.correction=null; t.study.result=null; t.study.mode='idle'; t.study.hint=0; t.study.inSession=true; sm.setTab('study'); return c.text; })()`);
  // accepted sound-alike: passes, shown as accepted, still on screen long enough to read
  {
    const txt = await openCard('Matthew 5:11');
    await ev(`window.__sm.gradeAttempt(${JSON.stringify(txt.replace('utter', 'other'))}, 'typed')`);
    await sleep(250);
    ok(await ev('window.__sm.state().study.result.diff.pass') === true && await ev('window.__sm.state().study.result.diff.summary.accepted') === 1, 'accepted: "other" for "utter" passes and is counted as accepted');
    ok(await ev('!!document.querySelector(".diff .w.acc small") && document.querySelector(".diff .w.acc small").textContent') === 'other', 'accepted: the passing result still shows the word, marked accepted, with what was heard');
    ok(/Counted as correct: .other. for .utter./.test(await ev('document.querySelector(".s-status").textContent')), 'accepted: the status line says what was counted');
    const rec = (await records()).filter(r => r.ref === 'Matthew 5:11').slice(-1)[0];
    ok(rec && rec.diff.some(o => o.type === 'accepted' && o.kind === 'soundalike') && rec.score.accepted === 1 && /sound-alike/.test(rec.decision.why), 'accepted: the debug record keeps the accepted op, its kind and the reason');
    await ev('window.__sm.nextPressed()'); await sleep(100);
  }
  // translation note: still a miss
  {
    const txt = await openCard('2 Corinthians 5:14');
    await ev(`window.__sm.gradeAttempt(${JSON.stringify(txt.replace('compels', 'controls'))}, 'typed')`);
    await sleep(250);
    ok(await ev('window.__sm.state().study.result.diff.pass') === false, 'translation note: the other translation\'s word is still a miss');
    const note = await ev('(document.querySelector(".trnote")||{}).textContent||""');
    ok(/controls/.test(note) && /ESV wording/.test(note) && /NIV/.test(note) && /still counts as a miss/.test(note), 'translation note: says it is the ESV wording on an NIV card (' + note + ')');
    const rec = (await records()).filter(r => r.ref === '2 Corinthians 5:14').slice(-1)[0];
    ok(rec && rec.translationNotes && rec.translationNotes[0].word === 'controls' && rec.translationNotes[0].translation === 'ESV', 'translation note: recorded in the debug record');
    await ev('window.__sm.nextPressed()'); await sleep(100);
    const txt2 = await openCard('Romans 5:8');
    await ev(`window.__sm.gradeAttempt(${JSON.stringify(txt2.replace('shows', 'banana'))}, 'typed')`); await sleep(250);
    ok(await ev('!document.querySelector(".trnote")'), 'translation note: a word from neither translation gets no note');
    await ev('window.__sm.nextPressed()'); await sleep(100);
  }
  // sm-v25: wrong verse ("That sounded like ...") and the wider notes
  {
    await openCard('Psalm 49:5');
    await ev(`window.__sm.gradeAttempt(${JSON.stringify('Oh God, you are my God. Earnestly I seek you. My soul thirsts for you. My flesh faints for you as in a dry and weary land where there is no water.')}, 'typed')`);
    await sleep(250);
    ok(await ev('window.__sm.state().study.result.diff.pass') === false, 'wrong verse: still a miss for the card on screen');
    const wv = await ev('(document.querySelector(".trnote.wrongverse")||{}).textContent||""');
    ok(/That sounded like Psalm 63:1/.test(wv) && /still counts as a miss for Psalm 49:5/.test(wv), 'wrong verse: says "That sounded like Psalm 63:1" (' + wv + ')');
    const rec = (await records()).filter(r => r.ref === 'Psalm 49:5').slice(-1)[0];
    ok(rec && rec.wrongVerse && rec.wrongVerse.ref === 'Psalm 63:1' && rec.wrongVerse.similarity >= 0.7, 'wrong verse: logged in the debug record ' + JSON.stringify(rec && rec.wrongVerse));
    await ev('window.__sm.nextPressed()'); await sleep(100);
    await openCard('Psalm 49:5');
    await ev(`window.__sm.gradeAttempt(${JSON.stringify('Why should I faint in times of trouble when the iniquity of those who cheat me surrounds me')}, 'typed')`); await sleep(250);
    ok(await ev('!document.querySelector(".trnote.wrongverse")'), 'wrong verse: a one-word slip is not called a different verse');
    await ev('window.__sm.nextPressed()'); await sleep(100);
  }
  {
    const txt = await openCard('Proverbs 25:28');
    await ev(`window.__sm.gradeAttempt(${JSON.stringify(txt.replace('through', 'down'))}, 'typed')`); await sleep(250);
    const notes = await ev('[...document.querySelectorAll(".trnote")].map(n=>n.textContent).join(" | ")');
    ok(/“down” is the KJV wording for “through”/.test(notes) && /still counts as a miss/.test(notes), 'variant note: "down" is the KJV wording (' + notes + ')');
    await ev('window.__sm.nextPressed()'); await sleep(100);
    const t2 = await openCard('Romans 3:23');
    await ev(`window.__sm.gradeAttempt(${JSON.stringify(t2.replace('fall short', 'fallen short'))}, 'typed')`); await sleep(250);
    const n2 = await ev('[...document.querySelectorAll(".trnote")].map(n=>n.textContent).join(" | ")');
    ok(/“fallen” is a different form of “fall”/.test(n2), 'form note: "fallen" is a different form of "fall" (' + n2 + ')');
    await ev('window.__sm.nextPressed()'); await sleep(100);
    const t3 = await openCard('1 Corinthians 10:13');
    await ev(`window.__sm.gradeAttempt(${JSON.stringify(t3.replace('what you can bear', 'your abilities'))}, 'typed')`); await sleep(250);
    const n3 = await ev('[...document.querySelectorAll(".trnote")].map(n=>n.textContent).join(" | ")');
    ok(/“abilities” is the ESV wording/.test(n3), 'translation note: "abilities" on the NIV card is the ESV wording (' + n3 + ')');
    await ev('window.__sm.nextPressed()'); await sleep(100);
  }
  // Whisper re-reads the clip for strict attempts (policy 'whisper' default), Web Speech stays the fallback
  const REF = 'Philippians 2:3';
  const hy = async (wsSay, whisperExpr, setup) => {
    const prep = () => ev(`(()=>{ const sm=window.__sm, t=sm.state(); t.settings.autoListen=true; const today=Scheduler.today(t.settings.dayOffset||0); t.cards.forEach(c=>{ c.phase='review'; c.due='2099-12-01'; c.consecutiveFails=0; c.pendingCorrection=null; });
      const c=t.cards.find(x=>x.ref===${JSON.stringify(REF)}); c.due=today; c.consecutiveFails=0; c.pendingCorrection=null; Store.saveCards(t.cards,false);
      t.study.cardId=null; t.study.lastCardId=null; t.study.endless=false; t.study.free=false; t.study.correction=null; t.study.result=null; t.study.mode='idle'; t.study.paused=false; t.study.typed=false; t.study.marks=[]; t.study.inSession=false; sm.goToday(); return c.text; })()`);
    await prep(); await sleep(300);   // leaving a pending result can still commit a miss and move a card; settle that first
    const txt = await prep();
    await sleep(120);
    if (setup) await ev(setup);
    await ev(`window.__wh = ${JSON.stringify(typeof whisperExpr === 'function' ? whisperExpr(txt) : whisperExpr)}`);
    await ev('DebugLog.clear()');
    await ev(`window.__fakeSpeech.say = ${JSON.stringify(wsSay(txt))}`);
    await ev('document.querySelector(".hero .begin").click()');
    let rec = null;
    for (let i = 0; i < 100 && !rec; i++) { await sleep(150); rec = (await records()).find(r => r.ref === REF && r.transcript); }
    await ev('window.__fakeSpeech.say = ""'); await ev('window.__sm.state().settings.autoListen=false');
    await sleep(250);
    return { txt, rec };
  };
  const swap = t => t.replace('humility', 'humble');
  const OK_STUB = 'window.__sm.debug.fakeWhisper(async (clip) => (window.__wh == null ? { error: "boom" } : { text: window.__wh, ms: 7 }))';
  const reset = 'window.__sm.state().settings.strictAsr="whisper"; window.__sm.debug.whisperState.failed=false; window.__sm.debug.whisperState.fails=0; window.__sm.debug.whisperState.phase="loading";';
  {
    const { txt, rec } = await hy(swap, t => t, reset + OK_STUB);
    ok(rec && rec.asr && rec.asr.used === 'whisper' && rec.engine === 'webspeech+whisper' && rec.asr.webspeechText === swap(txt) && rec.asr.whisperText === txt && rec.asr.whisperMs === 7, 'whisper: a strict attempt is graded on the Whisper re-read (browser speech heard "humble", Whisper heard the verse) ' + JSON.stringify(rec && [rec.asr, rec.engine, rec.decision]));
    ok(rec && rec.decision.pass === true && rec.final && rec.final.pass === true, 'whisper: the recogniser error is no longer a fail');
    ok(rec && rec.durations.transcribeMs === 7 && rec.clip.stored === true, 'whisper: transcribe time and the clip are still recorded');
  }
  {
    const { rec } = await hy(swap, null, reset + OK_STUB);
    ok(rec && rec.asr.used === 'webspeech' && /boom/.test(rec.asr.why) && rec.decision.pass === false && rec.engine === 'webspeech', 'whisper fallback: an error falls back to what browser speech heard (graded as before) ' + JSON.stringify(rec && [rec.asr, rec.engine, rec.decision]));
  }
  {
    const { rec } = await hy(swap, 'x', reset + 'window.__sm.debug.fakeWhisper(null); window.__sm.state().settings.strictModel="Xenova/whisper-tiny.en"');
    await ev('window.__sm.state().settings.strictModel="Xenova/whisper-base.en"');
    ok(rec && rec.asr.used === 'webspeech' && /not ready/.test(rec.asr.why) && rec.decision.pass === false, 'whisper fallback: model not downloaded yet -> browser speech grades, with the reason recorded ' + JSON.stringify(rec && [rec.asr, rec.engine, rec.decision]));
  }
  {
    const { rec } = await hy(swap, 'humility', reset + OK_STUB);
    ok(rec && rec.asr.used === 'webspeech' && /far fewer words/.test(rec.asr.why), 'whisper fallback: a suspiciously short Whisper result is not trusted');
  }
  {
    const { txt, rec } = await hy(t => t, swap, reset + OK_STUB + ';window.__sm.state().settings.strictAsr="either"');
    ok(rec && rec.asr.policy === 'either' && rec.asr.used === 'webspeech' && rec.decision.pass === true && rec.asr.skipped === true && rec.asr.whisperText == null && rec.asr.webspeechErrors === 0 && rec.asr.winner === 'webspeech', '"either" policy: browser speech already perfect -> graded at once, Whisper skipped (' + (rec && rec.asr.why) + ')');
  }
  {
    const { rec } = await hy(swap, t => t, reset + OK_STUB + ';window.__sm.state().settings.strictAsr="either"');
    ok(rec && rec.asr.used === 'whisper' && rec.asr.skipped === false && rec.asr.webspeechErrors === 1 && rec.asr.whisperErrors === 0 && rec.asr.winner === 'whisper' && rec.decision.pass === true && /either/.test(rec.asr.why), '"either" policy: browser speech slipped, Whisper was clean -> Whisper counts; both error counts and the winner are logged (' + (rec && rec.asr.why) + ')');
  }
  {
    const { rec } = await hy(swap, t => t.replace('selfish', 'sell fish').replace('conceit', 'concede'), reset + OK_STUB + ';window.__sm.state().settings.strictAsr="either"');
    ok(rec && rec.asr.used === 'webspeech' && rec.asr.winner === 'webspeech' && rec.asr.whisperErrors > rec.asr.webspeechErrors && rec.decision.pass === false, '"either" policy: both slipped, browser speech had fewer errors -> browser speech counts (' + (rec && rec.asr.why) + ')');
  }
  {
    const { rec } = await hy(swap, t => t, reset + OK_STUB + ';window.__sm.state().settings.strictAsr="webspeech"');
    ok(rec && !rec.asr && rec.engine === 'webspeech' && rec.decision.pass === false, 'browser-speech-only setting: Whisper is not consulted');
  }
  {
    // three failures in a row pause Whisper for the session
    for (let i = 0; i < 3; i++) await hy(swap, null, i === 0 ? reset + OK_STUB : '');
    ok(await ev('window.__sm.debug.whisperState.failed') === true, 'whisper fallback: three failures in a row pause Whisper for the session');
    await ev(reset);
  }
  {
    // Endless uses it too
    await ev(reset + OK_STUB + ';window.__sm.state().settings.autoListen=true');
    const txt = await ev(`(()=>{ const t=window.__sm.state(); return t.cards.find(x=>x.ref===${JSON.stringify(REF)}).text; })()`);
    await ev(`window.__wh = ${JSON.stringify(txt)}`);
    await ev(`window.__fakeSpeech.say = ${JSON.stringify(swap(txt))}`);
    await ev('DebugLog.clear()');
    await ev('window.__sm.startEndless()');
    let rec = null;
    for (let i = 0; i < 100 && !rec; i++) { await sleep(150); rec = (await records()).find(r => r.kind === 'endless' && r.transcript); }
    ok(rec && rec.asr && rec.asr.policy === 'whisper' && rec.asr.whisperText, 'whisper: Endless attempts are re-read too (card ' + (rec && rec.ref) + ')');
    await ev('window.__fakeSpeech.say = ""'); await ev('window.__sm.state().settings.autoListen=false'); await sleep(300);
    await ev('window.__sm.stopEndless()'); await sleep(200);
  }
  // ---- sm-v26 close-miss checker (larger Whisper decides 1-5 word misses)
  {
    const CK = 'window.__sm.debug.fakeChecker(async (clip, o) => { window.__ckCalls = (window.__ckCalls||[]).concat(o && o.prompt ? "prompted" : "plain"); const t = o && o.prompt ? window.__ckp : window.__ck; return t == null ? { error: "ck boom", ms: 3 } : { text: t, ms: 11, inferMs: 9, audioMs: 4000 }; });';
    const base = reset + OK_STUB + ';window.__sm.state().settings.strictAsr="either"; window.__sm.state().settings.closeCheck=true; window.__sm.state().settings.closeCheckPrompt="off"; window.__ckCalls=[];';
    const humble = t => t.replace('humility', 'humble');
    let r = await hy(humble, humble, base + CK + `window.__ck=null;window.__ckp=null;` + `(()=>{ const t=window.__sm.state().cards.find(x=>x.ref===${JSON.stringify(REF)}).text; window.__ck=t; })()`);
    ok(r.rec && r.rec.asr.used === 'checker' && r.rec.engine === 'webspeech+checker' && r.rec.decision.pass === true && r.rec.asr.check && r.rec.asr.check.ran === true && r.rec.asr.check.errors === 0 && r.rec.asr.check.before.errors === 1 && r.rec.asr.check.inferMs === 9 && r.rec.asr.check.ms === 11,
      'checker: both recognisers heard "humble" (1 error), the larger model heard the verse -> it decides, pass; model, times and the first verdict are logged ' + JSON.stringify(r.rec && r.rec.asr.check));
    ok(r.rec && r.rec.asr.loads && 'checker' in r.rec.asr.loads && 'base' in r.rec.asr.loads, 'checker: load timings ride on the attempt record (asr.loads)');
    r = await hy(humble, humble, base + CK + 'window.__ck=null;' + `(()=>{ const t=window.__sm.state().cards.find(x=>x.ref===${JSON.stringify(REF)}).text; window.__ck=t.replace('humility','humble'); })()`);
    ok(r.rec && r.rec.asr.used === 'checker' && r.rec.decision.pass === false && r.rec.asr.check.errors === 1, 'checker: a slip the larger model also hears stays a miss');
    r = await hy(humble, humble, base + CK + 'window.__ck=null;');
    ok(r.rec && r.rec.asr.used === 'webspeech' && r.rec.decision.pass === false && /ck boom/.test(r.rec.asr.check.error) && /kept the first verdict/.test(r.rec.asr.check.why), 'checker: an error keeps the first verdict and logs why ' + JSON.stringify(r.rec && r.rec.asr.check));
    await ev('window.__sm.debug.checkState.failed=false; window.__sm.debug.checkState.fails=0');
    r = await hy(t => t, humble, base + CK);
    ok(r.rec && r.rec.decision.pass === true && !r.rec.asr.check && (await ev('window.__ckCalls.length')) === 0, 'checker: a perfect browser-speech match never waits for it');
    r = await hy(t => t.split(' ').slice(0, 6).join(' ') + ' and so on and so forth', t => t.split(' ').slice(0, 6).join(' ') + ' and so on and so forth', base + CK + 'window.__ck="x";');
    ok(r.rec && r.rec.decision.pass === false && !r.rec.asr.check && (await ev('window.__ckCalls.length')) === 0, 'checker: more than 5 errors is not a close miss; not consulted');
    r = await hy(humble, humble, base + 'window.__sm.debug.fakeChecker(null); window.__sm.state().settings.closeCheckModel="Xenova/whisper-small.en";');
    ok(r.rec && r.rec.decision.pass === false && /not ready/.test(r.rec.asr.check && r.rec.asr.check.why), 'checker: not downloaded yet -> first verdict stands, reason logged');
    r = await hy(humble, humble, base + CK + 'window.__sm.state().settings.closeCheck=false;' + `(()=>{ const t=window.__sm.state().cards.find(x=>x.ref===${JSON.stringify(REF)}).text; window.__ck=t; })()`);
    ok(r.rec && r.rec.decision.pass === false && !r.rec.asr.check && (await ev('window.__ckCalls.length')) === 0, 'checker: Settings toggle off -> never consulted');
    // guarded prompt seeding
    const G1 = `(()=>{ const t=window.__sm.state().cards.find(x=>x.ref===${JSON.stringify(REF)}).text; window.__ck=t.replace('humility','humble'); window.__ckp=t; })()`;
    r = await hy(humble, t => t.replace('selfish', 'shellfish'), base + CK + 'window.__sm.state().settings.closeCheckPrompt="guarded";' + G1);
    ok(r.rec && r.rec.decision.pass === true && r.rec.asr.check.promptAccepted === true && (await ev('window.__ckCalls.join()')) === 'plain,prompted', 'guarded seeding: the prompted fix of "humility" is accepted because base.en heard "humility" right ' + JSON.stringify(r.rec && r.rec.asr.check));
    r = await hy(humble, humble, base + CK + 'window.__sm.state().settings.closeCheckPrompt="guarded";' + G1);
    ok(r.rec && r.rec.decision.pass === false && r.rec.asr.check.promptAccepted === false && r.rec.asr.check.promptErrors === 0, 'guarded seeding: every recogniser heard "humble", so the prompted "fix" is NOT accepted (a real slip stays a miss)');
    await ev('window.__sm.debug.fakeChecker(null); window.__sm.state().settings.closeCheckPrompt="off"');
  }
  // Clip heuristic: a loud listen with no result is a suspect, not a verdict
  {
    await ev(`(()=>{ const d=window.__sm.debug; d.fakeWhisper(null); d.clipState.off=false; d.clipState.reason=''; d.clipState.suspects=0; })()`);
    await ev('window.__sm.debug.suspect("loud, nothing recognised")'); await ev('window.__sm.debug.suspect("loud, nothing recognised")');
    ok(await ev('window.__sm.debug.clipState.off') === false && await ev('window.__sm.debug.clipState.suspects') === 2, 'clip heuristic: two loud no-result listens do not switch clip capture off');
    await ev('window.__sm.debug.suspect("loud, nothing recognised")');
    ok(await ev('window.__sm.debug.clipState.off') === true && /3 times in a row/.test(await ev('window.__sm.debug.clipState.reason')), 'clip heuristic: three in a row do (and the reason says so)');
    await ev(`(()=>{ const d=window.__sm.debug; d.clipState.off=false; d.clipState.reason=''; d.clipState.suspects=0; })()`);
    // a real no-result listen with the fake mic's (loud) beep: counted once, clips stay on
    await ev(`(()=>{ const sm=window.__sm, t=sm.state(); t.settings.autoListen=true; t.settings.strictAsr='webspeech'; const today=Scheduler.today(t.settings.dayOffset||0); t.cards.forEach(c=>{ c.phase='review'; c.due='2099-12-01'; c.consecutiveFails=0; c.pendingCorrection=null; });
      const c=t.cards.find(x=>x.ref==='Philippians 2:3'); c.due=today; Store.saveCards(t.cards,false); t.study.cardId=null; t.study.result=null; t.study.mode='idle'; t.study.paused=false; t.study.inSession=false; t.study.idleRetries=0; sm.goToday(); })()`);
    await ev('window.__fakeSpeech.say = ""; window.__fakeSpeech.silent = true'); await ev('DebugLog.clear()');
    await ev('document.querySelector(".hero .begin").click()');
    let s = 0; for (let i = 0; i < 110 && !s; i++) { await sleep(200); s = await ev('window.__sm.debug.clipState.suspects'); }
    ok(s >= 1 && await ev('window.__sm.debug.clipState.off') === false, 'clip heuristic: one real loud listen with no result is counted as a suspect, clip capture stays on (suspects=' + s + ' ' + await ev('JSON.stringify({m:window.__sm.state().study.mode,c:window.__sm.state().study.cardId,cs:window.__sm.debug.clipState})') + ')');
    await ev('window.__fakeSpeech.silent = false; window.__sm.state().settings.autoListen=false; window.__sm.state().study.paused=true');
    await ev('[...document.querySelectorAll(".actions button")].find(b=>b.textContent==="Pause")?.click()'); await sleep(200);
    await ev(`(()=>{ const d=window.__sm.debug; d.clipState.suspects=0; window.__sm.state().settings.strictAsr='whisper'; })()`);
  }

  // ---- sm-v26.1 rrweb session recording (test-only setting, off by default)
  {
    const sleepUntil = async (expr, n = 60) => { for (let i = 0; i < n; i++) { if (await ev(expr)) return true; await sleep(150); } return false; };
    await ev('window.confirm = () => true');
    await ev(`(()=>{ const sm=window.__sm, t=sm.state(); t.settings.autoListen=false; t.settings.recordSessions=false; t.study.paused=true; t.cards.forEach(c=>{ c.phase='review'; if (!c.due) c.due='2099-12-01'; if (!c.reviewStart) c.reviewStart='2026-01-01'; c.pendingCorrection=null; }); Store.saveCards(t.cards,false); if (t.study.endless) sm.stopEndless(); sm.goToday(); window.__gum=0; const g=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices); navigator.mediaDevices.getUserMedia=(...a)=>{ window.__gum++; return g(...a); }; })()`);
    await ev('SessionRec.clear()'); await sleep(200);
    const rrwebLoaded = () => ev('typeof window.rrwebRecord !== "undefined" || performance.getEntriesByType("resource").some(r=>/rrweb/.test(r.name))');
    const TEXT = 'window.__sm.state().cards.find(c=>c.id===window.__sm.state().study.cardId).text';

    // setting defaults off, shows in Settings
    ok(await ev('Store.DEFAULTS.recordSessions') === false && await ev('window.__sm.state().settings.recordSessions') === false, 'recording: the setting defaults to OFF');
    await ev('window.__sm.setTab("settings")'); await sleep(400);
    ok(await ev('(()=>{const r=[...document.querySelectorAll(".srow")].find(s=>/Record sessions for debugging/.test(s.textContent)); return !!r && r.querySelector("input").checked===false; })()'), 'recording: Settings has an unchecked "Record sessions for debugging" switch');
    ok(await ev('(()=>{const a=document.getElementById("advanced"); const r=[...document.querySelectorAll(".srow")].find(s=>/Record sessions for debugging/.test(s.textContent)); return !!a && !!r && a.contains(r) && a.contains(document.getElementById("recexport")) && a.contains(document.getElementById("dbgexport")); })()'), 'recording (sm-v26.2): the switch and Export sit under Advanced, next to the debug log');
    ok(/^0 session recordings/.test(await ev('document.getElementById("recstats").textContent')) && !!(await ev('document.getElementById("recexport")')), 'recording: Settings shows the recording count and an Export button');
    await ev('window.__sm.goToday()');

    // setting OFF: an Endless session loads no rrweb and records nothing
    await ev('window.__sm.startEndless()'); await sleep(500);
    ok(await ev('SessionRec.active()') === false && !(await rrwebLoaded()), 'recording OFF: Endless start loads no rrweb and starts no recording');
    await ev(`window.__sm.gradeAttempt(${TEXT})`); await ev('window.__sm.nextPressed()'); await sleep(200);
    await ev('window.__sm.stopEndless()'); await sleep(300);
    ok(await ev('SessionRec.stats().then(s=>s.recordings)') === 0 && !(await rrwebLoaded()), 'recording OFF: Endless stop leaves zero recordings and rrweb is still not loaded');

    // setting ON but the Verses tab: never records, never loads rrweb
    await ev('window.__sm.state().settings.recordSessions = true');
    await ev('window.__sm.setTab("verses")'); await sleep(500);
    ok(await ev('SessionRec.begin({ kind: "endless", tab: "verses" })') === false && await ev('SessionRec.active()') === false, 'Verses tab: SessionRec.begin refuses to start');
    ok(!(await rrwebLoaded()) && await ev('SessionRec.stats().then(s=>s.recordings)') === 0, 'Verses tab: no rrweb loaded and nothing recorded (setting ON)');

    // setting ON, Endless: one continuous recording with markers
    await ev('window.__sm.goToday()'); await sleep(200);
    await ev('window.__sm.startEndless()');
    ok(await sleepUntil('SessionRec.current() && SessionRec.current().recording'), 'recording ON: Endless start loads rrweb and begins recording');
    ok(await ev('typeof window.rrwebRecord !== "undefined"') && await ev('performance.getEntriesByType("resource").some(r=>/vendor\\/rrweb-record-2\\.3\\.1\\.min\\.js/.test(r.name))'), 'recording ON: rrweb comes from the vendored local file (no CDN)');
    const refs = [];
    refs.push(await ev('window.__sm.state().cards.find(c=>c.id===window.__sm.state().study.cardId).ref'));
    await ev(`window.__sm.gradeAttempt(${TEXT})`); await sleep(150);
    await ev('window.__sm.nextPressed()'); await sleep(250);
    refs.push(await ev('window.__sm.state().cards.find(c=>c.id===window.__sm.state().study.cardId).ref'));
    await ev(`window.__sm.gradeAttempt(${TEXT})`); await sleep(150);
    await ev('window.__sm.nextPressed()'); await sleep(250);
    // leaving Endless for the Verses tab ends the recording first: the big Verses DOM is never recorded
    await ev('window.__sm.setTab("verses")'); await sleep(900);
    ok(await ev('SessionRec.active()') === false, 'recording: leaving Today for the Verses tab ends the recording');
    ok(await ev('SessionRec.list().then(l=>l.length)') === 1, 'recording: the whole Endless session is ONE recording');
    const out = JSON.parse(await ev(`SessionRec.exportData().then(x=>JSON.stringify({ count:x.count, rec:x.recs[0] && { id:x.recs[0].id, status:x.recs[0].status, endReason:x.recs[0].endReason, kind:x.recs[0].kind, bytes:x.recs[0].bytes, types:x.recs[0].events.map(e=>e.type), markers:x.recs[0].markers, customTags:x.recs[0].events.filter(e=>e.type===5).map(e=>e.data.tag), snapshotSize:Math.max.apply(null,x.recs[0].events.filter(e=>e.type===2).map(e=>JSON.stringify(e).length)) } }))`));
    const rec = out.rec, tags = rec.markers.map(m => m.tag), cnt = t => tags.filter(x => x === t).length;
    ok(out.count === 1 && rec.status === 'complete' && rec.kind === 'endless' && rec.endReason === 'left-today-tab', 'recording: saved complete, kind endless, ended by leaving the Today tab (' + rec.endReason + ')');
    ok(rec.types.includes(4) && rec.types.includes(2) && rec.types.length > 3, 'recording: has an rrweb meta event, a full snapshot and incremental events (' + rec.types.length + ' events)');
    ok(rec.snapshotSize < 250000 && rec.bytes < 600000, 'recording: the snapshot is the Today view, not the Verses list (snapshot ' + rec.snapshotSize + ' B, total ' + rec.bytes + ' B)');
    ok(cnt('session-start') === 1 && cnt('session-end') === 1 && cnt('verse') >= 3 && cnt('attempt') === 2 && cnt('outcome') === 2, 'recording: markers for session start/end, each verse and each attempt (' + tags.join(',') + ')');
    ok(rec.customTags.includes('verse') && rec.customTags.includes('attempt') && rec.customTags.includes('outcome'), 'recording: markers are also embedded in the rrweb event stream');
    const vmarks = rec.markers.filter(m => m.tag === 'verse').map(m => m.data.ref);
    ok(vmarks[0] === refs[0] && vmarks[1] === refs[1], 'recording: verse markers follow the verses shown (' + vmarks.join(' > ') + ')');
    const attemptIds = rec.markers.filter(m => m.tag === 'attempt').map(m => m.data.attemptId), outcomeIds = rec.markers.filter(m => m.tag === 'outcome').map(m => m.data.attemptId);
    const dbgIds = JSON.parse(await ev('DebugLog.listRecords().then(r=>JSON.stringify(r.map(x=>x.id)))'));
    ok(attemptIds.length === 2 && attemptIds.every(i => dbgIds.includes(i)) && outcomeIds.every(i => attemptIds.includes(i)), 'recording: attempt markers link to the debug-log attempt (clip) ids');
    ok(await ev('window.__gum') === 0, 'recording: no extra microphone was opened');

    // export from Settings
    await ev('window.__sm.setTab("settings")'); await sleep(500);
    ok(/^1 session recording · /.test(await ev('document.getElementById("recstats").textContent')), 'recording: Settings counts the saved recording (' + await ev('document.getElementById("recstats").textContent') + ')');
    await ev(`(()=>{ window.__shared=null; navigator.canShare = (d) => !!(d && d.files && d.files.length); navigator.share = async (d) => { window.__shared = { name: d.files[0].name, type: d.files[0].type, size: d.files[0].size }; }; })()`);
    await ev('document.getElementById("recexport").click()');
    let sh = null; for (let i = 0; i < 40 && !sh; i++) { await sleep(150); sh = await ev('window.__shared'); }
    ok(sh && /^scripture-memory-sessions-\d{8}-\d{4}\.zip$/.test(sh.name) && sh.type === 'application/zip' && sh.size > 1000, 'recording export: the button hands a .zip to the share sheet (' + JSON.stringify(sh) + ')');
    const ex = JSON.parse(await ev(`window.__sm.debug.exportRecordings().then(r=>{ const z=DebugLog.readZip(r.bytes); return JSON.stringify({ count:r.count, names:z.map(f=>f.name), idx:JSON.parse(new TextDecoder().decode(z.find(f=>f.name==="sessions-index.json").data)), ses:(()=>{ const f=z.find(f=>/^sessions\\/.*\\.json$/.test(f.name)); const j=JSON.parse(new TextDecoder().decode(f.data)); return { fmt:j.format, events:j.events.length, markers:j.markers.length }; })() }); })`));
    ok(ex.count === 1 && ex.names.includes('README.txt') && ex.names.includes('sessions-index.json') && ex.names.filter(n => /^sessions\/.+\.json$/.test(n)).length === 1, 'recording export: zip holds README, index and one sessions/<time>_<id>.json (' + ex.names.join(', ') + ')');
    ok(ex.ses.fmt === 'rrweb-events' && ex.ses.events === rec.types.length && ex.ses.markers === rec.markers.length && ex.idx.sessions[0].attemptIds.length === 2, 'recording export: the file carries the events, the markers and the attempt ids');

    // turning the switch off mid-session ends the recording
    await ev('window.__sm.goToday()'); await sleep(200);
    await ev('window.__sm.startEndless()');
    ok(await sleepUntil('SessionRec.current() && SessionRec.current().recording'), 'recording: a second session starts a second, separate recording');
    await ev('window.__sm.setTab("settings")'); await sleep(500);
    await ev(`(()=>{ const r=[...document.querySelectorAll(".srow")].find(s=>/Record sessions for debugging/.test(s.textContent)).querySelector("input"); r.checked=false; r.dispatchEvent(new Event('change')); })()`); await sleep(500);
    ok(await ev('SessionRec.active()') === false && await ev('window.__sm.state().settings.recordSessions') === false, 'recording: switching the setting off (or leaving Today) ends it');
    ok(await ev('SessionRec.list().then(l=>l.length)') === 2, 'recording: two sessions, two recordings');
    // clear
    await ev('document.getElementById("recclear").click()'); await sleep(600);
    ok(/^0 session recordings/.test(await ev('document.getElementById("recstats").textContent')), 'recording: Clear recordings empties them');
    await ev('window.__sm.goToday()');
  }
  ok(await ev('document.fonts.load("16px Cardo").then(()=>document.fonts.load("italic 16px Cardo")).then(()=>document.fonts.load("500 13px \\"Libre Franklin\\"")).then(()=>[...document.fonts].filter(f=>f.status==="loaded").map(f=>f.family.replace(/"/g,"")).join(","))').then(x=>/Cardo/.test(x) && /Libre Franklin/.test(x)), 'self-hosted Cardo and Libre Franklin are loaded');
  if (/^http:\/\/(127|localhost)/.test(URL_)) ok(await ev('caches.keys().then(k=>k.includes("sm-v26.2"))'), 'service worker cache is sm-v26.2 (includes fonts)');
  ok(errors.length === 0, 'no JS errors/console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  console.log(fails ? `\n${fails} FAILED` : '\nAll e2e checks passed');
  ws.close(); ch.kill(); await sleep(300); try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
