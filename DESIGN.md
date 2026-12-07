# Design direction: Note card (sm-v26-notecard)

Replaces the Garden look (sm-v9 to sm-v26). The app is a card box, not software: one flat ivory 3x5 card, the verse
hidden until you have finished saying it, and the July 1991 legal-pad tally sheet as the only place marks are drawn.
Tokens: `design/tokens.json` (copied from the round-5 mockups). Implementation: `style.css` (CSS custom properties
named after the tokens; dark values under `prefers-color-scheme: dark`).

## How the mockup screens map to the app
| Mockup | App view | Notes |
| --- | --- | --- |
| Card front | Cards tab (`renderToday`) and the session (`mountRecite`, idle) | Date written (memorized date, else added date) and bare card number top right, reference centred. Small-caps line above: kind of card and "1 of N". |
| Listening | Session, `data-state="listening"` | Card front only, hairline "Listening", outline Finished button. Live words are never shown. A recitation ends on Finished or about 4 s of silence (`silenceMs` 4000). |
| Pass | Session, `data-state="pass"` | Card turns over in place: verse on ruled lines; italic "Word for word."; stays until Next card (Endless too). Advanced can set a delay; 0, the default, waits. |
| Near miss | Session, `data-state="miss"` | Marked words underlined with footnote numbers; footnotes under the verdict; stays until Say it again or Next card (Endless too). Tap a marked word if the mic misheard. |
| Pad | Pad tab (`renderLog`) | Verse written out, dated rows of tallies in the 1991 order (day 1, 3, 5 over day 2, 4), groups of five, passes only. Backup / CSV / import / clear log under "Card box". |
| Settings | Settings tab | Two items and "Everything else is automatic." Every earlier setting is still there under Advanced. |
| (none) | Verses tab | Same card language: reference in serif, date and card number in serif, readable "next 1/5/27" instead of raw review days. |

---

# Scripture Memory — living design brief (round 5: refined Version 3, "middle ground")

Chosen by Chris after round 1. Source: the round-5 mockups (`/workspace/mockups/notecards-v3/3-middle-ground-r5/` on the box).

## North Star
As easy as physical 3x5 note cards. Pick up the top card, say the verse, turn it over, next. Minimal settings, plug-and-play. The app is a card box, not software.

## Taste decisions (Chris)
- All text, **including dates and card numbers, is set in the verse serif**. No handwriting faces anywhere.
- **Dates use forward slashes, m/d/yy** (`7/8/91`, `12/6/26`).
- Only the **tally marks** are hand-drawn (slightly irregular strokes). Tallies are notation, not text.

## Sources of truth
Real cards `/workspace/mockups/ref/`; Chris Brauns, "The System I Use for Long Term Scripture Memorization" (2015), `ref-blog/` (July 1991 tally sheet, review card front/back).

## Principles
1. **One card, one action.** Primary action is a single full-width ink button; the one secondary is a plain text link.
2. **No verdict until the verse is finished.** Listening shows only the card front and a hairline "Listening". The back (verse) and verdict appear after the user taps Finished.
3. **Sober verdicts.** "Word for word." / "One word differs." in serif italic. No icons, stamps, green or red. A pass is marked with the italic verdict “Word for word.” (no tally on the card); a miss says “Not tallied.” Tallies live only on the pad.
4. **The card is the object.** 5:3 ratio on front and back (the flip happens in place), 2px corners, a faint paper tone, a 1px edge with a top highlight, and three stack lips. Flat: no dog-ear, no grain, no drop shadows beyond 3px blur (14px in dark).
5. **Typography carries the identity.** Cardo (scholarly old-style serif) + Libre Franklin 13px tracked small caps (weight 500, tracking .10–.12em, muted ink) for nav, counts and buttons; italic for verdicts; lining tabular figures for every date and number.
6. **Everything else is automatic.** Three settings, ever.

## Notation rules (no exceptions)
- Dates `m/d/yy`, forward slash, no leading zeros, serif (e.g. `7/8/91`, `12/6/26`).
- Tallies appear only on the legal pad, never on the review card (front, back, or pass state).
- Tally groups of five = four uprights + one diagonal; partial groups are uprights only. Hand-drawn jitter allowed.
- Forbidden: check marks, bullet dots, circled X, colored marks, percentages, streak counters, progress pips/dashes (use "1 of 4").
- **Pad (the only place tallies appear):** reference in small caps + verse written out; under it two dated rows as on the 1991 sheet (row 1: day 1 (25), day 3 (15), day 5 (5); row 2: day 2 (20), day 4 (10)); every line sits on a 24px rule.
- **Card front:** written date (`m/d/yy`) and bare card number (no “No.”) top-right; reference centered. No tallies on the card (front or back). **Back:** reference small caps over a muted rust header rule, verse on ruled lines.

## Do / Don't
| Do | Don't |
| --- | --- |
| Serif for every date, number and verse | Handwriting fonts, mixed date styles |
| Navy ink button, tracked small-caps label | Pills, icons-only controls, multiple primaries |
| Footnote the missed word (underline + superscript) | Red circles, stamps, strikethrough walls |
| Keep the card where it is when it flips | Navigate to a "result page" |
| Dark = dim lamp: ground goes dark, card stays paper | Invert the card to dark-on-light-text |
| Settings as one more card | Toggles that look like iOS switches |

## Settings (the only two)
Double-check near misses (On/Off) · New verses each day (stepper, default 1). Footer: "Everything else is automatic." Sync is not a setting.

**Build note (sm-v26-notecard):** the app has no "new verses each day" feature to back that stepper (verses are added by hand and start the 5-day sequence at once), so the build shows **Sound (On/Off)** in the second slot until Chris decides. Sync, account and every other setting live under Advanced.

## Rubric (0-5 each, 40 total; quote the element behind any score < 4)
1 Reads as a real index card / legal pad, not a form · 2 Serious academic gravity, zero cuteness · 3 One obvious action per state · 4 Nothing judges before the verse is finished · 5 Tally/date notation exactly matches the 2015 blog · 6 Minimal settings/chrome · 7 Distinctive, would not pass as a template · 8 Readable at arm's length, light and dark.
Ship bar: >= 36, no criterion below 3, criteria 4 and 5 must be 5.

## Loop
Generate 2-3 sub-variants from tokens only (`src/build_r2.py`) -> screenshot 390x844 @2x (`shoot.js`) -> harsh rubric by a different model -> compare sheets (`src/compare_r2.py`) -> fix round on the leader -> update tokens.json, this file, `design-log/round-N.md`.
