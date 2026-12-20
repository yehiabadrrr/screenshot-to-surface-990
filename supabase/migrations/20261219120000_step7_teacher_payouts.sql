-- Step 7: from attendance to teacher pay (plan: docs/STEP-7-PLAN.md, approved with additions 2026-12-19).
--
--  1. Pay rules are versions: never updated, a change is a new version, and no new version starts before the
--     current month, so past months never change. The rule in force for a month is the latest version effective on
--     or before its last day (latest effective date, then latest version).
--  2. teachers.left_on: the day a teacher left. Fixed monthly pay stops after that month.
--  3. Ledger: teacher_adjustment (bonus | deduction, with a reason, no cash) and teacher_payout gains payout_kind
--     (payout for an approved month | advance, recorded without a month and deducted by the next statement).
--  4. teacher_statements: an approved month, frozen. Append-only; nobody can update or delete it.
--  5. teacher_pay_live computes a teacher's month from live data; every figure the app shows comes from it:
--     teacher_pay_months (one row per teacher and month), teacher_statement (the document), approval, the owner report.
--     Late changes to closed months are carried to the next statement; advances are deducted by the next statement.
--  6. Guards: a closed month refuses adjustments, adjustment reversals and pay-rule versions that would apply to it;
--     a payout needs an approved month and never exceeds what remains.
--  7. owner_monthly_report: per branch and total. record_payment links the class itself when the student has exactly
--     one active enrollment.
--
-- Money is integer piastres. Shares and percentages round half away from zero (PostgreSQL's round on numeric), to the
-- piastre: first each class's collections share, then the rule. src/lib/teacher-pay-engine.ts mirrors every rule
-- (shared cases: src/test/fixtures/teacher-pay-cases.ts, run by the engine tests and supabase/tests/09).
--
-- markazly.history_load (transaction-local, honoured only outside API sessions) lets seed and test scripts load
-- history: pay-rule versions dated in past months and payouts without an approved statement.

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
create function public.history_load()
returns boolean
language sql
stable
set search_path = public
as $$
  select coalesce(current_setting('markazly.history_load', true), '') = 'on'
     and session_user not in ('authenticator', 'anon', 'authenticated', 'service_role');
$$;

-- Serializes everything that changes one teacher's pay (approval, payouts, adjustments, rule versions).
create function public.lock_teacher_pay(p_teacher uuid)
returns void
language sql
volatile
set search_path = public
as $$
  select pg_advisory_xact_lock(hashtextextended('markazly.teacher_pay:' || p_teacher::text, 0));
$$;

create function public.month_end(p_month date)
returns date
language sql
immutable
set search_path = public
as $$ select (date_trunc('month', p_month) + interval '1 month - 1 day')::date $$;

-- ---------------------------------------------------------------------------
-- 1. Pay rules are versions
-- ---------------------------------------------------------------------------
alter table public.teacher_pay_rules add column version integer;
update public.teacher_pay_rules r
   set version = x.n
  from (select id, row_number() over (partition by teacher_id order by effective_from, created_at, id) as n
          from public.teacher_pay_rules) x
 where x.id = r.id;
alter table public.teacher_pay_rules alter column version set not null;
alter table public.teacher_pay_rules add constraint teacher_pay_rules_version_key unique (teacher_id, version);
-- Two edits on the same day are two versions.
alter table public.teacher_pay_rules drop constraint teacher_pay_rules_teacher_id_effective_from_key;
create index teacher_pay_rules_in_force_idx on public.teacher_pay_rules (teacher_id, effective_from desc, version desc);

drop policy teacher_pay_rules_update on public.teacher_pay_rules;
revoke update on table public.teacher_pay_rules from authenticated;

-- ---------------------------------------------------------------------------
-- 2. A teacher's last day
-- ---------------------------------------------------------------------------
alter table public.teachers add column left_on date;
update public.teachers set left_on = (updated_at at time zone 'Africa/Cairo')::date where not active;
grant insert (left_on) on table public.teachers to authenticated;
grant update (left_on) on table public.teachers to authenticated;

create function public.teachers_left_on()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if old.active and not new.active and new.left_on is null then
    new.left_on := public.cairo_today();
  elsif not old.active and new.active then
    new.left_on := null;
  end if;
  return new;
end;
$$;
create trigger teachers_left_on before update on public.teachers
  for each row execute function public.teachers_left_on();

-- ---------------------------------------------------------------------------
-- 3. Ledger: adjustments, advances and payouts
-- ---------------------------------------------------------------------------
alter table public.ledger_entries
  add column adjustment_kind text check (adjustment_kind is null or adjustment_kind in ('bonus', 'deduction')),
  add column payout_kind text check (payout_kind is null or payout_kind in ('payout', 'advance'));

-- Drop the checks that name teacher payouts or required reasons (auto-named in 20261128120000), then state them again.
do $$
declare
  r record;
begin
  for r in select c.conname
             from pg_constraint c
            where c.conrelid = 'public.ledger_entries'::regclass and c.contype = 'c'
              and (pg_get_constraintdef(c.oid) like '%teacher_payout%'
                   or (pg_get_constraintdef(c.oid) like '%discount%' and pg_get_constraintdef(c.oid) like '%reason%'))
  loop
    execute format('alter table public.ledger_entries drop constraint %I', r.conname);
  end loop;
end;
$$;

alter table public.ledger_entries
  add constraint ledger_entries_type_check check (type in ('invoice', 'payment', 'reversal', 'refund', 'discount',
    'package_use', 'teacher_payout', 'teacher_adjustment')),
  add constraint ledger_entries_method_required check (type not in ('payment', 'refund', 'teacher_payout') or method is not null),
  add constraint ledger_entries_adjustment_no_method check (type <> 'teacher_adjustment' or method is null),
  add constraint ledger_entries_reason_required check (
    (type not in ('refund', 'discount', 'reversal', 'teacher_adjustment') and coalesce(payout_kind, '') <> 'advance')
    or char_length(btrim(coalesce(reason, ''))) > 0),
  -- Student money has a student; teacher money has a teacher and no student. Reversals copy the original.
  add constraint ledger_entries_teacher_no_student check (
    type = 'reversal' or (type in ('teacher_payout', 'teacher_adjustment')) = (student_id is null)),
  add constraint ledger_entries_teacher_entry check (type not in ('teacher_payout', 'teacher_adjustment') or teacher_id is not null),
  add constraint ledger_entries_teacher_only check (type in ('teacher_payout', 'teacher_adjustment', 'reversal') or teacher_id is null),
  add constraint ledger_entries_payout_month_type check (payout_month is null or type in ('teacher_payout', 'teacher_adjustment')),
  -- A payout settles a named (approved) month; an advance names none: the next statement deducts it.
  add constraint ledger_entries_payout_kind_month check (
    type <> 'teacher_payout' or ((coalesce(payout_kind, 'payout') = 'payout') = (payout_month is not null))),
  add constraint ledger_entries_adjustment_complete check (
    type <> 'teacher_adjustment' or (payout_month is not null and adjustment_kind is not null)),
  add constraint ledger_entries_adjustment_kind_type check (adjustment_kind is null or type = 'teacher_adjustment'),
  add constraint ledger_entries_payout_kind_type check (payout_kind is null or type = 'teacher_payout');

create index ledger_teacher_idx on public.ledger_entries (teacher_id) where teacher_id is not null;
create index ledger_class_date_idx on public.ledger_entries (class_id, business_date) where class_id is not null;

grant insert (adjustment_kind, payout_kind) on table public.ledger_entries to authenticated;

drop policy ledger_insert on public.ledger_entries;
create policy ledger_insert on public.ledger_entries for insert to authenticated
  with check (
    created_by = public.acting_uid()
    and not session_posting
    and (
      (type = 'payment' and (public.has_center_role(center_id, array['owner', 'accountant'])
                             or (public.has_center_role(center_id, array['front_desk']) and public.is_my_open_shift(shift_id))))
      or (type in ('invoice', 'refund', 'discount', 'teacher_payout', 'teacher_adjustment')
          and public.has_center_role(center_id, array['owner', 'accountant']))
      or (type = 'reversal' and public.can_reverse(reverses_entry_id)
          and (public.has_center_role(center_id, array['owner', 'accountant']) or public.is_my_open_shift(shift_id)))
    )
  );

-- ---------------------------------------------------------------------------
-- 4. Approved statements (frozen)
-- ---------------------------------------------------------------------------
create table public.teacher_statements (
  -- The approval's request key.
  id uuid primary key,
  center_id uuid not null references public.centers (id),
  teacher_id uuid not null,
  month date not null check (extract(day from month) = 1),
  branch_id uuid,
  sessions_held integer not null,
  present_students integer not null,
  collections_piastres bigint not null,
  pay_kind text,
  pay_amount_piastres bigint,
  pay_percent numeric(5, 2),
  base_payable_piastres bigint not null,
  late_changes_piastres bigint not null,
  bonuses_piastres bigint not null,
  deductions_piastres bigint not null,
  due_piastres bigint not null,
  advance_deducted_piastres bigint not null,
  -- What the approver saw: session lines, collections per class, adjustments, advances, late changes.
  lines jsonb not null,
  approved_by uuid default public.acting_uid() references auth.users (id),
  approved_by_name text not null default '' check (char_length(approved_by_name) <= 120),
  approved_at timestamptz not null default now(),
  unique (teacher_id, month),
  unique (id, center_id),
  foreign key (teacher_id, center_id) references public.teachers (id, center_id),
  foreign key (branch_id, center_id) references public.branches (id, center_id),
  check (due_piastres = base_payable_piastres + late_changes_piastres + bonuses_piastres - deductions_piastres)
);
create index teacher_statements_center_idx on public.teacher_statements (center_id, month);

create function public.teacher_statements_immutable()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  raise exception 'An approved statement cannot change; correct it with an adjustment in the next month'
    using errcode = '42501';
end;
$$;
create trigger teacher_statements_no_update before update or delete on public.teacher_statements
  for each row execute function public.teacher_statements_immutable();
create trigger teacher_statements_no_truncate before truncate on public.teacher_statements
  for each statement execute function public.teacher_statements_immutable();

alter table public.teacher_statements enable row level security;
create policy teacher_statements_select on public.teacher_statements for select to authenticated
  using (public.has_center_role(center_id, array['owner', 'accountant']) or public.is_my_teacher(teacher_id));
revoke all on table public.teacher_statements from public, anon, authenticated;
grant select on table public.teacher_statements to authenticated;

-- Months up to this one are closed for the teacher (the latest approved month), or null.
create function public.teacher_last_approved(p_teacher uuid)
returns date
language sql
stable
security definer
set search_path = public
as $$ select max(s.month) from public.teacher_statements s where s.teacher_id = p_teacher $$;

-- Advances (net of reversals) not yet deducted by an approved statement. Negative after an advance that was already
-- deducted is reversed: the next statement gives it back.
create function public.teacher_advance_pool(p_teacher uuid)
returns bigint
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
           select sum(case when e.type = 'reversal' then -e.amount_piastres else e.amount_piastres end)
             from public.ledger_entries e
             left join public.ledger_entries o on o.id = e.reverses_entry_id
            where coalesce(o.teacher_id, e.teacher_id) = p_teacher
              and coalesce(o.type, e.type) = 'teacher_payout' and coalesce(o.payout_kind, e.payout_kind) = 'advance'), 0)
       - coalesce((select sum(s.advance_deducted_piastres) from public.teacher_statements s where s.teacher_id = p_teacher), 0);
$$;

-- Bonuses and deductions recorded for a month, net of reversals.
create function public.teacher_adjustments(p_teacher uuid, p_month date, out bonuses bigint, out deductions bigint)
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(sum(x.v) filter (where x.k = 'bonus'), 0)::bigint, coalesce(sum(x.v) filter (where x.k = 'deduction'), 0)::bigint
    from (select coalesce(o.adjustment_kind, e.adjustment_kind) as k,
                 case when e.type = 'reversal' then -e.amount_piastres else e.amount_piastres end as v
            from public.ledger_entries e
            left join public.ledger_entries o on o.id = e.reverses_entry_id
           where coalesce(o.teacher_id, e.teacher_id) = p_teacher
             and coalesce(o.type, e.type) = 'teacher_adjustment'
             and coalesce(o.payout_month, e.payout_month) = p_month) x;
$$;

-- Payouts that settle a month, net of reversals.
create function public.teacher_month_payouts(p_teacher uuid, p_month date)
returns bigint
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(sum(case when e.type = 'reversal' then -e.amount_piastres else e.amount_piastres end), 0)::bigint
    from public.ledger_entries e
    left join public.ledger_entries o on o.id = e.reverses_entry_id
   where coalesce(o.teacher_id, e.teacher_id) = p_teacher
     and coalesce(o.type, e.type) = 'teacher_payout' and coalesce(o.payout_kind, e.payout_kind, 'payout') = 'payout'
     and coalesce(o.payout_month, e.payout_month) = p_month;
$$;

-- ---------------------------------------------------------------------------
-- 5. The live computation
-- ---------------------------------------------------------------------------
-- A teacher's month from live data. Pay follows who taught each approved session (sessions.teacher_id).
--   sessions_held     approved sessions the teacher taught in the month
--   present_students  present marks in those sessions (make-up students included)
--   collections       per class: payments − refunds dated in the month, net of reversals dated in it; shared between
--                     the teachers who taught its approved sessions that month by sessions taught (each share rounded
--                     to the piastre); with no approved session that month, all of it to the class's teacher
--   rule              the version in force on the month's last day
--   base payable      percentage: round(percent × collections / 100); per session: amount × sessions;
--                     per present student: amount × present; fixed monthly: amount (until the month the teacher left);
--                     room rent: collections − amount × sessions (not clamped: below zero the teacher owes the center)
create function public.teacher_pay_live(p_teacher uuid, p_month date, p_lines boolean default false,
  out sessions_held integer, out present_students integer, out collections_piastres bigint, out pay_kind text,
  out pay_amount_piastres bigint, out pay_percent numeric, out base_payable_piastres bigint, out sessions jsonb,
  out classes jsonb)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_t public.teachers%rowtype;
  v_m date := date_trunc('month', p_month)::date;
  v_end date := public.month_end(p_month);
begin
  select * into v_t from public.teachers where id = p_teacher;

  select count(*)::integer, coalesce(sum(x.present), 0)::integer
    into sessions_held, present_students
    from public.sessions s
    cross join lateral (select count(*) filter (where a.status = 'present') as present
                          from public.attendance a where a.session_id = s.id) x
   where s.teacher_id = p_teacher and s.status = 'approved' and s.session_date between v_m and v_end;

  with money as (
    select e.class_id,
           sum(case when coalesce(o.type, e.type) = 'payment'
                    then case when e.type = 'reversal' then -e.amount_piastres else e.amount_piastres end else 0 end) as payments,
           sum(case when coalesce(o.type, e.type) = 'refund'
                    then case when e.type = 'reversal' then -e.amount_piastres else e.amount_piastres end else 0 end) as refunds
      from public.ledger_entries e
      left join public.ledger_entries o on o.id = e.reverses_entry_id
     where e.center_id = v_t.center_id and e.class_id is not null
       and coalesce(o.type, e.type) in ('payment', 'refund')
       and e.business_date between v_m and v_end
     group by e.class_id
  ),
  taught as (
    select s.class_id, count(*) filter (where s.teacher_id = p_teacher) as mine, count(*) as total
      from public.sessions s
     where s.center_id = v_t.center_id and s.status = 'approved' and s.teacher_id is not null
       and s.session_date between v_m and v_end
     group by s.class_id
  ),
  shares as (
    select m.class_id, c.class_code, c.name, m.payments, m.refunds, coalesce(t.mine, 0) as mine, coalesce(t.total, 0) as total,
           case when t.total is null then m.payments - m.refunds
                else round((m.payments - m.refunds)::numeric * t.mine / t.total)::bigint end as share
      from money m
      join public.classes c on c.id = m.class_id
      left join taught t on t.class_id = m.class_id
     where (t.total is null and c.teacher_id = p_teacher) or coalesce(t.mine, 0) > 0
  )
  select coalesce(sum(sh.share), 0)::bigint,
         case when p_lines then coalesce(jsonb_agg(jsonb_build_object(
           'class_id', sh.class_id, 'class_code', sh.class_code, 'class_name', sh.name,
           'payments_piastres', sh.payments, 'refunds_piastres', sh.refunds, 'net_piastres', sh.payments - sh.refunds,
           'sessions_mine', sh.mine, 'sessions_total', sh.total, 'share_piastres', sh.share)
           order by sh.class_code), '[]'::jsonb) end
    into collections_piastres, classes
    from shares sh;

  select r.kind, r.amount_piastres, r.percent into pay_kind, pay_amount_piastres, pay_percent
    from public.teacher_pay_rules r
   where r.teacher_id = p_teacher and r.effective_from <= v_end
   order by r.effective_from desc, r.version desc
   limit 1;

  base_payable_piastres := coalesce(case pay_kind
    when 'percentage' then round(pay_percent * collections_piastres / 100)::bigint
    when 'per_session' then pay_amount_piastres * sessions_held
    when 'per_present_student' then pay_amount_piastres * present_students
    when 'fixed_monthly' then case when v_t.left_on is null or v_m <= date_trunc('month', v_t.left_on)::date
                                   then pay_amount_piastres else 0 end
    when 'room_rent' then collections_piastres - pay_amount_piastres * sessions_held
  end, 0);

  if p_lines then
    select coalesce(jsonb_agg(jsonb_build_object(
             'session_id', s.id, 'date', s.session_date, 'class_id', c.id, 'class_code', c.class_code,
             'class_name', c.name, 'branch_name', b.name, 'present', x.present, 'absent', x.absent,
             'excused', x.excused, 'makeups', x.makeups,
             'substitute', c.teacher_id is distinct from p_teacher, 'class_teacher_name', ct.name)
             order by s.session_date, c.class_code), '[]'::jsonb)
      into sessions
      from public.sessions s
      join public.classes c on c.id = s.class_id
      left join public.branches b on b.id = c.branch_id
      left join public.teachers ct on ct.id = c.teacher_id
      cross join lateral (
        select count(*) filter (where a.status = 'present') as present,
               count(*) filter (where a.status = 'absent') as absent,
               count(*) filter (where a.status = 'excused') as excused,
               count(*) filter (where a.status = 'present' and a.is_makeup) as makeups
          from public.attendance a where a.session_id = s.id) x
     where s.teacher_id = p_teacher and s.status = 'approved' and s.session_date between v_m and v_end;
  end if;
end;
$$;

-- Months in which a teacher has anything to be paid or settled, up to the current month: approved sessions taught,
-- a collections share, adjustments, payouts, advances (by date), fixed monthly pay, approved statements.
create function public.teacher_activity_months(p_teacher uuid)
returns setof date
language sql
stable
security definer
set search_path = public
as $$
  with t as (select * from public.teachers where id = p_teacher),
  coll as (
    select e.class_id, date_trunc('month', e.business_date)::date as m
      from public.ledger_entries e
      left join public.ledger_entries o on o.id = e.reverses_entry_id
      join t on e.center_id = t.center_id
     where e.class_id is not null and coalesce(o.type, e.type) in ('payment', 'refund')
     group by 1, 2
  ),
  fixed as (
    select g::date as m
      from t
      cross join lateral (select min(r.effective_from) as f from public.teacher_pay_rules r
                           where r.teacher_id = t.id and r.kind = 'fixed_monthly') x
      cross join lateral generate_series(
        date_trunc('month', x.f::timestamp),
        least(date_trunc('month', public.cairo_today()::timestamp),
              coalesce(date_trunc('month', t.left_on::timestamp), 'infinity'::timestamp)),
        interval '1 month') g
     where x.f is not null
       and (select r.kind from public.teacher_pay_rules r
             where r.teacher_id = t.id and r.effective_from <= public.month_end(g::date)
             order by r.effective_from desc, r.version desc limit 1) = 'fixed_monthly'
  )
  select distinct a.m from (
    select date_trunc('month', s.session_date)::date
      from public.sessions s where s.teacher_id = p_teacher and s.status = 'approved'
    union
    select coll.m
      from coll join public.classes c on c.id = coll.class_id
     where exists (select 1 from public.sessions s
                    where s.class_id = coll.class_id and s.status = 'approved' and s.teacher_id = p_teacher
                      and s.session_date between coll.m and public.month_end(coll.m))
        or (c.teacher_id = p_teacher
            and not exists (select 1 from public.sessions s
                             where s.class_id = coll.class_id and s.status = 'approved' and s.teacher_id is not null
                               and s.session_date between coll.m and public.month_end(coll.m)))
    union
    select e.payout_month from public.ledger_entries e
     where e.teacher_id = p_teacher and e.type in ('teacher_adjustment', 'teacher_payout') and e.payout_month is not null
    union
    select date_trunc('month', e.business_date)::date from public.ledger_entries e
     where e.teacher_id = p_teacher and e.type = 'teacher_payout' and e.payout_kind = 'advance'
    union
    select fixed.m from fixed
    union
    select s.month from public.teacher_statements s where s.teacher_id = p_teacher
  ) a(m)
  where a.m <= date_trunc('month', public.cairo_today())::date;
$$;

-- What the next statement of a teacher carries: the month it belongs to (the first open month with activity after the
-- latest approved month, else the month after it when something is carried), the late changes (live base of every
-- month before it − what approved statements took: base + late changes), and the advance deduction.
create function public.teacher_carry(p_teacher uuid, p_month date default null,
  out month date, out late_changes_piastres bigint, out advance_pool_piastres bigint)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_last date := public.teacher_last_approved(p_teacher);
  v_live bigint := 0;
  v_m date;
begin
  month := coalesce(p_month, (select min(a.m) from public.teacher_activity_months(p_teacher) a(m)
                               where (v_last is null or a.m > v_last)
                                 and not exists (select 1 from public.teacher_statements s
                                                  where s.teacher_id = p_teacher and s.month = a.m)));
  for v_m in select a.m from public.teacher_activity_months(p_teacher) a(m)
              where month is null or a.m < month loop
    v_live := v_live + (public.teacher_pay_live(p_teacher, v_m)).base_payable_piastres;
  end loop;
  late_changes_piastres := v_live - coalesce((select sum(s.base_payable_piastres + s.late_changes_piastres)
                                                from public.teacher_statements s where s.teacher_id = p_teacher), 0);
  advance_pool_piastres := public.teacher_advance_pool(p_teacher);
  if month is null and v_last is not null and (late_changes_piastres <> 0 or advance_pool_piastres <> 0) then
    month := (v_last + interval '1 month')::date;
  end if;
end;
$$;

-- Advance deducted by a statement: what is pending, up to the due amount; a negative pool is given back in full.
create function public.advance_deduction(p_pool bigint, p_due bigint)
returns bigint
language sql
immutable
set search_path = public
as $$ select case when p_pool < 0 then p_pool else least(p_pool, greatest(p_due, 0)) end $$;

-- One row per teacher and month: approved months (frozen figures, live payouts) and open months after the latest
-- approved one (live figures; the next statement shows the late changes and the advance deduction).
-- Owner and accountant see their centers' teachers; a teacher sees only themselves.
create function public.teacher_pay_months(p_center uuid default null, p_teacher uuid default null)
returns table (center_id uuid, teacher_id uuid, month date, status text, sessions_held integer, present_students integer,
  collections_piastres bigint, pay_kind text, pay_amount_piastres bigint, pay_percent numeric,
  base_payable_piastres bigint, late_changes_piastres bigint, bonuses_piastres bigint, deductions_piastres bigint,
  due_piastres bigint, advance_deducted_piastres bigint, payouts_piastres bigint, paid_piastres bigint,
  remaining_piastres bigint, approved_at timestamptz, approved_by_name text)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_t public.teachers%rowtype;
  v_last date;
  v_carry record;
  v_m date;
  v_st public.teacher_statements%rowtype;
  v_live record;
  v_adj record;
begin
  for v_t in
    select t.* from public.teachers t
     where (p_center is null or t.center_id = p_center) and (p_teacher is null or t.id = p_teacher)
       and (public.has_center_role(t.center_id, array['owner', 'accountant']) or public.is_my_teacher(t.id))
     order by t.center_id, t.name, t.id
  loop
    v_last := public.teacher_last_approved(v_t.id);
    select * into v_carry from public.teacher_carry(v_t.id);
    for v_m in
      select a.m from public.teacher_activity_months(v_t.id) a(m)
       where v_last is null or a.m > v_last
          or exists (select 1 from public.teacher_statements s where s.teacher_id = v_t.id and s.month = a.m)
      union
      select v_carry.month where v_carry.month is not null
      order by 1
    loop
      center_id := v_t.center_id;
      teacher_id := v_t.id;
      month := v_m;
      payouts_piastres := public.teacher_month_payouts(v_t.id, v_m);
      select * into v_st from public.teacher_statements s where s.teacher_id = v_t.id and s.month = v_m;
      if v_st.id is not null then
        status := 'approved';
        sessions_held := v_st.sessions_held;
        present_students := v_st.present_students;
        collections_piastres := v_st.collections_piastres;
        pay_kind := v_st.pay_kind;
        pay_amount_piastres := v_st.pay_amount_piastres;
        pay_percent := v_st.pay_percent;
        base_payable_piastres := v_st.base_payable_piastres;
        late_changes_piastres := v_st.late_changes_piastres;
        bonuses_piastres := v_st.bonuses_piastres;
        deductions_piastres := v_st.deductions_piastres;
        due_piastres := v_st.due_piastres;
        advance_deducted_piastres := v_st.advance_deducted_piastres;
        approved_at := v_st.approved_at;
        approved_by_name := v_st.approved_by_name;
      else
        select * into v_live from public.teacher_pay_live(v_t.id, v_m);
        select * into v_adj from public.teacher_adjustments(v_t.id, v_m);
        status := 'open';
        sessions_held := v_live.sessions_held;
        present_students := v_live.present_students;
        collections_piastres := v_live.collections_piastres;
        pay_kind := v_live.pay_kind;
        pay_amount_piastres := v_live.pay_amount_piastres;
        pay_percent := v_live.pay_percent;
        base_payable_piastres := v_live.base_payable_piastres;
        late_changes_piastres := case when v_m = v_carry.month then v_carry.late_changes_piastres else 0 end;
        bonuses_piastres := v_adj.bonuses;
        deductions_piastres := v_adj.deductions;
        due_piastres := base_payable_piastres + late_changes_piastres + bonuses_piastres - deductions_piastres;
        advance_deducted_piastres := case when v_m = v_carry.month
                                          then public.advance_deduction(v_carry.advance_pool_piastres, due_piastres) else 0 end;
        approved_at := null;
        approved_by_name := null;
      end if;
      paid_piastres := advance_deducted_piastres + payouts_piastres;
      remaining_piastres := due_piastres - paid_piastres;
      return next;
    end loop;
  end loop;
end;
$$;

-- The same rows as a view (payable_piastres and outstanding_piastres keep the step 2 names).
drop view public.teacher_payables_monthly;
create view public.teacher_payables_monthly as
  select m.*, m.base_payable_piastres as payable_piastres, m.remaining_piastres as outstanding_piastres
    from public.teacher_pay_months() m;

-- ---------------------------------------------------------------------------
-- The statement document
-- ---------------------------------------------------------------------------
-- Everything a statement shows, for owner, accountant or the teacher themselves. Collections are per class totals,
-- never per student. An approved month returns what was approved (with live payouts); an open month live figures.
create function public.teacher_statement(p_teacher uuid, p_month date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_t public.teachers%rowtype;
  v_m date := date_trunc('month', p_month)::date;
  v_row record;
  v_st public.teacher_statements%rowtype;
  v_live record;
  v_carry record;
  v_lines jsonb;
  v_last date;
begin
  select * into v_t from public.teachers where id = p_teacher;
  if v_t.id is null
     or not (public.has_center_role(v_t.center_id, array['owner', 'accountant']) or public.is_my_teacher(v_t.id)) then
    raise exception 'Statement not found' using errcode = '42501';
  end if;
  select * into v_row from public.teacher_pay_months(v_t.center_id, p_teacher) r where r.month = v_m;
  select * into v_st from public.teacher_statements s where s.teacher_id = p_teacher and s.month = v_m;
  v_last := public.teacher_last_approved(p_teacher);
  if v_st.id is not null then
    v_lines := v_st.lines;
  else
    select * into v_live from public.teacher_pay_live(p_teacher, v_m, true);
    select * into v_carry from public.teacher_carry(p_teacher);
    v_lines := jsonb_build_object(
      'sessions', coalesce(v_live.sessions, '[]'::jsonb),
      'classes', coalesce(v_live.classes, '[]'::jsonb),
      'adjustments', public.teacher_adjustment_lines(p_teacher, v_m),
      'advances', case when v_m = v_carry.month then public.teacher_pending_advances(p_teacher) else '[]'::jsonb end,
      'advance_pool_piastres', case when v_m = v_carry.month then v_carry.advance_pool_piastres else 0 end,
      'late', case when v_m = v_carry.month then public.teacher_late_lines(p_teacher, v_m) else '[]'::jsonb end);
  end if;
  return jsonb_build_object(
    'teacher', jsonb_build_object('id', v_t.id, 'name', v_t.name, 'phone', v_t.phone, 'branch_id', v_t.branch_id,
                                  'active', v_t.active, 'left_on', v_t.left_on),
    'center', (select jsonb_build_object('id', c.id, 'name', c.name) from public.centers c where c.id = v_t.center_id),
    'month', v_m,
    'status', coalesce(v_row.status, case when v_last is not null and v_m <= v_last then 'closed' else 'open' end),
    'ended', public.month_end(v_m) < public.cairo_today(),
    'figures', jsonb_build_object(
      'sessions_held', coalesce(v_row.sessions_held, 0), 'present_students', coalesce(v_row.present_students, 0),
      'collections_piastres', coalesce(v_row.collections_piastres, 0),
      'pay_kind', v_row.pay_kind, 'pay_amount_piastres', v_row.pay_amount_piastres, 'pay_percent', v_row.pay_percent,
      'base_payable_piastres', coalesce(v_row.base_payable_piastres, 0),
      'late_changes_piastres', coalesce(v_row.late_changes_piastres, 0),
      'bonuses_piastres', coalesce(v_row.bonuses_piastres, 0), 'deductions_piastres', coalesce(v_row.deductions_piastres, 0),
      'due_piastres', coalesce(v_row.due_piastres, 0),
      'advance_deducted_piastres', coalesce(v_row.advance_deducted_piastres, 0),
      'payouts_piastres', coalesce(v_row.payouts_piastres, 0), 'paid_piastres', coalesce(v_row.paid_piastres, 0),
      'remaining_piastres', coalesce(v_row.remaining_piastres, 0)),
    'lines', v_lines,
    'payouts', public.teacher_payout_lines(p_teacher, v_m),
    'drafts', (select coalesce(jsonb_agg(jsonb_build_object('session_id', s.id, 'date', s.session_date,
                                 'class_code', c.class_code, 'class_name', c.name) order by s.session_date), '[]'::jsonb)
                 from public.sessions s join public.classes c on c.id = s.class_id
                where s.teacher_id = p_teacher and s.status = 'draft'
                  and s.session_date between v_m and public.month_end(v_m)),
    'approved_at', v_st.approved_at,
    'approved_by_name', v_st.approved_by_name,
    -- Over all months: everything due − everything paid (payouts and advances, deducted or not).
    'balance_piastres', coalesce((select sum(r.due_piastres) from public.teacher_pay_months(v_t.center_id, p_teacher) r), 0)
      - coalesce((select sum(case when e.type = 'reversal' then -e.amount_piastres else e.amount_piastres end)
                    from public.ledger_entries e left join public.ledger_entries o on o.id = e.reverses_entry_id
                   where coalesce(o.teacher_id, e.teacher_id) = p_teacher and coalesce(o.type, e.type) = 'teacher_payout'), 0)
  );
end;
$$;

create function public.teacher_adjustment_lines(p_teacher uuid, p_month date)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'entry_code', e.entry_code, 'kind', e.adjustment_kind,
           'amount_piastres', e.amount_piastres, 'reason', e.reason, 'date', e.business_date, 'by', e.created_by_name,
           'reversed', exists (select 1 from public.ledger_entries r where r.reverses_entry_id = e.id))
           order by e.created_at), '[]'::jsonb)
    from public.ledger_entries e
   where e.teacher_id = p_teacher and e.type = 'teacher_adjustment' and e.payout_month = p_month;
$$;

create function public.teacher_payout_lines(p_teacher uuid, p_month date)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'entry_code', e.entry_code, 'amount_piastres', e.amount_piastres,
           'method', e.method, 'reference', e.reference, 'date', e.business_date, 'by', e.created_by_name,
           'reversed', exists (select 1 from public.ledger_entries r where r.reverses_entry_id = e.id))
           order by e.business_date, e.created_at), '[]'::jsonb)
    from public.ledger_entries e
   where e.teacher_id = p_teacher and e.type = 'teacher_payout' and coalesce(e.payout_kind, 'payout') = 'payout'
     and e.payout_month = p_month;
$$;

-- Advances and advance reversals recorded since the teacher's latest approval. (An advance larger than one
-- statement's due stays in the pool; the statement shows the pool, these are the new entries.)
create function public.teacher_pending_advances(p_teacher uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'entry_code', e.entry_code, 'type', e.type,
           'amount_piastres', e.amount_piastres, 'method', e.method, 'date', e.business_date, 'reason', e.reason,
           'by', e.created_by_name) order by e.business_date, e.created_at), '[]'::jsonb)
    from public.ledger_entries e
    left join public.ledger_entries o on o.id = e.reverses_entry_id
   where coalesce(o.teacher_id, e.teacher_id) = p_teacher
     and coalesce(o.type, e.type) = 'teacher_payout' and coalesce(o.payout_kind, e.payout_kind) = 'advance'
     and e.created_at > coalesce((select max(s.approved_at) from public.teacher_statements s
                                   where s.teacher_id = p_teacher), '-infinity');
$$;

-- Why a statement carries late changes: per earlier month, what was approved and what the month gives now, plus the
-- sessions approved and attendance changed after that month's approval.
create function public.teacher_late_lines(p_teacher uuid, p_month date)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'month', a.m,
           'approved_piastres', coalesce(s.base_payable_piastres, 0),
           'now_piastres', (public.teacher_pay_live(p_teacher, a.m)).base_payable_piastres,
           'already_carried_piastres', coalesce((select sum(x.late_changes_piastres) from public.teacher_statements x
                                                  where x.teacher_id = p_teacher and x.month > a.m), 0),
           'late_sessions', (select coalesce(jsonb_agg(jsonb_build_object('date', ss.session_date, 'class_code', c.class_code,
                                     'approved_at', ss.approved_at) order by ss.session_date), '[]'::jsonb)
                               from public.sessions ss join public.classes c on c.id = ss.class_id
                              where ss.teacher_id = p_teacher and ss.status = 'approved'
                                and ss.session_date between a.m and public.month_end(a.m)
                                and (s.id is null or ss.approved_at > s.approved_at)),
           'amendments', (select count(*) from public.attendance_amendments am join public.sessions ss on ss.id = am.session_id
                           where ss.teacher_id = p_teacher and ss.session_date between a.m and public.month_end(a.m)
                             and (s.id is null or am.amended_at > s.approved_at)))
           order by a.m), '[]'::jsonb)
    from public.teacher_activity_months(p_teacher) a(m)
    left join public.teacher_statements s on s.teacher_id = p_teacher and s.month = a.m
   where a.m < p_month
     and (public.teacher_pay_live(p_teacher, a.m)).base_payable_piastres <> coalesce(s.base_payable_piastres, 0);
$$;

-- ---------------------------------------------------------------------------
-- Approval
-- ---------------------------------------------------------------------------
-- Owner or accountant. The month must have ended; earlier months with activity must be approved first. The caller
-- sends the due amount the preview showed: approval is refused if it moved meanwhile. Idempotent by p_id.
create function public.approve_teacher_statement(p_id uuid, p_teacher uuid, p_month date, p_expected_due_piastres bigint)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_t public.teachers%rowtype;
  v_m date := date_trunc('month', p_month)::date;
  v_existing public.teacher_statements%rowtype;
  v_last date;
  v_earlier date;
  v_live record;
  v_carry record;
  v_adj record;
  v_due bigint;
begin
  if p_id is null then
    raise exception 'A request key is required' using errcode = '22023';
  end if;
  select * into v_existing from public.teacher_statements where id = p_id;
  if v_existing.id is not null then
    if v_existing.teacher_id = p_teacher and v_existing.month = v_m then
      return public.teacher_statement(p_teacher, v_m);
    end if;
    raise exception 'This request key was already used for another statement' using errcode = '23505';
  end if;
  select * into v_t from public.teachers where id = p_teacher;
  if v_t.id is null or not public.has_center_role(v_t.center_id, array['owner', 'accountant']) then
    raise exception 'Teacher not found' using errcode = '42501';
  end if;
  perform public.lock_teacher_pay(p_teacher);
  if exists (select 1 from public.teacher_statements s where s.teacher_id = p_teacher and s.month = v_m) then
    raise exception 'This month is already approved' using errcode = '55000';
  end if;
  if public.month_end(v_m) >= public.cairo_today() then
    raise exception 'This month has not ended yet' using errcode = '22023';
  end if;
  v_last := public.teacher_last_approved(p_teacher);
  if v_last is not null and v_m <= v_last then
    raise exception 'Pay up to % is already approved', to_char(v_last, 'YYYY-MM') using errcode = '55000';
  end if;
  select min(a.m) into v_earlier from public.teacher_activity_months(p_teacher) a(m)
   where a.m < v_m and (v_last is null or a.m > v_last);
  if v_earlier is not null then
    raise exception 'Approve % first', to_char(v_earlier, 'YYYY-MM') using errcode = '55000';
  end if;

  select * into v_live from public.teacher_pay_live(p_teacher, v_m, true);
  select * into v_carry from public.teacher_carry(p_teacher, v_m);
  select * into v_adj from public.teacher_adjustments(p_teacher, v_m);
  v_due := v_live.base_payable_piastres + v_carry.late_changes_piastres + v_adj.bonuses - v_adj.deductions;
  if p_expected_due_piastres is distinct from v_due then
    raise exception 'The statement changed since it was opened; review it again' using errcode = '40001';
  end if;

  insert into public.teacher_statements (id, center_id, teacher_id, month, branch_id, sessions_held, present_students,
    collections_piastres, pay_kind, pay_amount_piastres, pay_percent, base_payable_piastres, late_changes_piastres,
    bonuses_piastres, deductions_piastres, due_piastres, advance_deducted_piastres, lines, approved_by_name)
  values (p_id, v_t.center_id, p_teacher, v_m, v_t.branch_id, v_live.sessions_held, v_live.present_students,
    v_live.collections_piastres, v_live.pay_kind, v_live.pay_amount_piastres, v_live.pay_percent,
    v_live.base_payable_piastres, v_carry.late_changes_piastres, v_adj.bonuses, v_adj.deductions, v_due,
    public.advance_deduction(v_carry.advance_pool_piastres, v_due),
    jsonb_build_object(
      'sessions', coalesce(v_live.sessions, '[]'::jsonb),
      'classes', coalesce(v_live.classes, '[]'::jsonb),
      'adjustments', public.teacher_adjustment_lines(p_teacher, v_m),
      'advances', public.teacher_pending_advances(p_teacher),
      'advance_pool_piastres', v_carry.advance_pool_piastres,
      'late', public.teacher_late_lines(p_teacher, v_m)),
    left(coalesce(public.member_display_name(public.acting_uid()), ''), 120));
  return public.teacher_statement(p_teacher, v_m);
end;
$$;

-- ---------------------------------------------------------------------------
-- Payouts, advances and adjustments (security invoker: the ledger policies decide who may write)
-- ---------------------------------------------------------------------------
-- The branch a teacher's money is recorded in: the teacher's, else the center's first branch (caller's rights).
create function public.teacher_money_branch(p_center uuid, p_teacher uuid)
returns uuid
language sql
stable
security invoker
set search_path = public
as $$
  select coalesce(t.branch_id, (select b.id from public.branches b where b.center_id = p_center
                                 order by b.created_at, b.id limit 1))
    from public.teachers t where t.id = p_teacher and t.center_id = p_center;
$$;

-- p_kind 'payout' settles an approved month (p_month); 'advance' names no month and needs a reason. p_id is the
-- idempotency key. A payout dated today goes into the caller's open shift.
create function public.record_teacher_payout(p_id uuid, p_center uuid, p_teacher uuid, p_kind text,
  p_amount_piastres bigint, p_method text, p_date date default null, p_month date default null,
  p_reference text default null, p_note text default null, p_reason text default null)
returns public.ledger_entries
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_entry public.ledger_entries%rowtype;
  v_date date := coalesce(p_date, public.cairo_today());
  v_month date := case when p_kind = 'payout' then date_trunc('month', p_month)::date end;
  v_branch uuid;
begin
  if p_id is null then
    raise exception 'A request key is required' using errcode = '22023';
  end if;
  select * into v_entry from public.ledger_entries where id = p_id;
  if v_entry.id is not null then
    if v_entry.type = 'teacher_payout' and v_entry.teacher_id = p_teacher and v_entry.amount_piastres = p_amount_piastres
       and coalesce(v_entry.payout_kind, 'payout') = p_kind and v_entry.payout_month is not distinct from v_month then
      return v_entry;
    end if;
    raise exception 'This request key was already used for another entry' using errcode = '23505';
  end if;
  if p_kind not in ('payout', 'advance') then
    raise exception 'Unknown payout kind' using errcode = '22023';
  end if;
  if p_amount_piastres is null or p_amount_piastres <= 0 then
    raise exception 'Amount must be greater than zero' using errcode = '22023';
  end if;
  if p_kind = 'payout' and v_month is null then
    raise exception 'Choose the month this payout settles' using errcode = '22023';
  end if;
  if p_kind = 'advance' and char_length(btrim(coalesce(p_reason, ''))) = 0 then
    raise exception 'A reason is required' using errcode = '22023';
  end if;
  v_branch := public.teacher_money_branch(p_center, p_teacher);
  if v_branch is null then
    raise exception 'Teacher not found' using errcode = '42501';
  end if;
  begin
    insert into public.ledger_entries (id, center_id, type, teacher_id, branch_id, business_date, amount_piastres, method,
      reference, note, reason, payout_month, payout_kind, shift_id)
    values (p_id, p_center, 'teacher_payout', p_teacher, v_branch, v_date, p_amount_piastres, p_method,
      nullif(btrim(coalesce(p_reference, '')), ''), nullif(btrim(coalesce(p_note, '')), ''),
      nullif(btrim(coalesce(p_reason, '')), ''), v_month, p_kind,
      case when v_date = public.cairo_today() then public.my_open_shift(p_center) end)
    returning * into v_entry;
  exception when unique_violation then
    select * into v_entry from public.ledger_entries where id = p_id;
    if v_entry.id is null or v_entry.teacher_id <> p_teacher or v_entry.amount_piastres <> p_amount_piastres then
      raise;
    end if;
  end;
  return v_entry;
end;
$$;

create function public.record_teacher_adjustment(p_id uuid, p_center uuid, p_teacher uuid, p_month date, p_kind text,
  p_amount_piastres bigint, p_reason text)
returns public.ledger_entries
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_entry public.ledger_entries%rowtype;
  v_month date := date_trunc('month', p_month)::date;
  v_branch uuid;
begin
  if p_id is null then
    raise exception 'A request key is required' using errcode = '22023';
  end if;
  select * into v_entry from public.ledger_entries where id = p_id;
  if v_entry.id is not null then
    if v_entry.type = 'teacher_adjustment' and v_entry.teacher_id = p_teacher and v_entry.amount_piastres = p_amount_piastres
       and v_entry.adjustment_kind = p_kind and v_entry.payout_month = v_month then
      return v_entry;
    end if;
    raise exception 'This request key was already used for another entry' using errcode = '23505';
  end if;
  if p_kind not in ('bonus', 'deduction') then
    raise exception 'Unknown adjustment' using errcode = '22023';
  end if;
  if p_amount_piastres is null or p_amount_piastres <= 0 then
    raise exception 'Amount must be greater than zero' using errcode = '22023';
  end if;
  if char_length(btrim(coalesce(p_reason, ''))) = 0 then
    raise exception 'A reason is required' using errcode = '22023';
  end if;
  v_branch := public.teacher_money_branch(p_center, p_teacher);
  if v_branch is null then
    raise exception 'Teacher not found' using errcode = '42501';
  end if;
  begin
    insert into public.ledger_entries (id, center_id, type, teacher_id, branch_id, amount_piastres, reason, payout_month,
      adjustment_kind)
    values (p_id, p_center, 'teacher_adjustment', p_teacher, v_branch, p_amount_piastres, btrim(p_reason), v_month, p_kind)
    returning * into v_entry;
  exception when unique_violation then
    select * into v_entry from public.ledger_entries where id = p_id;
    if v_entry.id is null or v_entry.teacher_id <> p_teacher or v_entry.amount_piastres <> p_amount_piastres then
      raise;
    end if;
  end;
  return v_entry;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Guards
-- ---------------------------------------------------------------------------
-- Teacher money, whoever inserts it: a closed month refuses adjustments and adjustment reversals; a payout needs the
-- month approved and never exceeds what remains of it.
create function public.ledger_entries_teacher_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_original public.ledger_entries%rowtype;
  v_last date;
  v_st public.teacher_statements%rowtype;
  v_remaining bigint;
begin
  if new.type = 'reversal' then
    select * into v_original from public.ledger_entries where id = new.reverses_entry_id;
    if v_original.type = 'teacher_adjustment' then
      perform public.lock_teacher_pay(v_original.teacher_id);
      v_last := public.teacher_last_approved(v_original.teacher_id);
      if v_last is not null and v_original.payout_month <= v_last then
        raise exception 'This adjustment belongs to an approved month; record the opposite adjustment in the open month'
          using errcode = '55000';
      end if;
    end if;
    return new;
  end if;
  if new.type not in ('teacher_payout', 'teacher_adjustment') then
    return new;
  end if;
  -- Who may pay teachers is the ledger policy's question; answer it before the month rules (signed-in callers).
  if auth.uid() is not null and not public.has_center_role(new.center_id, array['owner', 'accountant']) then
    raise exception 'Only the owner or an accountant records teacher pay' using errcode = '42501';
  end if;
  perform public.lock_teacher_pay(new.teacher_id);
  v_last := public.teacher_last_approved(new.teacher_id);
  if new.type = 'teacher_adjustment' then
    if v_last is not null and new.payout_month <= v_last then
      raise exception 'Pay up to % is approved; record this for a later month', to_char(v_last, 'YYYY-MM')
        using errcode = '55000';
    end if;
    if new.payout_month > date_trunc('month', public.cairo_today())::date then
      raise exception 'An adjustment cannot be for a future month' using errcode = '22023';
    end if;
    return new;
  end if;
  if coalesce(new.payout_kind, 'payout') = 'payout' and not public.history_load() then
    select * into v_st from public.teacher_statements s where s.teacher_id = new.teacher_id and s.month = new.payout_month;
    if v_st.id is null then
      raise exception 'Approve this month''s statement first; before approval, record an advance' using errcode = '55000';
    end if;
    v_remaining := v_st.due_piastres - v_st.advance_deducted_piastres
                   - public.teacher_month_payouts(new.teacher_id, new.payout_month);
    if new.amount_piastres > v_remaining then
      raise exception 'This is more than what remains for this month (% piastres)', greatest(v_remaining, 0)
        using errcode = '22023';
    end if;
  end if;
  return new;
end;
$$;
-- Fires after ledger_entries_prepare (alphabetical order), so reversals already carry the original's teacher.
create trigger ledger_entries_teacher_guard before insert on public.ledger_entries
  for each row execute function public.ledger_entries_teacher_guard();

-- Pay-rule versions: numbered per teacher; never inside a closed month; after the first, never before this month.
create function public.teacher_pay_rules_prepare()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_last date;
begin
  perform public.lock_teacher_pay(new.teacher_id);
  select coalesce(max(r.version), 0) + 1 into new.version from public.teacher_pay_rules r where r.teacher_id = new.teacher_id;
  v_last := public.teacher_last_approved(new.teacher_id);
  if v_last is not null and new.effective_from <= public.month_end(v_last) then
    raise exception 'Pay up to % is approved; the new rule can start from %', to_char(v_last, 'YYYY-MM'),
      to_char(v_last + interval '1 month', 'YYYY-MM-DD') using errcode = '55000';
  end if;
  if new.version > 1 and not public.history_load()
     and new.effective_from < date_trunc('month', public.cairo_today())::date then
    raise exception 'A new pay rule cannot start before this month' using errcode = '22023';
  end if;
  return new;
end;
$$;
create trigger teacher_pay_rules_prepare before insert on public.teacher_pay_rules
  for each row execute function public.teacher_pay_rules_prepare();

create function public.teacher_pay_rules_immutable()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  raise exception 'Pay rules are versions; add a new version instead' using errcode = '42501';
end;
$$;
create trigger teacher_pay_rules_no_update before update on public.teacher_pay_rules
  for each row execute function public.teacher_pay_rules_immutable();

-- ---------------------------------------------------------------------------
-- 7. Owner report and payments
-- ---------------------------------------------------------------------------
-- One month, per branch, a "none" row for teachers without a branch (only when it has figures) and the total:
--   billed / discounts      invoices and discounts dated in the month, net of reversals dated in it
--   collected               payments − refunds dated in the month, net of reversals
--   outstanding / owing     student balances owed at the month's end, and how many students owe
--   prepaid                 student credit at the month's end
--   unassigned              collected from students without a class on the payment (net)
--   teacher_dues            due of the month's statements, by the teacher's branch
--   payouts                 payouts and advances dated in the month (net of reversals), by the teacher's branch
--   net                     collected − teacher dues
create function public.owner_monthly_report(p_center uuid, p_month date)
returns table (row_kind text, branch_id uuid, branch_name text, billed_piastres bigint, discounts_piastres bigint,
  collected_piastres bigint, unassigned_piastres bigint, outstanding_piastres bigint, prepaid_piastres bigint,
  owing_students integer, teacher_dues_piastres bigint, payouts_piastres bigint, net_piastres bigint)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_m date := date_trunc('month', p_month)::date;
  v_end date := public.month_end(p_month);
begin
  if not public.has_center_role(p_center, array['owner', 'accountant']) then
    raise exception 'Report not found' using errcode = '42501';
  end if;
  return query
  with rows_ as (
    select br.id as bid, br.name as bname, 'branch'::text as kind, 1 as ord, br.created_at as created
      from public.branches br where br.center_id = p_center
    union all select null::uuid, null::text, 'none', 2, null::timestamptz
    union all select null::uuid, null::text, 'total', 3, null::timestamptz
  ),
  fx as (
    select l.* from public.ledger_effects l where l.center_id = p_center and l.business_date <= v_end
  ),
  dues as (
    select t.branch_id as tb, r.due_piastres as due
      from public.teacher_pay_months(p_center) r join public.teachers t on t.id = r.teacher_id
     where r.month = v_m
  ),
  pays as (
    select t.branch_id as tb, case when l.type = 'reversal' then -l.amount_piastres else l.amount_piastres end as amount
      from public.ledger_entries l
      left join public.ledger_entries o on o.id = l.reverses_entry_id
      join public.teachers t on t.id = coalesce(o.teacher_id, l.teacher_id)
     where l.center_id = p_center and coalesce(o.type, l.type) = 'teacher_payout'
       and l.business_date between v_m and v_end
  ),
  figures as (
    select r.kind, r.bid, r.bname, r.ord, r.created,
           case when r.kind = 'none' then 0 else coalesce((select sum(x.signed_piastres) from fx x
             where x.effect_type = 'invoice' and x.business_date >= v_m and (r.kind = 'total' or x.branch_id = r.bid)), 0) end
             as billed,
           case when r.kind = 'none' then 0 else coalesce((select sum(x.signed_piastres) from fx x
             where x.effect_type = 'discount' and x.business_date >= v_m and (r.kind = 'total' or x.branch_id = r.bid)), 0) end
             as discounts,
           case when r.kind = 'none' then 0 else coalesce((select sum(case x.effect_type when 'payment' then x.signed_piastres
             else -x.signed_piastres end) from fx x where x.effect_type in ('payment', 'refund') and x.business_date >= v_m
             and (r.kind = 'total' or x.branch_id = r.bid)), 0) end as collected,
           case when r.kind = 'none' then 0 else coalesce((select sum(case x.effect_type when 'payment' then x.signed_piastres
             else -x.signed_piastres end) from fx x where x.effect_type in ('payment', 'refund') and x.business_date >= v_m
             and x.class_id is null and x.student_id is not null and (r.kind = 'total' or x.branch_id = r.bid)), 0) end
             as unassigned,
           bal.outstanding, bal.prepaid, bal.owing,
           coalesce((select sum(d.due) from dues d
             where r.kind = 'total' or (r.kind = 'none' and d.tb is null) or d.tb = r.bid), 0) as teacher_dues,
           coalesce((select sum(p.amount) from pays p
             where r.kind = 'total' or (r.kind = 'none' and p.tb is null) or p.tb = r.bid), 0) as payouts,
           (select count(*) from dues d where d.tb is null) as unbranched
      from rows_ r
      cross join lateral (
        select coalesce(sum(b.bal) filter (where b.bal > 0), 0) as outstanding,
               coalesce(-sum(b.bal) filter (where b.bal < 0), 0) as prepaid,
               count(*) filter (where b.bal > 0) as owing
          from (select sum(x.balance_delta_piastres) as bal from fx x
                 where r.kind <> 'none' and x.student_id is not null and (r.kind = 'total' or x.branch_id = r.bid)
                 group by x.student_id) b) bal
  )
  select f.kind, f.bid, f.bname, f.billed::bigint, f.discounts::bigint, f.collected::bigint, f.unassigned::bigint,
         f.outstanding::bigint, f.prepaid::bigint, f.owing::integer, f.teacher_dues::bigint, f.payouts::bigint,
         (f.collected - f.teacher_dues)::bigint
    from figures f
   where f.kind <> 'none' or f.unbranched > 0 or f.payouts <> 0
   order by f.ord, f.created, f.bname;
end;
$$;

-- record_payment as in 20261129100000, plus: with no class given, the student's only active enrollment's class.
create or replace function public.record_payment(p_id uuid, p_center uuid, p_student uuid, p_amount_piastres bigint,
  p_method text, p_class uuid default null, p_reference text default null, p_note text default null)
returns public.ledger_entries
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_entry public.ledger_entries%rowtype;
  v_class uuid := p_class;
  v_branch uuid;
  v_shift uuid;
begin
  if p_id is null then
    raise exception 'A request key is required' using errcode = '22023';
  end if;
  select * into v_entry from public.ledger_entries where id = p_id;
  if v_entry.id is not null then
    if v_entry.center_id = p_center and v_entry.type = 'payment' and v_entry.student_id = p_student
       and v_entry.amount_piastres = p_amount_piastres and v_entry.method = p_method then
      return v_entry;
    end if;
    raise exception 'This request key was already used for another entry' using errcode = '23505';
  end if;
  if p_amount_piastres is null or p_amount_piastres <= 0 then
    raise exception 'Amount must be greater than zero' using errcode = '22023';
  end if;
  if v_class is null then
    select min(e.class_id::text)::uuid into v_class
      from public.enrollments e
     where e.student_id = p_student and e.center_id = p_center and e.status = 'active'
    having count(*) = 1;
  end if;
  if v_class is not null then
    select c.branch_id into v_branch from public.classes c where c.id = v_class and c.center_id = p_center;
  else
    select s.branch_id into v_branch from public.students s where s.id = p_student and s.center_id = p_center;
  end if;
  if v_branch is null then
    raise exception 'Student not found' using errcode = '42501';
  end if;
  v_shift := public.my_open_shift(p_center);
  if v_shift is null and public.member_role(p_center) = 'front_desk' then
    insert into public.shifts (center_id, branch_id) values (p_center, v_branch) returning id into v_shift;
  end if;
  begin
    insert into public.ledger_entries (id, center_id, type, student_id, class_id, branch_id, amount_piastres, method,
      reference, note, shift_id)
    values (p_id, p_center, 'payment', p_student, v_class, v_branch, p_amount_piastres, p_method,
      nullif(btrim(coalesce(p_reference, '')), ''), nullif(btrim(coalesce(p_note, '')), ''), v_shift)
    returning * into v_entry;
  exception when unique_violation then
    -- The same request arrived twice at once: return the entry the other one wrote.
    select * into v_entry from public.ledger_entries where id = p_id;
    if v_entry.id is null or v_entry.student_id <> p_student or v_entry.amount_piastres <> p_amount_piastres then
      raise;
    end if;
  end;
  return v_entry;
end;
$$;

-- Ledger lines as before (20261218090000), plus the teacher and the teacher-money columns.
create or replace view public.ledger_lines with (security_invoker = true) as
  select e.id, e.center_id, e.entry_code, e.type, o.entry_code as reverses_code, o.type as reverses_type,
         e.student_id, s.student_code, e.class_id, c.class_code, e.branch_id, b.name as branch_name, e.session_id,
         e.business_date, e.amount_piastres, e.method, e.reference, e.note, e.reason, e.package_sessions,
         e.package_overage, e.session_posting, e.shift_id, e.created_by_name, e.created_at,
         exists (select 1 from public.ledger_entries r where r.reverses_entry_id = e.id) as is_reversed,
         e.receipt_no, e.door_session_id, e.possible_duplicate_of,
         e.teacher_id, t.name as teacher_name, e.payout_month, coalesce(e.payout_kind, o.payout_kind) as payout_kind,
         coalesce(e.adjustment_kind, o.adjustment_kind) as adjustment_kind
    from public.ledger_entries e
    left join public.ledger_entries o on o.id = e.reverses_entry_id
    left join public.students s on s.id = e.student_id
    left join public.classes c on c.id = e.class_id
    left join public.branches b on b.id = e.branch_id
    left join public.teachers t on t.id = e.teacher_id;

-- "My week" for the signed-in teacher: their weekly slots and the sessions they taught or teach in the 7 days from
-- p_from (substitutions included), with present counts. Runs with the caller's rights.
create function public.teacher_week(p_center uuid, p_from date)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  with me as (
    select t.id, t.name from public.teachers t
     where t.center_id = p_center and t.user_id = auth.uid() and public.is_my_teacher(t.id)
     limit 1
  )
  select jsonb_build_object(
    'teacher', (select jsonb_build_object('id', me.id, 'name', me.name) from me),
    'slots', (select coalesce(jsonb_agg(jsonb_build_object('class_id', c.id, 'class_code', c.class_code,
                'class_name', c.name, 'branch_name', b.name, 'weekday', cs.weekday, 'start', cs.start_time,
                'duration_minutes', cs.duration_minutes) order by cs.weekday, cs.start_time), '[]'::jsonb)
                from me join public.class_directory c on c.teacher_id = me.id and c.active
                join public.class_schedules cs on cs.class_id = c.id
                left join public.branches b on b.id = c.branch_id),
    'sessions', (select coalesce(jsonb_agg(jsonb_build_object('session_id', s.id, 'date', s.session_date,
                   'class_id', c.id, 'class_code', c.class_code, 'class_name', c.name, 'status', s.status,
                   'present', (select count(*) from public.attendance a where a.session_id = s.id and a.status = 'present'),
                   'substitute', c.teacher_id is distinct from me.id) order by s.session_date, c.class_code), '[]'::jsonb)
                   from me join public.sessions s on s.teacher_id = me.id
                   join public.class_directory c on c.id = s.class_id
                  where s.session_date between p_from and p_from + 6)
  );
$$;

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------
revoke all on function public.history_load() from public, anon, authenticated;
revoke all on function public.lock_teacher_pay(uuid) from public, anon, authenticated;
revoke all on function public.month_end(date) from public, anon;
grant execute on function public.month_end(date) to authenticated;
revoke all on function public.teachers_left_on() from public, anon, authenticated;
revoke all on function public.teacher_statements_immutable() from public, anon, authenticated;
revoke all on function public.teacher_last_approved(uuid) from public, anon, authenticated;
revoke all on function public.teacher_advance_pool(uuid) from public, anon, authenticated;
revoke all on function public.teacher_adjustments(uuid, date) from public, anon, authenticated;
revoke all on function public.teacher_month_payouts(uuid, date) from public, anon, authenticated;
revoke all on function public.teacher_pay_live(uuid, date, boolean) from public, anon, authenticated;
revoke all on function public.teacher_activity_months(uuid) from public, anon, authenticated;
revoke all on function public.teacher_carry(uuid, date) from public, anon, authenticated;
revoke all on function public.advance_deduction(bigint, bigint) from public, anon, authenticated;
revoke all on function public.teacher_adjustment_lines(uuid, date) from public, anon, authenticated;
revoke all on function public.teacher_payout_lines(uuid, date) from public, anon, authenticated;
revoke all on function public.teacher_pending_advances(uuid) from public, anon, authenticated;
revoke all on function public.teacher_late_lines(uuid, date) from public, anon, authenticated;
revoke all on function public.teacher_money_branch(uuid, uuid) from public, anon;
grant execute on function public.teacher_money_branch(uuid, uuid) to authenticated;
revoke all on function public.ledger_entries_teacher_guard() from public, anon, authenticated;
revoke all on function public.teacher_pay_rules_prepare() from public, anon, authenticated;
revoke all on function public.teacher_pay_rules_immutable() from public, anon, authenticated;

revoke all on function public.teacher_pay_months(uuid, uuid) from public, anon;
revoke all on function public.teacher_statement(uuid, date) from public, anon;
revoke all on function public.approve_teacher_statement(uuid, uuid, date, bigint) from public, anon;
revoke all on function public.record_teacher_payout(uuid, uuid, uuid, text, bigint, text, date, date, text, text, text) from public, anon;
revoke all on function public.record_teacher_adjustment(uuid, uuid, uuid, date, text, bigint, text) from public, anon;
revoke all on function public.owner_monthly_report(uuid, date) from public, anon;
revoke all on function public.teacher_week(uuid, date) from public, anon;
grant execute on function public.teacher_pay_months(uuid, uuid) to authenticated;
grant execute on function public.teacher_statement(uuid, date) to authenticated;
grant execute on function public.approve_teacher_statement(uuid, uuid, date, bigint) to authenticated;
grant execute on function public.record_teacher_payout(uuid, uuid, uuid, text, bigint, text, date, date, text, text, text) to authenticated;
grant execute on function public.record_teacher_adjustment(uuid, uuid, uuid, date, text, bigint, text) to authenticated;
grant execute on function public.owner_monthly_report(uuid, date) to authenticated;
grant execute on function public.teacher_week(uuid, date) to authenticated;

revoke all on table public.teacher_payables_monthly from public, anon, authenticated;
grant select on table public.teacher_payables_monthly to authenticated;
