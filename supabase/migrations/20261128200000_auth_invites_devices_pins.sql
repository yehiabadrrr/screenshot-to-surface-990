-- Step 3: real staff sign-in (phone or email one-time codes, no passwords), invitations by link, shared
-- front-desk devices and 4-digit PINs, and "who did it" = the person who is switched in.
--
--  * Invitations are links (a single-use token), sent by WhatsApp click-to-chat. They are no longer tied to an
--    email address. If both the invitation and the accepting account carry a phone number, they must match.
--    Owners invite any staff role. A teacher may invite an assistant for themself; it waits for owner approval.
--  * A shared front-desk device is an anonymous Supabase user (no credentials) that an owner pairs with the
--    center. It always has front-desk access (memberships.is_device). Owners, accountants and front-desk staff
--    switch in on it with their own 4-digit PIN; only they can.
--  * public.acting_uid() is the person responsible for a write: the switched-in person on a device (null when
--    the device is locked), otherwise the signed-in user. Ledger entries, shifts, students, attendance marks
--    and attendance amendments record it. Role checks still use the caller's own membership, so a device never
--    has more than front-desk access, whoever is switched in.

-- ---------------------------------------------------------------------------
-- 1. Devices are front-desk memberships
-- ---------------------------------------------------------------------------
alter table public.memberships
  add column is_device boolean not null default false,
  add column device_label text check (device_label is null or char_length(btrim(device_label)) between 1 and 60),
  add constraint memberships_device_is_front_desk check (not is_device or role = 'front_desk'),
  add constraint memberships_device_label check (is_device = (device_label is not null));

-- True when the caller is a shared front-desk device.
create function public.is_device_caller()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.memberships m where m.user_id = auth.uid() and m.is_device);
$$;

-- True when the caller is an anonymous Supabase user (no phone and no email).
create function public.is_anonymous_caller()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select u.is_anonymous from auth.users u where u.id = auth.uid()), false);
$$;

-- ---------------------------------------------------------------------------
-- 2. PINs and device sessions
-- ---------------------------------------------------------------------------
-- One PIN per person per center. Clients have no access to this table at all; only the functions below.
create table public.staff_pins (
  center_id uuid not null,
  user_id uuid not null,
  pin_salt text not null,
  pin_hash text not null,
  failed_count integer not null default 0 check (failed_count between 0 and 5),
  locked_until timestamptz,
  updated_at timestamptz not null default now(),
  primary key (center_id, user_id),
  foreign key (center_id, user_id) references public.memberships (center_id, user_id) on delete cascade
);
alter table public.staff_pins enable row level security;
-- No policies: nothing is readable or writable through the API.
revoke all on table public.staff_pins from public, anon, authenticated;

-- Who is switched in on a device. At most one open session per device.
create table public.device_sessions (
  id uuid primary key default gen_random_uuid(),
  center_id uuid not null,
  device_user_id uuid not null,
  member_user_id uuid not null,
  started_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '12 hours',
  ended_at timestamptz,
  foreign key (center_id, device_user_id) references public.memberships (center_id, user_id) on delete cascade,
  foreign key (center_id, member_user_id) references public.memberships (center_id, user_id) on delete cascade
);
create unique index device_sessions_one_open_idx on public.device_sessions (device_user_id) where ended_at is null;
create index device_sessions_center_idx on public.device_sessions (center_id, started_at desc);
alter table public.device_sessions enable row level security;
-- The device sees its own sessions; owners and accountants see who used the center's devices.
create policy device_sessions_select on public.device_sessions for select to authenticated
  using (device_user_id = auth.uid() or public.has_center_role(center_id, array['owner', 'accountant']));
revoke all on table public.device_sessions from public, anon, authenticated;
grant select on table public.device_sessions to authenticated;

-- The person responsible for the current write. On a device: the switched-in person, still an eligible member,
-- or null while the device is locked. Everyone else: themself.
create function public.acting_uid()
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
         and not p.is_device and p.role in ('owner', 'accountant', 'front_desk')
       limit 1)
  end;
$$;

-- Writes from a locked device are refused: every change must name a person.
create function public.require_acting_person()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null and public.is_device_caller() and public.acting_uid() is null then
    raise exception 'Switch in with your PIN first' using errcode = '42501';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

-- Display name for "who did it": the name the person gave, else their email, else their phone.
create or replace function public.member_display_name(p_user uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select left(coalesce(nullif(btrim(u.raw_user_meta_data ->> 'full_name'), ''),
                       nullif(btrim(u.raw_user_meta_data ->> 'name'), ''),
                       nullif(u.email, ''),
                       case when nullif(u.phone, '') is not null
                            then regexp_replace(u.phone, '^\+?20', '0') end,
                       ''), 120)
    from auth.users u where u.id = p_user;
$$;

create function public.pin_digest(p_salt text, p_pin text)
returns text
language sql
immutable
set search_path = public
as $$
  select encode(sha256(convert_to(p_salt || ':' || p_pin, 'UTF8')), 'hex');
$$;

-- Sets (or changes) the caller's own PIN for a center. Only people who can work the front desk have one.
create function public.set_my_pin(p_center uuid, p_pin text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_salt text := gen_random_uuid()::text;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;
  if public.is_device_caller() or public.is_anonymous_caller() then
    raise exception 'Set your PIN from your own account' using errcode = '42501';
  end if;
  if not public.has_center_role(p_center, array['owner', 'accountant', 'front_desk']) then
    raise exception 'Only owners, accountants and front desk staff use a PIN' using errcode = '42501';
  end if;
  if p_pin is null or p_pin !~ '^[0-9]{4}$' then
    raise exception 'The PIN must be 4 digits' using errcode = '22023';
  end if;
  insert into public.staff_pins (center_id, user_id, pin_salt, pin_hash)
  values (p_center, auth.uid(), v_salt, public.pin_digest(v_salt, p_pin))
  on conflict (center_id, user_id) do update
    set pin_salt = excluded.pin_salt, pin_hash = excluded.pin_hash, failed_count = 0, locked_until = null,
        updated_at = now();
end;
$$;

create function public.has_my_pin(p_center uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.staff_pins p where p.center_id = p_center and p.user_id = auth.uid());
$$;

-- The people who can switch in on this device (names only).
create function public.device_staff(p_center uuid)
returns table (user_id uuid, name text, role text)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not exists (select 1 from public.memberships m
                  where m.center_id = p_center and m.user_id = auth.uid() and m.is_device) then
    raise exception 'This is not a front-desk device of this center' using errcode = '42501';
  end if;
  return query
    select m.user_id, coalesce(nullif(public.member_display_name(m.user_id), ''), 'Staff'), m.role
      from public.memberships m
      join public.staff_pins p on p.center_id = m.center_id and p.user_id = m.user_id
     where m.center_id = p_center and not m.is_device and m.role in ('owner', 'accountant', 'front_desk')
     order by 2;
end;
$$;

-- Switches a person in on the device with their PIN. Wrong PINs do not raise (that would undo the count);
-- they return {ok: false}. Five wrong PINs lock that person's PIN for 15 minutes.
create function public.switch_staff(p_center uuid, p_user uuid, p_pin text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pin public.staff_pins%rowtype;
begin
  if not exists (select 1 from public.memberships m
                  where m.center_id = p_center and m.user_id = auth.uid() and m.is_device) then
    raise exception 'This is not a front-desk device of this center' using errcode = '42501';
  end if;
  select p.* into v_pin
    from public.staff_pins p
    join public.memberships m on m.center_id = p.center_id and m.user_id = p.user_id
   where p.center_id = p_center and p.user_id = p_user
     and not m.is_device and m.role in ('owner', 'accountant', 'front_desk')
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

-- Locks the device: nobody is switched in until the next PIN.
create function public.lock_device()
returns void
language sql
security definer
set search_path = public
as $$
  update public.device_sessions set ended_at = now() where device_user_id = auth.uid() and ended_at is null;
$$;

-- Who is switched in on the calling device right now (no row when locked or not a device).
create function public.device_active_person()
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
     and public.acting_uid() = ds.member_user_id;
$$;

-- ---------------------------------------------------------------------------
-- 3. Pairing a device (the owner, then the device itself)
-- ---------------------------------------------------------------------------
create table public.device_pairings (
  id uuid primary key default gen_random_uuid(),
  center_id uuid not null references public.centers (id) on delete cascade,
  code_hash text not null unique,
  label text not null check (char_length(btrim(label)) between 1 and 60),
  created_by uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '10 minutes',
  claimed_at timestamptz,
  claimed_by uuid references auth.users (id) on delete set null
);
alter table public.device_pairings enable row level security;
-- No policies: pairing codes are handled only by the functions below.
revoke all on table public.device_pairings from public, anon, authenticated;

-- Owner: a one-time code (8 characters, 10 minutes) that the device uses to join as front desk.
create function public.create_device_pairing(p_center uuid, p_label text)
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
  if (select count(*) from public.device_pairings d
       where d.center_id = p_center and d.created_at > now() - interval '1 day') >= 20 then
    raise exception 'Too many devices set up today' using errcode = '54000';
  end if;
  insert into public.device_pairings (center_id, code_hash, label)
  values (p_center, encode(sha256(convert_to(v_code, 'UTF8')), 'hex'),
          coalesce(nullif(btrim(p_label), ''), 'Front desk'));
  return v_code;
end;
$$;

-- Device: joins the center with the code. The caller must be a fresh anonymous user.
create function public.claim_device(p_code text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pairing public.device_pairings%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;
  if not public.is_anonymous_caller() then
    raise exception 'Use a device session to claim a pairing code' using errcode = '42501';
  end if;
  if exists (select 1 from public.memberships m where m.user_id = auth.uid()) then
    raise exception 'This device is already set up' using errcode = '23505';
  end if;
  select * into v_pairing from public.device_pairings
   where code_hash = encode(sha256(convert_to(upper(btrim(coalesce(p_code, ''))), 'UTF8')), 'hex')
   for update;
  if v_pairing.id is null or v_pairing.claimed_at is not null or v_pairing.expires_at < now() then
    raise exception 'This code is no longer valid' using errcode = '22023';
  end if;
  insert into public.memberships (center_id, user_id, role, is_device, device_label)
  values (v_pairing.center_id, auth.uid(), 'front_desk', true, v_pairing.label);
  update public.device_pairings set claimed_at = now(), claimed_by = auth.uid() where id = v_pairing.id;
  return v_pairing.center_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Invitations by link
-- ---------------------------------------------------------------------------
drop function public.invite_member(uuid, text, text);
drop function public.accept_invitation(uuid);
drop index public.invitations_open_email_idx;
-- Email-bound invitations can no longer be accepted (that function is gone): close any still open.
update public.invitations set revoked_at = now() where accepted_at is null and revoked_at is null;

alter table public.invitations
  alter column email drop not null,
  add column phone text check (phone is null or phone ~ '^01[0125][0-9]{8}$'),
  add column display_name text check (display_name is null or char_length(btrim(display_name)) between 1 and 120),
  -- Teacher invitations: the teacher record the account will be linked to. Assistant invitations: the teacher
  -- the assistant works for.
  add column teacher_id uuid,
  -- Set when a teacher invites their own assistant: the owner must approve before the membership exists.
  add column needs_approval boolean not null default false,
  add column approved_at timestamptz,
  add column approved_by uuid references auth.users (id) on delete set null,
  add column rejected_at timestamptz,
  add constraint invitations_teacher_fk foreign key (teacher_id, center_id) references public.teachers (id, center_id)
    on delete cascade,
  -- Not valid: older email invitations (all closed above) have no teacher; every new row is checked.
  add constraint invitations_teacher_needed check ((role in ('teacher', 'assistant')) = (teacher_id is not null)) not valid,
  add constraint invitations_approval_only_assistants check (not needs_approval or role = 'assistant');

create unique index invitations_open_phone_idx on public.invitations (center_id, phone)
  where phone is not null and accepted_at is null and revoked_at is null and rejected_at is null;

drop policy invitations_select on public.invitations;
create policy invitations_select on public.invitations
  for select to authenticated
  using (public.has_center_role(center_id, array['owner'])
         or (invited_by = auth.uid() and public.has_center_role(center_id, array['teacher'])));

-- Owner: any staff role except owner. Teacher: an assistant for their own teacher record, pending approval.
create function public.create_invitation(p_center uuid, p_role text, p_phone text, p_name text, p_teacher uuid default null)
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
  if (select count(*) from public.invitations i
       where i.center_id = p_center and i.created_at > now() - interval '1 day') >= 30 then
    raise exception 'Too many invitations today' using errcode = '54000';
  end if;
  return query
    insert into public.invitations (center_id, role, phone, display_name, teacher_id, needs_approval, invited_by)
    values (p_center, p_role, nullif(btrim(coalesce(p_phone, '')), ''), nullif(btrim(coalesce(p_name, '')), ''),
            p_teacher, v_needs_approval, auth.uid())
    returning invitations.id, invitations.token;
end;
$$;

-- What an invitation is for, shown before accepting. Signed-in (non-device) callers only.
create function public.invitation_preview(p_token uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_inv public.invitations%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;
  select * into v_inv from public.invitations where token = p_token;
  if v_inv.id is null then
    return jsonb_build_object('state', 'not_found');
  end if;
  return jsonb_build_object(
    'center_name', (select c.name from public.centers c where c.id = v_inv.center_id),
    'role', v_inv.role,
    'display_name', v_inv.display_name,
    'teacher_name', (select t.name from public.teachers t where t.id = v_inv.teacher_id),
    'needs_approval', v_inv.needs_approval,
    'state', case
      when v_inv.revoked_at is not null or v_inv.rejected_at is not null then 'revoked'
      when v_inv.accepted_at is not null and v_inv.accepted_by = auth.uid() and v_inv.needs_approval
           and v_inv.approved_at is null then 'pending_approval'
      when v_inv.accepted_at is not null and v_inv.accepted_by = auth.uid() then 'joined'
      when v_inv.accepted_at is not null then 'used'
      when v_inv.expires_at < now() then 'expired'
      else 'open' end);
end;
$$;

-- Creates the membership an invitation grants, and its teacher / assistant link.
create function public.join_from_invitation(p_inv public.invitations, p_user uuid)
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
  insert into public.memberships (center_id, user_id, role) values (p_inv.center_id, p_user, p_inv.role);
  if p_inv.role = 'teacher' then
    update public.teachers set user_id = p_user where id = p_inv.teacher_id and center_id = p_inv.center_id;
  elsif p_inv.role = 'assistant' then
    insert into public.assistant_teachers (center_id, user_id, teacher_id, created_by)
    values (p_inv.center_id, p_user, p_inv.teacher_id, coalesce(p_inv.approved_by, p_inv.invited_by));
  end if;
end;
$$;

-- The invited person accepts. Single use; 7 days; phone must match when both sides have one.
create function public.accept_invitation(p_token uuid)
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
  if exists (select 1 from public.memberships m where m.center_id = v_inv.center_id and m.user_id = v_user) then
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

-- Owner: approves or rejects an assistant that a teacher invited and who has accepted.
create function public.approve_invitation(p_invitation uuid)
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
  if not exists (select 1 from public.memberships m where m.center_id = v_inv.center_id and m.user_id = v_inv.accepted_by) then
    perform public.join_from_invitation(v_inv, v_inv.accepted_by);
  end if;
end;
$$;

create function public.reject_invitation(p_invitation uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_center uuid;
begin
  select center_id into v_center from public.invitations where id = p_invitation;
  if v_center is null or not public.has_center_role(v_center, array['owner']) or public.is_device_caller() then
    raise exception 'Invitation not found' using errcode = '42501';
  end if;
  update public.invitations set rejected_at = now()
   where id = p_invitation and needs_approval and approved_at is null and rejected_at is null;
end;
$$;

-- Owner, or the teacher who sent it, withdraws an open invitation.
create or replace function public.revoke_invitation(p_invitation uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_inv public.invitations%rowtype;
begin
  select * into v_inv from public.invitations where id = p_invitation;
  if v_inv.id is null or public.is_device_caller()
     or not (public.has_center_role(v_inv.center_id, array['owner'])
             or (v_inv.invited_by = auth.uid() and public.has_center_role(v_inv.center_id, array['teacher']))) then
    raise exception 'Invitation not found' using errcode = '42501';
  end if;
  update public.invitations set revoked_at = now()
   where id = p_invitation and accepted_at is null and revoked_at is null;
end;
$$;

-- Owner (all) or teacher (their own): invitations with the names the client cannot read from auth.users.
create function public.list_invitations(p_center uuid)
returns table (
  id uuid, role text, phone text, display_name text, teacher_id uuid, teacher_name text, token uuid,
  needs_approval boolean, created_at timestamptz, expires_at timestamptz, accepted_at timestamptz,
  accepted_by_name text, approved_at timestamptz, rejected_at timestamptz, revoked_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  select i.id, i.role, i.phone, i.display_name, i.teacher_id, t.name, i.token, i.needs_approval, i.created_at,
         i.expires_at, i.accepted_at, case when i.accepted_by is not null then public.member_display_name(i.accepted_by) end,
         i.approved_at, i.rejected_at, i.revoked_at
    from public.invitations i
    left join public.teachers t on t.id = i.teacher_id
   where i.center_id = p_center
     and not public.is_device_caller()
     and (public.has_center_role(p_center, array['owner'])
          or (i.invited_by = auth.uid() and public.has_center_role(p_center, array['teacher'])))
   order by i.created_at desc;
$$;

-- Owner: everyone in the center, with names, phones, PIN status and teacher links.
create function public.center_staff(p_center uuid)
returns table (
  user_id uuid, role text, name text, phone text, is_device boolean, device_label text, has_pin boolean,
  teacher_names text[], joined_at timestamptz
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
         m.created_at
    from public.memberships m
   where m.center_id = p_center
     and not public.is_device_caller()
     and public.has_center_role(p_center, array['owner'])
   order by m.is_device, m.created_at;
$$;

-- ---------------------------------------------------------------------------
-- 5. Centers: devices and anonymous users cannot create one (otherwise unchanged)
-- ---------------------------------------------------------------------------
create or replace function public.create_center(p_name text, p_branches text[])
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_center uuid;
  v_branch text;
  v_count integer := 0;
begin
  if v_user is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;
  if public.is_anonymous_caller() then
    raise exception 'Sign in with your phone number to create a center' using errcode = '42501';
  end if;
  if p_name is null or char_length(btrim(p_name)) < 2 then
    raise exception 'Center name is required' using errcode = '22023';
  end if;
  if (select count(*) from public.centers c where c.created_by = v_user and c.created_at > now() - interval '1 day') >= 3 then
    raise exception 'Too many centers created today' using errcode = '54000';
  end if;
  if (select count(*) from public.memberships m where m.user_id = v_user and m.role = 'owner') >= 10 then
    raise exception 'Center limit reached' using errcode = '54000';
  end if;

  insert into public.centers (name, is_demo, created_by)
  values (btrim(p_name), false, v_user)
  returning id into v_center;

  foreach v_branch in array coalesce(p_branches, '{}'::text[]) loop
    if char_length(btrim(coalesce(v_branch, ''))) > 0 then
      insert into public.branches (center_id, name)
      values (v_center, btrim(v_branch))
      on conflict (center_id, name) do nothing;
      v_count := v_count + 1;
    end if;
  end loop;
  if v_count = 0 then
    raise exception 'At least one branch is required' using errcode = '22023';
  end if;

  insert into public.memberships (center_id, user_id, role) values (v_center, v_user, 'owner');
  return v_center;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Every write records the acting person
-- ---------------------------------------------------------------------------
alter table public.ledger_entries alter column created_by set default public.acting_uid();
alter table public.shifts alter column opened_by set default public.acting_uid();
alter table public.students alter column created_by set default public.acting_uid();
alter table public.attendance_amendments alter column amended_by set default public.acting_uid();

create trigger ledger_entries_acting_person before insert on public.ledger_entries
  for each row execute function public.require_acting_person();
create trigger shifts_acting_person before insert or update on public.shifts
  for each row execute function public.require_acting_person();
create trigger students_acting_person before insert or update on public.students
  for each row execute function public.require_acting_person();
create trigger attendance_acting_person before insert or update or delete on public.attendance
  for each row execute function public.require_acting_person();

-- Runs after attendance_prepare (trigger names fire in alphabetical order): the mark names the acting person.
create function public.attendance_stamp_actor()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null then
    new.marked_by := public.acting_uid();
  end if;
  return new;
end;
$$;
create trigger attendance_stamp_actor before insert or update on public.attendance
  for each row execute function public.attendance_stamp_actor();

create or replace function public.is_my_open_shift(p_shift uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.shifts s
                  where s.id = p_shift and s.opened_by = public.acting_uid() and s.closed_at is null);
$$;

create or replace function public.can_reverse(p_entry uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.ledger_entries e
     where e.id = p_entry
       and (public.has_center_role(e.center_id, array['owner', 'accountant'])
            or (public.has_center_role(e.center_id, array['front_desk'])
                and e.type = 'payment' and e.created_by = public.acting_uid() and public.is_my_open_shift(e.shift_id)))
  );
$$;

drop policy shifts_select on public.shifts;
drop policy shifts_insert on public.shifts;
create policy shifts_select on public.shifts for select to authenticated
  using (public.has_center_role(center_id, array['owner', 'accountant'])
         or (opened_by = public.acting_uid() and public.has_center_role(center_id, array['front_desk'])));
create policy shifts_insert on public.shifts for insert to authenticated
  with check (opened_by = public.acting_uid()
              and public.has_center_role(center_id, array['owner', 'accountant', 'front_desk']));

drop policy ledger_insert on public.ledger_entries;
create policy ledger_insert on public.ledger_entries for insert to authenticated
  with check (
    created_by = public.acting_uid()
    and not session_posting
    and (
      (type = 'payment' and (public.has_center_role(center_id, array['owner', 'accountant'])
                             or (public.has_center_role(center_id, array['front_desk']) and public.is_my_open_shift(shift_id))))
      or (type in ('invoice', 'refund', 'discount', 'teacher_payout') and public.has_center_role(center_id, array['owner', 'accountant']))
      or (type = 'reversal' and public.can_reverse(reverses_entry_id)
          and (public.has_center_role(center_id, array['owner', 'accountant']) or public.is_my_open_shift(shift_id)))
    )
  );

create or replace function public.close_shift(p_shift uuid, p_counted_cash numeric, p_note text default null)
returns numeric
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shift public.shifts%rowtype;
  v_expected bigint;
begin
  select * into v_shift from public.shifts where id = p_shift for update;
  if v_shift.id is null
     or not (v_shift.opened_by = public.acting_uid() or public.has_center_role(v_shift.center_id, array['owner', 'accountant'])) then
    raise exception 'Shift not found' using errcode = '42501';
  end if;
  if v_shift.closed_at is not null then
    raise exception 'This shift is already closed' using errcode = '55000';
  end if;
  if p_counted_cash is null or p_counted_cash < 0 then
    raise exception 'Enter the counted cash' using errcode = '22023';
  end if;
  select coalesce(sum(
           case coalesce(o.type, e.type) when 'payment' then 1 when 'refund' then -1 when 'teacher_payout' then -1 else 0 end
           * case when e.type = 'reversal' then -1 else 1 end * e.amount_piastres), 0)
    into v_expected
    from public.ledger_entries e left join public.ledger_entries o on o.id = e.reverses_entry_id
   where e.shift_id = p_shift and e.method = 'cash';
  update public.shifts
     set closed_at = now(), counted_cash_piastres = p_counted_cash, expected_cash_piastres = v_expected,
         note = coalesce(nullif(btrim(p_note), ''), note)
   where id = p_shift;
  return v_expected;
end;
$$;

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------
revoke all on function public.is_device_caller() from public, anon;
revoke all on function public.is_anonymous_caller() from public, anon;
revoke all on function public.acting_uid() from public, anon;
revoke all on function public.require_acting_person() from public, anon, authenticated;
revoke all on function public.attendance_stamp_actor() from public, anon, authenticated;
revoke all on function public.pin_digest(text, text) from public, anon, authenticated;
revoke all on function public.join_from_invitation(public.invitations, uuid) from public, anon, authenticated;
revoke all on function public.set_my_pin(uuid, text) from public, anon;
revoke all on function public.has_my_pin(uuid) from public, anon;
revoke all on function public.device_staff(uuid) from public, anon;
revoke all on function public.switch_staff(uuid, uuid, text) from public, anon;
revoke all on function public.lock_device() from public, anon;
revoke all on function public.device_active_person() from public, anon;
revoke all on function public.create_device_pairing(uuid, text) from public, anon;
revoke all on function public.claim_device(text) from public, anon;
revoke all on function public.create_invitation(uuid, text, text, text, uuid) from public, anon;
revoke all on function public.invitation_preview(uuid) from public, anon;
revoke all on function public.accept_invitation(uuid) from public, anon;
revoke all on function public.approve_invitation(uuid) from public, anon;
revoke all on function public.reject_invitation(uuid) from public, anon;
revoke all on function public.list_invitations(uuid) from public, anon;
revoke all on function public.center_staff(uuid) from public, anon;

grant execute on function public.is_device_caller() to authenticated;
grant execute on function public.is_anonymous_caller() to authenticated;
grant execute on function public.acting_uid() to authenticated;
grant execute on function public.set_my_pin(uuid, text) to authenticated;
grant execute on function public.has_my_pin(uuid) to authenticated;
grant execute on function public.device_staff(uuid) to authenticated;
grant execute on function public.switch_staff(uuid, uuid, text) to authenticated;
grant execute on function public.lock_device() to authenticated;
grant execute on function public.device_active_person() to authenticated;
grant execute on function public.create_device_pairing(uuid, text) to authenticated;
grant execute on function public.claim_device(text) to authenticated;
grant execute on function public.create_invitation(uuid, text, text, text, uuid) to authenticated;
grant execute on function public.invitation_preview(uuid) to authenticated;
grant execute on function public.accept_invitation(uuid) to authenticated;
grant execute on function public.approve_invitation(uuid) to authenticated;
grant execute on function public.reject_invitation(uuid) to authenticated;
grant execute on function public.list_invitations(uuid) to authenticated;
grant execute on function public.center_staff(uuid) to authenticated;
