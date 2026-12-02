-- 016: richer tasks.
--   1. Priority, "in progress" (started_at, status stays 'open' so every
--      automation that looks for open tasks keeps working), a checklist and
--      recurrence for tasks people create themselves.
--   2. Recurring tasks roll forward when done.
--   3. Comments on tasks, with a notification for the people involved.
-- Run once: supabase db query --linked -f supabase/sql/016_tasks_v2.sql

-- 1. Columns ------------------------------------------------------------------
alter table public.tasks add column if not exists priority text not null default 'normal';
alter table public.tasks drop constraint if exists tasks_priority_check;
alter table public.tasks add constraint tasks_priority_check check (priority in ('low', 'normal', 'high'));
alter table public.tasks add column if not exists started_at timestamptz;
-- [{ "text": "...", "done": false }]
alter table public.tasks add column if not exists checklist jsonb not null default '[]'::jsonb;
-- 'weekly', 'monthly', 'quarterly', 'yearly' ... (see recurrence_interval); '' = once.
alter table public.tasks add column if not exists recurrence text not null default '';

-- 2. Recurring tasks ------------------------------------------------------------
create or replace function public.tasks_recur()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  step interval := public.recurrence_interval(coalesce(new.recurrence, ''));
  next_due date;
begin
  begin
    -- Obligation tasks recur through their obligation (obligations_recur).
    if new.status = 'done' and old.status is distinct from 'done'
       and step is not null and new.obligation_id is null then
      next_due := (coalesce(new.due_date, current_date) + step)::date;
      if not exists (select 1 from public.tasks t
                     where t.tenant_id = new.tenant_id and t.title = new.title
                       and t.agreement_id is not distinct from new.agreement_id
                       and t.due_date = next_due) then
        insert into public.tasks (tenant_id, title, details, task_type, due_date, assignee_email, agreement_id, account_id,
                                  source, auto_kind, created_by, priority, checklist, recurrence)
        values (new.tenant_id, new.title, new.details, new.task_type, next_due, new.assignee_email, new.agreement_id,
                new.account_id, new.source, new.auto_kind, new.created_by, new.priority,
                coalesce((select jsonb_agg(jsonb_set(item, '{done}', 'false'::jsonb))
                          from jsonb_array_elements(case when jsonb_typeof(new.checklist) = 'array' then new.checklist else '[]'::jsonb end) item),
                         '[]'::jsonb),
                new.recurrence);
      end if;
    end if;
  exception when others then
    raise warning 'tasks_recur failed for %: %', new.id, sqlerrm;
  end;
  return new;
end;
$$;

drop trigger if exists tasks_recur on public.tasks;
create trigger tasks_recur
  after update of status on public.tasks
  for each row execute function public.tasks_recur();

-- 3. Comments -----------------------------------------------------------------
create table if not exists public.task_comments (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  task_id uuid not null references public.tasks(id) on delete cascade,
  author_email text not null,
  body text not null check (length(trim(body)) > 0 and length(body) <= 4000),
  created_at timestamptz not null default now()
);
create index if not exists task_comments_task on public.task_comments (task_id, created_at);

alter table public.task_comments enable row level security;
revoke all on public.task_comments from anon;

drop policy if exists task_comments_read on public.task_comments;
create policy task_comments_read on public.task_comments for select to authenticated
  using (tenant_id = public.current_tenant_id());
drop policy if exists task_comments_insert on public.task_comments;
create policy task_comments_insert on public.task_comments for insert to authenticated
  with check (tenant_id = public.current_tenant_id() and public.is_writer()
              and author_email = lower(auth.jwt() ->> 'email')
              and exists (select 1 from public.tasks t where t.id = task_id and t.tenant_id = public.current_tenant_id()));
drop policy if exists task_comments_delete on public.task_comments;
create policy task_comments_delete on public.task_comments for delete to authenticated
  using (tenant_id = public.current_tenant_id() and author_email = lower(auth.jwt() ->> 'email'));

-- The assignee (or the creator, for a task with no assignee) and the creator
-- hear about a comment, except the one who wrote it.
create or replace function public.task_comments_notify()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  t record;
  who text;
begin
  begin
    select id, tenant_id, title, assignee_email, created_by into t from public.tasks where id = new.task_id;
    if not found then
      return new;
    end if;
    for who in
      select distinct lower(e) from unnest(array[coalesce(nullif(t.assignee_email, ''), t.created_by), t.created_by]) e
      where e is not null and e like '%@%' and lower(e) <> lower(new.author_email)
    loop
      perform public.notify(t.tenant_id, who, 'task', 'Comment on: ' || coalesce(t.title, ''),
        new.author_email || ': ' || left(new.body, 300), '/dashboard/tasks?task=' || t.id);
    end loop;
  exception when others then
    raise warning 'task_comments_notify failed for %: %', new.id, sqlerrm;
  end;
  return new;
end;
$$;

drop trigger if exists task_comments_notify on public.task_comments;
create trigger task_comments_notify
  after insert on public.task_comments
  for each row execute function public.task_comments_notify();
