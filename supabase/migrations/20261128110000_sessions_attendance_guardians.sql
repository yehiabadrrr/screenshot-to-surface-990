-- Sessions (class + date, draft → approved), attendance marks, student visibility by role, and guardians.
-- Approval and amendments post to the ledger; those functions live with the ledger (next migration).

-- ---------------------------------------------------------------------------
-- Sessions
-- ---------------------------------------------------------------------------
create table public.sessions (
  id uuid primary key default gen_random_uuid(),
  center_id uuid not null references public.centers (id) on delete cascade,
  class_id uuid not null,
  session_date date not null,
  -- Who taught it: the class's teacher by default, changeable while draft (substitutes). Teacher pay and the
  -- teacher's own access follow this, never the class's current teacher.
  teacher_id uuid,
  status text not null default 'draft' check (status in ('draft', 'approved')),
  approved_at timestamptz,
  approved_by uuid references auth.users (id) on delete set null,
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (class_id, session_date),
  unique (id, center_id),
  foreign key (class_id, center_id) references public.classes (id, center_id),
  foreign key (teacher_id, center_id) references public.teachers (id, center_id),
  check ((status = 'approved') = (approved_at is not null))
);
create index sessions_center_date_idx on public.sessions (center_id, session_date);
create index sessions_teacher_idx on public.sessions (teacher_id, session_date);

-- Who may open, mark and approve a session of a class on a date, taught by a teacher:
-- owner and accountant any day; front desk today only; a teacher the sessions they teach; an assistant the
-- sessions taught by teachers they are linked to.
create function public.can_mark_session(p_class uuid, p_date date, p_teacher uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
      from public.classes c
      join public.memberships m on m.center_id = c.center_id and m.user_id = auth.uid()
     where c.id = p_class
       and (m.role in ('owner', 'accountant')
            or (m.role = 'front_desk' and p_date = public.cairo_today())
            or (m.role in ('teacher', 'assistant') and p_teacher is not null and public.can_see_teacher(p_teacher)))
  );
$$;

create function public.can_see_session(p_session uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.sessions s
                  where s.id = p_session and public.can_mark_session(s.class_id, s.session_date, s.teacher_id));
$$;

-- New sessions: never in the future; the teacher defaults to the class's teacher.
-- Changes: only while draft (the teacher, for a substitute); approved sessions are frozen.
create function public.sessions_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    if new.session_date > public.cairo_today() then
      raise exception 'A session cannot be in the future' using errcode = '22023';
    end if;
    if new.teacher_id is null then
      new.teacher_id := (select c.teacher_id from public.classes c where c.id = new.class_id);
    end if;
  elsif old.status = 'approved' then
    raise exception 'This session is approved; its teacher can no longer change' using errcode = '55000';
  end if;
  return new;
end;
$$;
create trigger sessions_guard before insert or update on public.sessions for each row execute function public.sessions_guard();

-- Teachers and assistants also see a class they (or their teacher) taught a session of, e.g. as a substitute,
-- so they can take its register.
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
      join public.memberships m on m.center_id = c.center_id and m.user_id = auth.uid()
     where c.id = p_class
       and (m.role in ('owner', 'accountant', 'front_desk')
            or (m.role in ('teacher', 'assistant') and (
                  (c.teacher_id is not null and public.can_see_teacher(c.teacher_id))
                  or exists (select 1 from public.sessions s
                              where s.class_id = c.id and s.teacher_id is not null and public.can_see_teacher(s.teacher_id)))))
  );
$$;

-- ---------------------------------------------------------------------------
-- Attendance
-- ---------------------------------------------------------------------------
create table public.attendance (
  id uuid primary key default gen_random_uuid(),
  center_id uuid not null references public.centers (id) on delete cascade,
  session_id uuid not null,
  student_id uuid not null,
  -- The enrollment this attendance bills against. For a makeup it is the student's own enrollment in another class.
  enrollment_id uuid not null,
  status text not null check (status in ('present', 'absent', 'excused')),
  -- Set by the database: true when the enrollment belongs to a different class than the session.
  is_makeup boolean not null default false,
  marked_by uuid default auth.uid() references auth.users (id) on delete set null,
  marked_at timestamptz not null default now(),
  unique (session_id, student_id),
  foreign key (session_id, center_id) references public.sessions (id, center_id),
  foreign key (student_id, center_id) references public.students (id, center_id),
  foreign key (enrollment_id, center_id) references public.enrollments (id, center_id)
);
create index attendance_student_idx on public.attendance (center_id, student_id);

-- Fills and checks the enrollment, derives is_makeup, stamps who marked, and freezes approved sessions.
-- Amendments set markazly.amending (transaction-local) from inside amend_attendance only.
create function public.attendance_prepare()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_session public.sessions%rowtype;
  v_enrollment public.enrollments%rowtype;
  v_amending boolean := coalesce(current_setting('markazly.amending', true), '') = 'on';
begin
  if tg_op = 'DELETE' then
    select * into v_session from public.sessions where id = old.session_id;
    if v_session.status = 'approved' and not v_amending then
      raise exception 'This session is approved; change attendance with a reason' using errcode = '55000';
    end if;
    return old;
  end if;

  select * into v_session from public.sessions where id = new.session_id;
  if v_session.status = 'approved' and not v_amending then
    raise exception 'This session is approved; change attendance with a reason' using errcode = '55000';
  end if;
  if tg_op = 'UPDATE' and (new.session_id <> old.session_id or new.student_id <> old.student_id) then
    raise exception 'Attendance cannot move to another session or student' using errcode = '42501';
  end if;

  if new.enrollment_id is null then
    select * into v_enrollment from public.enrollments e
     where e.student_id = new.student_id and e.class_id = v_session.class_id and e.status = 'active';
    if v_enrollment.id is null then
      raise exception 'The student is not enrolled in this class; record a makeup against their own enrollment'
        using errcode = '23514';
    end if;
    new.enrollment_id := v_enrollment.id;
  else
    select * into v_enrollment from public.enrollments e where e.id = new.enrollment_id;
    if v_enrollment.id is null or v_enrollment.student_id <> new.student_id then
      raise exception 'The enrollment does not belong to this student' using errcode = '23514';
    end if;
    if v_enrollment.status = 'ended' and v_enrollment.ended_on < v_session.session_date then
      raise exception 'The enrollment had ended before this session' using errcode = '23514';
    end if;
  end if;

  new.is_makeup := v_enrollment.class_id <> v_session.class_id;
  if not v_amending then
    new.marked_by := auth.uid();
    new.marked_at := now();
  end if;
  return new;
end;
$$;
create trigger attendance_prepare before insert or update or delete on public.attendance
  for each row execute function public.attendance_prepare();

-- ---------------------------------------------------------------------------
-- Students: owner, accountant and front desk see every student of the center; teachers and assistants see the
-- students enrolled in, or attending a makeup in, the classes they can see.
-- ---------------------------------------------------------------------------
create function public.can_see_student(p_student uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
      from public.students s
      join public.memberships m on m.center_id = s.center_id and m.user_id = auth.uid()
     where s.id = p_student
       and (m.role in ('owner', 'accountant', 'front_desk')
            or (m.role in ('teacher', 'assistant') and (
                  exists (select 1 from public.enrollments e
                           where e.student_id = s.id and e.status = 'active' and public.can_see_class(e.class_id))
                  or exists (select 1 from public.attendance a
                              where a.student_id = s.id and public.can_see_session(a.session_id)))))
  );
$$;

-- Staff roles are decided from the row's own center_id, never by looking the row up again: a lookup cannot see
-- a row inserted by the same statement, which would break INSERT … RETURNING.
drop policy students_select on public.students;
create policy students_select on public.students
  for select to authenticated
  using (public.member_role(center_id) in ('owner', 'accountant', 'front_desk')
         or (public.member_role(center_id) in ('teacher', 'assistant') and public.can_see_student(id)));

-- ---------------------------------------------------------------------------
-- Guardians
-- ---------------------------------------------------------------------------
create table public.guardians (
  id uuid primary key default gen_random_uuid(),
  center_id uuid not null references public.centers (id) on delete cascade,
  student_id uuid not null,
  name text not null check (char_length(btrim(name)) between 2 and 120),
  phone text check (phone is null or phone ~ '^01[0125][0-9]{8}$'),
  relation text not null default 'guardian' check (relation in ('mother', 'father', 'guardian', 'sibling', 'other')),
  -- The contact used for reminders. students.guardian_name/phone mirror into the primary guardian.
  is_primary boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, center_id),
  foreign key (student_id, center_id) references public.students (id, center_id) on delete cascade
);
create unique index guardians_primary_idx on public.guardians (student_id) where is_primary;
create trigger guardians_touch_updated_at before update on public.guardians for each row execute function public.touch_updated_at();

insert into public.guardians (center_id, student_id, name, phone, relation, is_primary)
select s.center_id, s.id, btrim(s.guardian_name), s.guardian_phone, 'guardian', true
  from public.students s
 where char_length(btrim(coalesce(s.guardian_name, ''))) >= 2;

-- Until the app writes guardians directly, the guardian columns on students keep the primary guardian current.
create function public.students_sync_primary_guardian()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if char_length(btrim(coalesce(new.guardian_name, ''))) < 2 then
    return new;
  end if;
  update public.guardians g set name = btrim(new.guardian_name), phone = new.guardian_phone
   where g.student_id = new.id and g.is_primary;
  if not found then
    insert into public.guardians (center_id, student_id, name, phone, relation, is_primary)
    values (new.center_id, new.id, btrim(new.guardian_name), new.guardian_phone, 'guardian', true);
  end if;
  return new;
end;
$$;
create trigger students_sync_primary_guardian
  after insert or update of guardian_name, guardian_phone on public.students
  for each row execute function public.students_sync_primary_guardian();

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------
alter table public.sessions enable row level security;
alter table public.attendance enable row level security;
alter table public.guardians enable row level security;

-- Sessions: front desk sees today's; teachers and assistants their classes'; owner and accountant all.
create policy sessions_select on public.sessions for select to authenticated
  using (public.can_mark_session(class_id, session_date, teacher_id));
create policy sessions_insert on public.sessions for insert to authenticated
  with check (public.can_mark_session(class_id, session_date, teacher_id) and status = 'draft');
-- Assigning a substitute: owner and accountant any session, front desk today's. The sessions_guard trigger refuses
-- the change once the session is approved (an explicit error rather than a silently skipped row).
create policy sessions_update on public.sessions for update to authenticated
  using (public.has_center_role(center_id, array['owner', 'accountant'])
         or (public.has_center_role(center_id, array['front_desk']) and session_date = public.cairo_today()))
  with check (public.has_center_role(center_id, array['owner', 'accountant'])
         or (public.has_center_role(center_id, array['front_desk']) and session_date = public.cairo_today()));

create policy attendance_select on public.attendance for select to authenticated
  using (public.can_see_session(session_id));
create policy attendance_insert on public.attendance for insert to authenticated
  with check (public.can_see_session(session_id));
create policy attendance_update on public.attendance for update to authenticated
  using (public.can_see_session(session_id)) with check (public.can_see_session(session_id));
create policy attendance_delete on public.attendance for delete to authenticated
  using (public.can_see_session(session_id));

create policy guardians_select on public.guardians for select to authenticated using (public.can_see_student(student_id));
create policy guardians_insert on public.guardians for insert to authenticated
  with check (public.has_center_role(center_id, array['owner', 'accountant', 'front_desk']));
create policy guardians_update on public.guardians for update to authenticated
  using (public.has_center_role(center_id, array['owner', 'accountant', 'front_desk']))
  with check (public.has_center_role(center_id, array['owner', 'accountant', 'front_desk']));
create policy guardians_delete on public.guardians for delete to authenticated
  using (public.has_center_role(center_id, array['owner', 'accountant', 'front_desk']));

revoke all on table public.sessions, public.attendance, public.guardians from public, anon, authenticated;
grant select on table public.sessions, public.attendance, public.guardians to authenticated;
grant insert (id, center_id, class_id, session_date, teacher_id) on table public.sessions to authenticated;
grant update (teacher_id) on table public.sessions to authenticated;
grant insert (id, center_id, session_id, student_id, enrollment_id, status) on table public.attendance to authenticated;
grant update (status) on table public.attendance to authenticated;
grant delete on table public.attendance to authenticated;
grant insert (id, center_id, student_id, name, phone, relation, is_primary) on table public.guardians to authenticated;
grant update (name, phone, relation, is_primary) on table public.guardians to authenticated;
grant delete on table public.guardians to authenticated;

revoke all on function public.can_mark_session(uuid, date, uuid) from public, anon;
revoke all on function public.can_see_session(uuid) from public, anon;
revoke all on function public.can_see_student(uuid) from public, anon;
revoke all on function public.sessions_guard() from public, anon, authenticated;
revoke all on function public.attendance_prepare() from public, anon, authenticated;
revoke all on function public.students_sync_primary_guardian() from public, anon, authenticated;
grant execute on function public.can_mark_session(uuid, date, uuid) to authenticated;
grant execute on function public.can_see_session(uuid) to authenticated;
grant execute on function public.can_see_student(uuid) to authenticated;
