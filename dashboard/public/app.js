/* Scripture Memory regression dashboard: vanilla JS, no build step, no CDN. */
'use strict';
const $ = s => document.querySelector(s);
const h = (t, p, ...c) => {
  const e = document.createElement(t);
  for (const k in p || {}) { const v = p[k]; if (v == null || v === false) continue;
    if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'html') e.innerHTML = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v); else e.setAttribute(k, v === true ? '' : v); }
  for (const x of c.flat(9)) { if (x == null || x === false) continue; e.append(x.nodeType ? x : document.createTextNode(String(x))); }
  return e;
};
const ICONS = {
  grid: '<rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/>',
  history: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  unit: '<path d="M10 2v7.5L4.5 19a2 2 0 0 0 1.7 3h11.6a2 2 0 0 0 1.7-3L14 9.5V2"/><path d="M8.5 2h7"/><path d="M7 16h10"/>',
  browser: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18"/><path d="M7 6.5h.01M10 6.5h.01"/>',
  cloud: '<path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/>',
  replay: '<path d="M2 10v3M6 6v11M10 3v18M14 8v7M18 5v13M22 10v3"/>',
  play: '<polygon points="6 3 20 12 6 21 6 3"/>', stop: '<rect x="6" y="6" width="12" height="12" rx="1"/>',
  refresh: '<path d="M3 12a9 9 0 0 1 15-6.7L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-15 6.7L3 16"/><path d="M8 16H3v5"/>',
  branch: '<line x1="6" x2="6" y1="3" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>',
  down: '<path d="m6 9 6 6 6-6"/>', right: '<path d="m9 18 6-6-6-6"/>', search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  bolt: '<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/>', trash: '<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/>',
  alert: '<path d="m21.7 18-8-14a2 2 0 0 0-3.4 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3z"/><path d="M12 9v4M12 17h.01"/>',
  term: '<polyline points="4 17 10 11 4 5"/><line x1="12" x2="20" y1="19" y2="19"/>', db: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5"/><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/>',
  moon: '<path d="M21 14.5A8.5 8.5 0 1 1 9.5 3 7 7 0 0 0 21 14.5z"/>',
};
const icon = (n, cls) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('class', 'i ' + (cls || '')); s.innerHTML = ICONS[n] || ''; return s; };

const THEME_KEY = 'sm-dash-theme';
const osTheme = () => matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
const themePref = () => { try { const t = localStorage.getItem(THEME_KEY); return t === 'light' || t === 'dark' ? t : null; } catch (e) { return null; } };
const theme = () => themePref() || osTheme() || (document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark');
function applyTheme(t) {
  document.documentElement.setAttribute('data-theme', t);
  if (typeof L !== 'undefined' && L.plain && L.plain.length) { L.st = ansiNew(); L.lines = L.plain.map(p => ansiHtml(p, L.st)); renderLog(); }
  if ($('#top')) renderTop();
}
function toggleTheme() { const next = theme() === 'dark' ? 'light' : 'dark'; try { localStorage.setItem(THEME_KEY, next); } catch (e) {} applyTheme(next); }
try { matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (!themePref()) applyTheme(osTheme()); }); } catch (e) {}

// ---------- formatting ----------
const fmtMs = ms => ms == null ? '—' : ms < 1 ? ms.toFixed(2) + 'ms' : ms < 100 ? ms.toFixed(1).replace(/\.0$/, '') + 'ms' : ms < 1000 ? Math.round(ms) + 'ms' : ms < 60000 ? (ms / 1000).toFixed(ms < 10000 ? 2 : 1) + 's' : Math.floor(ms / 60000) + 'm ' + String(Math.round(ms % 60000 / 1000)).padStart(2, '0') + 's';
const ago = iso => { if (!iso) return '—'; const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000); return s < 5 ? 'just now' : s < 60 ? Math.floor(s) + 's ago' : s < 3600 ? Math.floor(s / 60) + 'm ago' : s < 86400 ? Math.floor(s / 3600) + 'h ago' : Math.floor(s / 86400) + 'd ago'; };
const clock = iso => iso ? new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' }) : '—';
const pill = (st, label) => h('span', { class: 'pill ' + st }, label || ({ xfail: 'known gap', xpass: 'fixed' }[st] || st));
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const toast = (msg, ok) => { const t = h('div', { class: 'toast' + (ok ? ' ok' : '') }, msg); $('#toasts').append(t); setTimeout(() => t.remove(), 6000); };
const api = async (path, opt) => {
  const r = await fetch('/api' + path, opt && opt.body ? { method: opt.method || 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(opt.body) } : opt);
  const j = await r.json().catch(() => ({})); if (!r.ok) { const e = new Error(j.error || r.statusText); e.status = r.status; throw e; } return j;
};

// ---------- state ----------
const S = { info: {}, suites: [], runs: [], activeId: null, queued: [], stats: {}, connected: false, route: { name: 'overview' }, view: null,
  ui: { filter: 'all', q: '', group: 'none', sort: 'order', tab: 'results', expanded: new Set(), histSuite: 'all', histStatus: 'all' } };
const suite = id => S.suites.find(s => s.id === id) || { id, name: id, icon: 'term' };
const lastRun = id => S.runs.find(r => r.suite === id && r.status !== 'queued' && r.status !== 'running' && r.status !== 'cancelled') || null;
const activeRun = () => S.runs.find(r => r.id === S.activeId) || null;
const busy = () => !!S.activeId || S.queued.length > 0;

async function loadAll() {
  const [info, suites, runs, stats] = await Promise.all([api('/info'), api('/suites'), api('/runs'), api('/stats')]);
  S.info = info; S.suites = suites; S.runs = runs.runs; S.activeId = runs.activeId; S.queued = runs.queued; S.stats = stats;
}
let rt = 0; const later = fn => { clearTimeout(rt); rt = setTimeout(fn, 120); };

// ---------- actions ----------
async function runSuite(id, extra) {
  const s = suite(id);
  if (!s.available) return toast(`${s.name} is unavailable: ${s.reason || 'not found'}`);
  if (s.touchesSupabase && !(extra && extra.confirmSupabase)) return confirmCloud(() => runSuite(id, { confirmSupabase: true }));
  try { const r = await api('/runs', { body: Object.assign({ suite: id }, extra) }); toast(`Queued ${s.name}`, true); return r; } catch (e) { toast(e.message); }
}
async function runAll() {
  try { const r = await api('/run-all', { body: {} }); toast(`Started ${r.started.length} suites` + (r.skipped.length ? ` · skipped ${r.skipped.map(x => x.suite).join(', ')}` : ''), true); location.hash = '#/overview'; } catch (e) { toast(e.message); }
}
async function stopAll() { try { await api('/stop', { body: {} }); } catch (e) { toast(e.message); } }
async function rerunFailed(runId) {
  const r = S.runs.find(x => x.id === runId); const s = r && suite(r.suite);
  const go = async (extra) => { try { const x = await api(`/runs/${runId}/rerun-failed`, { body: extra || {} }); location.hash = '#/run/' + x.id; } catch (e) { toast(e.message); } };
  if (s && s.touchesSupabase) return confirmCloud(() => go({ confirmSupabase: true }));
  go();
}
function modal(title, ic, body, buttons) {
  const ov = h('div', { class: 'ov', onclick: e => { if (e.target === ov) ov.remove(); } }, h('div', { class: 'modal' }, h('h3', null, icon(ic), title), h('div', { class: 'bd' }, body), h('div', { class: 'ft' }, buttons(() => ov.remove()))));
  document.body.append(ov); return ov;
}
function confirmCloud(onOk) {
  const cb = h('input', { type: 'checkbox' });
  let ok; const m = modal('Cloud e2e touches Supabase', 'alert', [
    h('div', null, 'This runs ', h('code', null, 'tests/e2e-cloud.js'), ' against the ', h('b', null, 'live Supabase project'), ': it signs in throw-away test users, writes and syncs rows, and expects you to clean those users up afterwards.'),
    h('label', null, cb, h('span', null, 'I understand and want to run it against the live project.'))],
    close => [h('button', { class: 'btn', onclick: close }, 'Cancel'), ok = h('button', { class: 'btn danger', onclick: () => { if (!cb.checked) return toast('Tick the box to confirm.'); close(); onOk(); } }, icon('play'), 'Run cloud e2e')]);
}

// ---------- ANSI ----------
const ANSI = {
  dark: { fg: ['#6b6b6b', '#ff6b6b', '#3ecf8e', '#f5c542', '#6ba7ff', '#c58af9', '#4dd0e1', '#d4d4d4'], br: ['#8a8a8a', '#ff8e8e', '#74e8b4', '#ffd866', '#8bbdff', '#d9a9ff', '#80e5f0', '#ffffff'] },
  light: { fg: ['#4b5563', '#dc2626', '#0d7a4d', '#a16207', '#1d4ed8', '#6d28d9', '#0e7490', '#1c1c1c'], br: ['#374151', '#b91c1c', '#047857', '#854d0e', '#1e40af', '#5b21b6', '#155e75', '#111111'] },
};
const ansiPal = () => ANSI[theme()] || ANSI.dark;
const ansiNew = () => ({ fg: null, bg: null, b: 0, d: 0, i: 0, u: 0 });
function color256(n) {
  const pal = ansiPal();
  if (n < 8) return pal.fg[n]; if (n < 16) return pal.br[n - 8];
  if (n >= 232) { let v = 8 + (n - 232) * 10; if (theme() === 'light') v = 255 - v; return `rgb(${v},${v},${v})`; }
  n -= 16; const f = x => x ? 55 + x * 40 : 0; let r = f(Math.floor(n / 36)), g = f(Math.floor(n / 6) % 6), b = f(n % 6);
  if (theme() === 'light') { const darken = c => Math.round(c * 0.72); r = darken(r); g = darken(g); b = darken(b); }
  return `rgb(${r},${g},${b})`;
}
function ansiHtml(line, st) {
  if (!/\x1b/.test(line)) { const k = /^(PASS|FAIL)(\s)/.exec(line); if (k) return `<span style="color:${k[1] === 'PASS' ? ansiPal().fg[2] : ansiPal().fg[1]};font-weight:600">${k[1]}</span>` + esc(line.slice(4)); }
  let out = '', last = 0; const re = /\x1b\[([0-9;]*)m/g; let m;
  const seg = t => { if (!t) return; const css = []; if (st.fg) css.push('color:' + st.fg); if (st.bg) css.push('background:' + st.bg); if (st.b) css.push('font-weight:700'); if (st.d) css.push('opacity:.6'); if (st.i) css.push('font-style:italic'); if (st.u) css.push('text-decoration:underline'); out += css.length ? `<span style="${css.join(';')}">${esc(t)}</span>` : esc(t); };
  line = line.replace(/\x1b\[[0-9;?]*[A-LN-Za-ln-z]/g, '').replace(/\r/g, '');
  while ((m = re.exec(line))) {
    seg(line.slice(last, m.index)); last = re.lastIndex;
    const p = m[1] === '' ? [0] : m[1].split(';').map(Number);
    for (let i = 0; i < p.length; i++) { const c = p[i];
      if (c === 0) Object.assign(st, ansiNew()); else if (c === 1) st.b = 1; else if (c === 2) st.d = 1; else if (c === 3) st.i = 1; else if (c === 4) st.u = 1; else if (c === 22) { st.b = 0; st.d = 0; } else if (c === 23) st.i = 0; else if (c === 24) st.u = 0;
      else if (c >= 30 && c <= 37) st.fg = ansiPal().fg[c - 30]; else if (c === 39) st.fg = null; else if (c >= 90 && c <= 97) st.fg = ansiPal().br[c - 90]; else if (c >= 40 && c <= 47) st.bg = ansiPal().fg[c - 40] + '33'; else if (c === 49) st.bg = null;
      else if (c === 38 || c === 48) { let col = null; if (p[i + 1] === 5) { col = color256(p[i + 2]); i += 2; } else if (p[i + 1] === 2) { col = `rgb(${p[i + 2]},${p[i + 3]},${p[i + 4]})`; i += 4; } if (c === 38) st.fg = col; else st.bg = col; } }
  }
  seg(line.slice(last)); return out;
}

// ---------- log pane ----------
const L = { runId: null, lines: [], plain: [], buf: '', st: ansiNew(), filter: '', follow: true, wrap: false, open: true, base: 0 };
const LOGMAX = 20000;
function buildLogPane() {
  const lp = $('#logpane'); lp.innerHTML = '';
  const rs = h('div', { class: 'rs' });
  rs.addEventListener('mousedown', e => { e.preventDefault(); const y0 = e.clientY, h0 = lp.offsetHeight; const mv = ev => lp.style.setProperty('--logh', Math.max(120, Math.min(window.innerHeight - 160, h0 - (ev.clientY - y0))) + 'px'); const up = () => { removeEventListener('mousemove', mv); removeEventListener('mouseup', up); }; addEventListener('mousemove', mv); addEventListener('mouseup', up); });
  const title = h('b', { onclick: toggleLog }, icon('down', 'sm'), icon('term'), 'Log', h('span', { class: 'cnt', id: 'logtitle' }, ''));
  const q = h('input', { placeholder: 'filter log', oninput: e => { L.filter = e.target.value; renderLog(); } });
  lp.append(rs, h('div', { class: 'lh' }, title, h('span', { class: 'cnt', id: 'logcnt' }), h('span', { class: 'sp' }),
    h('span', { class: 'search hide' }, icon('search', 'sm'), q),
    h('label', { class: 'hide' }, h('input', { type: 'checkbox', checked: true, onchange: e => { L.follow = e.target.checked; if (L.follow) scrollLog(); } }), 'follow'),
    h('label', { class: 'hide' }, h('input', { type: 'checkbox', onchange: e => { L.wrap = e.target.checked; $('#logbody').classList.toggle('wrap', L.wrap); } }), 'wrap'),
    h('a', { class: 'btn sm ghost hide', id: 'logdl', download: 'run.log', href: '#' }, 'download'),
    h('button', { class: 'btn sm ghost', title: 'Toggle log (L)', onclick: toggleLog }, h('span', { class: 'kbd' }, 'L'))));
  lp.append(h('div', { id: 'logbody' }));
  $('#logbody').addEventListener('scroll', e => { const b = e.target; const atEnd = b.scrollHeight - b.scrollTop - b.clientHeight < 24; if (!atEnd && L.follow) { L.follow = false; lp.querySelector('input[type=checkbox]').checked = false; } });
  lp.classList.toggle('closed', !L.open);
}
function toggleLog() { L.open = !L.open; $('#logpane').classList.toggle('closed', !L.open); if (L.open) scrollLog(); }
const scrollLog = () => { const b = $('#logbody'); if (b && L.follow) b.scrollTop = b.scrollHeight; };
const lineEl = (i) => { const hl = L.lines[i]; const d = h('div', { class: 'ln' }); d.innerHTML = `<i>${L.base + i + 1}</i>` + (L.filter ? hilite(hl, L.plain[i]) : hl); return d; };
function hilite(html, plain) { return html; }
function renderLog() {
  const b = $('#logbody'); if (!b) return; b.innerHTML = '';
  const f = L.filter.toLowerCase(); const frag = document.createDocumentFragment();
  for (let i = 0; i < L.lines.length; i++) if (!f || L.plain[i].toLowerCase().includes(f)) frag.append(lineEl(i));
  b.append(frag); $('#logcnt').textContent = L.lines.length + ' lines'; scrollLog();
}
function logAppend(text) {
  L.buf += text; const parts = L.buf.split('\n'); L.buf = parts.pop(); const b = $('#logbody'); const f = L.filter.toLowerCase(); const frag = document.createDocumentFragment();
  for (const ln of parts) { L.lines.push(ansiHtml(ln, L.st)); L.plain.push(ln.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')); if (L.lines.length > LOGMAX) { L.lines.shift(); L.plain.shift(); L.base++; } if (!f || L.plain[L.plain.length - 1].toLowerCase().includes(f)) frag.append(lineEl(L.lines.length - 1)); }
  if (b) { b.append(frag); while (b.childElementCount > LOGMAX) b.firstChild.remove(); } $('#logcnt').textContent = L.lines.length + ' lines'; scrollLog();
}
async function setLogTarget(id) {
  if (!id || L.runId === id) return; L.runId = id; L.lines = []; L.plain = []; L.buf = ''; L.st = ansiNew(); L.base = 0; renderLog();
  const r = S.runs.find(x => x.id === id), s = r && suite(r.suite);
  $('#logtitle').textContent = r ? `· ${s.short || s.name} ${id.slice(8, 14)}` : '';
  const dl = $('#logdl'); if (dl) dl.href = `/api/runs/${id}/log`;
  try { const t = await (await fetch(`/api/runs/${id}/log`)).text(); if (L.runId === id) { L.lines = []; L.plain = []; L.buf = ''; L.st = ansiNew(); L.base = 0; logAppend(t); renderLog(); } } catch (e) {}
}
function autoLogTarget() {
  const v = S.route.name === 'run' ? S.route.id : null;
  const target = v || S.activeId || (lastRun(S.route.name === 'suite' ? S.route.id : null) || S.runs[0] || {}).id;
  if (target) setLogTarget(target);
}

// ---------- chrome: top bar + rail ----------
function renderTop() {
  const i = S.info, a = activeRun(), top = $('#top'); top.innerHTML = '';
  const route = S.route, cur = route.name === 'suite' ? route.id : route.name === 'run' ? (S.runs.find(r => r.id === route.id) || {}).suite : null;
  top.append(...[h('div', { class: 'brand' }, h('div', { class: 'logo', html: '<svg viewBox="0 0 32 32"><path d="M9 5h10l6 6v16H9z"/></svg>' }), h('b', null, 'scripture-memory'), h('span', null, '/ regression')),
    h('div', { class: 'chips' },
      h('span', { class: 'chip' + (i.dirty ? ' dirty' : ''), title: i.dirty ? i.dirty + ' uncommitted change(s)' : 'clean tree' }, icon('branch', 'sm'), h('span', { class: 'v' }, i.branch || '—')),
      h('span', { class: 'chip', title: i.commitFull || '' }, h('span', { class: 'k' }, 'commit'), h('span', { class: 'v' }, i.commit || '—')),
      h('span', { class: 'chip sub', title: i.subject || '' }, i.subject || ''),
      h('span', { class: 'chip' }, h('span', { class: 'k' }, 'app'), h('span', { class: 'v' }, i.appVersion || '—')),
      h('span', { class: 'chip' }, h('span', { class: 'k' }, 'node'), h('span', { class: 'v' }, i.node || '—'))),
    h('div', { class: 'spacer' }),
    h('span', { class: 'live', title: 'event stream' }, h('span', { class: 'dot ' + (S.connected ? (a ? 'run' : 'ok') : 'bad') }), S.connected ? (a ? `running ${suite(a.suite).short}${S.queued.length ? ' +' + S.queued.length : ''}` : 'connected') : 'offline'),
    cur ? h('button', { class: 'btn', disabled: busy() && false, onclick: () => runSuite(cur) }, icon('play'), 'Run ' + suite(cur).short) : null,
    (() => { const rid = route.name === 'run' ? route.id : (lastRun(cur) || {}).id; const r = S.runs.find(x => x.id === rid); return h('button', { class: 'btn', disabled: !r || !r.counts || !r.counts.fail || r.status === 'running', onclick: () => rerunFailed(rid), title: 'Re-run the failed tests of ' + (rid ? 'this run' : 'a run') }, icon('refresh'), 'Re-run failed'); })(),
    h('button', { class: 'btn danger', disabled: !busy(), onclick: stopAll }, icon('stop'), 'Stop'),
    h('button', { class: 'btn ghost icon', title: theme() === 'dark' ? 'Switch to light mode' : 'Switch to dark mode', 'aria-label': theme() === 'dark' ? 'Switch to light mode' : 'Switch to dark mode', onclick: toggleTheme }, icon(theme() === 'dark' ? 'sun' : 'moon')),
    h('button', { class: 'btn primary', onclick: runAll, title: 'unit + browser e2e + grading replay (cloud stays off)' }, icon('play'), 'Run all')].filter(Boolean));
}
function renderRail() {
  const r = $('#rail'); r.innerHTML = ''; const rt = S.route;
  const item = (hash, ic, label, right, on, cls) => h('a', { class: 'ni' + (on ? ' on' : '') + (cls ? ' ' + cls : ''), href: hash }, icon(ic), h('span', { class: 'nm' }, label), right);
  r.append(h('div', { class: 'rg' }, 'Project'), item('#/overview', 'grid', 'Overview', null, rt.name === 'overview'), item('#/history', 'history', 'Run history', h('span', { class: 'ct' }, S.runs.length), rt.name === 'history'), h('div', { class: 'rg' }, 'Suites'));
  for (const s of S.suites) {
    const lr = lastRun(s.id), run = S.runs.find(x => x.suite === s.id && x.status === 'running');
    const dot = h('span', { class: 'dot ' + (run ? 'run' : lr ? (lr.status === 'passed' ? 'ok' : 'bad') : '') });
    const right = s.touchesSupabase ? h('span', { class: 'tag' }, 'LIVE DB') : lr ? h('span', { class: 'ct' }, `${lr.counts.pass + lr.counts.xfail + lr.counts.xpass}/${lr.counts.total}`) : null;
    const a = item('#/suite/' + s.id, s.icon, s.name, right, rt.name === 'suite' && rt.id === s.id, !s.available ? 'off' : '');
    a.insertBefore(dot, a.children[1]); r.append(a);
  }
  const i = S.info;
  r.append(h('div', { class: 'railfoot' }, h('div', null, h('b', null, 'repo '), (i.repo || '').split('/').slice(-2).join('/')), h('div', null, h('b', null, 'host '), i.platform || ''), h('div', null, h('b', null, 'chrome '), i.chrome ? i.chrome.split('/').pop() : h('span', { style: { color: 'var(--amber)' } }, 'not found')), h('div', null, h('b', null, 'port '), i.port || '')));
}

// ---------- shared pieces ----------
const sum = c => ({ ok: c.pass + c.xfail + c.xpass });
function strip(meta, tests) {
  const c = meta.counts, done = meta.status !== 'running' && meta.status !== 'queued';
  const rate = c.total ? (100 * (c.pass + c.xpass + c.xfail) / c.total) : null;
  const cell = (k, v, cls) => h('div', null, h('small', null, k), h('b', { class: cls }, v));
  return h('div', { class: 'strip' }, cell('Status', pill(meta.status), ''), cell('Total', c.total, ''), cell('Passed', c.pass, c.pass ? 'g' : 'z'), cell('Failed', c.fail, c.fail ? 'r' : 'z'), cell('Skipped', c.skip, c.skip ? '' : 'z'),
    cell('Known gaps', c.xfail, c.xfail ? 'a' : 'z'), cell('Fixed', c.xpass, c.xpass ? 'b' : 'z'), cell('Flaky', c.flaky, c.flaky ? 'p' : 'z'),
    cell('Duration', fmtMs(done ? meta.durationMs : Date.now() - Date.parse(meta.startedAt)), ''), cell('Pass rate', rate == null ? '—' : rate.toFixed(rate === 100 ? 0 : 1) + '%', rate === 100 ? 'g' : rate < 100 ? 'r' : ''));
}
function stackBar(meta) {
  const c = meta.counts; const bar = h('div', { class: 'stack' }); if (meta.status === 'running') { bar.append(h('i', { class: 'indet' })); return bar; }
  const t = c.total || 1; for (const [k, col] of [['pass', 'var(--green)'], ['xpass', 'var(--blue)'], ['xfail', 'var(--amber)'], ['skip', 'var(--faint)'], ['fail', 'var(--red)']]) if (c[k]) bar.append(h('i', { style: { width: (100 * c[k] / t) + '%', background: col } })); return bar;
}
function runsTable(runs, opts = {}) {
  if (!runs.length) return h('div', { class: 'empty' }, 'No runs yet. Hit ', h('b', null, 'Run all'), ' or run a single suite.');
  const t = h('table', null, h('thead', null, h('tr', null, h('th', null, 'Status'), h('th', null, 'Suite'), h('th', null, 'Run'), h('th', null, 'Started'), h('th', { class: 'num' }, 'Pass'), h('th', { class: 'num' }, 'Fail'), h('th', { class: 'num' }, 'Gap'), h('th', { class: 'num' }, 'Total'), h('th', { class: 'num' }, 'Duration'), h('th', null, 'Commit'), h('th', null, 'Note'), opts.del ? h('th') : null)));
  const tb = h('tbody'); for (const r of runs) { const s = suite(r.suite), c = r.counts || {};
    tb.append(h('tr', { class: 'row', onclick: () => location.hash = '#/run/' + r.id }, h('td', { class: 'st' }, pill(r.status)), h('td', { style: { color: 'var(--text)' } }, s.name), h('td', { style: { color: 'var(--muted)' } }, r.id.slice(8, 14) + '·' + r.id.slice(-4)),
      h('td', { title: clock(r.startedAt) }, ago(r.startedAt)), h('td', { class: 'num', style: { color: c.pass ? 'var(--green)' : '' } }, c.pass), h('td', { class: 'num', style: { color: c.fail ? 'var(--red)' : 'var(--faint)' } }, c.fail), h('td', { class: 'num', style: { color: c.xfail ? 'var(--amber)' : 'var(--faint)' } }, c.xfail), h('td', { class: 'num' }, c.total),
      h('td', { class: 'num' }, r.status === 'running' ? '…' : fmtMs(r.durationMs)), h('td', null, r.git ? (r.git.commit || '') + (r.git.dirty ? '*' : '') : ''), h('td', { style: { color: 'var(--muted)', maxWidth: '180px' } }, r.note || (r.rerunOf ? 're-run' : r.batchId ? 'run all' : '')),
      opts.del ? h('td', { style: { width: '30px' }, onclick: async e => { e.stopPropagation(); if (r.status === 'running' || r.status === 'queued') return; try { await api('/runs/' + r.id, { method: 'DELETE' }); } catch (x) { toast(x.message); } } }, h('span', { style: { color: 'var(--faint)' }, title: 'delete run' }, icon('trash', 'sm'))) : null)); }
  t.append(tb); return h('div', { class: 'tbl-scroll' }, t);
}

// ---------- overview ----------
function renderOverview(root) {
  const page = h('div', { class: 'page' }); root.append(page);
  const lr = S.runs.filter(r => ['passed', 'failed'].includes(r.status))[0];
  page.append(h('div', { class: 'ph' }, h('div', null, h('h1', null, 'Regression overview'), h('div', { class: 'sub' }, h('code', null, S.info.repo || ''), ' · ', S.runs.length, ' runs recorded · last run ', lr ? ago(lr.startedAt) : '—'))));
  const cards = h('div', { class: 'grid g4' });
  for (const s of S.suites) {
    const last = lastRun(s.id), c = last ? last.counts : null, run = S.runs.find(x => x.suite === s.id && x.status === 'running'), trend = ((S.stats[s.id] || {}).trend || []);
    const maxd = Math.max(1, ...trend.map(t => t.d || 0));
    const spark = h('div', { class: 'spark' }, ...Array.from({ length: 10 }, (_, k) => { const t = trend[trend.length - 10 + k]; return t ? h('i', { class: t.status, title: `${t.status} · ${fmtMs(t.d)}`, style: { height: Math.max(18, 100 * (t.d || 0) / maxd) + '%' } }) : h('i', { class: 'none', style: { height: '12%' } }); }));
    cards.append(h('div', { class: 'panel card', onclick: () => location.hash = '#/suite/' + s.id },
      h('div', { class: 't' }, icon(s.icon), s.name, h('span', { class: 'spacer' }), run ? pill('running') : last ? pill(last.status) : pill('skip', s.optIn ? 'off' : 'no runs')),
      c ? h('div', { class: 'big' }, h('div', null, h('b', { style: { color: 'var(--green)' } }, c.pass + c.xpass), h('small', null, 'pass')), h('div', null, h('b', { style: { color: c.fail ? 'var(--red)' : 'var(--faint)' } }, c.fail), h('small', null, 'fail')), c.xfail ? h('div', null, h('b', { style: { color: 'var(--amber)' } }, c.xfail), h('small', null, 'gaps')) : null, h('div', null, h('b', null, c.skip), h('small', null, 'skip')))
        : h('div', { class: 'big' }, h('div', null, h('b', { style: { color: 'var(--faint)' } }, '—'), h('small', null, s.available ? 'not run yet' : 'unavailable'))),
      h('div', { class: 'meta' }, h('span', null, last ? fmtMs(last.durationMs) : '—'), h('span', null, last ? ago(last.startedAt) : ''), h('span', null, last && last.git ? last.git.commit : '')),
      spark,
      s.touchesSupabase ? h('div', { class: 'warnbar' }, icon('db', 'sm'), 'TOUCHES LIVE SUPABASE · opt-in', !s.available && s.reason ? h('span', { style: { color: 'var(--muted)' } }, '') : null) : (!s.available ? h('div', { class: 'warnbar' }, icon('alert', 'sm'), s.reason || 'unavailable') : null),
      h('div', { class: 'acts' }, h('button', { class: 'btn sm', disabled: !s.available && !s.touchesSupabase, onclick: e => { e.stopPropagation(); runSuite(s.id); } }, icon('play', 'sm'), 'Run'), last ? h('button', { class: 'btn sm ghost', onclick: e => { e.stopPropagation(); location.hash = '#/run/' + last.id; } }, 'Latest run') : null)));
  }
  page.append(cards);
  const left = h('div', { class: 'panel', style: { marginTop: '12px' } }, h('div', { class: 'hd' }, 'Recent runs', h('span', { class: 'n' }, Math.min(14, S.runs.length)), h('span', { class: 'r' }, h('a', { class: 'btn sm ghost', href: '#/history' }, 'View all'))), runsTable(S.runs.slice(0, 14)));
  const side = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px', marginTop: '12px', minWidth: 0 } });
  const flaky = S.suites.flatMap(s => ((S.stats[s.id] || {}).flaky || []).map(f => Object.assign({ suite: s.id }, f)));
  side.append(h('div', { class: 'panel' }, h('div', { class: 'hd' }, icon('bolt', 'sm'), 'Flaky tests', h('span', { class: 'n' }, flaky.length), h('span', { class: 'r n' }, 'mixed results, last 10 runs')),
    flaky.length ? h('ul', { class: 'lst' }, flaky.slice(0, 7).map(f => h('li', { class: 'link', onclick: () => { const r = lastRun(f.suite); if (r) location.hash = '#/run/' + r.id; } }, h('span', { class: 'nm', title: f.name }, f.name), h('span', { class: 'v' }, `${f.pass}✔ ${f.fail}✖`)))) : h('div', { class: 'empty' }, 'None detected yet. Flaky = a test that both passed and failed within the last 10 runs.')));
  const rp = lastRun('replay');
  side.append(h('div', { class: 'panel' }, h('div', { class: 'hd' }, icon('replay', 'sm'), 'Known grading gaps', h('span', { class: 'n' }, rp ? rp.counts.xfail : 0), h('span', { class: 'r' }, rp ? h('a', { class: 'btn sm ghost', href: `#/run/${rp.id}/mismatches` }, 'Open diffs') : null)),
    h('div', { id: 'gapslist' }, rp ? h('div', { class: 'empty' }, 'loading…') : h('div', { class: 'empty' }, 'Run the grading replay to see the false misses.'))));
  const slow = S.suites.flatMap(s => ((S.stats[s.id] || {}).slowest || []).map(t => Object.assign({ suite: s.id }, t))).sort((a, b) => b.ms - a.ms).slice(0, 6);
  side.append(h('div', { class: 'panel' }, h('div', { class: 'hd' }, 'Slowest tests', h('span', { class: 'r n' }, 'latest runs')), slow.length ? h('ul', { class: 'lst' }, slow.map(t => h('li', null, h('span', { class: 'nm', title: t.name }, t.name), h('span', { class: 'v' }, fmtMs(t.ms))))) : h('div', { class: 'empty' }, 'No data yet.')));
  page.append(h('div', { class: 'grid g2' }, left, side));
  if (rp) api('/runs/' + rp.id).then(d => { const g = d.tests.filter(t => t.status === 'xfail'); const el = $('#gapslist'); if (!el) return; el.innerHTML = ''; el.append(g.length ? h('ul', { class: 'lst' }, g.map(t => h('li', { class: 'link', onclick: () => { S.ui.tab = 'mismatches'; location.hash = '#/run/' + rp.id + '/mismatches'; } }, pill('xfail', 'gap'), h('span', { class: 'nm' }, t.name.replace(' · app flow', '')), h('span', { class: 'v' }, t.detail ? t.detail.got.errors + ' err' : '')))) : h('div', { class: 'empty' }, 'No known gaps in the last replay.')); }).catch(() => {});
}

// ---------- suite page ----------
function renderSuite(root, id) {
  const s = suite(id), page = h('div', { class: 'page' }); root.append(page);
  const runs = S.runs.filter(r => r.suite === id), last = S.runs.find(r => r.suite === id && r.status !== 'queued' && r.status !== 'cancelled') || null;
  page.append(h('div', { class: 'ph' }, h('div', null, h('div', { class: 'crumbs' }, h('a', { href: '#/overview' }, 'Overview'), h('span', null, '/'), h('span', null, 'Suites')), h('h1', null, icon(s.icon), s.name, s.touchesSupabase ? h('span', { class: 'warnbar' }, icon('db', 'sm'), 'TOUCHES LIVE SUPABASE') : null), h('div', { class: 'sub' }, s.description)),
    h('div', { class: 'spacer' }), h('button', { class: 'btn primary', disabled: !s.available && !s.touchesSupabase, onclick: () => runSuite(id) }, icon('play'), 'Run ' + s.short)));
  page.append(h('div', { class: 'panel', style: { marginBottom: '12px' } }, h('div', { class: 'hd' }, 'Command'), h('div', { style: { padding: '9px 12px', font: '12px var(--mono)', color: 'var(--text2)', wordBreak: 'break-all' } }, h('span', { style: { color: 'var(--green)' } }, '$ '), s.command),
    !s.available ? h('div', { class: 'callout bad' }, icon('alert'), s.reason || 'unavailable') : s.touchesSupabase ? h('div', { class: 'callout' }, icon('alert'), 'Opt-in only. Needs ', h('code', null, 'SM_E2E_*'), ' env vars in the shell that started the dashboard; it is never part of Run all. Confirmation is required every time.') : null));
  page.append(h('div', { class: 'panel' }, h('div', { class: 'hd' }, 'Runs', h('span', { class: 'n' }, runs.length)), runsTable(runs.slice(0, 25), { del: true })));
  if (last) { const holder = h('div', { style: { marginTop: '16px' } }, h('div', { class: 'crumbs' }, 'Latest run')); page.append(holder); mountRun(holder, last.id, true); }
}

// ---------- history ----------
function renderHistory(root) {
  const page = h('div', { class: 'page' }); root.append(page);
  const U = S.ui; let runs = S.runs.filter(r => (U.histSuite === 'all' || r.suite === U.histSuite) && (U.histStatus === 'all' || r.status === U.histStatus));
  const opt = (k, v, label) => h('button', { class: U[k] === v ? 'on' : '', onclick: () => { U[k] = v; later(renderMain); } }, label);
  page.append(h('div', { class: 'ph' }, h('div', null, h('h1', null, 'Run history'), h('div', { class: 'sub' }, 'Persisted to ', h('code', null, 'dashboard/data/history.json'), ' (last 150 runs)'))));
  page.append(h('div', { class: 'panel' }, h('div', { class: 'tb' }, h('div', { class: 'seg' }, opt('histSuite', 'all', 'All suites'), S.suites.map(s => opt('histSuite', s.id, s.short))), h('div', { class: 'seg' }, ['all', 'passed', 'failed', 'stopped'].map(x => opt('histStatus', x, x))), h('span', { class: 'spacer' }), h('span', { class: 'n mono', style: { color: 'var(--muted)' } }, runs.length + ' runs')), runsTable(runs, { del: true })));
}

// ---------- run detail ----------
function wordsDiff(d) {
  const exp = [], got = []; const ops = d.got.ops || [];
  const W = (t, c, title) => h('span', { class: 'w' + (c ? ' ' + c : ''), title }, t);
  for (const o of ops) {
    if (o.t === 'm') { exp.push(W(o.target), ' '); got.push(W(o.heard), ' '); }
    else if (o.t === 'a') { exp.push(W(o.target, 'acc', 'accepted (' + (o.kind || 'sound-alike') + ')'), ' '); got.push(W(o.heard, 'acc', 'accepted as ' + o.target + ' (' + (o.kind || 'sound-alike') + ')'), ' '); }
    else if (o.t === 's') { exp.push(W(o.target, 'add', 'you should have said this'), ' '); got.push(W(o.heard, 'del', 'heard instead'), ' '); }
    else if (o.t === 'x') { exp.push(W(o.target, 'add', 'missed'), ' '); got.push(W('∅', 'gap', 'missed: ' + o.target), ' '); }
    else if (o.t === 'e') { exp.push(W('·', 'gap', 'nothing expected here'), ' '); got.push(W(o.heard, 'del', 'extra word'), ' '); }
  }
  return { exp, got };
}
function diffView(t) {
  const d = t.detail; if (!d || d.kind !== 'replay') return null; const { exp, got } = wordsDiff(d); const gd = d.got, ex = d.expected || {};
  const bad = (gd.ops || []).filter(o => ['s', 'x', 'e'].includes(o.t));
  const verdictTxt = v => v ? v.toUpperCase() : '—';
  const srcs = d.transcripts || {}; const usedKey = d.source;
  const callout = t.status === 'xfail' ? h('div', { class: 'callout' }, icon('alert'), h('div', null, h('b', null, 'Known gap. '), typeof d.knownGap === 'string' ? d.knownGap : 'This case is expected to fail today.', d.note ? h('div', { style: { color: 'var(--text2)', marginTop: '3px' } }, d.note) : null))
    : t.status === 'xpass' ? h('div', { class: 'callout ok' }, icon('bolt'), h('b', null, 'Fixed. '), 'the app flow now returns the expected verdict. Remove the knownGap from the fixture.')
    : t.status === 'fail' ? h('div', { class: 'callout bad' }, icon('alert'), h('div', null, h('b', null, 'Mismatch. '), (d.problems || []).join('; '))) : d.note ? h('div', { class: 'callout ok' }, icon('bolt'), d.note) : null;
  return h('div', null, callout,
    h('div', { class: 'vd' },
      h('div', null, h('small', null, 'Expected'), h('b', { class: ex.verdict }, verdictTxt(ex.verdict)), ex.errors != null ? ` · ${ex.errors} error word${ex.errors === 1 ? '' : 's'}` : '', ex.wrongVerse ? ` · sounds like ${ex.wrongVerse}` : '', (ex.ops || []).length ? ' · ' + ex.ops.map(o => `${o.type}${o.heard ? ' "' + o.heard + '"' : ''}${o.target ? ' ' + (o.heard ? '→' : '') + '"' + o.target + '"' : ''}`).join(', ') : ''),
      h('div', null, h('small', null, 'Got'), h('b', { class: gd.verdict }, verdictTxt(gd.verdict)), ` · ${gd.errors} error word${gd.errors === 1 ? '' : 's'}`, gd.accepted ? ` · ${gd.accepted} accepted` : '', gd.wrongVerse ? ` · sounds like ${gd.wrongVerse.ref}` : '', ` · from ${d.source}`)),
    h('div', { class: 'dl' }, h('span', null, 'Expected'), h('div', null, exp)),
    h('div', { class: 'dl' }, h('span', null, 'Got'), h('div', null, got)),
    bad.length ? h('div', { class: 'dl' }, h('span', null, 'Errors'), h('div', { class: 'errs', style: { lineHeight: 1.4 } }, bad.map(o => h('span', { class: 'ec' }, h('i', null, { s: 'sub', x: 'missed', e: 'extra' }[o.t]), o.t === 's' ? [h('span', { class: 'h' }, o.heard), '→', h('span', { class: 't' }, o.target)] : o.t === 'x' ? h('span', { class: 't' }, o.target) : h('span', { class: 'h' }, o.heard))))) : null,
    h('div', { class: 'dl' }, h('span', null, 'Heard by'), h('div', { class: 'srcs', style: { lineHeight: 1.5 } }, [['webspeech', 'browser'], ['whisper', 'whisper'], ['large', 'larger model']].filter(([k]) => srcs[k]).map(([k, lab]) => h('div', { class: k === usedKey ? 'used' : '' }, h('b', null, lab + (k === usedKey ? ' ✓' : '')), h('span', null, srcs[k]))))),
    h('div', { class: 'dl' }, h('span', null, 'Attempt'), h('div', { style: { color: 'var(--muted)', lineHeight: 1.6 } }, `${d.label} · ${d.mode || ''} · ${d.appVersion || ''} · ${d.at ? clock(d.at) : ''}${d.recordedVerdict ? ' · app said then: ' + d.recordedVerdict.toUpperCase() : ''}`)));
}
function mountRun(root, id, embedded) {
  const U = S.ui; const V = { id, data: null, root, destroyed: false };
  const el = h('div', { class: embedded ? '' : 'page' }, h('div', { class: 'empty' }, 'loading…')); root.append(el);
  let body, toolbar, hdr, pending = 0;
  const schedule = () => { if (pending) return; pending = setTimeout(() => { pending = 0; draw(); }, 200); };
  const filtered = () => {
    const f = U.filter, q = U.q.toLowerCase(); let t = V.data.tests.map((x, i) => Object.assign({ _i: i + 1 }, x));
    if (f !== 'all') t = t.filter(x => f === 'flaky' ? x.flaky : x.status === f);
    if (q) t = t.filter(x => (x.name + ' ' + (x.group || '') + ' ' + x.status + ' ' + (x.detail && x.detail.ref || '')).toLowerCase().includes(q));
    if (U.sort === 'ms') t.sort((a, b) => b.ms - a.ms); else if (U.sort === 'status') { const o = { fail: 0, xpass: 1, xfail: 2, skip: 3, pass: 4 }; t.sort((a, b) => o[a.status] - o[b.status] || a._i - b._i); }
    return t;
  };
  function testRows(list, maxMs) {
    const rows = []; let lastG = null;
    for (const t of list) {
      if (U.group === 'group' && t.group !== lastG) { lastG = t.group; rows.push(h('tr', null, h('td', { colspan: 7, style: { background: 'var(--row-open)', color: 'var(--text2)', height: '24px', fontFamily: 'var(--sans)', fontWeight: 500, textTransform: 'none' } }, h('span', { style: { color: 'var(--faint)' } }, '▸ '), t.group || '—', ' ', h('span', { style: { color: 'var(--faint)' } }, '(' + list.filter(x => x.group === t.group).length + ')')))); }
      const open = U.expanded.has(V.id + '|' + t.id), hasDetail = t.error || t.detail || t.file;
      rows.push(h('tr', { class: 'row' + (open ? ' open' : ''), onclick: () => { const k = V.id + '|' + t.id; U.expanded.has(k) ? U.expanded.delete(k) : U.expanded.add(k); draw(); } },
        h('td', { class: 'chev' }, icon(open ? 'down' : 'right', 'sm')), h('td', { class: 'st' }, pill(t.status)), h('td', { class: 'idx' }, t._i),
        h('td', { class: 'nm', title: t.name }, t.name, t.flaky ? h('span', { class: 'fl', title: 'flaky: mixed pass/fail in recent runs' }, '⚡flaky') : null), h('td', { class: 'grp' }, t.group || ''), h('td', { class: 'ms' }, fmtMs(t.ms)),
        h('td', { class: 'bar' }, h('div', { class: 'mbar' }, h('i', { class: t.status === 'fail' ? 'fail' : '', style: { width: Math.max(2, 100 * t.ms / maxMs) + '%' } })))));
      if (open) rows.push(h('tr', { class: 'detail' }, h('td', { colspan: 7 }, h('div', { class: 'dbody' },
        diffView(t) || null, !t.detail && t.error ? h('pre', { class: 'err' }, t.error) : null, t.file ? h('div', { style: { color: 'var(--muted)' } }, t.file.replace(/^.*\/tests\//, 'tests/') + (t.line ? ':' + t.line : '')) : null, !hasDetail ? h('div', { style: { color: 'var(--muted)' } }, 'No further detail captured for this test.') : null))));
    }
    return rows;
  }
  function draw() {
    if (V.destroyed || !V.data) return; const d = V.data, m = d.meta, c = m.counts, s = suite(m.suite), isReplay = m.suite === 'replay';
    const keepTop = $('#main').scrollTop;
    el.innerHTML = '';
    if (!embedded) el.append(h('div', { class: 'crumbs' }, h('a', { href: '#/history' }, 'Runs'), h('span', null, '/'), h('a', { href: '#/suite/' + m.suite }, s.name), h('span', null, '/'), h('span', null, m.id)));
    el.append(h('div', { class: 'ph' }, h('div', null, h('h1', null, icon(s.icon), s.name, pill(m.status), m.note ? h('span', { class: 'pill lab' }, m.note) : null),
      h('div', { class: 'metaline' }, h('span', null, 'started ', h('b', null, clock(m.startedAt))), h('span', null, 'duration ', h('b', null, m.status === 'running' ? fmtMs(Date.now() - Date.parse(m.startedAt)) : fmtMs(m.durationMs))),
        m.git ? h('span', null, 'commit ', h('b', null, (m.git.commit || '') + (m.git.dirty ? '*' : '')), ' on ', h('b', null, m.git.branch || '')) : null, h('span', null, 'app ', h('b', null, m.appVersion || '—')), h('span', null, 'node ', h('b', null, m.node || '')), m.exitCode != null ? h('span', null, 'exit ', h('b', null, m.exitCode)) : null, m.rerunOf ? h('span', null, 're-run of ', h('a', { href: '#/run/' + m.rerunOf, style: { color: 'var(--green)' } }, m.rerunOf.slice(8, 14))) : null)),
      h('span', { class: 'spacer' }), embedded ? h('a', { class: 'btn', href: '#/run/' + m.id }, 'Open run') : null,
      c.fail && m.status !== 'running' ? h('button', { class: 'btn', onclick: () => rerunFailed(m.id) }, icon('refresh'), 'Re-run failed') : null));
    el.append(strip(m, d.tests), stackBar(m));
    const gapN = d.tests.filter(t => ['fail', 'xfail', 'xpass'].includes(t.status) && t.detail).length;
    const tab = (k, label, extra) => h('div', { class: 'tab' + (U.tab === k ? ' on' : ''), onclick: () => { U.tab = k; if (!embedded) history.replaceState(null, '', '#/run/' + id + (k === 'results' ? '' : '/' + k)); draw(); } }, label, extra);
    el.append(h('div', { class: 'tabs' }, tab('results', 'Results', h('em', null, d.tests.length)), isReplay ? tab('mismatches', 'Mismatches · diff', h('em', { class: c.fail ? 'r' : 'a' }, gapN)) : null, tab('log', 'Output')));
    if (U.tab === 'mismatches' && isReplay) {
      const list = d.tests.filter(t => ['fail', 'xfail', 'xpass'].includes(t.status) && t.detail).sort((a, b) => ({ fail: 0, xpass: 1, xfail: 2 }[a.status] - { fail: 0, xpass: 1, xfail: 2 }[b.status]));
      if (!list.length) el.append(h('div', { class: 'panel' }, h('div', { class: 'empty' }, 'Every replayed attempt matches its expected verdict.')));
      for (const t of list) el.append(h('div', { class: 'diffcard' }, h('div', { class: 'dh' }, pill(t.status), h('b', null, t.name), h('span', { class: 'pill lab ' + t.detail.label }, t.detail.label), h('span', { class: 'r' }, t.id, ' · ', fmtMs(t.ms))), diffView(t)));
    } else if (U.tab === 'log') {
      L.open = true; $('#logpane').classList.remove('closed'); setLogTarget(m.id);
      el.append(h('div', { class: 'panel' }, h('div', { class: 'empty' }, 'The full output for this run is in the log pane below. ', h('a', { href: `/api/runs/${m.id}/log`, target: '_blank', style: { color: 'var(--green)' } }, 'Open raw log'))));
    } else {
      const counts = { all: d.tests.length, fail: c.fail, pass: c.pass, skip: c.skip, xfail: c.xfail, xpass: c.xpass, flaky: c.flaky };
      const seg = h('div', { class: 'seg' }); for (const [k, lab] of [['all', 'All'], ['fail', 'Failed'], ['pass', 'Passed'], ['skip', 'Skipped'], ['xfail', 'Known gaps'], ['xpass', 'Fixed'], ['flaky', 'Flaky']]) if (k === 'all' || counts[k] || U.filter === k) seg.append(h('button', { class: (U.filter === k ? 'on ' : '') + (k === 'fail' ? 'f' : ''), onclick: () => { U.filter = k; draw(); } }, lab, h('em', null, counts[k])));
      const q = h('input', { placeholder: 'search tests  ( / )', value: U.q, oninput: e => { U.q = e.target.value; clearTimeout(V.qt); V.qt = setTimeout(() => { drawBody(); }, 80); }, id: 'qsearch' });
      const sel = (k, opts) => h('select', { onchange: e => { U[k] = e.target.value; draw(); } }, opts.map(([v, l]) => h('option', { value: v, selected: U[k] === v }, l)));
      toolbar = h('div', { class: 'tb' }, seg, h('span', { class: 'search' }, icon('search', 'sm'), q), sel('group', [['none', 'No grouping'], ['group', 'Group by file/area']]), sel('sort', [['order', 'Run order'], ['status', 'Failures first'], ['ms', 'Slowest first']]), h('span', { class: 'spacer' }), h('button', { class: 'btn sm ghost', onclick: () => { for (const t of filtered()) U.expanded.add(V.id + '|' + t.id); draw(); } }, 'Expand all'), h('button', { class: 'btn sm ghost', onclick: () => { U.expanded.clear(); draw(); } }, 'Collapse'));
      const tbl = h('table', null, h('thead', null, h('tr', null, h('th'), h('th', null, 'Status'), h('th', { class: 'num' }, '#'), h('th', null, 'Test'), h('th', null, 'Group'), h('th', { class: 'num' }, 'Time'), h('th', null, ''))), body = h('tbody'));
      el.append(h('div', { class: 'panel' }, toolbar, h('div', { class: 'tbl-scroll' }, tbl)));
      drawBody();
    }
    $('#main').scrollTop = keepTop;
  }
  function drawBody() {
    if (!body) return; const list = filtered(), maxMs = Math.max(1, ...V.data.tests.map(t => t.ms)); body.innerHTML = '';
    if (!list.length) body.append(h('tr', null, h('td', { colspan: 7, class: 'empty', style: { height: '80px', textAlign: 'center' } }, V.data.tests.length ? 'No tests match the filter.' : V.data.meta.status === 'running' ? 'Waiting for the first results…' : 'No per-test results were captured. Check the output tab.')));
    else for (const r of testRows(list, maxMs)) body.append(r);
  }
  V.update = schedule; V.destroy = () => { V.destroyed = true; clearTimeout(pending); };
  V.onTest = (t, counts) => { if (!V.data) return; V.data.tests.push(t); V.data.meta.counts = counts; schedule(); };
  V.onRun = async meta => { if (!V.data) return; const was = V.data.meta.status; V.data.meta = Object.assign(V.data.meta, meta); if (was === 'running' && meta.status !== 'running') { try { V.data = await api('/runs/' + id); } catch (e) {} } schedule(); };
  api('/runs/' + id).then(d => { V.data = d; S.view = embedded ? S.view : V; if (!embedded) S.view = V; else (S.sub = V); draw(); }).catch(e => { el.innerHTML = ''; el.append(h('div', { class: 'empty' }, 'Run not found: ' + e.message)); });
  return V;
}

// ---------- routing ----------
function parseRoute() {
  const p = location.hash.replace(/^#\/?/, '').split('/');
  if (p[0] === 'suite' && p[1]) return { name: 'suite', id: p[1] };
  if (p[0] === 'run' && p[1]) return { name: 'run', id: p[1], tab: p[2] };
  if (p[0] === 'history') return { name: 'history' };
  return { name: 'overview' };
}
function renderMain() {
  const root = $('#main'); const top = root.scrollTop;
  for (const v of [S.view, S.sub]) v && v.destroy && v.destroy(); S.view = null; S.sub = null;
  root.innerHTML = ''; const r = S.route;
  if (r.name === 'overview') renderOverview(root); else if (r.name === 'suite') renderSuite(root, r.id); else if (r.name === 'history') renderHistory(root);
  else if (r.name === 'run') { S.ui.tab = r.tab || 'results'; mountRun(root, r.id, false); }
  root.scrollTop = r.name === 'run' ? 0 : top;
}
function nav() {
  const prev = S.route; S.route = parseRoute();
  if (!(prev.name === 'run' && S.route.name === 'run' && prev.id === S.route.id)) S.ui.filter = S.route.name === 'run' && prev.id === S.route.id ? S.ui.filter : 'all';
  renderTop(); renderRail(); renderMain(); autoLogTarget();
}
addEventListener('hashchange', nav);
addEventListener('keydown', e => {
  if (e.target.matches('input,select,textarea')) { if (e.key === 'Escape') e.target.blur(); return; }
  if (e.key === '/') { const q = $('#qsearch'); if (q) { e.preventDefault(); q.focus(); } } else if (e.key === 'l' || e.key === 'L') toggleLog();
});
setInterval(() => { if (S.activeId) { renderTop(); if (S.view && S.view.data && S.view.data.meta.status === 'running') S.view.update(); } }, 1000);
setInterval(() => { if (S.route.name === 'overview' || S.route.name === 'history') renderMain(); }, 30000);

// ---------- live stream ----------
function connect() {
  const es = new EventSource('/api/stream');
  es.onopen = async () => { S.connected = true; try { await loadAll(); } catch (e) {} renderTop(); renderRail(); if (S.route.name !== 'run') renderMain(); else if (S.view) S.view.update(); autoLogTarget(); };
  es.onerror = () => { S.connected = false; renderTop(); };
  es.addEventListener('run', async ev => {
    const m = JSON.parse(ev.data); const i = S.runs.findIndex(r => r.id === m.id); if (i >= 0) S.runs[i] = m; else S.runs.unshift(m);
    S.runs.sort((a, b) => a.startedAt < b.startedAt ? 1 : -1);
    if (m.status === 'running') { S.activeId = m.id; S.queued = S.queued.filter(x => x !== m.id); } else if (m.status === 'queued') { if (!S.queued.includes(m.id)) S.queued.push(m.id); } else { if (S.activeId === m.id) S.activeId = null; S.queued = S.queued.filter(x => x !== m.id); }
    if (m.status === 'running' && S.route.name !== 'run') { setLogTarget(m.id); L.follow = true; }
    for (const v of [S.view, S.sub]) if (v && v.id === m.id) v.onRun(m);
    renderTop(); renderRail();
    if (!['running', 'queued'].includes(m.status)) { try { S.stats = await api('/stats'); S.info = await api('/info'); } catch (e) {} renderTop(); renderRail(); }
    if (S.route.name === 'overview' || S.route.name === 'history' || S.route.name === 'suite') later(() => { if (S.route.name === 'suite') { /* keep sub view alive */ } renderMain(); });
  });
  es.addEventListener('test', ev => { const d = JSON.parse(ev.data); for (const v of [S.view, S.sub]) if (v && v.id === d.runId) v.onTest(d.test, d.counts); const r = S.runs.find(x => x.id === d.runId); if (r) r.counts = d.counts; });
  es.addEventListener('log', ev => { const d = JSON.parse(ev.data); if (d.runId === L.runId) logAppend(d.chunk); });
  es.addEventListener('deleted', ev => { const d = JSON.parse(ev.data); S.runs = S.runs.filter(r => r.id !== d.id); S.queued = S.queued.filter(x => x !== d.id); renderRail(); if (['overview', 'history', 'suite'].includes(S.route.name)) renderMain(); });
  es.addEventListener('info', async () => { try { S.info = await api('/info'); renderTop(); } catch (e) {} });
}
buildLogPane(); S.route = parseRoute(); renderTop(); renderRail(); renderMain(); connect();
