create table if not exists public.mcp_access_keys (
  id bigint generated always as identity primary key,
  key_hash text not null unique,
  label text not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);
alter table public.mcp_access_keys enable row level security;
revoke all on public.mcp_access_keys from anon, authenticated;
comment on table public.mcp_access_keys is 'SHA-256 hashes of secrets for the mcp Edge Function (service role only; RLS on, no policies). Each key is scoped to one user_id.';

create table if not exists public.mcp_logs (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  user_id uuid not null references auth.users(id) on delete cascade,
  session_id text,
  event_type text not null,
  tool_name text,
  input_params jsonb,
  response_summary jsonb,
  error text,
  latency_ms integer
);
alter table public.mcp_logs enable row level security;
revoke all on public.mcp_logs from anon, authenticated;
grant select on public.mcp_logs to authenticated;
create policy "mcp_logs select own" on public.mcp_logs for select to authenticated using ((select auth.uid()) = user_id);
create index if not exists mcp_logs_user_created_idx on public.mcp_logs (user_id, created_at desc);
create index if not exists mcp_logs_session_idx on public.mcp_logs (session_id);
comment on table public.mcp_logs is 'Structured interaction log written by the mcp Edge Function (service role). Owner can read own rows.';
