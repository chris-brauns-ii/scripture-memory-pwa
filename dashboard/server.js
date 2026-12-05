#!/usr/bin/env node
/* Scripture Memory regression dashboard: a tiny zero-dependency local server.
   npm run dashboard  ->  http://localhost:4317   (--port N / DASHBOARD_PORT, DASHBOARD_HOST) */
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const { SUITES, ROOT, findChrome, strip } = require('./lib/suites');

const argv = process.argv.slice(2), argOf = k => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
const PORT = +(argOf('--port') || process.env.DASHBOARD_PORT || 4317);
const HOST = argOf('--host') || process.env.DASHBOARD_HOST || '127.0.0.1';
const DATA = process.env.DASHBOARD_DATA || path.join(__dirname, 'data'), RUNS = path.join(DATA, 'runs');
const PUBLIC = path.join(__dirname, 'public');
const MAX_RUNS = 150, MAX_LOG = 3e6;
fs.mkdirSync(RUNS, { recursive: true });
const SUITE = Object.fromEntries(SUITES.map(s => [s.id, s]));
const STARTED = new Date().toISOString();

// ---------- persistence ----------
const HIST = path.join(DATA, 'history.json');
let history = [];   // run summaries, newest first
try { history = JSON.parse(fs.readFileSync(HIST, 'utf8')).runs || []; } catch (e) {}
for (const r of history) if (r.status === 'running' || r.status === 'queued') { r.status = 'interrupted'; r.endedAt = r.endedAt || r.startedAt; }
const writeJSON = (f, o) => { const t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(o)); fs.renameSync(t, f); };
const saveHistory = () => writeJSON(HIST, { version: 1, runs: history });
saveHistory();
const runFile = (id, ext) => path.join(RUNS, id + ext);
const readRun = id => { try { return JSON.parse(fs.readFileSync(runFile(id, '.json'), 'utf8')); } catch (e) { return null; } };

// ---------- git / env info ----------
const sh = (cmd, args) => new Promise(res => execFile(cmd, args, { cwd: ROOT, timeout: 5000 }, (e, out) => res(e ? '' : String(out).trim())));
let gitCache = { at: 0, v: null };
async function gitInfo(force) {
  if (!force && gitCache.v && Date.now() - gitCache.at < 8000) return gitCache.v;
  const [branch, log, st] = await Promise.all([sh('git', ['rev-parse', '--abbrev-ref', 'HEAD']), sh('git', ['log', '-1', '--format=%h%x09%H%x09%s%x09%cI']), sh('git', ['status', '--porcelain'])]);
  const [short, full, subject, date] = log.split('\t');
  gitCache = { at: Date.now(), v: { branch: branch || null, commit: short || null, commitFull: full || null, subject: subject || null, commitDate: date || null, dirty: st ? st.split('\n').filter(l => !/^\?\? dashboard\//.test(l)).length : 0 } };
  return gitCache.v;
}
function appVersion() { try { return (/VERSION\s*=\s*'([^']+)'/.exec(fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8')) || [])[1] || null; } catch (e) { return null; } }
async function info() {
  return Object.assign({}, await gitInfo(), { appVersion: appVersion(), node: process.version, platform: process.platform + ' ' + process.arch, chrome: findChrome(), repo: ROOT, port: PORT, startedAt: STARTED, pid: process.pid });
}
function suiteList() { return SUITES.map(s => ({ id: s.id, name: s.name, short: s.short, icon: s.icon, description: s.description, touchesSupabase: !!s.touchesSupabase, optIn: !!s.optIn, canRerunFailedOnly: s.canRerunFailedOnly !== false, command: s.command({}, { eventsFile: '<events>' }).display, ...s.info() })); }

// ---------- SSE ----------
const clients = new Set();
function broadcast(event, data) { const m = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`; for (const c of clients) c.write(m); }
setInterval(() => { for (const c of clients) c.write(': ping\n\n'); }, 20000).unref();

// ---------- runs ----------
const live = new Map();     // id -> in-memory run { meta, tests, log, ... }
let active = null, queue = [];
const COUNT0 = () => ({ total: 0, pass: 0, fail: 0, skip: 0, xfail: 0, xpass: 0, flaky: 0 });
const uid = () => new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14) + '-' + crypto.randomBytes(2).toString('hex');
const summary = m => ({ id: m.id, suite: m.suite, status: m.status, startedAt: m.startedAt, endedAt: m.endedAt, durationMs: m.durationMs, counts: m.counts, git: m.git, appVersion: m.appVersion, node: m.node, batchId: m.batchId, rerunOf: m.rerunOf, exitCode: m.exitCode, trigger: m.trigger, note: m.note });
function persist(run) {
  writeJSON(runFile(run.meta.id, '.json'), { meta: summary(run.meta), tests: run.tests });
  const i = history.findIndex(r => r.id === run.meta.id); const s = summary(run.meta);
  if (i >= 0) history[i] = s; else history.unshift(s);
  while (history.length > MAX_RUNS) { const old = history.pop(); for (const e of ['.json', '.log']) try { fs.unlinkSync(runFile(old.id, e)); } catch (x) {} }
  saveHistory();
}
function count(run, t) {
  const c = run.meta.counts; c.total++; c[t.status] = (c[t.status] || 0) + 1;
}
function addTest(run, t) {
  const seen = run.ids.get(t.id) || 0; run.ids.set(t.id, seen + 1); if (seen) t.id = t.id + '#' + (seen + 1);
  t.status = ['pass', 'fail', 'skip', 'xfail', 'xpass'].includes(t.status) ? t.status : 'fail';
  t.ms = Math.round((+t.ms || 0) * 100) / 100;
  run.tests.push(t); count(run, t); broadcast('test', { runId: run.meta.id, test: t, counts: run.meta.counts });
}
function pushLog(run, chunk) {
  run.logBytes += chunk.length;
  if (run.logBytes <= MAX_LOG) { run.logStream.write(chunk); broadcast('log', { runId: run.meta.id, chunk }); }
  else if (!run.logTruncated) { run.logTruncated = true; const m = '\n[dashboard] log truncated at 3 MB\n'; run.logStream.write(m); broadcast('log', { runId: run.meta.id, chunk: m }); }
}

function enqueue(suiteId, opts = {}) {
  const s = SUITE[suiteId];
  const run = { meta: { id: uid(), suite: suiteId, status: 'queued', startedAt: new Date().toISOString(), endedAt: null, durationMs: null, counts: COUNT0(), git: null, appVersion: null, node: process.version, batchId: opts.batchId || null, rerunOf: opts.rerunOf || null, exitCode: null, trigger: 'ui', note: opts.note || null },
    tests: [], ids: new Map(), opts, logBytes: 0, child: null, logStream: null };
  live.set(run.meta.id, run); queue.push(run);
  broadcast('run', summary(run.meta)); pump();
  return run;
}
async function pump() {
  if (active || !queue.length) return;
  const run = queue.shift(); active = run;
  const s = SUITE[run.meta.suite], m = run.meta;
  m.git = await gitInfo(true); m.appVersion = appVersion(); m.status = 'running'; m.startedAt = new Date().toISOString();
  run.logStream = fs.createWriteStream(runFile(m.id, '.log'));
  broadcast('run', summary(m));
  const eventsFile = path.join(RUNS, m.id + '.events'); fs.writeFileSync(eventsFile, '');
  let spec;
  try { spec = s.command(run.opts, { eventsFile }); } catch (e) { return finish(run, null, 'error', 'could not build command: ' + e.message); }
  pushLog(run, `\x1b[2m$ ${spec.display}\x1b[0m\n`);
  const t0 = Date.now(); let child;
  try { child = spawn(spec.cmd, spec.args, { cwd: ROOT, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'], env: Object.assign({}, process.env, { FORCE_COLOR: '1', DASH_EVENTS: eventsFile }, spec.env || {}, { NO_COLOR: undefined }) }); }
  catch (e) { return finish(run, null, 'error', 'spawn failed: ' + e.message); }
  run.child = child;
  const parser = s.parser ? s.parser() : null; let lineBuf = '';
  let lastOut = Date.now();
  const onData = d => {
    lastOut = Date.now();
    const text = d.toString('utf8'); pushLog(run, text);
    if (parser) { lineBuf += text; let i; while ((i = lineBuf.indexOf('\n')) >= 0) { const line = lineBuf.slice(0, i); lineBuf = lineBuf.slice(i + 1); const t = parser(line); if (t) addTest(run, t); } }
  };
  child.stdout.on('data', onData); child.stderr.on('data', onData);
  let off = 0, evBuf = '';
  const tail = () => { try { const st = fs.statSync(eventsFile); if (st.size <= off) return; const fd = fs.openSync(eventsFile, 'r'); const b = Buffer.alloc(st.size - off); fs.readSync(fd, b, 0, b.length, off); fs.closeSync(fd); off = st.size; evBuf += b.toString('utf8'); let i; while ((i = evBuf.indexOf('\n')) >= 0) { const l = evBuf.slice(0, i); evBuf = evBuf.slice(i + 1); if (!l.trim()) continue; try { const t = JSON.parse(l); if (!t.id) t.id = (t.file ? path.basename(t.file) + '::' : '') + t.name; if (!t.group && t.file) t.group = path.basename(t.file).replace(/\.test\.js$/, ''); addTest(run, t); } catch (e) {} } } catch (e) {} };
  const iv = s.kind === 'events' ? setInterval(tail, 150) : null;
  const to = setTimeout(() => { run.timedOut = true; killRun(run); }, s.timeoutMs);
  const idle = setInterval(() => { if (Date.now() - lastOut > (s.idleMs || 240e3)) { run.stalled = true; clearInterval(idle); pushLog(run, `\n\x1b[31m[dashboard] no output for ${Math.round((s.idleMs || 240e3) / 1000)}s, killing the stalled run\x1b[0m\n`); killRun(run); } }, 5000);
  child.on('error', e => { clearInterval(iv); clearInterval(idle); clearTimeout(to); finish(run, null, 'error', 'spawn error: ' + e.message); });
  child.on('close', (code, sig) => {
    clearInterval(iv); clearInterval(idle); clearTimeout(to); tail();
    if (parser && lineBuf.trim()) { const t = parser(lineBuf); if (t) addTest(run, t); }
    try { fs.unlinkSync(eventsFile); } catch (e) {}
    const status = run.stopped ? 'stopped' : run.timedOut || run.stalled ? 'error' : null;
    finish(run, code, status, run.timedOut ? `timed out after ${Math.round(s.timeoutMs / 1000)}s` : run.stalled ? `stalled: no output for ${Math.round((s.idleMs || 240e3) / 1000)}s` : null, Date.now() - t0);
  });
}
function killRun(run) {
  const c = run.child; if (!c || c.exitCode !== null) return;
  const sig = s => { try { process.platform !== 'win32' ? process.kill(-c.pid, s) : c.kill(s); } catch (e) { try { c.kill(s); } catch (x) {} } };
  sig('SIGTERM'); setTimeout(() => { if (c.exitCode === null && c.signalCode === null) sig('SIGKILL'); }, 3000).unref();
}
function flakyNames(suite) {
  const prior = history.filter(r => r.suite === suite && ['passed', 'failed'].includes(r.status)).slice(0, 9).map(r => readRun(r.id)).filter(Boolean);
  const hist = new Map();
  for (const r of prior) for (const t of r.tests) { if (!['pass', 'fail'].includes(t.status)) continue; const h = hist.get(t.id) || { p: 0, f: 0 }; h[t.status === 'pass' ? 'p' : 'f']++; hist.set(t.id, h); }
  return hist;
}
function finish(run, code, forced, note, wall) {
  const m = run.meta, s = SUITE[m.suite];
  m.endedAt = new Date().toISOString(); m.durationMs = wall != null ? wall : Date.now() - Date.parse(m.startedAt); m.exitCode = code;
  if (note) m.note = note;
  if (s.kind === 'lines' && code != null && code !== 0 && !run.tests.some(t => t.status === 'fail')) addTest(run, { id: 'process', name: `${s.name} process exited with code ${code}`, group: 'runner', status: 'fail', ms: 0, error: 'see log for the stack trace' });
  if (s.kind === 'events' && run.tests.length === 0 && code === 0) m.note = (m.note ? m.note + '; ' : '') + 'no per-test events were captured (see log)';
  // flaky = same test both passed and failed in the last 10 runs of this suite (including this one)
  const h = flakyNames(m.suite);
  for (const t of run.tests) { if (!['pass', 'fail'].includes(t.status)) continue; const x = h.get(t.id) || { p: 0, f: 0 }; if (x[t.status === 'pass' ? 'f' : 'p'] > 0) { t.flaky = true; m.counts.flaky++; } }
  m.status = forced || (code === 0 && m.counts.fail === 0 ? 'passed' : 'failed');
  pushLog(run, `\n\x1b[2m[dashboard] ${m.status} · exit ${code == null ? '—' : code} · ${(m.durationMs / 1000).toFixed(1)}s\x1b[0m\n`);
  run.logStream.end(() => { persist(run); live.delete(m.id); });
  broadcast('run', summary(m)); active = null; run.child = null;
  gitInfo(true).then(g => broadcast('info', {})); pump();
}

function startRun(suiteId, body = {}) {
  const s = SUITE[suiteId]; if (!s) throw httpErr(404, 'unknown suite');
  const inf = s.info();
  if (!inf.available) throw httpErr(409, `${s.name} unavailable: ${inf.reason || 'not found'}`);
  if (s.touchesSupabase && body.confirmSupabase !== true) throw httpErr(412, 'The cloud e2e touches the live Supabase project. Confirm explicitly.');
  return enqueue(suiteId, { batchId: body.batchId, rerunOf: body.rerunOf, note: body.note, only: body.only, onlyTests: body.onlyTests });
}
function httpErr(status, message) { const e = new Error(message); e.status = status; return e; }

// ---------- http ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json' };
const send = (res, status, body, type) => { res.writeHead(status, { 'content-type': type || 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)); };
const readBody = req => new Promise((ok, no) => { let b = ''; req.on('data', d => { b += d; if (b.length > 1e6) req.destroy(); }); req.on('end', () => { try { ok(b ? JSON.parse(b) : {}); } catch (e) { no(httpErr(400, 'bad json')); } }); });
const loopback = HOST === '127.0.0.1' || HOST === 'localhost' || HOST === '::1';
const hostOk = req => !loopback || /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(req.headers.host || '');
const originOk = req => { const o = req.headers.origin; if (!o) return true; try { return new URL(o).host === req.headers.host; } catch (e) { return false; } };

const flakyCache = new Map();
function flakyMapRecent(suite) {   // pass+fail both seen for the same test in the last 10 finished runs of the suite
  const ids = history.filter(r => r.suite === suite && ['passed', 'failed'].includes(r.status)).slice(0, 10).map(r => r.id), key = ids.join(',');
  const c = flakyCache.get(suite); if (c && c.key === key) return c.map;
  const map = new Map();
  for (const id of ids) { const r = readRun(id); if (!r) continue; for (const t of r.tests) { if (!['pass', 'fail'].includes(t.status)) continue; const x = map.get(t.id) || { p: 0, f: 0 }; x[t.status === 'pass' ? 'p' : 'f']++; map.set(t.id, x); } }
  flakyCache.set(suite, { key, map }); return map;
}
function runDetail(id) {
  const l = live.get(id); if (l) return { meta: summary(l.meta), tests: l.tests, live: true };
  const r = readRun(id); if (!r) return null;
  const fm = flakyMapRecent(r.meta.suite); let n = 0;
  for (const t of r.tests) { const x = fm.get(t.id); t.flaky = !!(x && x.p && x.f && ['pass', 'fail'].includes(t.status)); if (t.flaky) n++; }
  r.meta.counts = Object.assign({}, r.meta.counts, { flaky: n });
  return Object.assign(r, { live: false });
}
function stats() {
  const out = {};
  for (const s of SUITES) {
    const runs = history.filter(r => r.suite === s.id && ['passed', 'failed'].includes(r.status)).slice(0, 10);
    const slow = new Map(), flaky = new Map(); const h = flakyMapRecent(s.id);
    for (const [id, x] of h) if (x.p && x.f) flaky.set(id, x);
    const last = runs[0] && readRun(runs[0].id);
    const names = {}; if (last) for (const t of last.tests) names[t.id] = t.name;
    if (last) for (const t of last.tests) slow.set(t.id, t);
    out[s.id] = { trend: runs.map(r => ({ id: r.id, status: r.status, d: r.durationMs, f: r.counts.fail, t: r.counts.total })).reverse(),
      flaky: [...flaky].map(([id, x]) => ({ id, name: names[id] || id, pass: x.p, fail: x.f })),
      slowest: [...slow.values()].filter(t => t.ms > 0).sort((a, b) => b.ms - a.ms).slice(0, 5).map(t => ({ id: t.id, name: t.name, ms: t.ms, status: t.status })) };
  }
  return out;
}

const server = http.createServer(async (req, res) => {
  try {
    if (!hostOk(req)) return send(res, 403, { error: 'bad host header' });
    const url = new URL(req.url, 'http://x'), p = url.pathname;
    if (p.startsWith('/api/')) {
      if (req.method !== 'GET' && !originOk(req)) return send(res, 403, { error: 'cross-origin request refused' });
      if (p === '/api/stream') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
        res.write('retry: 2000\n\n'); clients.add(res); req.on('close', () => clients.delete(res)); return;
      }
      if (p === '/api/info') return send(res, 200, await info());
      if (p === '/api/suites') return send(res, 200, suiteList());
      if (p === '/api/stats') return send(res, 200, stats());
      if (p === '/api/runs' && req.method === 'GET') { const all = [...queue.map(r => summary(r.meta)), ...(active ? [summary(active.meta)] : []), ...history.filter(h => !live.has(h.id))]; return send(res, 200, { runs: all.sort((a, b) => a.startedAt < b.startedAt ? 1 : -1), activeId: active && active.meta.id, queued: queue.map(r => r.meta.id) }); }
      let m;
      if ((m = /^\/api\/runs\/([\w-]+)$/.exec(p))) {
        if (req.method === 'GET') { const d = runDetail(m[1]); return d ? send(res, 200, d) : send(res, 404, { error: 'no such run' }); }
        if (req.method === 'DELETE') { const l = live.get(m[1]); if (l) return send(res, 409, { error: 'run is active; stop it first' }); const i = history.findIndex(r => r.id === m[1]); if (i < 0) return send(res, 404, { error: 'no such run' }); history.splice(i, 1); for (const e of ['.json', '.log']) try { fs.unlinkSync(runFile(m[1], e)); } catch (x) {} saveHistory(); broadcast('deleted', { id: m[1] }); return send(res, 200, { ok: true }); }
      }
      if ((m = /^\/api\/runs\/([\w-]+)\/log$/.exec(p))) { const l = live.get(m[1]); if (l && !fs.existsSync(runFile(m[1], '.log'))) return send(res, 200, '', 'text/plain'); try { return send(res, 200, fs.readFileSync(runFile(m[1], '.log')), 'text/plain; charset=utf-8'); } catch (e) { return send(res, 404, { error: 'no log' }); } }
      if (req.method === 'POST') {
        const body = await readBody(req);
        if (p === '/api/runs') { const r = startRun(body.suite, body); return send(res, 202, summary(r.meta)); }
        if (p === '/api/run-all') {
          const batchId = 'b' + uid(), ids = ['unit', 'e2e', 'replay'];
          if (body.includeCloud) ids.push('cloud');
          if (body.includeCloud && body.confirmSupabase !== true) throw httpErr(412, 'Cloud e2e touches the live Supabase project. Confirm explicitly.');
          const started = [], skipped = [];
          for (const id of ids) { try { started.push(summary(startRun(id, { batchId, confirmSupabase: body.confirmSupabase === true, note: 'run all' }).meta)); } catch (e) { skipped.push({ suite: id, reason: e.message }); } }
          return send(res, 202, { batchId, started, skipped });
        }
        if (p === '/api/stop') {
          const n = queue.length; for (const r of queue.splice(0)) { r.meta.status = 'cancelled'; r.meta.endedAt = new Date().toISOString(); r.meta.durationMs = 0; live.delete(r.meta.id); broadcast('deleted', { id: r.meta.id }); }
          if (active) { active.stopped = true; killRun(active); }
          return send(res, 200, { stopped: active ? active.meta.id : null, cancelled: n });
        }
        if ((m = /^\/api\/runs\/([\w-]+)\/rerun-failed$/.exec(p))) {
          const d = runDetail(m[1]); if (!d) return send(res, 404, { error: 'no such run' });
          const failed = d.tests.filter(t => t.status === 'fail'); if (!failed.length) return send(res, 409, { error: 'that run has no failed tests' });
          const s = SUITE[d.meta.suite];
          const r = startRun(d.meta.suite, { rerunOf: m[1], confirmSupabase: body.confirmSupabase === true, only: s.canRerunFailedOnly === false ? null : failed.map(t => t.id), onlyTests: s.canRerunFailedOnly === false ? null : failed.map(t => ({ id: t.id, name: t.name, file: t.file })), note: s.canRerunFailedOnly === false ? `re-run (whole suite; ${s.name} cannot run single checks)` : `re-run of ${failed.length} failed` });
          return send(res, 202, summary(r.meta));
        }
      }
      return send(res, 404, { error: 'not found' });
    }
    // static
    let f = p === '/' ? '/index.html' : p;
    const file = path.join(PUBLIC, path.normalize(f).replace(/^(\.\.[\/\\])+/, ''));
    if (!file.startsWith(PUBLIC)) return send(res, 403, 'forbidden', 'text/plain');
    fs.readFile(file, (err, buf) => err ? send(res, 404, 'not found', 'text/plain') : send(res, 200, buf, MIME[path.extname(file)] || 'application/octet-stream'));
  } catch (e) { send(res, e.status || 500, { error: e.message }); }
});
server.listen(PORT, HOST, async () => {
  const g = await gitInfo(true);
  console.log(`\n  Scripture Memory · regression dashboard\n  → http://${HOST === '0.0.0.0' ? 'localhost' : HOST === '127.0.0.1' ? 'localhost' : HOST}:${PORT}\n\n  repo   ${ROOT}\n  git    ${g.branch || '?'} @ ${g.commit || '?'}  app ${appVersion() || '?'}  node ${process.version}\n  chrome ${findChrome() || 'NOT FOUND (browser e2e unavailable; set CHROME_BIN)'}\n  data   ${DATA}\n`);
});
server.on('error', e => { console.error(e.code === 'EADDRINUSE' ? `port ${PORT} is in use (try: npm run dashboard -- --port ${PORT + 1})` : e); process.exit(1); });
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { queue = []; if (active) { active.stopped = true; killRun(active); } setTimeout(() => process.exit(0), 600); });
