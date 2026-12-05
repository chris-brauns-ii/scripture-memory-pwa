#!/usr/bin/env node
/* Grading replay: feeds recorded transcripts back through the repo's grading.js and compares with the expected verdicts
   in dashboard/fixtures/*.json. No audio, no network, no secrets.
   Env:  DASH_EVENTS=<file>  NDJSON test events (the dashboard tails it)
         DASH_ONLY=<json>    array of test ids to run (Re-run failed)
   CLI:  node dashboard/lib/replay-runner.js [--update-snapshots]   rewrites expectations of label "snapshot" cases to today's output */
const fs = require('fs'), path = require('path');
const ROOT = path.resolve(__dirname, '..', '..');
const FIXDIR = path.join(__dirname, '..', 'fixtures');
const G = require(path.join(ROOT, 'grading.js'));
const C = process.stdout.isTTY || process.env.FORCE_COLOR ? { g: '\x1b[32m', r: '\x1b[31m', y: '\x1b[33m', c: '\x1b[36m', d: '\x1b[2m', b: '\x1b[1m', x: '\x1b[0m' } : { g: '', r: '', y: '', c: '', d: '', b: '', x: '' };
const EV = process.env.DASH_EVENTS, ONLY = process.env.DASH_ONLY ? new Set(JSON.parse(process.env.DASH_ONLY)) : null;
const emit = t => { if (EV) fs.appendFileSync(EV, JSON.stringify(t) + '\n'); };

global.window = {};
for (const f of ['library-verses.js', 'extra-verses.js']) { try { (0, eval)(fs.readFileSync(path.join(ROOT, f), 'utf8')); } catch (e) {} }
const W = global.window || {};
const CORPUS = (W.LIBRARY_VERSES || []).concat(W.EXTRA_VERSES || []);

const files = fs.readdirSync(FIXDIR).filter(f => f.endsWith('.json')).sort();
const docs = files.map(f => ({ file: f, doc: JSON.parse(fs.readFileSync(path.join(FIXDIR, f), 'utf8')) }));
const norm = w => String(w || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const errs = g => g.summary.errors;
const verdict = g => g.pass ? 'pass' : 'fail';

/** the app's "either" policy: browser speech if perfect; else whichever heard it with fewer errors (tie -> browser speech) */
function pickTranscript(c) {
  const ws = c.transcripts.webspeech || '', wh = c.transcripts.whisper;
  if (!wh) return { used: ws, source: 'webspeech' };
  if (!ws) return { used: wh, source: 'whisper' };
  const we = errs(G.gradeStrict(ws, c.refText));
  if (we === 0) return { used: ws, source: 'webspeech' };
  return we <= errs(G.gradeStrict(wh, c.refText)) ? { used: ws, source: 'webspeech' } : { used: wh, source: 'whisper' };
}
const compactOps = g => g.ops.map(o => o.type === 'accepted' ? { t: 'a', target: o.target, heard: o.heard, kind: o.kind } : { t: { match: 'm', sub: 's', missed: 'x', extra: 'e' }[o.type] || o.type, target: o.target, heard: o.heard });
const opText = o => o.type === 'sub' ? `"${o.heard}" for "${o.target}"` : o.type === 'missed' ? `missed "${o.target}"` : `extra "${o.heard}"`;

function check(c, which) {
  const large = which === 'large';
  const { used, source } = large ? { used: c.transcripts.large, source: 'large' } : pickTranscript(c);
  const g = G.gradeStrict(used, c.refText);
  const exp = c.expect || {}, expVerdict = large ? exp.largeVerdict : exp.verdict;
  const bad = g.ops.filter(o => o.type === 'sub' || o.type === 'missed' || o.type === 'extra');
  const problems = [];
  if (expVerdict && verdict(g) !== expVerdict) problems.push(`expected ${expVerdict.toUpperCase()}, got ${verdict(g).toUpperCase()}` + (g.pass ? '' : ` (${errs(g)} error word${errs(g) === 1 ? '' : 's'}: ${bad.slice(0, 4).map(opText).join(', ')}${bad.length > 4 ? ', …' : ''})`));
  if (!large && exp.errors != null && errs(g) !== exp.errors) problems.push(`expected ${exp.errors} error word(s), got ${errs(g)}`);
  if (!large && exp.ops) for (const e of exp.ops) {
    const hit = bad.some(o => o.type === e.type && (!e.heard || norm(o.heard) === norm(e.heard)) && (!e.target || norm(o.target) === norm(e.target)));
    if (!hit) problems.push(`expected ${e.type === "extra" ? "an" : "a"} ${e.type} error ${e.heard ? `heard "${e.heard}" ` : ''}${e.target ? `for "${e.target}"` : ''}`.trim() + ' — not found');
  }
  let wrongVerse = null;
  if (!large && exp.wrongVerse) {
    wrongVerse = typeof G.findWrongVerse === 'function' ? G.findWrongVerse(used, { ref: c.ref, text: c.refText }, CORPUS) : null;
    if (!wrongVerse || wrongVerse.ref !== exp.wrongVerse) problems.push(`expected "That sounded like ${exp.wrongVerse}", got ${wrongVerse ? 'sounded like ' + wrongVerse.ref : 'no wrong-verse match'}`);
  }
  const matches = problems.length === 0;
  const gap = !large && c.knownGap && c.knownGap.app;
  const status = gap ? (matches ? 'xpass' : 'xfail') : (matches ? 'pass' : 'fail');
  const name = `${c.ref} · ${large ? 'larger model' : 'app flow'}`;
  const expected = { verdict: expVerdict || null, errors: large ? null : (exp.errors != null ? exp.errors : null), ops: large ? null : exp.ops || null, wrongVerse: large ? null : exp.wrongVerse || null };
  return {
    id: `${c.id}:${which}`, name, group: c.label, status,
    error: status === 'fail' ? problems.join('; ') : status === 'xfail' ? 'known gap: ' + (typeof gap === 'string' ? gap : problems.join('; ')) + ' | ' + problems.join('; ') : status === 'xpass' ? 'known gap is FIXED: the app flow now matches the expected verdict' : null,
    detail: { kind: 'replay', caseId: c.id, ref: c.ref, label: c.label, note: c.note || null, mode: c.mode, appVersion: c.appVersion, at: c.at, translation: c.translation,
      source, heard: used, refText: c.refText, expected, knownGap: gap || null, recordedVerdict: c.recordedVerdict || null,
      got: { verdict: verdict(g), errors: errs(g), accepted: g.summary.accepted, wrongVerse: wrongVerse ? { ref: wrongVerse.ref, similarity: wrongVerse.similarity } : null, ops: compactOps(g) },
      problems, transcripts: c.transcripts },
  };
}

if (process.argv.includes('--update-snapshots')) {
  let n = 0;
  for (const { file, doc } of docs) {
    for (const c of doc.cases) if (c.label === 'snapshot') {
      const a = check(c, 'app'); c.expect = { verdict: a.detail.got.verdict, errors: a.detail.got.errors };
      if (c.transcripts.large) c.expect.largeVerdict = check(c, 'large').detail.got.verdict; n++;
    }
    fs.writeFileSync(path.join(FIXDIR, file), JSON.stringify(doc, null, 1));
  }
  console.log(`updated ${n} snapshot expectations in ${files.join(', ')}`); process.exit(0);
}

const t0 = Date.now(), counts = { pass: 0, fail: 0, xfail: 0, xpass: 0 };
console.log(`${C.b}grading replay${C.x} ${C.d}grading.js · ${files.length} fixture file(s) · ${docs.reduce((n, d) => n + d.doc.cases.length, 0)} recorded attempts${C.x}`);
const ICON = { pass: `${C.g}✔${C.x}`, fail: `${C.r}✖${C.x}`, xfail: `${C.y}◐${C.x}`, xpass: `${C.c}★${C.x}` };
for (const { doc } of docs) for (const c of doc.cases) for (const which of c.transcripts.large ? ['app', 'large'] : ['app']) {
  const id = `${c.id}:${which}`; if (ONLY && !ONLY.has(id)) continue;
  const t1 = process.hrtime.bigint();
  let r;
  try { r = check(c, which); } catch (e) { r = { id, name: `${c.ref} · ${which}`, group: c.label, status: 'fail', error: 'grading threw: ' + (e && e.stack || e), detail: { kind: 'replay', ref: c.ref, label: c.label, caseId: c.id, heard: '', refText: c.refText, expected: {}, got: { ops: [] }, problems: [String(e)] } }; }
  r.ms = Math.round(Number(process.hrtime.bigint() - t1) / 1e4) / 100;
  counts[r.status]++; emit(r);
  console.log(`${ICON[r.status]} ${r.name} ${C.d}[${c.label}] ${r.ms}ms${C.x}` + (r.status === 'fail' ? `\n    ${C.r}${r.detail.problems.join('; ') || r.error}${C.x}` : r.status === 'xfail' ? `\n    ${C.y}known gap — ${r.detail.problems.join('; ')}${C.x}` : r.status === 'xpass' ? `\n    ${C.c}known gap now passes — update the fixture${C.x}` : ''));
}
console.log(`\n${C.b}${counts.pass} passed${C.x}, ${counts.fail ? C.r : ''}${counts.fail} failed${C.x}, ${C.y}${counts.xfail} known gaps${C.x}, ${C.c}${counts.xpass} fixed${C.x} ${C.d}(${Date.now() - t0}ms)${C.x}`);
process.exit(counts.fail ? 1 : 0);
