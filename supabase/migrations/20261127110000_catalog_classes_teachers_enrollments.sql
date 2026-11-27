-- Persistent operational catalog for customer centers: teachers, classes (with their billing rule), weekly
-- schedules and enrollments (with an optional per-student billing rule). Every row carries center_id, and
-- composite foreign keys (id, center_id) make cross-center references impossible.
-- The Demo Center keeps its sample catalog in the app (students.class_codes) and has no rows here.

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
-- Business date in Cairo (see src/lib/business-date.ts).
create function public.cairo_today()
returns date
language sql
stable
set search_path = public
as $$ select (now() at time zone 'Africa/Cairo')::date $$;
grant execute on function public.cairo_today() to authenticated;

alter table public.centers add column next_class_number integer not null default 101 check (next_class_number > 0);
-- Lets enrollments reference (student, center) together.
alter table public.students add constraint students_id_center_key unique (id, center_id);

-- ---------------------------------------------------------------------------
-- Teachers
-- ---------------------------------------------------------------------------
create table public.teachers (
  id uuid primary key default gen_random_uuid(),
  center_id uuid not null references public.centers (id) on delete cascade,
  branch_id uuid,
  name text not null check (char_length(btrim(name)) between 2 and 120),
  subject text not null default '' check (char_length(subject) <= 80),
  phone text check (phone is null or phone ~ '^01[0125][0-9]{8}$'),
  -- Pay agreement. monthly / per_session / per_student use pay_amount (EGP); percentage uses pay_percent.
  pay_model text not null default 'percentage' check (pay_model in ('monthly', 'per_session', 'per_student', 'percentage')),
  pay_amount numeric(12, 2) check (pay_amount is null or pay_amount >= 0),
  pay_percent numeric(5, 2) check (pay_percent is null or (pay_percent >= 0 and pay_percent <= 100)),
  active boolean not null default true,
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, center_id),
  foreign key (branch_id, center_id) references public.branches (id, center_id),
  check ((pay_model = 'percentage' and pay_percent is not null) or (pay_model <> 'percentage' and pay_amount is not null))
);
create index teachers_center_idx on public.teachers (center_id, active, name);

-- ---------------------------------------------------------------------------
-- Classes (groups / courses) and their default billing rule
-- ---------------------------------------------------------------------------
create table public.classes (
  id uuid primary key default gen_random_uuid(),
  center_id uuid not null references public.centers (id) on delete cascade,
  branch_id uuid not null,
  teacher_id uuid,
  class_code text not null check (class_code ~ '^C-[0-9]{1,9}$'),
  name text not null check (char_length(btrim(name)) between 2 and 120),
  kind text not null default 'Tutoring' check (kind in ('Tutoring', 'Language course')),
  capacity integer not null default 30 check (capacity between 1 and 1000),
  -- Billing rule: monthly (fee) | per_session (session_rate, charge_no_show) | package (package_sessions, package_price, count_no_show)
  rule_kind text not null default 'monthly' check (rule_kind in ('monthly', 'per_session', 'package')),
  fee numeric(12, 2) check (fee is null or fee >= 0),
  session_rate numeric(12, 2) check (session_rate is null or session_rate > 0),
  charge_no_show boolean not null default false,
  package_sessions integer check (package_sessions is null or package_sessions between 1 and 200),
  package_price numeric(12, 2) check (package_price is null or package_price > 0),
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
    (rule_kind = 'monthly' and fee is not null)
    or (rule_kind = 'per_session' and session_rate is not null)
    or (rule_kind = 'package' and package_sessions is not null and package_price is not null)
  )
);
create index classes_center_idx on public.classes (center_id, active);

-- Assigns C-<n> codes per center (same pattern as student codes).
create function public.assign_class_code()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_next integer;
begin
  update public.centers set next_class_number = next_class_number + 1
   where id = new.center_id
   returning next_class_number - 1 into v_next;
  if v_next is null then
    raise exception 'Unknown center' using errcode = '23503';
  end if;
  new.class_code := 'C-' || v_next;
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
-- Enrollments (student ↔ class), optional per-student billing rule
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
  fee numeric(12, 2) check (fee is null or fee >= 0),
  session_rate numeric(12, 2) check (session_rate is null or session_rate > 0),
  charge_no_show boolean,
  package_sessions integer check (package_sessions is null or package_sessions between 1 and 200),
  package_price numeric(12, 2) check (package_price is null or package_price > 0),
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
    or (rule_kind = 'monthly' and fee is not null)
    or (rule_kind = 'per_session' and session_rate is not null and charge_no_show is not null)
    or (rule_kind = 'package' and package_sessions is not null and package_price is not null and count_no_show is not null)
  )
);
-- One active enrollment per student per class.
create unique index enrollments_active_idx on public.enrollments (student_id, class_id) where status = 'active';
create index enrollments_class_idx on public.enrollments (center_id, class_id, status);

create trigger teachers_touch_updated_at before update on public.teachers for each row execute function public.touch_updated_at();
create trigger classes_touch_updated_at before update on public.classes for each row execute function public.touch_updated_at();
create trigger enrollments_touch_updated_at before update on public.enrollments for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Row-level security: members read; owners/admins manage the catalog; front desk also enrolls.
-- No deletes for teachers, classes or enrollments (deactivate / end instead); schedule slots can be removed.
-- ---------------------------------------------------------------------------
alter table public.teachers enable row level security;
alter table public.classes enable row level security;
alter table public.class_schedules enable row level security;
alter table public.enrollments enable row level security;

create policy teachers_select on public.teachers for select to authenticated using (public.is_center_member(center_id));
create policy teachers_insert on public.teachers for insert to authenticated with check (public.has_center_role(center_id, array['owner', 'admin']));
create policy teachers_update on public.teachers for update to authenticated
  using (public.has_center_role(center_id, array['owner', 'admin'])) with check (public.has_center_role(center_id, array['owner', 'admin']));

create policy classes_select on public.classes for select to authenticated using (public.is_center_member(center_id));
create policy classes_insert on public.classes for insert to authenticated with check (public.has_center_role(center_id, array['owner', 'admin']));
create policy classes_update on public.classes for update to authenticated
  using (public.has_center_role(center_id, array['owner', 'admin'])) with check (public.has_center_role(center_id, array['owner', 'admin']));

create policy class_schedules_select on public.class_schedules for select to authenticated using (public.is_center_member(center_id));
create policy class_schedules_insert on public.class_schedules for insert to authenticated with check (public.has_center_role(center_id, array['owner', 'admin']));
create policy class_schedules_delete on public.class_schedules for delete to authenticated using (public.has_center_role(center_id, array['owner', 'admin']));

create policy enrollments_select on public.enrollments for select to authenticated using (public.is_center_member(center_id));
create policy enrollments_insert on public.enrollments for insert to authenticated with check (public.has_center_role(center_id, array['owner', 'admin', 'front_desk']));
create policy enrollments_update on public.enrollments for update to authenticated
  using (public.has_center_role(center_id, array['owner', 'admin', 'front_desk'])) with check (public.has_center_role(center_id, array['owner', 'admin', 'front_desk']));

-- Column grants: center_id, ids and codes are never client-writable after insert.
revoke all on table public.teachers, public.classes, public.class_schedules, public.enrollments from public, anon, authenticated;
grant select on table public.teachers, public.classes, public.class_schedules, public.enrollments to authenticated;

grant insert (center_id, branch_id, name, subject, phone, pay_model, pay_amount, pay_percent, active) on table public.teachers to authenticated;
grant update (branch_id, name, subject, phone, pay_model, pay_amount, pay_percent, active) on table public.teachers to authenticated;

grant insert (center_id, branch_id, teacher_id, name, kind, capacity, rule_kind, fee, session_rate, charge_no_show, package_sessions, package_price, count_no_show, active)
  on table public.classes to authenticated;
grant update (branch_id, teacher_id, name, kind, capacity, rule_kind, fee, session_rate, charge_no_show, package_sessions, package_price, count_no_show, active)
  on table public.classes to authenticated;

grant insert (center_id, class_id, weekday, start_time, duration_minutes) on table public.class_schedules to authenticated;
grant delete on table public.class_schedules to authenticated;

grant insert (center_id, student_id, class_id, started_on, rule_kind, fee, session_rate, charge_no_show, package_sessions, package_price, count_no_show)
  on table public.enrollments to authenticated;
grant update (status, ended_on, rule_kind, fee, session_rate, charge_no_show, package_sessions, package_price, count_no_show)
  on table public.enrollments to authenticated;

revoke all on function public.assign_class_code() from public, anon, authenticated;

-- Replaces a class's weekly slots in one transaction. Runs as the caller (security invoker), so the
-- class_schedules RLS policies decide whether it is allowed.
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
