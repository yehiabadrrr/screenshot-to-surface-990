-- Step 5: editable setup and a guided start (plan: docs/STEP-5-PLAN.md, approved 2026-11-29).
--
--  1. Center profile and setup presets: logo, default language, how students pay and how teachers are paid.
--  2. Members are deactivated, never deleted: a deactivated membership grants nothing, but every row that names the
--     person (ledger, shifts, attendance, device sessions) keeps its history. Owners change roles through
--     set_member_role, which keeps teacher and assistant links consistent.
--  3. Teacher pay "room rent": the teacher keeps their classes' collections, the center keeps rent per session.
--  4. Billing "term fee in installments": n monthly installments from the term's start, posted once each.
--  5. Extras (booklets, exam and registration fees) as chargeable items, charged through charge_extra.
--  6. center_progress for the first-day checklist.
--  7. Daily limits count only unused pairing codes and invitations.

-- ---------------------------------------------------------------------------
-- 1. Center profile and presets (owner only: policy centers_update)
-- ---------------------------------------------------------------------------
alter table public.centers
  add column logo_data text check (
    logo_data is null
    or (char_length(logo_data) <= 60000 and logo_data ~ '^data:image/(webp|png|jpeg);base64,[A-Za-z0-9+/=]+$')),
  add column default_lang text not null default 'ar' check (default_lang in ('ar', 'en')),
  add column preset_billing text check (preset_billing in ('per_session', 'monthly', 'package', 'term')),
  add column preset_pay text check (preset_pay in ('percentage', 'per_present_student', 'per_session', 'room_rent')),
  add column setup_done_at timestamptz;
grant update (logo_data, default_lang, preset_billing, preset_pay, setup_done_at) on table public.centers to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Members: deactivate, never delete
-- ---------------------------------------------------------------------------
alter table public.memberships
  add column deactivated_at timestamptz,
  add column deactivated_by uuid references auth.users (id) on delete set null;

-- No direct deletes or role updates through the API: deactivate_member and set_member_role below.
drop policy memberships_delete on public.memberships;
drop policy memberships_update on public.memberships;
revoke delete, update on table public.memberships from authenticated;

-- Every access helper ignores deactivated memberships (bodies as before, plus deactivated_at is null).
create or replace function public.is_center_member(p_center uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.memberships m
    where m.center_id = p_center and m.user_id = auth.uid() and m.deactivated_at is null
  );
$$;

create or replace function public.has_center_role(p_center uuid, p_roles text[])
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.memberships m
    where m.center_id = p_center and m.user_id = auth.uid() and m.role = any (p_roles) and m.deactivated_at is null
  );
$$;

create or replace function public.member_role(p_center uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select m.role from public.memberships m
   where m.center_id = p_center and m.user_id = auth.uid() and m.deactivated_at is null;
$$;

create or replace function public.is_device_caller()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.memberships m
                  where m.user_id = auth.uid() and m.is_device and m.deactivated_at is null);
$$;

create or replace function public.acting_uid()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select case
    when not public.is_device_caller() then auth.uid()
    else (
      select ds.member_user_id
        from public.device_sessions ds
        join public.memberships p on p.center_id = ds.center_id and p.user_id = ds.member_user_id
       where ds.device_user_id = auth.uid() and ds.ended_at is null and ds.expires_at > now()
         and not p.is_device and p.role in ('owner', 'accountant', 'front_desk') and p.deactivated_at is null
       limit 1)
  end;
$$;

create or replace function public.device_staff(p_center uuid)
returns table (user_id uuid, name text, role text)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not exists (select 1 from public.memberships m
                  where m.center_id = p_center and m.user_id = auth.uid() and m.is_device and m.deactivated_at is null) then
    raise exception 'This is not a front-desk device of this center' using errcode = '42501';
  end if;
  return query
    select m.user_id, coalesce(nullif(public.member_display_name(m.user_id), ''), 'Staff'), m.role
      from public.memberships m
      join public.staff_pins p on p.center_id = m.center_id and p.user_id = m.user_id
     where m.center_id = p_center and not m.is_device and m.role in ('owner', 'accountant', 'front_desk')
       and m.deactivated_at is null
     order by 2;
end;
$$;

create or replace function public.switch_staff(p_center uuid, p_user uuid, p_pin text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pin public.staff_pins%rowtype;
begin
  if not exists (select 1 from public.memberships m
                  where m.center_id = p_center and m.user_id = auth.uid() and m.is_device and m.deactivated_at is null) then
    raise exception 'This is not a front-desk device of this center' using errcode = '42501';
  end if;
  select p.* into v_pin
    from public.staff_pins p
    join public.memberships m on m.center_id = p.center_id and m.user_id = p.user_id
   where p.center_id = p_center and p.user_id = p_user
     and not m.is_device and m.role in ('owner', 'accountant', 'front_desk') and m.deactivated_at is null
   for update of p;
  if v_pin.user_id is null then
    return jsonb_build_object('ok', false, 'reason', 'no_pin');
  end if;
  if v_pin.locked_until is not null and v_pin.locked_until > now() then
    return jsonb_build_object('ok', false, 'reason', 'locked', 'locked_until', v_pin.locked_until);
  end if;
  if p_pin is null or public.pin_digest(v_pin.pin_salt, p_pin) <> v_pin.pin_hash then
    if v_pin.failed_count + 1 >= 5 then
      update public.staff_pins set failed_count = 0, locked_until = now() + interval '15 minutes'
       where center_id = p_center and user_id = p_user;
      return jsonb_build_object('ok', false, 'reason', 'locked', 'locked_until', now() + interval '15 minutes');
    end if;
    update public.staff_pins set failed_count = failed_count + 1, locked_until = null
     where center_id = p_center and user_id = p_user;
    return jsonb_build_object('ok', false, 'reason', 'wrong_pin', 'attempts_left', 4 - v_pin.failed_count);
  end if;
  update public.staff_pins set failed_count = 0, locked_until = null where center_id = p_center and user_id = p_user;
  update public.device_sessions set ended_at = now() where device_user_id = auth.uid() and ended_at is null;
  insert into public.device_sessions (center_id, device_user_id, member_user_id)
  values (p_center, auth.uid(), p_user);
  return jsonb_build_object('ok', true, 'user_id', p_user, 'name', public.member_display_name(p_user));
end;
$$;

create or replace function public.device_active_person()
returns table (user_id uuid, name text, role text, expires_at timestamptz)
language sql
stable
security definer
set search_path = public
as $$
  select ds.member_user_id, public.member_display_name(ds.member_user_id), p.role, ds.expires_at
    from public.device_sessions ds
    join public.memberships p on p.center_id = ds.center_id and p.user_id = ds.member_user_id
   where ds.device_user_id = auth.uid() and ds.ended_at is null and ds.expires_at > now()
     and p.deactivated_at is null
     and public.acting_uid() = ds.member_user_id;
$$;

create or replace function public.can_see_teacher(p_teacher uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
      from public.teachers t
      join public.memberships m on m.center_id = t.center_id and m.user_id = auth.uid() and m.deactivated_at is null
     where t.id = p_teacher
       and (m.role in ('owner', 'accountant', 'front_desk')
            or (m.role = 'teacher' and t.user_id = auth.uid())
            or (m.role = 'assistant' and exists (
                  select 1 from public.assistant_teachers a where a.user_id = auth.uid() and a.teacher_id = t.id)))
  );
$$;

create or replace function public.can_see_class(p_class uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
      from public.classes c
      join public.memberships m on m.center_id = c.center_id and m.user_id = auth.uid() and m.deactivated_at is null
     where c.id = p_class
       and (m.role in ('owner', 'accountant', 'front_desk')
            or (m.role in ('teacher', 'assistant') and (
                  (c.teacher_id is not null and public.can_see_teacher(c.teacher_id))
                  or exists (select 1 from public.sessions s
                              where s.class_id = c.id and s.teacher_id is not null and public.can_see_teacher(s.teacher_id)))))
  );
$$;

create or replace function public.can_mark_session(p_class uuid, p_date date, p_teacher uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
      from public.classes c
      join public.memberships m on m.center_id = c.center_id and m.user_id = auth.uid() and m.deactivated_at is null
     where c.id = p_class
       and (m.role in ('owner', 'accountant')
            or (m.role = 'front_desk' and p_date = public.cairo_today())
            or (m.role in ('teacher', 'assistant') and p_teacher is not null and public.can_see_teacher(p_teacher)))
  );
$$;

create or replace function public.can_see_student(p_student uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
      from public.students s
      join public.memberships m on m.center_id = s.center_id and m.user_id = auth.uid() and m.deactivated_at is null
     where s.id = p_student
       and (m.role in ('owner', 'accountant', 'front_desk')
            or (m.role in ('teacher', 'assistant') and (
                  exists (select 1 from public.enrollments e
                           where e.student_id = s.id and e.status = 'active' and public.can_see_class(e.class_id))
                  or exists (select 1 from public.attendance a
                              where a.student_id = s.id and public.can_see_session(a.session_id)))))
  );
$$;

-- A center always keeps an active owner (API callers; functions check it themselves).
create or replace function public.memberships_keep_an_owner()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user = 'authenticated'
     and old.role = 'owner' and old.deactivated_at is null
     and (tg_op = 'DELETE' or new.role <> 'owner' or new.deactivated_at is not null)
     and not exists (select 1 from public.memberships m
                      where m.center_id = old.center_id and m.role = 'owner' and m.deactivated_at is null
                        and m.id <> old.id) then
    raise exception 'A center must keep at least one owner' using errcode = '23514';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;
drop trigger memberships_keep_an_owner on public.memberships;
create trigger memberships_keep_an_owner
  before update of role, deactivated_at or delete on public.memberships
  for each row execute function public.memberships_keep_an_owner();

-- The owner (from their own account) acting on another person of the center.
create function public.require_owner_for(p_center uuid, p_user uuid)
returns public.memberships
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_member public.memberships%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;
  if public.is_device_caller() or not public.has_center_role(p_center, array['owner']) then
    raise exception 'Only the owner can manage staff' using errcode = '42501';
  end if;
  if p_user = auth.uid() then
    raise exception 'You cannot change your own access' using errcode = '42501';
  end if;
  select * into v_member from public.memberships where center_id = p_center and user_id = p_user;
  if v_member.id is null then
    raise exception 'Member not found' using errcode = '42501';
  end if;
  return v_member;
end;
$$;

-- Deactivates a person or a device: they keep their history and lose all access. Their device sessions end.
create function public.deactivate_member(p_center uuid, p_user uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_member public.memberships%rowtype := public.require_owner_for(p_center, p_user);
begin
  if v_member.deactivated_at is not null then
    return;
  end if;
  if v_member.role = 'owner' and not exists (
    select 1 from public.memberships m
     where m.center_id = p_center and m.role = 'owner' and m.deactivated_at is null and m.id <> v_member.id) then
    raise exception 'A center must keep at least one owner' using errcode = '23514';
  end if;
  update public.memberships set deactivated_at = now(), deactivated_by = auth.uid() where id = v_member.id;
  update public.device_sessions set ended_at = now()
   where center_id = p_center and ended_at is null and (member_user_id = p_user or device_user_id = p_user);
end;
$$;

create function public.reactivate_member(p_center uuid, p_user uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_member public.memberships%rowtype := public.require_owner_for(p_center, p_user);
begin
  update public.memberships set deactivated_at = null, deactivated_by = null where id = v_member.id;
end;
$$;

-- Changes a person's role between accountant, front desk, teacher and assistant. Owners and devices keep theirs.
-- Teacher: links the given teacher record (which must have no other account). Assistant: links the given teacher.
-- Leaving teacher or assistant removes those links; teachers and assistants have no PIN.
create function public.set_member_role(p_center uuid, p_user uuid, p_role text, p_teacher uuid default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_member public.memberships%rowtype := public.require_owner_for(p_center, p_user);
  v_teacher public.teachers%rowtype;
begin
  if p_role is null or p_role not in ('accountant', 'front_desk', 'teacher', 'assistant') then
    raise exception 'Choose a staff role' using errcode = '22023';
  end if;
  if v_member.is_device then
    raise exception 'A front-desk device keeps the front desk role' using errcode = '22023';
  end if;
  if v_member.role = 'owner' then
    raise exception 'An owner keeps the owner role' using errcode = '22023';
  end if;
  if v_member.deactivated_at is not null then
    raise exception 'Reactivate this person first' using errcode = '22023';
  end if;
  if p_role in ('teacher', 'assistant') then
    select * into v_teacher from public.teachers where id = p_teacher and center_id = p_center;
    if v_teacher.id is null then
      raise exception 'Choose the teacher' using errcode = '22023';
    end if;
    if p_role = 'teacher' and v_teacher.user_id is not null and v_teacher.user_id <> p_user then
      raise exception 'This teacher already has an account' using errcode = '23505';
    end if;
  end if;

  if v_member.role = 'teacher' then
    update public.teachers set user_id = null where center_id = p_center and user_id = p_user;
  elsif v_member.role = 'assistant' then
    delete from public.assistant_teachers where center_id = p_center and user_id = p_user;
  end if;
  update public.memberships set role = p_role where id = v_member.id;
  if p_role = 'teacher' then
    update public.teachers set user_id = p_user where id = v_teacher.id;
  elsif p_role = 'assistant' then
    insert into public.assistant_teachers (center_id, user_id, teacher_id, created_by)
    values (p_center, p_user, v_teacher.id, auth.uid());
  end if;
  if p_role in ('teacher', 'assistant') then
    delete from public.staff_pins where center_id = p_center and user_id = p_user;
    update public.device_sessions set ended_at = now()
     where center_id = p_center and member_user_id = p_user and ended_at is null;
  end if;
end;
$$;

-- Joining by invitation reactivates a former (deactivated) member with the invited role.
create or replace function public.join_from_invitation(p_inv public.invitations, p_user uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_inv.role = 'teacher' and exists (
    select 1 from public.teachers t where t.id = p_inv.teacher_id and t.user_id is not null and t.user_id <> p_user
  ) then
    raise exception 'This teacher already has an account' using errcode = '23505';
  end if;
  if exists (select 1 from public.memberships m
              where m.center_id = p_inv.center_id and m.user_id = p_user and m.deactivated_at is not null) then
    update public.teachers set user_id = null where center_id = p_inv.center_id and user_id = p_user;
    delete from public.assistant_teachers where center_id = p_inv.center_id and user_id = p_user;
    update public.memberships set role = p_inv.role, deactivated_at = null, deactivated_by = null
     where center_id = p_inv.center_id and user_id = p_user;
  else
    insert into public.memberships (center_id, user_id, role) values (p_inv.center_id, p_user, p_inv.role);
  end if;
  if p_inv.role = 'teacher' then
    update public.teachers set user_id = p_user where id = p_inv.teacher_id and center_id = p_inv.center_id;
  elsif p_inv.role = 'assistant' then
    insert into public.assistant_teachers (center_id, user_id, teacher_id, created_by)
    values (p_inv.center_id, p_user, p_inv.teacher_id, coalesce(p_inv.approved_by, p_inv.invited_by))
    on conflict (user_id, teacher_id) do nothing;
  end if;
end;
$$;

create or replace function public.accept_invitation(p_token uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_phone text;
  v_inv public.invitations%rowtype;
begin
  if v_user is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;
  if public.is_anonymous_caller() then
    raise exception 'Sign in with your phone number to accept an invitation' using errcode = '42501';
  end if;
  select case when nullif(u.phone, '') is not null and u.phone_confirmed_at is not null
              then regexp_replace(u.phone, '^\+?20', '0') end
    into v_phone from auth.users u where u.id = v_user;
  select * into v_inv from public.invitations where token = p_token for update;
  if v_inv.id is null or v_inv.revoked_at is not null or v_inv.rejected_at is not null
     or v_inv.accepted_at is not null or v_inv.expires_at < now() then
    raise exception 'This invitation is no longer valid' using errcode = '22023';
  end if;
  if v_inv.phone is not null and v_phone is not null and v_phone <> v_inv.phone then
    raise exception 'This invitation was sent to a different phone number' using errcode = '42501';
  end if;
  if exists (select 1 from public.memberships m
              where m.center_id = v_inv.center_id and m.user_id = v_user and m.deactivated_at is null) then
    raise exception 'You are already a member of this center' using errcode = '23505';
  end if;
  update public.invitations set accepted_at = now(), accepted_by = v_user where id = v_inv.id;
  if v_inv.needs_approval then
    return jsonb_build_object('status', 'pending_approval', 'center_id', v_inv.center_id);
  end if;
  perform public.join_from_invitation(v_inv, v_user);
  return jsonb_build_object('status', 'joined', 'center_id', v_inv.center_id);
end;
$$;

create or replace function public.approve_invitation(p_invitation uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_inv public.invitations%rowtype;
begin
  select * into v_inv from public.invitations where id = p_invitation for update;
  if v_inv.id is null or not public.has_center_role(v_inv.center_id, array['owner']) or public.is_device_caller() then
    raise exception 'Invitation not found' using errcode = '42501';
  end if;
  if not v_inv.needs_approval or v_inv.accepted_by is null or v_inv.approved_at is not null
     or v_inv.rejected_at is not null or v_inv.revoked_at is not null then
    raise exception 'Nothing to approve' using errcode = '55000';
  end if;
  update public.invitations set approved_at = now(), approved_by = auth.uid() where id = v_inv.id
  returning * into v_inv;
  if not exists (select 1 from public.memberships m where m.center_id = v_inv.center_id
                    and m.user_id = v_inv.accepted_by and m.deactivated_at is null) then
    perform public.join_from_invitation(v_inv, v_inv.accepted_by);
  end if;
end;
$$;

-- Owner: everyone in the center, deactivated people and devices included.
drop function public.center_staff(uuid);
create function public.center_staff(p_center uuid)
returns table (
  user_id uuid, role text, name text, phone text, is_device boolean, device_label text, has_pin boolean,
  teacher_names text[], teacher_ids uuid[], joined_at timestamptz, deactivated_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  select m.user_id, m.role, public.member_display_name(m.user_id),
         (select regexp_replace(u.phone, '^\+?20', '0') from auth.users u where u.id = m.user_id and nullif(u.phone, '') is not null),
         m.is_device, m.device_label,
         exists (select 1 from public.staff_pins p where p.center_id = m.center_id and p.user_id = m.user_id),
         coalesce(array(select t.name from public.teachers t where t.center_id = m.center_id and t.user_id = m.user_id
                         union all
                        select t.name from public.assistant_teachers a join public.teachers t on t.id = a.teacher_id
                         where a.center_id = m.center_id and a.user_id = m.user_id), '{}'),
         coalesce(array(select t.id from public.teachers t where t.center_id = m.center_id and t.user_id = m.user_id
                         union all
                        select a.teacher_id from public.assistant_teachers a
                         where a.center_id = m.center_id and a.user_id = m.user_id), '{}'),
         m.created_at, m.deactivated_at
    from public.memberships m
   where m.center_id = p_center
     and not public.is_device_caller()
     and public.has_center_role(p_center, array['owner'])
   order by m.deactivated_at is not null, m.is_device, m.created_at;
$$;

-- ---------------------------------------------------------------------------
-- 3. Teacher pay: room rent; several subjects per teacher
-- ---------------------------------------------------------------------------
alter table public.teacher_pay_rules drop constraint teacher_pay_rules_kind_check;
alter table public.teacher_pay_rules add constraint teacher_pay_rules_kind_check
  check (kind in ('percentage', 'per_present_student', 'per_session', 'fixed_monthly', 'room_rent'));
-- Subjects are one text, separated by "،" or ",".
alter table public.teachers drop constraint teachers_subject_check;
alter table public.teachers add constraint teachers_subject_check check (char_length(subject) <= 200);

-- Payables: as 20261128130000, plus room rent.
create or replace view public.teacher_payables_monthly as
  with taught as (
    select s.center_id, s.class_id, s.teacher_id, date_trunc('month', s.session_date)::date as month,
           count(*) as sessions
      from public.sessions s
     where s.status = 'approved' and s.teacher_id is not null
     group by s.center_id, s.class_id, s.teacher_id, date_trunc('month', s.session_date)
  ),
  class_collections as (
    select e.center_id, e.class_id, date_trunc('month', e.business_date)::date as month,
           sum(case when e.type = 'reversal' then -e.amount_piastres else e.amount_piastres end) as piastres
      from public.ledger_entries e
      left join public.ledger_entries o on o.id = e.reverses_entry_id
     where e.class_id is not null and coalesce(o.type, e.type) = 'payment'
     group by e.center_id, e.class_id, date_trunc('month', e.business_date)
  ),
  collection_shares as (
    select cc.center_id, coalesce(t.teacher_id, c.teacher_id) as teacher_id, cc.month,
           cc.piastres::numeric * coalesce(t.sessions::numeric / sum(t.sessions) over (partition by cc.class_id, cc.month), 1)
             as share
      from class_collections cc
      join public.classes c on c.id = cc.class_id
      left join taught t on t.class_id = cc.class_id and t.month = cc.month
  ),
  activity as (
    select center_id, teacher_id, month from taught
    union
    select center_id, teacher_id, month from collection_shares where teacher_id is not null
    union
    select e.center_id, e.teacher_id, e.payout_month from public.ledger_entries e where e.type = 'teacher_payout'
    union
    select t.center_id, t.id, m::date
      from public.teachers t
      join public.teacher_pay_rules r on r.teacher_id = t.id and r.kind = 'fixed_monthly'
      cross join lateral generate_series(
        date_trunc('month', r.effective_from),
        case when t.active then date_trunc('month', public.cairo_today()::timestamp)
             else date_trunc('month', t.updated_at at time zone 'Africa/Cairo') end,
        interval '1 month') as m
  ),
  months as (
    select a.center_id, a.teacher_id, a.month, (a.month + interval '1 month - 1 day')::date as month_end
      from activity a
     where public.has_center_role(a.center_id, array['owner', 'accountant']) or public.is_my_teacher(a.teacher_id)
  ),
  inputs as (
    select m.*,
           coalesce((select sum(t.sessions) from taught t where t.teacher_id = m.teacher_id and t.month = m.month), 0)::integer
             as sessions_held,
           (select count(*) from public.attendance a join public.sessions s on s.id = a.session_id
             where s.teacher_id = m.teacher_id and s.status = 'approved' and a.status = 'present'
               and s.session_date between m.month and m.month_end)::integer as present_students,
           coalesce((select sum(cs.share) from collection_shares cs
                      where cs.teacher_id = m.teacher_id and cs.month = m.month), 0) as collections_share,
           (select coalesce(sum(case when e.type = 'reversal' then -e.amount_piastres else e.amount_piastres end), 0)
              from public.ledger_entries e
              left join public.ledger_entries o on o.id = e.reverses_entry_id
             where coalesce(o.teacher_id, e.teacher_id) = m.teacher_id
               and coalesce(o.type, e.type) = 'teacher_payout'
               and coalesce(o.payout_month, e.payout_month) = m.month)::bigint as paid_piastres,
           r.kind as pay_kind, r.amount_piastres as pay_amount_piastres, r.percent as pay_percent
      from months m
      left join lateral (
        select r.kind, r.amount_piastres, r.percent from public.teacher_pay_rules r
         where r.teacher_id = m.teacher_id and r.effective_from <= m.month_end
         order by r.effective_from desc limit 1
      ) r on true
  )
  select center_id, teacher_id, month, sessions_held, present_students,
         round(collections_share)::bigint as collections_piastres,
         pay_kind, pay_amount_piastres, pay_percent, payable_piastres, paid_piastres,
         payable_piastres - paid_piastres as outstanding_piastres
    from (
      select i.*,
             round(case i.pay_kind
                     when 'percentage' then i.pay_percent / 100 * i.collections_share
                     when 'per_session' then i.pay_amount_piastres::numeric * i.sessions_held
                     when 'per_present_student' then i.pay_amount_piastres::numeric * i.present_students
                     when 'fixed_monthly' then i.pay_amount_piastres::numeric
                     -- Room rent: the teacher keeps their collections, the center keeps rent per session taught.
                     -- Not clamped: a negative payable is rent the teacher owes the center.
                     when 'room_rent' then i.collections_share - i.pay_amount_piastres::numeric * i.sessions_held
                     else 0 end)::bigint as payable_piastres
        from inputs i
    ) x;

-- ---------------------------------------------------------------------------
-- 4. Term fee in installments
-- ---------------------------------------------------------------------------
do $$
declare
  r record;
begin
  for r in select c.conrelid::regclass as tbl, c.conname
             from pg_constraint c
            where c.contype = 'c' and c.conrelid in ('public.classes'::regclass, 'public.enrollments'::regclass)
              and pg_get_constraintdef(c.oid) like '%rule_kind%'
  loop
    execute format('alter table %s drop constraint %I', r.tbl, r.conname);
  end loop;
end;
$$;

alter table public.classes
  add column term_price_piastres bigint check (term_price_piastres is null or term_price_piastres > 0),
  add column term_installments integer check (term_installments is null or term_installments between 1 and 12),
  add constraint classes_rule_kind_check check (rule_kind in ('monthly', 'per_session', 'package', 'term')),
  add constraint classes_rule_complete check (
    (rule_kind = 'monthly' and fee_piastres is not null)
    or (rule_kind = 'per_session' and session_rate_piastres is not null)
    or (rule_kind = 'package' and package_sessions is not null and package_price_piastres is not null)
    or (rule_kind = 'term' and term_price_piastres is not null and term_installments is not null));

alter table public.enrollments
  add column term_price_piastres bigint check (term_price_piastres is null or term_price_piastres > 0),
  add column term_installments integer check (term_installments is null or term_installments between 1 and 12),
  -- First day of the term whose installments this enrollment pays: the start, or the day its rule became a term
  -- fee. Null when the effective rule is not a term fee. Maintained by triggers; never client-writable.
  add column term_from date,
  add constraint enrollments_rule_kind_check
    check (rule_kind is null or rule_kind in ('monthly', 'per_session', 'package', 'term')),
  add constraint enrollments_rule_complete check (
    rule_kind is null
    or (rule_kind = 'monthly' and fee_piastres is not null)
    or (rule_kind = 'per_session' and session_rate_piastres is not null and charge_no_show is not null)
    or (rule_kind = 'package' and package_sessions is not null and package_price_piastres is not null and count_no_show is not null)
    or (rule_kind = 'term' and term_price_piastres is not null and term_installments is not null));

grant insert (term_price_piastres, term_installments) on table public.classes to authenticated;
grant update (term_price_piastres, term_installments) on table public.classes to authenticated;
grant insert (term_price_piastres, term_installments) on table public.enrollments to authenticated;
grant update (term_price_piastres, term_installments) on table public.enrollments to authenticated;

-- Attendance bills nothing on a term fee (as monthly). Same as 20261128120000 plus 'term'.
create or replace function public.session_outcome(p_rule public.billing_rule, p_status text, p_remaining integer,
  p_overage_count integer, out kind text, out amount_piastres bigint, out overage boolean)
language plpgsql
immutable
set search_path = public
as $$
begin
  kind := 'none';
  amount_piastres := 0;
  overage := false;
  if p_status is null or p_rule.kind in ('monthly', 'term') or p_status = 'excused' then
    return;
  end if;
  if p_rule.kind = 'per_session' then
    if p_status = 'present' or p_rule.charge_no_show then
      kind := 'invoice';
      amount_piastres := p_rule.session_rate_piastres;
    end if;
    return;
  end if;
  if p_status = 'present' or p_rule.count_no_show then
    if p_remaining > 0 then
      kind := 'package_use';
    else
      kind := 'invoice';
      overage := true;
      amount_piastres := public.package_session_piastres(p_rule.package_price_piastres, p_rule.package_sessions,
                                                        p_overage_count);
    end if;
  end if;
end;
$$;

-- Installment k (1-based) of n: floor(price / n), the last takes the remainder. Mirrors termInstallmentPiastres().
create function public.term_installment_piastres(p_price bigint, p_installments integer, p_k integer)
returns bigint
language sql
immutable
set search_path = public
as $$
  select case when p_k = p_installments
              then p_price - (p_price / p_installments) * (p_installments - 1)
              else p_price / p_installments end;
$$;

-- The effective rule's kind of an enrollment row and its class.
create function public.enrollment_rule_kind(p_rule_kind text, p_class uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(p_rule_kind, (select c.rule_kind from public.classes c where c.id = p_class));
$$;

create function public.enrollments_term_from()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_is_term boolean := public.enrollment_rule_kind(new.rule_kind, new.class_id) = 'term';
begin
  if tg_op = 'INSERT' then
    new.term_from := case when v_is_term then new.started_on end;
  elsif not v_is_term then
    new.term_from := null;
  elsif public.enrollment_rule_kind(old.rule_kind, old.class_id) is distinct from 'term' then
    new.term_from := greatest(new.started_on, public.cairo_today());
  end if;
  return new;
end;
$$;
create trigger enrollments_term_from before insert or update of rule_kind on public.enrollments
  for each row execute function public.enrollments_term_from();

-- A class that becomes (or stops being) a term fee starts (or stops) the term of enrollments without an override.
create function public.classes_term_from()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.rule_kind = 'term' and old.rule_kind <> 'term' then
    update public.enrollments set term_from = greatest(started_on, public.cairo_today())
     where class_id = new.id and rule_kind is null and status = 'active';
  elsif new.rule_kind <> 'term' and old.rule_kind = 'term' then
    update public.enrollments set term_from = null where class_id = new.id and rule_kind is null;
  end if;
  return new;
end;
$$;
create trigger classes_term_from after update of rule_kind on public.classes
  for each row execute function public.classes_term_from();

alter table public.ledger_entries
  -- On a term-fee installment: the enrollment and the installment number.
  add column enrollment_id uuid,
  add column installment_no smallint check (installment_no is null or installment_no between 1 and 12),
  -- On an extra's invoice: the item charged.
  add column extra_id uuid,
  add constraint ledger_entries_enrollment_fk foreign key (enrollment_id, center_id)
    references public.enrollments (id, center_id),
  add constraint ledger_entries_installment check (
    installment_no is null or (type = 'invoice' and enrollment_id is not null)),
  add constraint ledger_entries_extra check (extra_id is null or type = 'invoice');
create unique index ledger_installment_idx on public.ledger_entries (enrollment_id, installment_no)
  where installment_no is not null;

-- Posts the installments of one enrollment that are due on or before p_today and not posted yet, dated p_today
-- (the day they are posted, so a closed month never changes). Internal; returns how many were posted.
create function public.post_installments_for(p_enrollment uuid, p_today date)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_e public.enrollments%rowtype;
  v_class public.classes%rowtype;
  v_price bigint;
  v_n integer;
  v_k integer;
  v_id uuid;
  v_count integer := 0;
begin
  select * into v_e from public.enrollments where id = p_enrollment;
  if v_e.id is null or v_e.status <> 'active' or v_e.term_from is null then
    return 0;
  end if;
  select * into v_class from public.classes where id = v_e.class_id;
  if v_e.rule_kind = 'term' then
    v_price := v_e.term_price_piastres;
    v_n := v_e.term_installments;
  elsif v_e.rule_kind is null and v_class.rule_kind = 'term' then
    v_price := v_class.term_price_piastres;
    v_n := v_class.term_installments;
  else
    return 0;
  end if;
  for v_k in 1 .. v_n loop
    exit when (v_e.term_from + make_interval(months => v_k - 1))::date > p_today;
    v_id := null;
    insert into public.ledger_entries (center_id, type, student_id, class_id, branch_id, business_date, amount_piastres,
      enrollment_id, installment_no, note, created_by)
    values (v_e.center_id, 'invoice', v_e.student_id, v_e.class_id, v_class.branch_id, p_today,
      public.term_installment_piastres(v_price, v_n, v_k), v_e.id, v_k,
      'Term fee · installment ' || v_k || ' of ' || v_n || ' · due '
        || to_char((v_e.term_from + make_interval(months => v_k - 1))::date, 'YYYY-MM-DD'), null)
    on conflict (enrollment_id, installment_no) where installment_no is not null do nothing
    returning id into v_id;
    if v_id is not null then
      v_count := v_count + 1;
    end if;
  end loop;
  return v_count;
end;
$$;

-- Joining a term-fee class posts the installments due so far (the first one on a start of today).
create function public.enrollments_post_installments()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(current_setting('markazly.skip_auto_invoice', true), '') <> 'on' and new.term_from is not null then
    perform public.post_installments_for(new.id, public.cairo_today());
  end if;
  return new;
end;
$$;
create trigger enrollments_post_installments after insert or update of rule_kind on public.enrollments
  for each row execute function public.enrollments_post_installments();

-- Catch-up for the whole center: the console calls it when it opens (nothing runs on a schedule yet).
-- Owner, accountant and front desk, or the system (no signed-in user).
create function public.post_due_installments(p_center uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_enrollment uuid;
  v_count integer := 0;
begin
  if auth.uid() is not null and not public.has_center_role(p_center, array['owner', 'accountant', 'front_desk']) then
    raise exception 'You do not have permission to post fees' using errcode = '42501';
  end if;
  for v_enrollment in
    select e.id from public.enrollments e
     where e.center_id = p_center and e.status = 'active' and e.term_from is not null and e.term_from <= public.cairo_today()
  loop
    v_count := v_count + public.post_installments_for(v_enrollment, public.cairo_today());
  end loop;
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Extras: booklets, exam fees, registration fees
-- ---------------------------------------------------------------------------
create table public.extras (
  id uuid primary key default gen_random_uuid(),
  center_id uuid not null references public.centers (id) on delete cascade,
  kind text not null check (kind in ('booklet', 'exam_fee', 'registration_fee', 'other')),
  name text not null check (char_length(btrim(name)) between 2 and 80),
  price_piastres bigint not null check (price_piastres > 0 and price_piastres <= 100000000),
  -- Optional: the class a booklet or exam belongs to (its branch is used for the charge).
  class_id uuid,
  active boolean not null default true,
  created_by uuid default public.acting_uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, center_id),
  foreign key (class_id, center_id) references public.classes (id, center_id)
);
create index extras_center_idx on public.extras (center_id, active);
create trigger extras_touch_updated_at before update on public.extras
  for each row execute function public.touch_updated_at();

alter table public.ledger_entries add constraint ledger_entries_extra_fk foreign key (extra_id, center_id)
  references public.extras (id, center_id);

alter table public.extras enable row level security;
-- Prices: owner, accountant and front desk read; owner and accountant manage. Never deleted (deactivate).
create policy extras_select on public.extras for select to authenticated
  using (public.has_center_role(center_id, array['owner', 'accountant', 'front_desk']));
create policy extras_insert on public.extras for insert to authenticated
  with check (public.has_center_role(center_id, array['owner', 'accountant']));
create policy extras_update on public.extras for update to authenticated
  using (public.has_center_role(center_id, array['owner', 'accountant']))
  with check (public.has_center_role(center_id, array['owner', 'accountant']));
revoke all on table public.extras from public, anon, authenticated;
grant select on table public.extras to authenticated;
grant insert (id, center_id, kind, name, price_piastres, class_id, active) on table public.extras to authenticated;
grant update (kind, name, price_piastres, class_id, active) on table public.extras to authenticated;

-- Charges an extra to a student: one invoice of price × quantity, dated today. p_id is the idempotency key and the
-- entry's id: the same key returns the same entry; a key reused for something else is refused.
create function public.charge_extra(p_id uuid, p_center uuid, p_student uuid, p_extra uuid, p_quantity integer default 1)
returns public.ledger_entries
language plpgsql
security definer
set search_path = public
as $$
declare
  v_entry public.ledger_entries%rowtype;
  v_extra public.extras%rowtype;
  v_branch uuid;
begin
  if p_id is null then
    raise exception 'A request key is required' using errcode = '22023';
  end if;
  if not public.has_center_role(p_center, array['owner', 'accountant', 'front_desk']) then
    raise exception 'You do not have permission to charge extras' using errcode = '42501';
  end if;
  select * into v_entry from public.ledger_entries where id = p_id;
  if v_entry.id is not null then
    if v_entry.center_id = p_center and v_entry.type = 'invoice' and v_entry.extra_id = p_extra
       and v_entry.student_id = p_student then
      return v_entry;
    end if;
    raise exception 'This request key was already used for another entry' using errcode = '23505';
  end if;
  if p_quantity is null or p_quantity < 1 or p_quantity > 20 then
    raise exception 'Quantity must be between 1 and 20' using errcode = '22023';
  end if;
  select * into v_extra from public.extras where id = p_extra and center_id = p_center;
  if v_extra.id is null then
    raise exception 'Item not found' using errcode = '42501';
  end if;
  if not v_extra.active then
    raise exception 'This item is no longer offered' using errcode = '22023';
  end if;
  if v_extra.class_id is not null then
    select c.branch_id into v_branch from public.classes c where c.id = v_extra.class_id;
  end if;
  if v_branch is null then
    select s.branch_id into v_branch from public.students s where s.id = p_student and s.center_id = p_center;
  end if;
  if not exists (select 1 from public.students s where s.id = p_student and s.center_id = p_center) then
    raise exception 'Student not found' using errcode = '42501';
  end if;
  begin
    insert into public.ledger_entries (id, center_id, type, student_id, class_id, branch_id, amount_piastres, extra_id, note)
    values (p_id, p_center, 'invoice', p_student, v_extra.class_id, v_branch, v_extra.price_piastres * p_quantity, v_extra.id,
      left(v_extra.name || case when p_quantity > 1 then ' × ' || p_quantity else '' end, 300))
    returning * into v_entry;
  exception when unique_violation then
    select * into v_entry from public.ledger_entries where id = p_id;
    if v_entry.id is null or v_entry.extra_id is distinct from p_extra or v_entry.student_id <> p_student then
      raise;
    end if;
  end;
  return v_entry;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. First-day progress (center-level yes/no facts for any active member; no data)
-- ---------------------------------------------------------------------------
create function public.center_progress(p_center uuid)
returns table (
  setup_done boolean, has_teacher boolean, has_class boolean, has_student boolean, has_staff boolean,
  has_attendance boolean, has_payment boolean
)
language sql
stable
security definer
set search_path = public
as $$
  select (select c.setup_done_at is not null from public.centers c where c.id = p_center),
         exists (select 1 from public.teachers t where t.center_id = p_center),
         exists (select 1 from public.classes c where c.center_id = p_center),
         exists (select 1 from public.students s where s.center_id = p_center),
         exists (select 1 from public.memberships m where m.center_id = p_center and m.role <> 'owner')
           or exists (select 1 from public.invitations i where i.center_id = p_center),
         exists (select 1 from public.attendance a where a.center_id = p_center and a.status is not null),
         exists (select 1 from public.ledger_entries e where e.center_id = p_center and e.type = 'payment')
   where public.is_center_member(p_center);
$$;

-- ---------------------------------------------------------------------------
-- 7. Daily limits count only unused codes and invitations
-- ---------------------------------------------------------------------------
create or replace function public.create_device_pairing(p_center uuid, p_label text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_code text := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
begin
  if auth.uid() is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;
  if public.is_device_caller() or not public.has_center_role(p_center, array['owner']) then
    raise exception 'Only the owner can set up a front-desk device' using errcode = '42501';
  end if;
  -- Unclaimed codes are what someone could try to guess; a claimed code is a device the owner can deactivate.
  if (select count(*) from public.device_pairings d
       where d.center_id = p_center and d.claimed_at is null and d.created_at > now() - interval '1 day') >= 20 then
    raise exception 'Too many devices set up today' using errcode = '54000';
  end if;
  insert into public.device_pairings (center_id, code_hash, label)
  values (p_center, encode(sha256(convert_to(v_code, 'UTF8')), 'hex'),
          coalesce(nullif(btrim(p_label), ''), 'Front desk'));
  return v_code;
end;
$$;

create or replace function public.create_invitation(p_center uuid, p_role text, p_phone text, p_name text, p_teacher uuid default null)
returns table (id uuid, token uuid)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner boolean := public.has_center_role(p_center, array['owner']);
  v_needs_approval boolean := false;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;
  if public.is_device_caller() then
    raise exception 'Invite staff from your own account' using errcode = '42501';
  end if;
  if p_role is null or p_role not in ('accountant', 'front_desk', 'assistant', 'teacher') then
    raise exception 'Choose a staff role' using errcode = '22023';
  end if;
  if not v_owner then
    if p_role = 'assistant' and public.has_center_role(p_center, array['teacher'])
       and p_teacher is not null and public.is_my_teacher(p_teacher) then
      v_needs_approval := true;
    else
      raise exception 'You do not have permission to invite this person' using errcode = '42501';
    end if;
  end if;
  if p_role = 'teacher' and exists (select 1 from public.teachers t where t.id = p_teacher and t.user_id is not null) then
    raise exception 'This teacher already has an account' using errcode = '23505';
  end if;
  -- Only invitations nobody accepted count toward the daily limit.
  if (select count(*) from public.invitations i
       where i.center_id = p_center and i.accepted_at is null and i.created_at > now() - interval '1 day') >= 30 then
    raise exception 'Too many invitations today' using errcode = '54000';
  end if;
  return query
    insert into public.invitations (center_id, role, phone, display_name, teacher_id, needs_approval, invited_by)
    values (p_center, p_role, nullif(btrim(coalesce(p_phone, '')), ''), nullif(btrim(coalesce(p_name, '')), ''),
            p_teacher, v_needs_approval, auth.uid())
    returning invitations.id, invitations.token;
end;
$$;

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------
revoke all on function public.require_owner_for(uuid, uuid) from public, anon, authenticated;
revoke all on function public.deactivate_member(uuid, uuid) from public, anon;
revoke all on function public.reactivate_member(uuid, uuid) from public, anon;
revoke all on function public.set_member_role(uuid, uuid, text, uuid) from public, anon;
revoke all on function public.center_staff(uuid) from public, anon;
revoke all on function public.term_installment_piastres(bigint, integer, integer) from public, anon, authenticated;
revoke all on function public.enrollment_rule_kind(text, uuid) from public, anon, authenticated;
revoke all on function public.enrollments_term_from() from public, anon, authenticated;
revoke all on function public.classes_term_from() from public, anon, authenticated;
revoke all on function public.post_installments_for(uuid, date) from public, anon, authenticated;
revoke all on function public.enrollments_post_installments() from public, anon, authenticated;
revoke all on function public.post_due_installments(uuid) from public, anon;
revoke all on function public.charge_extra(uuid, uuid, uuid, uuid, integer) from public, anon;
revoke all on function public.center_progress(uuid) from public, anon;
grant execute on function public.deactivate_member(uuid, uuid) to authenticated;
grant execute on function public.reactivate_member(uuid, uuid) to authenticated;
grant execute on function public.set_member_role(uuid, uuid, text, uuid) to authenticated;
grant execute on function public.center_staff(uuid) to authenticated;
grant execute on function public.post_due_installments(uuid) to authenticated;
grant execute on function public.charge_extra(uuid, uuid, uuid, uuid, integer) to authenticated;
grant execute on function public.center_progress(uuid) to authenticated;
