/* Suite registry: discovery + how to launch each suite as a child process and turn its output into test events. */
const fs = require('fs'), path = require('path');
const ROOT = path.resolve(__dirname, '..', '..');
const strip = s => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
const CHROMES = [process.env.CHROME_BIN, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', '/opt/google/chrome/chrome', '/snap/bin/chromium'].filter(Boolean);
const findChrome = () => CHROMES.find(p => { try { return fs.existsSync(p); } catch (e) { return false; } }) || null;
const CLOUD_ENV = ['SM_E2E_UID', 'SM_E2E_EMAIL', 'SM_E2E_MAGIC_LINK', 'SM_E2E_UID2', 'SM_E2E_EMAIL2', 'SM_E2E_SIGNUP_LINK'];

function unitFiles() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const m = String((pkg.scripts || {}).test || '').match(/tests\/[\w.\-\/]+\.js/g);
    if (m && m.length) return m.filter(f => fs.existsSync(path.join(ROOT, f)));
  } catch (e) {}
  try { return fs.readdirSync(path.join(ROOT, 'tests')).filter(f => /\.test\.js$/.test(f)).sort().map(f => 'tests/' + f); } catch (e) { return []; }
}
const exists = f => fs.existsSync(path.join(ROOT, f));

/** e2e scripts print "PASS msg" / "FAIL msg" per check; durations are the gap since the previous line. */
function lineParser() {
  let last = Date.now(), n = 0;
  return line => {
    const m = /^(PASS|FAIL)\s+(.*\S)\s*$/.exec(strip(line));
    if (!m) return null;
    const now = Date.now(), ms = now - last; last = now; n++;
    const name = m[2];
    const g = /^([^:]{2,28}):\s/.exec(name);
    return { id: 'c' + String(n).padStart(3, '0'), name, group: g ? g[1] : 'e2e', status: m[1] === 'PASS' ? 'pass' : 'fail', ms, error: m[1] === 'FAIL' ? name : null };
  };
}
const NODE = process.execPath;

const SUITES = [
  {
    id: 'unit', name: 'Unit tests', short: 'unit', icon: 'unit', kind: 'events', timeoutMs: 5 * 60e3, idleMs: 120e3,
    description: 'node:test suites in tests/ (grading, scheduler, debug log, sync merge, real transcripts, store, sm25). Same file list as `npm test`.',
    info: () => ({ available: unitFiles().length > 0, files: unitFiles() }),
    command(opts, ctx) {
      let files = unitFiles(), extra = [];
      if (opts.only && opts.only.length) {
        const tests = (opts.onlyTests || []).filter(t => t.file);
        const fs_ = [...new Set(tests.map(t => path.relative(ROOT, t.file)))];
        if (fs_.length) { files = fs_; extra = tests.flatMap(t => ['--test-name-pattern', '^' + t.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$']); }
      }
      return { cmd: NODE, args: ['--test', ...extra, '--test-reporter=spec', '--test-reporter-destination=stdout', '--test-reporter=' + path.join(__dirname, 'unit-reporter.js'), '--test-reporter-destination=' + ctx.eventsFile, ...files], display: 'node --test ' + files.join(' ') };
    },
  },
  {
    id: 'e2e', name: 'Browser e2e', short: 'e2e', icon: 'browser', kind: 'lines', timeoutMs: 15 * 60e3, idleMs: 240e3, canRerunFailedOnly: false,
    description: 'tests/e2e-headless.js: drives the app in headless Chrome over CDP (fake mic, fake SpeechRecognition). Takes about 2½ minutes.',
    info: () => { const c = findChrome(); return { available: exists('tests/e2e-headless.js') && !!c, reason: !c ? 'Chrome/Chromium not found (install Google Chrome or set CHROME_BIN)' : !exists('tests/e2e-headless.js') ? 'tests/e2e-headless.js missing' : null, chrome: c }; },
    command() { return { cmd: NODE, args: [path.join(__dirname, 'browser-wrapper.js'), 'tests/e2e-headless.js'], display: 'node tests/e2e-headless.js  (repo served on a free local port)' }; },
    parser: lineParser,
  },
  {
    id: 'cloud', name: 'Cloud e2e', short: 'cloud', icon: 'cloud', kind: 'lines', timeoutMs: 15 * 60e3, touchesSupabase: true, optIn: true, idleMs: 300e3, canRerunFailedOnly: false,
    description: 'tests/e2e-cloud.js: two headless "devices" against the LIVE Supabase project, signed in as throw-away test users. Off by default. Needs SM_E2E_* env vars (see the header of the script).',
    info: () => { const c = findChrome(), miss = CLOUD_ENV.filter(k => !process.env[k]); return { available: exists('tests/e2e-cloud.js') && !!c && miss.length === 0, reason: !c ? 'Chrome/Chromium not found' : miss.length ? 'Missing env: ' + miss.join(', ') : null, missingEnv: miss }; },
    command() { return { cmd: NODE, args: [path.join(__dirname, 'browser-wrapper.js'), 'tests/e2e-cloud.js'], display: 'node tests/e2e-cloud.js  (LIVE Supabase)' }; },
    parser: lineParser,
  },
  {
    id: 'replay', name: 'Grading replay', short: 'replay', icon: 'replay', kind: 'events', timeoutMs: 2 * 60e3, idleMs: 60e3,
    description: 'Replays recorded attempts (transcripts only; no audio, no secrets) through grading.js and compares with the expected verdicts in dashboard/fixtures/. Includes the 5 known false misses and the known real slips.',
    info: () => { let cases = 0; try { for (const f of fs.readdirSync(path.join(__dirname, '..', 'fixtures')).filter(f => f.endsWith('.json'))) cases += JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', f), 'utf8')).cases.length; } catch (e) {} return { available: exists('grading.js') && cases > 0, cases }; },
    command(opts) { return { cmd: NODE, args: [path.join(__dirname, 'replay-runner.js')], env: opts.only && opts.only.length ? { DASH_ONLY: JSON.stringify(opts.only) } : {}, display: 'node dashboard/lib/replay-runner.js' }; },
  },
];
module.exports = { SUITES, ROOT, findChrome, strip };
