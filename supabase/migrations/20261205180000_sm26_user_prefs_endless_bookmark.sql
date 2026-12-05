-- sm-v26: endless-mode bookmark shared between devices (applied to project jlljeasdgilcuikwrjfx on 2026-12-05)
create table if not exists public.user_prefs (
  user_id uuid primary key references auth.users(id) on delete cascade,
  endless_resume jsonb,
  updated_at timestamptz not null default now()
);
comment on table public.user_prefs is 'Per-user app preferences synced across devices (sm-v26: endless-mode bookmark). Newest updated_at wins.';
alter table public.user_prefs enable row level security;
create policy "user_prefs select own" on public.user_prefs for select to authenticated using ((select auth.uid()) = user_id);
create policy "user_prefs insert own" on public.user_prefs for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "user_prefs update own" on public.user_prefs for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
revoke all on public.user_prefs from anon;
grant select, insert, update on public.user_prefs to authenticated;
