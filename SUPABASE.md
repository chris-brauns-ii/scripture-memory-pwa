# Supabase backend (sm-v20)

Project `jlljeasdgilcuikwrjfx` · `https://jlljeasdgilcuikwrjfx.supabase.co`. The app ships only the **publishable** key (safe in the browser; row-level security does the guarding). Never put the service_role key in this repo.

## One-time dashboard setup (needed for the emailed 6-digit code)

The app signs in with an emailed code (`verifyOtp`), so the sign-in works inside the home-screen app (a link would open Safari instead). Supabase's default email templates contain only a link. In **Authentication > Emails > Templates**, change BOTH of these so the body contains `{{ .Token }}`:

* **Magic Link** (used when the account already exists)
* **Confirm signup** (used the very first time for a new email)

Suggested body for both:

```html
<h2>Your Scripture Memory code</h2>
<p>Enter this code in the app:</p>
<p style="font-size:28px;letter-spacing:6px"><b>{{ .Token }}</b></p>
<p>It expires in one hour. If you did not ask for it, ignore this email.</p>
<p style="color:#666">Link instead of a code: <a href="{{ .ConfirmationURL }}">sign in in this browser</a></p>
```

(The link line is the fallback: it works once the URL settings below are set, but it signs in the browser it opens in, not the home-screen app.)

In **Authentication > URL Configuration**:

* Site URL: `https://chris-brauns-ii.github.io/scripture-memory-pwa/`
* Redirect URLs: add `https://chris-brauns-ii.github.io/scripture-memory-pwa/` and `https://chris-brauns-ii.github.io/scripture-memory-pwa/**`

Then, once you have signed in on a device, optionally switch off **Authentication > Sign In / Providers > Allow new users to sign up**: your account keeps working and strangers cannot create accounts.

Supabase's built-in mail sender is limited (a few emails per hour, and only to addresses on your Supabase team). That is plenty for one person; add custom SMTP under Authentication > SMTP Settings if you ever need more.

## Tables (all row-level-security protected)

| table | purpose | access |
| --- | --- | --- |
| `public.verses` | the verse list (id like `lib-psalm-49-5`, card_number, reference, text, translation, memorized, notes) | authenticated: select |
| `public.attempts` | one row per recite attempt: `id` (deterministic uuid), `user_id`, `verse_id`, `mode`, `recognized_text`, `graded_correct`, `audio_clip_url` (storage path), `details` (the full debug record), `created_at` | owner: select, insert |
| `public.card_state` | card progress per device-independent card: `(user_id, card_id)` primary key, `state` jsonb (the whole card), `updated_at` (last write wins) | owner: select, insert, update |
| storage bucket `attempt-audio` (private) | clips at `<user id>/<attempt id>.<webm\|m4a\|...>` | owner folder: insert, select |

`public.card_state` was created with:

```sql
create table public.card_state (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  card_id text not null,
  state jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, card_id)
);
alter table public.card_state enable row level security;
create policy "card_state select own" on public.card_state for select to authenticated using ((select auth.uid()) = user_id);
create policy "card_state insert own" on public.card_state for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "card_state update own" on public.card_state for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
```

## How sync behaves

* **Signed out / offline**: the app is unchanged. Nothing leaves the device.
* **Attempts**: once an attempt record is 90 seconds old (so word overrides have settled) it is uploaded: clip first (`attempt-audio/<uid>/<uuid>.<ext>`), then the row (`ON CONFLICT DO NOTHING`). The row id is derived from the user id and the on-device record id, so a retry can never duplicate. Failures retry with 30 s, 60 s, ... (max 1 h) backoff; the queue survives restarts. Attempts recorded before first sign-in are backfilled. Demo-mode attempts never upload. Attempts on custom cards (not in `public.verses`) upload with `verse_id` null.
* **Progress**: each card has a last-changed time kept on the device; on every sync the newer side wins per card (ties go to the server). A never-touched library card is not uploaded. A new device downloads progress it does not have. Deleting a custom card is synced as a tombstone.
* **Verses**: when signed in the app reads `public.verses` (cached on the device, bundled `library-verses.js` is the offline fallback). Add or fix a verse with SQL and every signed-in device picks it up on its next sync; schedule and history are never touched. A verse with id `lib-foo` that already exists on the device is updated in place (ref, text, translation, notes, card number).

## Queries for the maintainer

```sql
-- latest attempts with clip path
select created_at, mode, graded_correct, recognized_text, audio_clip_url, details->>'ref' as ref
from public.attempts order by created_at desc limit 50;

-- fix or add a verse (picked up on next sync, no deploy)
update public.verses set text = '...' where id = 'lib-psalm-49-5';
insert into public.verses (id, card_number, reference, text, translation, memorized) values ('lib-john-1-1', 196, 'John 1:1', '...', 'ESV', '2026-12-05');
```

Clips are in the private bucket: create a signed URL (`createSignedUrl`) or download with the service role from a trusted place; the browser can only read its own folder.

## Tests

`npm test` (pure logic: queue, idempotency, merge, verses) and `node tests/e2e-cloud.js` (two headless devices against the live project; needs a throw-away confirmed test user, see the header of that file).
