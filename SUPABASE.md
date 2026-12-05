# Supabase backend (sm-v22)

Project `jlljeasdgilcuikwrjfx` · `https://jlljeasdgilcuikwrjfx.supabase.co`. The app ships only the **publishable** key (safe in the browser; row-level security does the guarding). Never put the service_role key in this repo.

## Sign-in (default link-only emails)

The dashboard will not let you edit email templates without custom SMTP, so the app is built for Supabase's default emails, which contain a link and no 6-digit code. Do not set up SMTP just to change that.

The Site URL and redirect URLs are already set:

* Site URL: `https://chris-brauns-ii.github.io/scripture-memory-pwa/`
* Redirect URLs: `https://chris-brauns-ii.github.io/scripture-memory-pwa/` and `https://chris-brauns-ii.github.io/scripture-memory-pwa/**`

### On the iPhone (home-screen app)

The home-screen app has its own storage, separate from Safari. Tapping the email link would sign in Safari, not the app.

1. Open the app (relaunch it once if it is still on an older version). The first screen is sign-in; nothing else is available until you are signed in. The first time you sign in on a device that already had verses or progress, that progress is kept and assigned to your account.
2. Enter your email and tap **Email me a link**.
3. Open the email in Mail. Long-press the sign-in link, copy it, and return to the app. Do not tap the link.
4. Paste it into **Paste the sign-in link** and tap **Sign in**.

The pasted URL is the default `{{ .ConfirmationURL }}`, which looks like `https://<project>.supabase.co/auth/v1/verify?token=...&type=signup|magiclink|email&redirect_to=...`. GoTrue uses that `token` query parameter as the token hash. The app calls `verifyOtp({ token_hash, type })` and tries the type from the URL, then `email`, then `magiclink` and `signup`. If you accidentally opened the link in a browser and copy the address bar after the redirect (`#access_token` / `#refresh_token`), paste that instead: the app calls `setSession`. A `?code=` URL is also accepted, but only if this same app requested the link (PKCE).

A 6-digit code field is still there in case a later email includes `{{ .Token }}`. Default emails do not.

### On the Mac (Chrome or Safari)

You can paste the link the same way. Or tap/click the link in the email: it opens the site and `detectSessionInUrl` signs in that browser. That signed-in browser is not the same as the iPhone home-screen app; paste the link there too if you want the app on the phone signed in.

### After you are signed in on both devices

Optionally switch off **Authentication > Sign In / Providers > Allow new users to sign up** so strangers cannot create accounts. Your account keeps working.

### Mailer limits

Supabase's built-in mailer allows only a few emails an hour, and only to addresses on your Supabase team. Wait at least a minute between requests, and do not tap "Send a new link" repeatedly. Custom SMTP is not required.

## Tables (all row-level-security protected)

| table | purpose | access |
| --- | --- | --- |
| `public.verses` | the verse list (id like `lib-psalm-49-5`, card_number, reference, text, translation, memorized, notes) | authenticated: select |
| `public.attempts` | one row per recite attempt: `id` (deterministic uuid), `user_id`, `verse_id`, `mode`, `recognized_text`, `graded_correct`, `audio_clip_url` (storage path), `details` (the full debug record), `created_at` | owner: select, insert |
| `public.card_state` | card progress per device-independent card: `(user_id, card_id)` primary key, `state` jsonb (the whole card), `updated_at` (last write wins) | owner: select, insert, update |
| `public.user_prefs` (sm-v26) | one row per user: `user_id` primary key, `endless_resume` jsonb `{cardId, finished, from, at}` (the Endless bookmark), `updated_at`. Migration: `supabase/migrations/20261205180000_sm26_user_prefs_endless_bookmark.sql` | owner: select, insert, update |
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

* **Signed out**: the app shows only the sign-in screen. Local data for that user stays on the device but is hidden until they sign in again. Sign-in is a pasted email link (or a 6-digit code if the email includes one).
* **Offline**: a cached session stays signed in. Sync resumes when the network is back. A failed refresh caused by the network does not sign you out.
* **Attempts**: once an attempt record is 90 seconds old (so word overrides have settled) it is uploaded: clip first (`attempt-audio/<uid>/<uuid>.<ext>`), then the row (`ON CONFLICT DO NOTHING`). The row id is derived from the user id and the on-device record id, so a retry can never duplicate. Failures retry with 30 s, 60 s, ... (max 1 h) backoff; the queue survives restarts. Attempts recorded before first sign-in are backfilled. Demo-mode attempts never upload. Attempts on custom cards (not in `public.verses`) upload with `verse_id` null.
* **Progress**: each card has a last-changed time kept on the device; on every sync the newer side wins per card (ties go to the server). A never-touched library card is not uploaded. A new device downloads progress it does not have. Deleting a custom card is synced as a tombstone.
* **Endless bookmark** (sm-v26): saved on the device with the time it last moved, and in `public.user_prefs`. It syncs on launch, sign-in, Sync now, coming back to the app (visibilitychange) and a couple of seconds after it changes. The newer side wins; the device copy is the offline fallback. An idle Endless session hops to a newer bookmark from the other device; stopping on a verse you did not recite never drags a newer bookmark back.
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

## Audio access for analysis (sm-v25): `clip-url` Edge Function

The maintainer bot fetches attempt clips without the service key. The function `clip-url` (source in `supabase/functions/clip-url/index.ts`, deployed with JWT verification off because it does its own check) accepts a shared secret in the `x-clip-secret` header. Only the SHA-256 hash of that secret is stored, in `public.clip_access_keys` (RLS on, no policies, no grants to anon/authenticated). The service role is used only inside the function. It returns short-lived signed URLs (60 s to 1 h, default 10 min) and never returns keys.

```
POST https://jlljeasdgilcuikwrjfx.supabase.co/functions/v1/clip-url
x-clip-secret: <secret>
{"list": {"since": "2026-12-05T05:00:00Z", "limit": 50}}   -> {"attempts": [{id, created_at, ref, mode, graded_correct, path}]}
{"attempt_id": "<uuid>", "expires_in": 120}                -> {"url", "path", "expires_in", "attempt"}
{"path": "<uid>/<file>.webm"}                              -> {"url", "path", "expires_in"}
```

To revoke: `delete from public.clip_access_keys;`. To rotate: insert the new hash, then delete the old row.
