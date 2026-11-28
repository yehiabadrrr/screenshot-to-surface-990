-- Catalog: teachers and their pay rules, classes (subject, grade, teacher, branch, billing model and price),
-- weekly schedules, enrollments with an optional per-student billing override, and the assistant ↔ teacher
-- links that decide what an assistant can see.
-- Every row carries center_id; composite foreign keys (id, center_id) make cross-center references impossible.

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
-- Business date in Cairo (src/lib/business-date.ts). Never the UTC date.
create function public.cairo_today()
returns date
language sql
stable
set search_path = public
as $$ select (now() at time zone 'Africa/Cairo')::date $$;
revoke all on function public.cairo_today() from public, anon;
grant execute on function public.cairo_today() to authenticated;

alter table public.centers add column next_class_number integer not null default 101 check (next_class_number > 0);
alter table public.students add constraint students_id_center_key unique (id, center_id);

-- ---------------------------------------------------------------------------
-- Teachers and pay rules
-- ---------------------------------------------------------------------------
create table public.teachers (
  id uuid primary key default gen_random_uuid(),
  center_id uuid not null references public.centers (id) on delete cascade,
  branch_id uuid,
  -- The teacher's own account (a member with role teacher), for "own classes" and "own statement".
  user_id uuid references auth.users (id) on delete set null,
  name text not null check (char_length(btrim(name)) between 2 and 120),
  subject text not null default '' check (char_length(subject) <= 80),
  phone text check (phone is null or phone ~ '^01[0125][0-9]{8}$'),
  active boolean not null default true,
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, center_id),
  unique (center_id, user_id),
  foreign key (branch_id, center_id) references public.branches (id, center_id)
);
create index teachers_center_idx on public.teachers (center_id, active, name);

-- A linked account must be a teacher of the same center.
create function public.teachers_check_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.user_id is not null and not exists (
    select 1 from public.memberships m
     where m.center_id = new.center_id and m.user_id = new.user_id and m.role = 'teacher'
  ) then
    raise exception 'The linked account must be a teacher of this center' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger teachers_check_user before insert or update of user_id on public.teachers
  for each row execute function public.teachers_check_user();

-- Pay agreements over time. The rule in force for a month is the latest one effective on or before its last day.
create table public.teacher_pay_rules (
  id uuid primary key default gen_random_uuid(),
  center_id uuid not null references public.centers (id) on delete cascade,
  teacher_id uuid not null,
  kind text not null check (kind in ('percentage', 'per_present_student', 'per_session', 'fixed_monthly')),
  -- EGP for per_present_student, per_session and fixed_monthly; percent of collections for percentage.
  amount_piastres bigint check (amount_piastres is null or amount_piastres >= 0),
  percent numeric(5, 2) check (percent is null or (percent >= 0 and percent <= 100)),
  effective_from date not null default public.cairo_today(),
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (teacher_id, effective_from),
  foreign key (teacher_id, center_id) references public.teachers (id, center_id) on delete cascade,
  check ((kind = 'percentage') = (percent is not null)),
  check ((kind <> 'percentage') = (amount_piastres is not null))
);

-- ---------------------------------------------------------------------------
-- Classes and their default billing rule
-- ---------------------------------------------------------------------------
create table public.classes (
  id uuid primary key default gen_random_uuid(),
  center_id uuid not null references public.centers (id) on delete cascade,
  branch_id uuid not null,
  teacher_id uuid,
  class_code text not null check (class_code ~ '^C-[0-9]{1,9}$'),
  name text not null check (char_length(btrim(name)) between 2 and 120),
  subject text not null default '' check (char_length(subject) <= 80),
  grade text not null default '' check (char_length(grade) <= 40),
  kind text not null default 'Tutoring' check (kind in ('Tutoring', 'Language course')),
  capacity integer not null default 30 check (capacity between 1 and 1000),
  -- Billing model: monthly (fee) | per_session (session_rate, charge_no_show) | package (package_sessions, package_price, count_no_show)
  rule_kind text not null default 'monthly' check (rule_kind in ('monthly', 'per_session', 'package')),
  fee_piastres bigint check (fee_piastres is null or fee_piastres >= 0),
  session_rate_piastres bigint check (session_rate_piastres is null or session_rate_piastres > 0),
  charge_no_show boolean not null default false,
  package_sessions integer check (package_sessions is null or package_sessions between 1 and 200),
  package_price_piastres bigint check (package_price_piastres is null or package_price_piastres > 0),
  count_no_show boolean not null default false,
  active boolean not null default true,
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (center_id, class_code),
  unique (id, center_id),
  foreign key (branch_id, center_id) references public.branches (id, center_id),
  foreign key (teacher_id, center_id) references public.teachers (id, center_id),
  check (
    (rule_kind = 'monthly' and fee_piastres is not null)
    or (rule_kind = 'per_session' and session_rate_piastres is not null)
    or (rule_kind = 'package' and package_sessions is not null and package_price_piastres is not null)
  )
);
create index classes_center_idx on public.classes (center_id, active);
create index classes_teacher_idx on public.classes (teacher_id);

-- Assigns C-<n> codes per center; a code supplied by a trusted writer (seed data) advances the counter past it.
-- Clients cannot supply one: class_code is not in their column grants.
create function public.assign_class_code()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_next integer;
begin
  if new.class_code is null then
    update public.centers set next_class_number = next_class_number + 1
     where id = new.center_id
     returning next_class_number - 1 into v_next;
    if v_next is null then
      raise exception 'Unknown center' using errcode = '23503';
    end if;
    new.class_code := 'C-' || v_next;
  else
    update public.centers
       set next_class_number = greatest(next_class_number, substring(new.class_code from 3)::integer + 1)
     where id = new.center_id;
  end if;
  return new;
end;
$$;
create trigger classes_assign_code before insert on public.classes
  for each row execute function public.assign_class_code();

-- Weekly slots. weekday: 0 = Sunday … 6 = Saturday (JavaScript getUTCDay convention used by the app).
create table public.class_schedules (
  id uuid primary key default gen_random_uuid(),
  center_id uuid not null references public.centers (id) on delete cascade,
  class_id uuid not null,
  weekday smallint not null check (weekday between 0 and 6),
  start_time time not null,
  duration_minutes integer not null default 90 check (duration_minutes between 15 and 600),
  created_at timestamptz not null default now(),
  unique (class_id, weekday, start_time),
  foreign key (class_id, center_id) references public.classes (id, center_id) on delete cascade
);

-- ---------------------------------------------------------------------------
-- Enrollments (student ↔ class), optional per-student billing override
-- ---------------------------------------------------------------------------
create table public.enrollments (
  id uuid primary key default gen_random_uuid(),
  center_id uuid not null references public.centers (id) on delete cascade,
  student_id uuid not null,
  class_id uuid not null,
  status text not null default 'active' check (status in ('active', 'ended')),
  started_on date not null default public.cairo_today(),
  ended_on date,
  -- Override; all null = the class rule applies.
  rule_kind text check (rule_kind is null or rule_kind in ('monthly', 'per_session', 'package')),
  fee_piastres bigint check (fee_piastres is null or fee_piastres >= 0),
  session_rate_piastres bigint check (session_rate_piastres is null or session_rate_piastres > 0),
  charge_no_show boolean,
  package_sessions integer check (package_sessions is null or package_sessions between 1 and 200),
  package_price_piastres bigint check (package_price_piastres is null or package_price_piastres > 0),
  count_no_show boolean,
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, center_id),
  foreign key (student_id, center_id) references public.students (id, center_id),
  foreign key (class_id, center_id) references public.classes (id, center_id),
  check ((status = 'ended') = (ended_on is not null)),
  check (
    rule_kind is null
    or (rule_kind = 'monthly' and fee_piastres is not null)
    or (rule_kind = 'per_session' and session_rate_piastres is not null and charge_no_show is not null)
    or (rule_kind = 'package' and package_sessions is not null and package_price_piastres is not null and count_no_show is not null)
  )
);
create unique index enrollments_active_idx on public.enrollments (student_id, class_id) where status = 'active';
create index enrollments_class_idx on public.enrollments (center_id, class_id, status);

create trigger teachers_touch_updated_at before update on public.teachers for each row execute function public.touch_updated_at();
create trigger classes_touch_updated_at before update on public.classes for each row execute function public.touch_updated_at();
create trigger enrollments_touch_updated_at before update on public.enrollments for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Assistants ↔ teachers
-- ---------------------------------------------------------------------------
create table public.assistant_teachers (
  id uuid primary key default gen_random_uuid(),
  center_id uuid not null,
  user_id uuid not null,
  teacher_id uuid not null,
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (user_id, teacher_id),
  foreign key (center_id, user_id) references public.memberships (center_id, user_id) on delete cascade,
  foreign key (teacher_id, center_id) references public.teachers (id, center_id) on delete cascade
);

create function public.assistant_teachers_check_role()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (select 1 from public.memberships m
                  where m.center_id = new.center_id and m.user_id = new.user_id and m.role = 'assistant') then
    raise exception 'Only assistants can be linked to teachers' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger assistant_teachers_check_role before insert on public.assistant_teachers
  for each row execute function public.assistant_teachers_check_role();

-- ---------------------------------------------------------------------------
-- Visibility helpers (security definer so policies can read memberships and links)
-- ---------------------------------------------------------------------------
-- Owner, accountant and front desk see every teacher of their center; a teacher sees themself; an assistant
-- sees the teachers they are linked to.
create function public.can_see_teacher(p_teacher uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
      from public.teachers t
      join public.memberships m on m.center_id = t.center_id and m.user_id = auth.uid()
     where t.id = p_teacher
       and (m.role in ('owner', 'accountant', 'front_desk')
            or (m.role = 'teacher' and t.user_id = auth.uid())
            or (m.role = 'assistant' and exists (
                  select 1 from public.assistant_teachers a where a.user_id = auth.uid() and a.teacher_id = t.id)))
  );
$$;

-- Same rule for classes: teachers and assistants see only classes taught by "their" teachers.
create function public.can_see_class(p_class uuid)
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
            or (m.role in ('teacher', 'assistant') and c.teacher_id is not null and public.can_see_teacher(c.teacher_id)))
  );
$$;

-- The caller's own teacher record (role teacher), if any.
create function public.is_my_teacher(p_teacher uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.teachers t where t.id = p_teacher and t.user_id = auth.uid()
                   and public.has_center_role(t.center_id, array['teacher']));
$$;

revoke all on function public.teachers_check_user() from public, anon, authenticated;
revoke all on function public.assign_class_code() from public, anon, authenticated;
revoke all on function public.assistant_teachers_check_role() from public, anon, authenticated;
revoke all on function public.can_see_teacher(uuid) from public, anon;
revoke all on function public.can_see_class(uuid) from public, anon;
revoke all on function public.is_my_teacher(uuid) from public, anon;
grant execute on function public.can_see_teacher(uuid) to authenticated;
grant execute on function public.can_see_class(uuid) to authenticated;
grant execute on function public.is_my_teacher(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Row-level security
-- Owners and accountants manage the catalog; front desk also enrolls. Nothing here is deleted except schedule
-- slots and assistant links (deactivate teachers and classes, end enrollments).
-- Assistants never read classes, enrollments or pay rules directly, because those hold prices: they use the
-- class_directory and class_roster views below, which carry no amounts.
-- ---------------------------------------------------------------------------
alter table public.teachers enable row level security;
alter table public.teacher_pay_rules enable row level security;
alter table public.classes enable row level security;
alter table public.class_schedules enable row level security;
alter table public.enrollments enable row level security;
alter table public.assistant_teachers enable row level security;

-- Staff roles are decided from the row's own center_id (a lookup by id cannot see a row being inserted).
create policy teachers_select on public.teachers for select to authenticated
  using (public.member_role(center_id) in ('owner', 'accountant', 'front_desk')
         or (public.member_role(center_id) in ('teacher', 'assistant') and public.can_see_teacher(id)));
create policy teachers_insert on public.teachers for insert to authenticated
  with check (public.has_center_role(center_id, array['owner', 'accountant']));
create policy teachers_update on public.teachers for update to authenticated
  using (public.has_center_role(center_id, array['owner', 'accountant']))
  with check (public.has_center_role(center_id, array['owner', 'accountant']));

create policy teacher_pay_rules_select on public.teacher_pay_rules for select to authenticated
  using (public.has_center_role(center_id, array['owner', 'accountant']) or public.is_my_teacher(teacher_id));
create policy teacher_pay_rules_insert on public.teacher_pay_rules for insert to authenticated
  with check (public.has_center_role(center_id, array['owner', 'accountant']));
create policy teacher_pay_rules_update on public.teacher_pay_rules for update to authenticated
  using (public.has_center_role(center_id, array['owner', 'accountant']))
  with check (public.has_center_role(center_id, array['owner', 'accountant']));

create policy classes_select on public.classes for select to authenticated
  using (public.member_role(center_id) in ('owner', 'accountant', 'front_desk')
         or (public.member_role(center_id) = 'teacher' and public.can_see_class(id)));
create policy classes_insert on public.classes for insert to authenticated
  with check (public.has_center_role(center_id, array['owner', 'accountant']));
create policy classes_update on public.classes for update to authenticated
  using (public.has_center_role(center_id, array['owner', 'accountant']))
  with check (public.has_center_role(center_id, array['owner', 'accountant']));

create policy class_schedules_select on public.class_schedules for select to authenticated
  using (public.can_see_class(class_id));
create policy class_schedules_insert on public.class_schedules for insert to authenticated
  with check (public.has_center_role(center_id, array['owner', 'accountant']));
create policy class_schedules_delete on public.class_schedules for delete to authenticated
  using (public.has_center_role(center_id, array['owner', 'accountant']));

create policy enrollments_select on public.enrollments for select to authenticated
  using (public.member_role(center_id) in ('owner', 'accountant', 'front_desk')
         or (public.member_role(center_id) = 'teacher' and public.can_see_class(class_id)));
create policy enrollments_insert on public.enrollments for insert to authenticated
  with check (public.has_center_role(center_id, array['owner', 'accountant', 'front_desk']));
create policy enrollments_update on public.enrollments for update to authenticated
  using (public.has_center_role(center_id, array['owner', 'accountant', 'front_desk']))
  with check (public.has_center_role(center_id, array['owner', 'accountant', 'front_desk']));

create policy assistant_teachers_select on public.assistant_teachers for select to authenticated
  using (public.has_center_role(center_id, array['owner', 'accountant']) or user_id = auth.uid());
create policy assistant_teachers_insert on public.assistant_teachers for insert to authenticated
  with check (public.has_center_role(center_id, array['owner', 'accountant']));
create policy assistant_teachers_delete on public.assistant_teachers for delete to authenticated
  using (public.has_center_role(center_id, array['owner', 'accountant']));

-- Column grants: center_id, ids and codes are never client-writable after insert.
revoke all on table public.teachers, public.teacher_pay_rules, public.classes, public.class_schedules,
  public.enrollments, public.assistant_teachers from public, anon, authenticated;
grant select on table public.teachers, public.teacher_pay_rules, public.classes, public.class_schedules,
  public.enrollments, public.assistant_teachers to authenticated;

grant insert (id, center_id, branch_id, user_id, name, subject, phone, active) on table public.teachers to authenticated;
grant update (branch_id, user_id, name, subject, phone, active) on table public.teachers to authenticated;

grant insert (center_id, teacher_id, kind, amount_piastres, percent, effective_from) on table public.teacher_pay_rules to authenticated;
grant update (kind, amount_piastres, percent) on table public.teacher_pay_rules to authenticated;

grant insert (id, center_id, branch_id, teacher_id, name, subject, grade, kind, capacity, rule_kind, fee_piastres, session_rate_piastres,
  charge_no_show, package_sessions, package_price_piastres, count_no_show, active) on table public.classes to authenticated;
grant update (branch_id, teacher_id, name, subject, grade, kind, capacity, rule_kind, fee_piastres, session_rate_piastres, charge_no_show,
  package_sessions, package_price_piastres, count_no_show, active) on table public.classes to authenticated;

grant insert (center_id, class_id, weekday, start_time, duration_minutes) on table public.class_schedules to authenticated;
grant delete on table public.class_schedules to authenticated;

grant insert (id, center_id, student_id, class_id, started_on, rule_kind, fee_piastres, session_rate_piastres, charge_no_show,
  package_sessions, package_price_piastres, count_no_show) on table public.enrollments to authenticated;
grant update (status, ended_on, rule_kind, fee_piastres, session_rate_piastres, charge_no_show, package_sessions, package_price_piastres, count_no_show)
  on table public.enrollments to authenticated;

grant insert (center_id, user_id, teacher_id) on table public.assistant_teachers to authenticated;
grant delete on table public.assistant_teachers to authenticated;

-- Replaces a class's weekly slots in one transaction. Security invoker: the class_schedules policies decide.
create function public.replace_class_schedule(p_class uuid, p_slots jsonb)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_center uuid;
begin
  select center_id into v_center from public.classes where id = p_class;
  if v_center is null then
    raise exception 'Class not found' using errcode = '42501';
  end if;
  delete from public.class_schedules where class_id = p_class;
  insert into public.class_schedules (center_id, class_id, weekday, start_time, duration_minutes)
  select v_center, p_class, (s ->> 'weekday')::smallint, (s ->> 'start')::time, coalesce((s ->> 'durationMinutes')::integer, 90)
    from jsonb_array_elements(coalesce(p_slots, '[]'::jsonb)) as s;
end;
$$;
revoke all on function public.replace_class_schedule(uuid, jsonb) from public, anon;
grant execute on function public.replace_class_schedule(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- Price-free views for every role that can see a class (assistants included)
-- These run with the view owner's rights; the where clause is the access rule.
-- ---------------------------------------------------------------------------
create view public.class_directory as
  select c.id, c.center_id, c.class_code, c.name, c.subject, c.grade, c.kind, c.branch_id, c.teacher_id,
         c.capacity, c.active
    from public.classes c
   where public.can_see_class(c.id);

create view public.class_roster as
  select e.id, e.center_id, e.class_id, e.student_id, e.status, e.started_on, e.ended_on
    from public.enrollments e
   where public.can_see_class(e.class_id);

revoke all on table public.class_directory, public.class_roster from public, anon, authenticated;
grant select on table public.class_directory, public.class_roster to authenticated;
