# Design direction: "Vespers"

Process: Anthropic `frontend-design` skill (anthropics/skills @ 6e83444) – plan, review the plan against the brief
and against generic defaults, then build; then Impeccable audit/critique/polish + `impeccable detect`.

## Subject / audience / job
A Christian memorizing Scripture aloud with a spaced schedule (Chris Brauns's system). Used in short, quiet
moments, often at night or first thing in the morning, mostly on a phone. Primary job: get into a calm, focused
recitation with the verse hidden, get honest feedback, leave. Mood reference: Hallow-style devotional apps
(dark, calm, premium, session-like). Not copying: no name, logo, palette or art.

What public sources say about that genre (researched; I could only read text descriptions, not view the screenshots):
dark mode; deep navy / purple night backdrops; clean modern type, a premium "wellness app" feel; full-screen focused
"player" sessions with a personal intention overlaid; four-icon bottom tab bar; faceless illustrated figures; tactile feedback
and smooth transitions. Critics note it can feel sterile and pressures with streaks, so ours stays human and quiet.

## Tokens
Color (our own):
- Night ink   #0E0F2E  base sky, top
- Compline    #1B1A4A  mid sky
- Dusk plum   #3C2358  low sky
- Moonlight   #F2EDF8  text
- Mist        #B9B4D6  secondary text
- Lamp        #F4B98C  the one warm light: orb, primary button, current things (dark text #1A1030 on it)
- Lilac       #CFCBFF  focus ring and links
- Sage #9ADBB0 = right, Rose #F4A3A8 = wrong (always paired with a shape or word, never color alone)
The sky shifts with the clock (dawn / day / dusk / night), all four stay dark so contrast never changes.

Type: Newsreader (SIL OFL, self-hosted, optical-size axis kept) for scripture, references and headings;
Figtree (OFL, self-hosted) for UI. Scale 13 / 15 / 16 / 20 / 24 / 36 / 40 px, serif body gets 1.55 leading.
Radius is by role: hero 28, groups 20, rows 0 with hairlines, controls pill. Shadows are glows, not grey drops.

Layout: left-aligned Today and lists; the recite session is centered and full screen, bottom tab bar hidden.

```
Today                         Session (full screen)
┌─────────────────────┐       ┌─────────────────────┐
│ Scripture Memory  Thu│       │ ×     Philippians 2:3│
│ Good evening         │       │       Learning day 1 │
│ 3 verses ready       │       │        ○ ○ ○ ○ ○     │
│ ╭─────────────────╮  │       │   Recite from memory │
│ │ Philippians 2:3 │  │       │      ◉  (orb)        │
│ │ Learning day 1  │  │       │    Hint  Type  Skip  │
│ │ [ Begin ]       │  │       └─────────────────────┘
│ ╰─────────────────╯  │
│ Up next (hairline rows)│
│ This week ● ● ○ ● ...  │
│ [Today Verses Progress Settings] floating pill
```

## Plan review (against the brief and the generic AI defaults)
Defaults I caught in my first plan, and what I changed:
1. Hero = big streak number + small label + gradient: replaced with the verse reference set large in serif and a
   plain-language stage; streak is a quiet seven-day row, not a hero stat.
2. "Dark with one bright accent" (listed tell): the accent is not a neon. It is a single warm lamp light that also
   is the orb, so the colour has a job (it marks "where you act"). Sky variants keep it from being one flat navy.
3. Identical rounded cards everywhere: only the hero and settings groups are surfaces; lists are hairline rows;
   different radii by role; glow instead of the same grey shadow.
4. Tracked all-caps eyebrows, mono data labels, middle-dot meta strings, arrows: none used. Stages are sentence case.
5. Fade-and-slide entrances: none. Motion is limited to the orb breathing (the one memorable thing), the diff reveal
   after you recite, and press feedback. All stop under reduced motion.
6. Numbered markers: used only for the five-day sequence and the stage ladder, which really are sequences.

Spend boldness in one place: the orb. Everything else is quiet.
