# Regression dashboard

A local, dense Supabase-style web UI that runs the whole regression suite and streams the output live.
Zero dependencies (Node's built-in `http`), no build step, nothing loaded from a CDN. Everything lives in this folder.

## Run it on the Mac

```bash
cd scripture-memory-pwa        # your checkout
git pull
npm run dashboard              # no `npm install` needed: there are no dependencies
# → http://localhost:4317       (another port: npm run dashboard -- --port 4400)
```

Then open <http://localhost:4317> and hit **Run all** (unit tests + browser e2e + grading replay).

### Prerequisites

| For | You need |
| --- | --- |
| Everything | **Node 22 or newer** (`node -v`). The e2e script uses Node's built-in `WebSocket`. |
| Unit tests, grading replay | nothing else |
| Browser e2e | **Google Chrome** (or Chromium/Edge/Brave) installed. There is **no Playwright** here: `tests/e2e-headless.js` drives Chrome over the DevTools protocol itself. The dashboard finds `/Applications/Google Chrome.app` on macOS automatically (and `/usr/bin/google-chrome`, `chromium` on Linux). If yours lives somewhere else: `CHROME_BIN="/path/to/chrome" npm run dashboard`. The dashboard also serves the repo on a free local port for the e2e run, so you do **not** have to start `python3 -m http.server` first. |
| Cloud e2e (opt-in) | `SM_E2E_*` env vars exported in the shell that starts the dashboard (see the header of `tests/e2e-cloud.js`) |

If Chrome isn't found, the Browser e2e card says so and the other suites still work.

## What it does

| Suite | What runs | Notes |
| --- | --- | --- |
| **Unit tests** | `node --test` on the same files as `npm test` (read from the `test` script in `package.json`, so new test files appear automatically) | per-test rows with durations |
| **Browser e2e** | `tests/e2e-headless.js` in headless Chrome (about 2 minutes) | one row per `PASS`/`FAIL` check; its time is the gap since the previous check |
| **Cloud e2e** | `tests/e2e-cloud.js` | **Touches the live Supabase project.** Off by default, never part of *Run all*, needs a confirmation each time. Disabled until the `SM_E2E_*` variables are set |
| **Grading replay** | replays recorded attempts through the repo's own `grading.js` | no audio, no network, no secrets; see below |

UI: left rail with the suites, top bar with branch / commit / app version / Node version, summary strip (pass / fail / skipped / known gaps / flaky / duration), sortable and searchable per-test table, collapsible live log with ANSI colors (press `L`), run history, **Run all**, **Run suite**, **Re-run failed** (unit + replay re-run just the failed tests; e2e re-runs the whole suite because it can't run one check alone), **Stop**.
Keys: `/` search, `L` log. A sun/moon button in the top bar switches light and dark; it follows the OS setting until you pick one, then remembers the choice in `localStorage`.

A test that both passed and failed within the last 10 runs of its suite gets a `⚡flaky` marker.

Run history is saved to `dashboard/data/history.json` (last 150 runs; per-run results and logs sit next to it in `dashboard/data/runs/`). That folder is git-ignored. Delete it to reset.

### Grading replay

`dashboard/fixtures/grading-replay.json` holds 91 recorded strict-mode attempts from Dec 4–5 2026: verse text, the browser-speech and Whisper-base transcripts the app saw, and, where available, what the larger Whisper model heard. Each case becomes up to two rows:

* **app flow**: the app's "either" policy (browser speech if perfect, otherwise whichever transcript has fewer errors) graded with `gradeStrict`.
* **larger model**: the larger model's transcript graded the same way (what a perfect recognizer would have made of the recording).

Labels:

* `false-miss`: Chris said it right, the recognizers garbled it (Matt 5:11, Titus 2:12 / 2:13 / 2:14, Isa 41:10). The expected verdict is **pass**; the case carries a `knownGap`, so while the app flow still fails it the row shows as an amber **known gap**, not a failure. The moment grading is fixed the row turns blue **FIXED** and you can drop the `knownGap`.
* `real-slip`: genuine errors that must stay misses (Ps 49:5 "faint", Rom 3:23 "fallen", Rom 10:9 extra "the", Philemon 6 missing "and", John 8:31 "little children"), with the expected error words checked.
* `wrong-verse`: 1 Cor 10:31 recited as Col 3:17 (checks `findWrongVerse`).
* `snapshot`: every other attempt; the expectation is the grading output at the time the fixture was built. If you change grading on purpose, refresh them with
  `node dashboard/lib/replay-runner.js --update-snapshots` and look at the diff in git.

The **Mismatches · diff** tab shows expected vs got word by word (missed words, substitutions and extra words highlighted, sound-alike acceptances underlined) plus every transcript that was heard.

Add more cases by dropping another `*.json` file with the same shape into `dashboard/fixtures/`.

## Files

```
dashboard/
  server.js            http server, run queue, SSE stream, history persistence
  lib/suites.js        suite discovery and how each suite is launched / parsed
  lib/unit-reporter.js node:test reporter that writes per-test JSON events
  lib/browser-wrapper.js  serves the repo and starts the e2e scripts unchanged (injects extra Chrome paths in memory)
  lib/replay-runner.js grading replay
  fixtures/            recorded attempts (transcripts only)
  public/              the UI (index.html, app.js, style.css)
```

The existing test scripts are not modified. Settings: `DASHBOARD_PORT`, `DASHBOARD_HOST` (default `127.0.0.1`; loopback only, other Host headers are refused), `DASHBOARD_DATA`, `CHROME_BIN`.
