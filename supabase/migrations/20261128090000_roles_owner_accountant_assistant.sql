-- Staff roles: owner, accountant, front_desk, assistant, teacher (CLAUDE.md "Roles and data access").
-- The former "admin" role is retired: existing admin memberships become owners (decision of 2026-11-28).
-- The table keeps its name, memberships, so the deployed app keeps working; it is the "members" table.
--
--  owner       everything in the center, and the only role that manages the center, branches and staff
--  accountant  everything in the center (money, reports, catalog), but not staff or branches
--  front_desk  students, balances, today's sessions, payments in their own shift
--  assistant   only the classes of the teachers they are linked to (assistant_teachers); paid/owes only
--  teacher     their own classes, attendance and statement

alter table public.memberships drop constraint memberships_role_check;
update public.memberships set role = 'owner' where role = 'admin';
alter table public.memberships add constraint memberships_role_check
  check (role in ('owner', 'accountant', 'front_desk', 'assistant', 'teacher'));

alter table public.invitations drop constraint invitations_role_check;
update public.invitations set role = 'accountant' where role = 'admin';
alter table public.invitations add constraint invitations_role_check
  check (role in ('accountant', 'front_desk', 'assistant', 'teacher'));

-- The caller's role in a center, or null when not a member.
create function public.member_role(p_center uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select m.role from public.memberships m where m.center_id = p_center and m.user_id = auth.uid();
$$;
revoke all on function public.member_role(uuid) from public, anon;
grant execute on function public.member_role(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Policies that named "admin": the center and its branches are managed by owners only.
-- ---------------------------------------------------------------------------
drop policy centers_update on public.centers;
create policy centers_update on public.centers
  for update to authenticated
  using (public.has_center_role(id, array['owner']))
  with check (public.has_center_role(id, array['owner']));

drop policy branches_insert on public.branches;
drop policy branches_update on public.branches;
drop policy branches_delete on public.branches;
create policy branches_insert on public.branches
  for insert to authenticated with check (public.has_center_role(center_id, array['owner']));
create policy branches_update on public.branches
  for update to authenticated
  using (public.has_center_role(center_id, array['owner']))
  with check (public.has_center_role(center_id, array['owner']));
create policy branches_delete on public.branches
  for delete to authenticated using (public.has_center_role(center_id, array['owner']));

drop policy students_insert on public.students;
drop policy students_update on public.students;
create policy students_insert on public.students
  for insert to authenticated
  with check (public.has_center_role(center_id, array['owner', 'accountant', 'front_desk']));
create policy students_update on public.students
  for update to authenticated
  using (public.has_center_role(center_id, array['owner', 'accountant', 'front_desk']))
  with check (public.has_center_role(center_id, array['owner', 'accountant', 'front_desk']));

-- ---------------------------------------------------------------------------
-- Invitations: owners invite and revoke; the role list comes from the check constraint.
-- ---------------------------------------------------------------------------
drop policy invitations_select on public.invitations;
create policy invitations_select on public.invitations
  for select to authenticated using (public.has_center_role(center_id, array['owner']));

create or replace function public.invite_member(p_center uuid, p_email text, p_role text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_token uuid;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;
  if not public.has_center_role(p_center, array['owner']) then
    raise exception 'You do not have permission to invite staff' using errcode = '42501';
  end if;
  if (select count(*) from public.invitations i
       where i.center_id = p_center and i.created_at > now() - interval '1 day') >= 30 then
    raise exception 'Too many invitations today' using errcode = '54000';
  end if;
  insert into public.invitations (center_id, email, role, invited_by)
  values (p_center, v_email, p_role, auth.uid())
  returning token into v_token;
  return v_token;
end;
$$;

create or replace function public.revoke_invitation(p_invitation uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_center uuid;
begin
  select center_id into v_center from public.invitations where id = p_invitation;
  if v_center is null or not public.has_center_role(v_center, array['owner']) then
    raise exception 'Invitation not found' using errcode = '42501';
  end if;
  update public.invitations set revoked_at = now()
   where id = p_invitation and accepted_at is null and revoked_at is null;
end;
$$;
