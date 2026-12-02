-- Profiles: admin = everything; writer = everything except the Admin section and
-- Settings; reader = reads agreements, accounts and dashboards.
-- Playbooks are edited in Settings, so only admins may change them. Assigning
-- an existing playbook to an account (account_playbooks) stays with writers.

drop policy if exists profile_write_insert on public.playbooks;
drop policy if exists profile_write_update on public.playbooks;
drop policy if exists profile_write_delete on public.playbooks;
drop policy if exists profile_admin_insert on public.playbooks;
drop policy if exists profile_admin_update on public.playbooks;
drop policy if exists profile_admin_delete on public.playbooks;

create policy profile_admin_insert on public.playbooks as restrictive for insert to authenticated
  with check (public.is_admin_profile());
create policy profile_admin_update on public.playbooks as restrictive for update to authenticated
  using (public.is_admin_profile()) with check (public.is_admin_profile());
create policy profile_admin_delete on public.playbooks as restrictive for delete to authenticated
  using (public.is_admin_profile());
