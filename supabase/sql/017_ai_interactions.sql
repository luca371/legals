-- 017: AI audit trail. What each person asked the AI and what it answered
-- (Ask E, Draft Studio, quick add, reviews and suggestions), grouped by
-- conversation. Written only by Edge Functions with the service role: there is
-- no insert, update or delete policy, so nobody can forge or erase an entry
-- through the API. Admins read all of their organization's entries; everyone
-- else reads only their own.
-- Run once: supabase db query --linked -f supabase/sql/017_ai_interactions.sql

create table if not exists public.ai_interactions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  user_id uuid,
  actor_email text not null default '',
  fn text not null,                 -- the Edge Function: ask-ai, agent-draft ...
  session_id text,                  -- groups the turns of one conversation
  role text not null check (role in ('user', 'assistant', 'tool', 'error')),
  content text not null default '',
  subject_type text,
  subject_id text,
  input_tokens integer not null default 0,
  output_tokens integer not null default 0,
  created_at timestamptz not null default now()
);

create index if not exists ai_interactions_tenant_created on public.ai_interactions (tenant_id, created_at desc);
create index if not exists ai_interactions_session on public.ai_interactions (tenant_id, session_id, created_at);

alter table public.ai_interactions enable row level security;
revoke all on public.ai_interactions from anon;
revoke insert, update, delete on public.ai_interactions from authenticated;

drop policy if exists ai_interactions_read on public.ai_interactions;
create policy ai_interactions_read on public.ai_interactions for select to authenticated
  using (tenant_id = public.current_tenant_id() and (user_id = auth.uid() or public.is_admin_profile()));
