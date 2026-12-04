# Design direction: Garden (sm-v9)

Process: Hallmark skill (Nutlope/hallmark v2.0.0). Theme dealt from Garden / Manifesto / Formwork; Garden was
approved as a mockup, then shipped. Manifesto (dark protest poster) was too close to the previous Vespers look;
Formwork (industrial concrete) didn't fit a quiet recitation tool.

## Subject / audience / job
A Christian memorizing Scripture aloud with a spaced schedule (Chris Brauns's system). Used in short, quiet
moments, mostly on a phone. Primary job: get into a focused recitation with the verse hidden, get honest
feedback, leave.

## Tokens (Garden)
- Paper        oklch(95.8% 0.024 90)  oat page
- Paper 2      oklch(93.2% 0.028 90)  wells
- Ink          oklch(23% 0.050 152)   deep green
- Ink 2        oklch(38% 0.040 152)   secondary text
- Rule / Rule 2  hairlines
- Accent       oklch(46% 0.135 142)   leaf green, on the primary action, the current stage, and the current tab only
- Accent ink   oklch(97% 0.012 95)    text on the accent
- Error        oklch(52% 0.19 27)     miss marks and fail copy

Type: Vollkorn 600 (OFL, self-hosted) for the wordmark, book, and verse cite (old-style figures on the big cite;
lining/tabular on path counts and day pips). Hanken Grotesk 400/500 (OFL) for UI, sentence case, untracked.
Newsreader 400 (OFL) for verse text. No paper grain. No italic or faux-bold Vollkorn.

Radius: pills on controls, 4px on wells. Surfaces are paper or a tint, never bordered glass cards. The tab bar
is a full-width hairline bar, not a floating pill.

## Layout
```
Today                         Session (full screen)
┌─────────────────────┐       ┌─────────────────────┐
│ Scripture    4 Dec  │       │ Close     New Verses│
│ Philippians         │       │ Philippians         │
│ 2:3                 │       │ 2:3                 │
│ Block day 5 of 5    │       │ Block day 5 of 5    │
│ 1 2 3 4 5           │       │ 1 2 3 4 5   ////    │
│ New Verses        1 │       │ Recite from memory  │
│ Daily             0 │       │ [ Tap to recite ]   │
│ Long Term         0 │       │ Hint  Type  Skip    │
│ [ Begin ]           │       └─────────────────────┘
│ Today Verses Progress Settings  (hairline bar)
```

Progress keeps the live tally-mark history: dated rows, ink strokes in groups of five, a circled X in the error
token for misses.

Behavior is unchanged from sm-v8: live New Verses tallies, no result panel on a block pass, compact block fail,
no percent lines, review pass check then auto-advance, review miss word-diff with tap-to-override.
