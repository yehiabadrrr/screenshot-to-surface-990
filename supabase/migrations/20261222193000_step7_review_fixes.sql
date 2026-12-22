-- Step 7, fixes from the review before release (20261219120000 is already applied to the test project, so this fixes
-- forward). No ledger rows, statements or pay rules change.
--   1. A teacher who left and came back is not owed fixed pay for the months between: the time away is recorded.
--   2. Collections of a class in a month without an approved session go to the teacher of its nearest approved session,
--      not to whoever teaches the class now, so moving a class does not move past months' money.
--   3. "Changes to earlier months" lists a month only while something of it is not settled yet.
--   4. A retry that crosses its first attempt gets the saved approval or payout, not a refusal.
--   5. A statement works out the teacher's months once for its figures and once for the list of late changes.

-- ---------------------------------------------------------------------------
-- 1. Time away
-- ---------------------------------------------------------------------------
-- One row per leave that ended with a return; the current leave (if any) is teachers.left_on.
create table public.teacher_leave_periods (
  id uuid primary key default gen_random_uuid(),
  center_id uuid not null references public.centers (id),
  teacher_id uuid not null,
  left_on date not null,
  returned_on date not null,
  created_by uuid default public.acting_uid() references auth.users (id),
  created_at timestamptz not null default now(),
  foreign key (teacher_id, center_id) references public.teachers (id, center_id),
  check (returned_on >= left_on)
);
create index teacher_leave_periods_teacher_idx on public.teacher_leave_periods (teacher_id, left_on);

alter table public.teacher_leave_periods enable row level security;
create policy teacher_leave_periods_select on public.teacher_leave_periods for select to authenticated
  using (public.has_center_role(center_id, array['owner', 'accountant']) or public.is_my_teacher(teacher_id));
-- Written only by the trigger below.
revoke all on table public.teacher_leave_periods from public, anon, authenticated;
grant select on table public.teacher_leave_periods to authenticated;

-- Leaving sets the last day (today unless given); coming back records the time away and clears it. Security definer:
-- clients cannot write teacher_leave_periods themselves.
create or replace function public.teachers_left_on()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.active and not new.active and new.left_on is null then
    new.left_on := public.cairo_today();
  elsif not old.active and new.active then
    if old.left_on < public.cairo_today() then
      insert into public.teacher_leave_periods (center_id, teacher_id, left_on, returned_on)
      values (old.center_id, old.id, old.left_on, public.cairo_today());
    end if;
    new.left_on := null;
  end if;
  return new;
end;
$$;

-- Whether a teacher was away for a whole month: after the month they left in, and (if they came back) before the month
-- they came back in. The months of leaving and returning are worked in, so fixed pay counts them.
create function public.teacher_away(p_teacher uuid, p_month date)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.teachers t
                  where t.id = p_teacher and date_trunc('month', p_month::timestamp) > date_trunc('month', t.left_on::timestamp))
      or exists (select 1 from public.teacher_leave_periods l
                  where l.teacher_id = p_teacher
                    and date_trunc('month', p_month::timestamp) > date_trunc('month', l.left_on::timestamp)
                    and date_trunc('month', p_month::timestamp) < date_trunc('month', l.returned_on::timestamp));
$$;

-- ---------------------------------------------------------------------------
-- 2. Who a class's collections belong to in a month without an approved session
-- ---------------------------------------------------------------------------
-- The teacher who taught the class's nearest approved session: days from the last one before the month to its first day,
-- or from its last day to the first one after it; the earlier one when both are as near. A class that never had an
-- approved session: its teacher.
create function public.class_month_teacher(p_class uuid, p_month date)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select x.teacher_id
       from ((select s.teacher_id, date_trunc('month', p_month)::date - s.session_date as days, 0 as later
                from public.sessions s
               where s.class_id = p_class and s.status = 'approved' and s.teacher_id is not null
                 and s.session_date < date_trunc('month', p_month)::date
               order by s.session_date desc limit 1)
             union all
             (select s.teacher_id, s.session_date - public.month_end(p_month), 1
                from public.sessions s
               where s.class_id = p_class and s.status = 'approved' and s.teacher_id is not null
                 and s.session_date > public.month_end(p_month)
               order by s.session_date limit 1)) x
      order by x.days, x.later limit 1),
    (select c.teacher_id from public.classes c where c.id = p_class));
$$;

-- As in 20261219120000 (see its comment for the pay rules), except: with no approved session in the month, a class's
-- collections go to class_month_teacher; fixed pay stops for the months teacher_away gives.
create or replace function public.teacher_pay_live(p_teacher uuid, p_month date, p_lines boolean default false,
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
     where case when t.total is null then public.class_month_teacher(m.class_id, v_m) = p_teacher else t.mine > 0 end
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
    when 'fixed_monthly' then case when public.teacher_away(p_teacher, v_m) then 0 else pay_amount_piastres end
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

-- As in 20261219120000, with the same two rules.
create or replace function public.teacher_activity_months(p_teacher uuid)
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
        date_trunc('month', x.f::timestamp), date_trunc('month', public.cairo_today()::timestamp), interval '1 month') g
     where x.f is not null and not public.teacher_away(t.id, g::date)
       and (select r.kind from public.teacher_pay_rules r
             where r.teacher_id = t.id and r.effective_from <= public.month_end(g::date)
             order by r.effective_from desc, r.version desc limit 1) = 'fixed_monthly'
  )
  select distinct a.m from (
    select date_trunc('month', s.session_date)::date
      from public.sessions s where s.teacher_id = p_teacher and s.status = 'approved'
    union
    select coll.m
      from coll
     where exists (select 1 from public.sessions s
                    where s.class_id = coll.class_id and s.status = 'approved' and s.teacher_id = p_teacher
                      and s.session_date between coll.m and public.month_end(coll.m))
        or (not exists (select 1 from public.sessions s
                         where s.class_id = coll.class_id and s.status = 'approved' and s.teacher_id is not null
                           and s.session_date between coll.m and public.month_end(coll.m))
            and public.class_month_teacher(coll.class_id, coll.m) = p_teacher)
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

-- As in 20261219120000; the activity months are read once.
create or replace function public.teacher_carry(p_teacher uuid, p_month date default null,
  out month date, out late_changes_piastres bigint, out advance_pool_piastres bigint)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_last date := public.teacher_last_approved(p_teacher);
  v_months date[] := array(select a.m from public.teacher_activity_months(p_teacher) a(m) order by a.m);
  v_live bigint := 0;
  v_m date;
begin
  month := coalesce(p_month, (select min(a.m) from unnest(v_months) a(m)
                               where (v_last is null or a.m > v_last)
                                 and not exists (select 1 from public.teacher_statements s
                                                  where s.teacher_id = p_teacher and s.month = a.m)));
  for v_m in select a.m from unnest(v_months) a(m) where month is null or a.m < month loop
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

-- ---------------------------------------------------------------------------
-- 3. Changes to earlier months
-- ---------------------------------------------------------------------------
-- Why a statement carries late changes: per earlier month, the base approved for it, what later statements already
-- carried of its changes, and what the month gives now. A month is listed while now differs from the other two together,
-- so the listed differences (now - approved - already carried) add up to the statement's late changes. What a month was
-- last settled at is its "now" in the latest statement that listed it, else its approved base.
-- Late sessions and attendance changes are those since the teacher's latest approval.
create or replace function public.teacher_late_lines(p_teacher uuid, p_month date)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with st as (
    select s.month, s.base_payable_piastres, s.approved_at, s.lines from public.teacher_statements s where s.teacher_id = p_teacher
  ),
  listed as (
    select distinct on (l.line->>'month') (l.line->>'month')::date as m, (l.line->>'now_piastres')::bigint as settled
      from st cross join lateral jsonb_array_elements(st.lines->'late') l(line)
     order by l.line->>'month', st.month desc
  ),
  -- A month listed before may have nothing left to pay now, and so no activity.
  months as (
    select a.m from public.teacher_activity_months(p_teacher) a(m) where a.m < p_month
    union
    select listed.m from listed where listed.m < p_month
  ),
  x as (
    select months.m, coalesce(st.base_payable_piastres, 0) as approved,
           coalesce(listed.settled, st.base_payable_piastres, 0) as settled, live.base_payable_piastres as given
      from months
      left join st on st.month = months.m
      left join listed on listed.m = months.m
      cross join lateral public.teacher_pay_live(p_teacher, months.m) live
  ),
  latest as (select coalesce(max(st.approved_at), '-infinity') as at from st)
  select coalesce(jsonb_agg(jsonb_build_object(
           'month', x.m,
           'approved_piastres', x.approved,
           'already_carried_piastres', x.settled - x.approved,
           'now_piastres', x.given,
           'late_sessions', (select coalesce(jsonb_agg(jsonb_build_object('date', ss.session_date, 'class_code', c.class_code,
                                     'approved_at', ss.approved_at) order by ss.session_date), '[]'::jsonb)
                               from public.sessions ss join public.classes c on c.id = ss.class_id
                              where ss.teacher_id = p_teacher and ss.status = 'approved'
                                and ss.session_date between x.m and public.month_end(x.m) and ss.approved_at > latest.at),
           'amendments', (select count(*) from public.attendance_amendments am join public.sessions ss on ss.id = am.session_id
                           where ss.teacher_id = p_teacher and ss.session_date between x.m and public.month_end(x.m)
                             and am.amended_at > latest.at))
           order by x.m), '[]'::jsonb)
    from x cross join latest
   where x.given <> x.settled;
$$;

-- As in 20261219120000, reading teacher_pay_months once.
create or replace function public.teacher_statement(p_teacher uuid, p_month date)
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
  v_lines jsonb;
  v_last date;
begin
  select * into v_t from public.teachers where id = p_teacher;
  if v_t.id is null
     or not (public.has_center_role(v_t.center_id, array['owner', 'accountant']) or public.is_my_teacher(v_t.id)) then
    raise exception 'Statement not found' using errcode = '42501';
  end if;
  -- The teacher's months, computed once: this month's row (if any), everything due over all months, and the month the
  -- late changes and advances belong to (the first open one, as teacher_carry gives it).
  with months as materialized (select * from public.teacher_pay_months(v_t.center_id, p_teacher)),
  totals as (select coalesce(sum(r.due_piastres), 0) as due_total, min(r.month) filter (where r.status = 'open') as carry_month
               from months r)
  select r.*, totals.due_total, totals.carry_month into v_row from totals left join months r on r.month = v_m;
  select * into v_st from public.teacher_statements s where s.teacher_id = p_teacher and s.month = v_m;
  v_last := public.teacher_last_approved(p_teacher);
  if v_st.id is not null then
    v_lines := v_st.lines;
  else
    select * into v_live from public.teacher_pay_live(p_teacher, v_m, true);
    v_lines := jsonb_build_object(
      'sessions', coalesce(v_live.sessions, '[]'::jsonb),
      'classes', coalesce(v_live.classes, '[]'::jsonb),
      'adjustments', public.teacher_adjustment_lines(p_teacher, v_m),
      'advances', case when v_m = v_row.carry_month then public.teacher_pending_advances(p_teacher) else '[]'::jsonb end,
      'advance_pool_piastres', case when v_m = v_row.carry_month then public.teacher_advance_pool(p_teacher) else 0 end,
      'late', case when v_m = v_row.carry_month then public.teacher_late_lines(p_teacher, v_m) else '[]'::jsonb end);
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
    'balance_piastres', v_row.due_total
      - coalesce((select sum(case when e.type = 'reversal' then -e.amount_piastres else e.amount_piastres end)
                    from public.ledger_entries e left join public.ledger_entries o on o.id = e.reverses_entry_id
                   where coalesce(o.teacher_id, e.teacher_id) = p_teacher and coalesce(o.type, e.type) = 'teacher_payout'), 0)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. A retry that crosses its first attempt
-- ---------------------------------------------------------------------------
-- As in 20261219120000, plus: the request key is checked again once the teacher's pay is locked.
create or replace function public.approve_teacher_statement(p_id uuid, p_teacher uuid, p_month date, p_expected_due_piastres bigint)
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
  -- The same request may have been saved while this one waited for the lock: return what it saved.
  if exists (select 1 from public.teacher_statements s where s.id = p_id and s.teacher_id = p_teacher and s.month = v_m) then
    return public.teacher_statement(p_teacher, v_m);
  end if;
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

create or replace function public.ledger_entries_teacher_guard()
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
  -- The same request may have been saved while this one waited for the lock. Its key is taken, so this insert cannot
  -- succeed: let it end as a duplicate, which the record functions answer with the saved entry, instead of refusing it
  -- for the money the first one already used.
  if exists (select 1 from public.ledger_entries e where e.id = new.id) then
    return new;
  end if;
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

revoke all on function public.teacher_away(uuid, date) from public, anon, authenticated;
revoke all on function public.class_month_teacher(uuid, date) from public, anon, authenticated;
