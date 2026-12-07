# Scripture Memory (prototype PWA)

Recite-aloud Scripture memorization following Chris Brauns's
["The System I Use for Long Term Scripture Memorization"](https://chrisbrauns.com/2015/11/system-long-term-scripture-memorization/) (Nov 2015).
Plain HTML/CSS/JS, **no build step**, no accounts, no server. Data stays in the browser (localStorage).

## Run it
```
cd scripture-memory
python3 -m http.server 8765        # then open http://localhost:8765  (localhost counts as secure: mic works)
npm test                           # or: node --test tests/grading.test.js tests/scheduler.test.js
node tests/e2e-headless.js         # headless-Chrome smoke test (needs the server above + Chrome)
node make-standalone.js            # rebuilds standalone.html (single file)
```
`standalone.html` is one self-contained file (no service worker / manifest) — handy for a quick look or a
drop-in upload; use the folder version for install-to-home-screen and offline support.

## Files
| file | purpose |
|---|---|
| `index.html`, `style.css`, `app.js` | UI (Study / Verses / Log / Settings) |
| `grading.js` | **pure** grading: normalize, loose (block) grade, strict word-level Levenshtein diff, overrides |
| `scheduler.js` | **pure** card state: block tally/days, review taper, fail rules, demo spread |
| `speech.js` | Web Speech API engine + optional in-browser Whisper (transformers.js from CDN) |
| `store.js` | localStorage wrapper + default settings |
| `debuglog.js` | attempt debug log (IndexedDB), audio-clip retention, zip/CSV export (pure helpers unit-tested) |
| `sessionrec.js` | sm-v26.1 test-only rrweb session recording: lazy-loads `vendor/rrweb-record-2.3.1.min.js`, one recording per Endless session with verse/attempt markers, IndexedDB store (`sm-rec`), retention, zip export |
| `translation-notes.js` | Generated: per verse, the content words ESV and NIV each use that the other does not (word lists only, no verse text). Rebuild with `node build-translation-notes.js` (fetches the other translation at build time, caches it outside the repo) |
| `library-verses.js` | 195 already-memorized verses (ESV from esv.org, 4 NIV from biblegateway.com) in Long Term review |
| `seeds.js` | Optional Demo walkthrough only: ESV Philippians 2:3–10 |
| `sw.js`, `manifest.json`, `icons/` | PWA offline shell + install metadata |
| `tests/` | `grading.test.js`, `scheduler.test.js`, `debuglog.test.js` (Node), `e2e-headless.js` (Chrome via CDP) |

## Method as implemented
* **Block phase (repeat to remember):** day 1–5 targets 25/20/15/10/5 reps (75 total; **1 rep/day in Demo mode**). A rep counts only if the
  loose grade passes: word-overlap `2·LCS/(heard+target) ≥ 0.6` **and** length ratio 0.75–1.25. The verse is hidden
  while you recite (use **Hint** for first letters or the full verse). After a miss, and during failure-recovery
  repeats, the correct text is shown so you can fix it. A short chime plays on pass, a lower tone on fail.
  The next day opens only on a new calendar day. Finishing day 5 graduates the card to review.
* **Review phase (review to retain):** strict, word-for-word diff (case, punctuation, LORD/Lord ignored; digits→words;
  um/uh ignored). Missed / extra / swapped words are coloured; tap a flagged word to mark it a *recognizer error*.
  Pass = 0 un-overridden errors. Next due = taper by days since entering review.
* **Taper:** daily 0–59 days · weekly to day 424 · monthly to day 1519 · then every 120 days.
* **Fail:** correct text shown, say it correctly 3× (setting: 2 or 3), due again tomorrow; if it was past the daily
  stage it resets to the daily stage. **2 consecutive fails → back to block day 1.** "Really struggling?" restarts block manually.
* **Demo / fast-forward** (Settings): spreads the 8 seeds across block days 1/2/4/5 and review daily/weekly/monthly/lifetime;
  +1/+7/+60-day buttons move the app clock.

## Demo mode
Demo mode is a **separate deck and log** from your real progress. Turning it on (or tapping Reset) reseeds the 8
Philippians 2:3–10 cards into hardcoded stages so every stage can be tested immediately, with no fast-forward:

| Verse | Stage |
|---|---|
| Philippians 2:3 | Block day 1 |
| Philippians 2:4 | Block day 3 |
| Philippians 2:5 | Block day 5 |
| Philippians 2:6 | Daily review (due now) |
| Philippians 2:7 | Weekly review (due now) |
| Philippians 2:8 | Monthly review (due now) |
| Philippians 2:9 | Every 4 months / “for life” (due now) |
| Philippians 2:10 | Failure recovery (needs correct repeats) |

Each card’s stage label is shown on the card and in the demo deck list. Every required count is 1 (one recitation
per block day, one correct repeat after a miss) so you can walk through all 8 cards in verse order. Finishing a
card jumps to the next due card. Saved demo decks are reseeded when the demo seed version changes. Exiting demo
returns you to your real verses and schedule, unchanged.

## Tiebreaker decisions
See the "Judgment calls" list in Settings → About, summarized: daily=60 d, monthly=3 y, "2–3×/yr"=every 120 d; a missed
block day continues rather than skips; failed block reps don't count; failed review → daily stage reset (only if beyond daily);
correction repeats are graded strictly but never touch the schedule; consecutive fails counted per graded review attempt.

## Known limits
* **Web Speech API**: Chrome/Edge/Safari (incl. iOS Safari) only — **not Firefox**. Chrome sends audio to Google's servers;
  iOS may use Apple's servers unless on-device. Needs HTTPS (or localhost) and mic + speech permission.
* **iOS home-screen (standalone) PWAs** have historically been flaky with `webkitSpeechRecognition` (permission re-prompts,
  sessions that stop early). If it misbehaves, use Safari in a normal tab, the Whisper engine, or "Type it".
* Auto-start listening between cards uses no fresh user tap; iOS may refuse → tap the mic button (the app falls back gracefully).
* Recognizers "clean up" speech (drop repeats, fix grammar, mis-hear names) → strict review will sometimes flag correct
  recitations; that's what tap-to-override is for. Overridden words are logged.
* **Whisper mode**: first use downloads the library from jsDelivr and the model (~40 MB tiny.en / ~75 MB base.en) from
  Hugging Face, then caches it (works offline afterwards). Model load + inference verified in headless Chrome; the
  microphone→MediaRecorder→transcribe path could not be tested without a real mic. Whisper may add punctuation/numerals (handled by normalization).
* One mic session per *card* for Web Speech (the API has no persistent stream); for Whisper the mic stream is kept open for the study session.
* ESV text is for personal use only (© Crossway). English only in v1. localStorage can be cleared by the browser —
  use Log → Export JSON regularly.

## Hosting on HTTPS (mic requires it; `localhost` is exempt)
Any static host works — upload the folder contents (`index.html`, `*.js`, `sw.js`, `manifest.json`, `style.css`, `icons/`):
* **Netlify Drop** — go to app.netlify.com/drop, drag the `scripture-memory` folder in → you get an `https://….netlify.app` URL immediately.
* **GitHub Pages** — create a repo, upload these files to its root, Settings → Pages → deploy from `main` / root → `https://<user>.github.io/<repo>/`.
* **Cloudflare Pages / Vercel** — "Direct upload" the folder.
Then on the phone: open the URL in Safari (iOS) or Chrome (Android) → Share / ⋮ → **Add to Home Screen**.
(Everything uses relative paths, so it also works under a sub-path like `/<repo>/`.)

## Look and feel (Garden, sm-v9)
A typographic, light restyle using the Hallmark Garden theme: oat paper, deep green ink, and a single leaf-green
accent. Design tokens and layout notes are in `DESIGN.md`. Fonts are self-hosted under `fonts/` (Vollkorn, Hanken
Grotesk, and Newsreader, SIL Open Font License, with license texts) and cached by the service worker, so the app
looks the same offline. Structure: Today (verse cite, day pips, three-stage path), a full-screen recite session,
Verses, Progress (tally-mark history), Settings. Recitation behavior is unchanged from sm-v8.

## Debug log (sm-v16)

Every recite attempt (new-verse reps, reviews, correct repeats, endless) is saved on the phone in IndexedDB (`sm-debug`): what was heard (final and interim text, confidence/alternatives when the browser gives them), the verse text, the diff, score, thresholds, the pass/fail decision and why, tapped mic-error words, hint use, listen and result timings, app version and user agent. Spoken attempts also keep a short audio clip (Web Speech: a MediaRecorder on its own mic stream, started just after recognition so recognition never waits on it; Whisper: the audio it already records). If the recorder fails, or recognition returns nothing while the clip holds loud audio, or the recogniser reports `audio-capture`, clip capture switches off for the session (recognition carries on) and the log says why.

Settings → Debug log: attempt / clip counts and storage, the "Save audio clips for debugging" switch (on by default; newest 14 days or 300 clips, whichever is fewer), **Export log + audio** (a zip with `attempts.json`, `attempts.csv`, `results-log.json`, `results-log.csv`, and `audio/<timestamp>_<ref>.<ext>`, shared through the share sheet or downloaded) and **Clear debug log**. Records are written immediately to a localStorage fallback and then to IndexedDB; a failed audio clip can never drop the text record. Nothing leaves the phone until you export. Grading and scheduling are untouched. Endless review remembers where you stopped and picks up at that verse next time (including after a reload), wrapping around at the end of the list, and shows a short “Resuming at <ref>” cue. In New Verses, a transcript under ~25% of the verse length (stray noise such as "No") is logged as ignored and is not counted as a failed attempt. After a store update, the app reloads itself once it is not in a session, so you are not left reciting on a cached older version.

## sm-v18: grading changes

- **Sound-alikes.** Strict grading counts two kinds of difference as correct but shows them as *accepted* (dotted underline, with what was heard above the word): words split differently ("there for" = "therefore", "in to" = "into", "I'm" = "I am") and a short list of sound-alikes (true homophones such as their/there, plus utter<-other, are<-or, prophets<-profits, in that direction only). Deliberately left out: on/in and from/for (different words, real slips), a/the, and/an, is/his, sin/sinned.
- **Whisper re-reads the recording** for Review, Endless, Practice and Correction (Settings > "Grade Review and Endless with": Whisper / Whisper-or-browser-speech-whichever-is-cleaner / browser speech only). Browser speech still shows live words. New Verses (loose grading) stays on browser speech. If the model is not downloaded yet, errors, times out (25 s) or returns far fewer words, browser speech grades as before. Three failures in a row pause Whisper for the session.
- **Translation notes.** A missed word that belongs to the other translation of the same verse gets "is the ESV wording. This card is NIV, so it still counts as a miss."
- **Clip capture** is only paused on a real recorder or audio-capture error, or after 3 loud no-result listens in a row.


## Sign-in and cloud sync (sm-v22)

The first screen is a sign-in gate: nothing else (Today, Verses, Progress, Settings, practice) is reachable without a session. Enter your email, tap **Email me a link**, then long-press the link in Mail, copy it, and paste it into the app (tapping it would open the browser, not the home-screen app). A 6-digit code still works if the email includes one. The session is kept in the app (refresh token) and works offline from that cached session. You are only signed out if you tap Sign out, or if the server rejects the session. A network error never kicks you out.

Data is per signed-in user. The first account to sign in on a device that already has verses or progress from an earlier version takes over that local data; it is then merged with any progress already in Supabase (last write wins per card). A new user on the same device starts from the 195-verse library. Sign out hides that user's data behind the gate but does not delete it. Settings shows the signed-in email and Sign out. Demo mode remains in Settings after sign-in.

Once signed in, the app uploads every attempt and its audio clip, syncs card progress between devices, and reads the verse list from Supabase. Setup steps, schema and queries: [SUPABASE.md](SUPABASE.md). supabase-js is vendored (pinned 2.120.0 UMD, `vendor/`), so offline use and the service worker keep working.

## Regression dashboard
`npm run dashboard` opens a local web UI (http://localhost:4317) that runs the unit tests, the headless-Chrome e2e and a grading replay of recorded attempts, with live logs and run history. No install step. Details and Mac prerequisites: [`dashboard/README.md`](dashboard/README.md).

## sm-v26: close-miss double-check, wrong-verse openings, shared bookmark

- **Double-check close misses.** Review/Endless grading is unchanged first: browser speech, then Whisper base.en if it was not perfect, fewer errors wins. New: if the best result is 1–5 wrong words, the app re-reads the clip with **Whisper small.en** (on the device, `Xenova/whisper-small.en`, quantized, about 249 MB) and that result decides. The screen says "double-checking…" meanwhile. medium.en (776 MB) is too big for iPhone Safari; distil-small.en keeps small's encoder, so it saves no memory. transformers.js stays at 2.17.2 (v3 used no less memory in WASM here; WebGPU could not be tested).
- **Download and cache.** The model downloads once into the `transformers-cache` Cache Storage bucket (the service worker leaves it alone and never deletes it). It warms in the background after first use, or on Wi-Fi, never on cellular/Data Saver. Settings > Whisper grading: on/off switch, a status line (downloaded size, ready or not) and **Download now**. If it fails to load, runs out of memory, times out (30 s) or crashes the page, the first verdict stands; one crash pauses it until you switch it back on.
- **Verse prompt: off.** Feeding the expected verse to Whisper (`<|startofprev|>`) hid real slips in the backtest ("fallen" in Romans 3:23, "for me" in Galatians 6:14, extra "the" in Romans 10:9, Galatians 2:20, Proverbs 5:21, Romans 5:8) and cut some recitations short. It is kept only as an off-by-default experimental "Guarded" setting with a warning.
- **inequity = iniquity** (sound-alike, accepted).
- **Half-finished wrong verses.** "Oh God, you are my…" on Psalm 49:5 now says "That sounded like Psalm 63:1", including in New Verses blocks. The card's own opening never triggers it. Translation notes are not shown for words inside a long stretch that left the verse.
- **Shared Endless bookmark.** The bookmark syncs through `public.user_prefs` (owner-only RLS), newest wins, so Mac and iPhone pick up at the same verse.
- **Debug log.** Strict attempts record `asr.check` (model, load ms, from network, download bytes, inference ms, audio ms, text, errors) and `asr.loads`.

## sm-v26.1: session recording for debugging (rrweb, test-only)

- **Off by default.** Settings > Debug log > **Record sessions for debugging**. With it off, nothing is loaded or recorded. With it on, **Endless** sessions are recorded: one continuous rrweb recording per session (started in `startEndless`, ended in `stopEndless` / when you leave the Today tab / when the switch is turned off), with markers `session-start`, `verse` (each new card), `attempt` and `outcome` (each attempt, with `attemptId` = the debug-log id, which is also the audio clip's id) and `session-end`.
- **Never on the Verses tab** (a ~750 KB DOM snapshot): recording only starts on Today, and leaving Today ends it first. No microphone is opened and no audio is recorded; recordings link to the existing attempt clips by id.
- **rrweb** (`@rrweb/record` 2.3.1, MIT, ~24 KiB gzipped) is vendored in `vendor/` and fetched lazily only when a recording starts. It is not precached by the service worker (the runtime cache keeps it after first use). Inputs are masked; canvas, fonts and images are not recorded; mouse-move is not sampled.
- **Storage** is on this device only (own IndexedDB `sm-rec`, per user): 14 days / 300 recordings, 15 MB and 60 000 events per recording (a recording stops itself at the cap), 150 MB in total (oldest go first). A recording is saved every 5 s and when the page is hidden; if the page dies mid-session it is exported as "interrupted". Nothing is uploaded to Supabase (that would need a new storage bucket and migration).
- **Export:** Settings > Debug log > **Export session recordings** gives `scripture-memory-sessions-<date>.zip` (share sheet or download, same as the debug export): `README.txt`, `sessions-index.json` and `sessions/<time>_<id>.json` (events + markers). Replay with `new rrweb.Replayer(events)` / rrweb-player; match `attemptId` against `attempts.json` and `audio/` in the debug export. **Clear recordings** deletes them; Erase all data also does.
- `standalone.html` has no `vendor/` folder, so recording is unavailable there (the switch does nothing).
- Tests: `tests/sessionrec.test.js` (unit) and the "sm-v26.1 rrweb session recording" block in `tests/e2e-headless.js`.

