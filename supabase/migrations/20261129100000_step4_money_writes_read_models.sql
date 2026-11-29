-- Step 4: the console writes money and attendance to the database (decision of 2026-11-29).
--
-- Writes: every money write goes through a function that takes an idempotency key, one per form submission.
-- Retrying with the same key returns the first result and never writes twice; a key reused for different details
-- is refused. Payments, reversals and corrections run as the caller (security invoker), so the ledger's RLS
-- policies still decide who may write what. Attendance is saved one student at a time, so two devices marking the
-- same session never overwrite each other's students.
--
-- Read models: one call returns the overview and finance figures for any number of periods, plus views for
-- prepaid sessions left and attendance rates. Every figure follows the effective-date rule of migration
-- 20261128130000: an entry counts on its own business date and a reversal on its own.
--
-- approve_session, amend_attendance and sell_package gain an optional key as their last argument (drop and
-- recreate: the bodies are those of 20261128120000 plus the key). Calls without a key behave as before.
--
-- Fix forward: amend_attendance in 20261128120000 posted nothing when a student without a linked entry (unmarked
-- or absent) was changed to a billable status on an approved session. The recreated function posts the charge.

-- ---------------------------------------------------------------------------
-- Idempotency keys stored on the rows they created
-- ---------------------------------------------------------------------------
alter table public.sessions add column approval_request uuid unique;
alter table public.attendance_amendments add column request_id uuid unique;
-- Display names for "approved by" and "changed by", as ledger entries keep created_by_name.
alter table public.sessions add column approved_by_name text check (char_length(approved_by_name) <= 120);
alter table public.attendance_amendments add column amended_by_name text check (char_length(amended_by_name) <= 120);

-- The acting person's open shift in a center, if any.
create function public.my_open_shift(p_center uuid)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select s.id from public.shifts s
   where s.center_id = p_center and s.opened_by = public.acting_uid() and s.closed_at is null
   limit 1;
$$;

-- ---------------------------------------------------------------------------
-- Payments
-- ---------------------------------------------------------------------------
-- Records a payment dated today. p_id is the idempotency key and becomes the entry's id. The branch is the class's
-- (else the student's). Front desk payments go into the person's open shift, which is opened if they have none.
create function public.record_payment(p_id uuid, p_center uuid, p_student uuid, p_amount_piastres bigint, p_method text,
  p_class uuid default null, p_reference text default null, p_note text default null)
returns public.ledger_entries
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_entry public.ledger_entries%rowtype;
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
  if p_class is not null then
    select c.branch_id into v_branch from public.classes c where c.id = p_class and c.center_id = p_center;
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
    values (p_id, p_center, 'payment', p_student, p_class, v_branch, p_amount_piastres, p_method,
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

-- ---------------------------------------------------------------------------
-- Reversals and corrections
-- ---------------------------------------------------------------------------
-- Reverses one entry today, with a reason. Attendance postings are changed through amend_attendance instead.
create function public.reverse_entry(p_id uuid, p_entry uuid, p_reason text)
returns public.ledger_entries
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_entry public.ledger_entries%rowtype;
  v_original public.ledger_entries%rowtype;
begin
  if p_id is null then
    raise exception 'A request key is required' using errcode = '22023';
  end if;
  select * into v_entry from public.ledger_entries where id = p_id;
  if v_entry.id is not null then
    if v_entry.type = 'reversal' and v_entry.reverses_entry_id = p_entry then
      return v_entry;
    end if;
    raise exception 'This request key was already used for another entry' using errcode = '23505';
  end if;
  if char_length(btrim(coalesce(p_reason, ''))) = 0 then
    raise exception 'A reason is required' using errcode = '22023';
  end if;
  select * into v_original from public.ledger_entries where id = p_entry;
  if v_original.id is null then
    raise exception 'The entry to reverse was not found' using errcode = '42501';
  end if;
  if v_original.session_id is not null or v_original.type = 'package_use' then
    raise exception 'Attendance charges change with the attendance, not here' using errcode = '22023';
  end if;
  begin
    insert into public.ledger_entries (id, center_id, type, branch_id, reverses_entry_id, reason, shift_id)
    values (p_id, v_original.center_id, 'reversal', v_original.branch_id, p_entry, btrim(p_reason),
      public.my_open_shift(v_original.center_id))
    returning * into v_entry;
  exception when unique_violation then
    select * into v_entry from public.ledger_entries where id = p_id;
    if v_entry.id is null or v_entry.reverses_entry_id is distinct from p_entry then
      raise;
    end if;
  end;
  return v_entry;
end;
$$;

-- Corrects a payment, refund or discount: a reversal and, when an amount is given, a replacement entry with the
-- corrected amount, both dated today, in one transaction. Returns the reversal, then the replacement.
create function public.correct_entry(p_reversal_id uuid, p_replacement_id uuid, p_entry uuid, p_reason text,
  p_amount_piastres bigint default null)
returns setof public.ledger_entries
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_reversal public.ledger_entries%rowtype;
  v_original public.ledger_entries%rowtype;
  v_replacement public.ledger_entries%rowtype;
begin
  select * into v_original from public.ledger_entries where id = p_entry;
  if v_original.id is not null and v_original.type not in ('payment', 'refund', 'discount') then
    raise exception 'Only payments, refunds and discounts can be corrected' using errcode = '22023';
  end if;
  v_reversal := public.reverse_entry(p_reversal_id, p_entry, p_reason);
  return next v_reversal;
  if p_amount_piastres is null then
    return;
  end if;
  if p_amount_piastres <= 0 then
    raise exception 'Amount must be greater than zero' using errcode = '22023';
  end if;
  if p_replacement_id is null then
    raise exception 'A request key is required' using errcode = '22023';
  end if;
  select * into v_replacement from public.ledger_entries where id = p_replacement_id;
  if v_replacement.id is null then
    insert into public.ledger_entries (id, center_id, type, student_id, class_id, branch_id, amount_piastres, method,
      reference, note, reason, shift_id)
    values (p_replacement_id, v_original.center_id, v_original.type, v_original.student_id, v_original.class_id,
      v_original.branch_id, p_amount_piastres, v_original.method, v_original.reference,
      left('Corrects ' || v_original.entry_code || coalesce(' · ' || v_original.note, ''), 300), btrim(p_reason),
      public.my_open_shift(v_original.center_id))
    returning * into v_replacement;
  elsif v_replacement.type <> v_original.type or v_replacement.amount_piastres <> p_amount_piastres
        or v_replacement.student_id is distinct from v_original.student_id then
    raise exception 'This request key was already used for another entry' using errcode = '23505';
  end if;
  return next v_replacement;
end;
$$;

-- ---------------------------------------------------------------------------
-- Packages (as 20261128120000, plus the key)
-- ---------------------------------------------------------------------------
drop function public.sell_package(uuid);
create function public.sell_package(p_enrollment uuid, p_id uuid default null)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_enrollment public.enrollments%rowtype;
  v_rule public.billing_rule;
  v_branch uuid;
  v_existing public.ledger_entries%rowtype;
  v_id uuid;
begin
  select * into v_enrollment from public.enrollments where id = p_enrollment;
  if v_enrollment.id is null
     or not public.has_center_role(v_enrollment.center_id, array['owner', 'accountant', 'front_desk']) then
    raise exception 'Enrollment not found' using errcode = '42501';
  end if;
  if p_id is not null then
    select * into v_existing from public.ledger_entries where id = p_id;
    if v_existing.id is not null then
      if v_existing.type = 'invoice' and v_existing.package_sessions is not null
         and v_existing.student_id = v_enrollment.student_id and v_existing.class_id = v_enrollment.class_id then
        return v_existing.id;
      end if;
      raise exception 'This request key was already used for another entry' using errcode = '23505';
    end if;
  end if;
  v_rule := public.effective_rule(p_enrollment);
  if v_rule.kind <> 'package' then
    raise exception 'This enrollment is not on a package' using errcode = '22023';
  end if;
  select branch_id into v_branch from public.classes where id = v_enrollment.class_id;
  insert into public.ledger_entries (id, center_id, type, student_id, class_id, branch_id, amount_piastres, package_sessions, note)
  values (coalesce(p_id, gen_random_uuid()), v_enrollment.center_id, 'invoice', v_enrollment.student_id,
    v_enrollment.class_id, v_branch, v_rule.package_price_piastres, v_rule.package_sessions,
    'Package · ' || v_rule.package_sessions || ' sessions')
  returning id into v_id;
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Attendance
-- ---------------------------------------------------------------------------
-- Opens the session of a class on a date if needed and saves the given marks, one row per student:
-- p_marks = {"<student uuid>": "present" | "absent" | "excused" | null}. null clears that student's mark.
-- Students not in p_marks are untouched. With p_only_unmarked, students someone already marked keep their mark
-- (used by "Mark all present"). Returns the session id; an empty p_marks only opens the session.
create function public.mark_attendance(p_center uuid, p_class uuid, p_date date, p_marks jsonb default '{}'::jsonb,
  p_only_unmarked boolean default false)
returns uuid
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_session uuid;
  v_mark record;
begin
  insert into public.sessions (center_id, class_id, session_date) values (p_center, p_class, p_date)
  on conflict (class_id, session_date) do nothing;
  select s.id into v_session from public.sessions s
   where s.class_id = p_class and s.session_date = p_date and s.center_id = p_center;
  if v_session is null then
    raise exception 'Session not found' using errcode = '42501';
  end if;
  for v_mark in select key::uuid as student_id, value as status from jsonb_each_text(coalesce(p_marks, '{}'::jsonb)) loop
    if v_mark.status is null then
      if not p_only_unmarked then
        delete from public.attendance a where a.session_id = v_session and a.student_id = v_mark.student_id;
      end if;
    elsif p_only_unmarked then
      insert into public.attendance (center_id, session_id, student_id, status)
      values (p_center, v_session, v_mark.student_id, v_mark.status)
      on conflict (session_id, student_id) do nothing;
    else
      insert into public.attendance (center_id, session_id, student_id, status)
      values (p_center, v_session, v_mark.student_id, v_mark.status)
      on conflict (session_id, student_id) do update set status = excluded.status
        where public.attendance.status is distinct from excluded.status;
    end if;
  end loop;
  return v_session;
end;
$$;

-- Approves a draft session (as 20261128120000, plus the key). Retrying with the same key returns the first result.
drop function public.approve_session(uuid);
create function public.approve_session(p_session uuid, p_request uuid default null)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_session public.sessions%rowtype;
  v_mark public.attendance%rowtype;
  v_count integer := 0;
begin
  select * into v_session from public.sessions where id = p_session for update;
  if v_session.id is null
     or not public.can_mark_session(v_session.class_id, v_session.session_date, v_session.teacher_id) then
    raise exception 'Session not found' using errcode = '42501';
  end if;
  if v_session.status = 'approved' then
    if p_request is not null and v_session.approval_request = p_request then
      return (select count(*)::integer from public.ledger_entries e where e.session_id = p_session and e.session_posting);
    end if;
    raise exception 'This session is already approved' using errcode = '55000';
  end if;
  for v_mark in
    select a.* from public.attendance a join public.students s on s.id = a.student_id
     where a.session_id = p_session order by s.student_code
  loop
    if public.post_mark(v_session, v_mark, v_session.session_date, true,
                        'Session ' || v_session.session_date, null) is not null then
      v_count := v_count + 1;
    end if;
  end loop;
  update public.sessions
     set status = 'approved', approved_at = now(), approved_by = auth.uid(), approval_request = p_request,
         approved_by_name = left(coalesce(public.member_display_name(public.acting_uid()), ''), 120)
   where id = p_session;
  return v_count;
end;
$$;

-- Changes a mark on an approved session (as 20261128120000, plus the key).
drop function public.amend_attendance(uuid, uuid, text, text, uuid);
create function public.amend_attendance(p_session uuid, p_student uuid, p_status text, p_reason text,
  p_enrollment uuid default null, p_request uuid default null)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_session public.sessions%rowtype;
  v_mark public.attendance%rowtype;
  v_from text;
  v_linked public.ledger_entries%rowtype;
  v_rule public.billing_rule;
  v_out record;
  v_enrollment public.enrollments%rowtype;
  v_reversal uuid;
  v_created uuid;
  v_audit uuid;
begin
  if p_request is not null then
    select a.id into v_audit from public.attendance_amendments a
     where a.request_id = p_request and a.session_id = p_session and a.student_id = p_student;
    if v_audit is not null then
      return v_audit;
    end if;
  end if;
  if char_length(btrim(coalesce(p_reason, ''))) = 0 then
    raise exception 'A reason is required' using errcode = '22023';
  end if;
  if p_status not in ('present', 'absent', 'excused') then
    raise exception 'Unknown attendance status' using errcode = '22023';
  end if;
  select * into v_session from public.sessions where id = p_session for update;
  if v_session.id is null
     or not (public.has_center_role(v_session.center_id, array['owner', 'accountant'])
             or (public.has_center_role(v_session.center_id, array['front_desk']) and v_session.session_date = public.cairo_today())) then
    raise exception 'Session not found' using errcode = '42501';
  end if;
  if v_session.status <> 'approved' then
    raise exception 'This session is not approved; mark attendance directly' using errcode = '55000';
  end if;

  perform set_config('markazly.amending', 'on', true);
  select * into v_mark from public.attendance where session_id = p_session and student_id = p_student;
  v_from := v_mark.status;
  if v_from = p_status then
    raise exception 'The status is unchanged' using errcode = '22023';
  end if;
  if v_mark.id is null then
    insert into public.attendance (center_id, session_id, student_id, enrollment_id, status, marked_by)
    values (v_session.center_id, p_session, p_student, p_enrollment, p_status, auth.uid())
    returning * into v_mark;
  else
    update public.attendance set status = p_status, marked_by = auth.uid(), marked_at = now()
     where id = v_mark.id returning * into v_mark;
  end if;

  select e.* into v_linked from public.ledger_entries e
   where e.session_id = p_session and e.student_id = p_student and e.type in ('invoice', 'package_use')
     and not exists (select 1 from public.ledger_entries r where r.reverses_entry_id = e.id)
   order by e.created_at desc limit 1;

  select * into v_enrollment from public.enrollments where id = v_mark.enrollment_id;
  v_rule := public.effective_rule(v_enrollment.id);
  select * into v_out from public.session_outcome(v_rule, p_status,
    case when v_rule.kind = 'package'
         then public.package_remaining(p_student, v_enrollment.class_id) + case when v_linked.type = 'package_use' then 1 else 0 end
         else 0 end,
    public.package_overage_count(p_student, v_enrollment.class_id) - case when v_linked.package_overage then 1 else 0 end);

  -- Fixed here: in 20261128120000 this test was NULL (not false) when no entry was linked, so marking an unmarked or
  -- absent student present on an approved session posted no charge.
  if not ((v_linked.id is null and v_out.kind = 'none')
          or (v_linked.id is not null and v_linked.type = 'package_use' and v_out.kind = 'package_use')
          or (v_linked.id is not null and v_linked.type = 'invoice' and v_out.kind = 'invoice'
              and v_linked.amount_piastres = v_out.amount_piastres)) then
    if v_linked.id is not null then
      insert into public.ledger_entries (center_id, type, branch_id, business_date, reverses_entry_id, reason)
      values (v_session.center_id, 'reversal', v_linked.branch_id, public.cairo_today(), v_linked.id,
              btrim(p_reason) || ' (attendance ' || coalesce(v_from, 'unmarked') || ' → ' || p_status || ')')
      returning id into v_reversal;
    end if;
    v_created := public.post_mark(v_session, v_mark, public.cairo_today(), false,
      'Adjustment · session ' || v_session.session_date || ' · ' || coalesce(v_from, 'unmarked') || ' → ' || p_status,
      btrim(p_reason), case when v_linked.type = 'package_use' then 1 else 0 end);
  end if;

  insert into public.attendance_amendments (center_id, session_id, student_id, from_status, to_status, reason,
    reversal_id, created_entry_id, request_id, amended_by_name)
  values (v_session.center_id, p_session, p_student, v_from, p_status, btrim(p_reason), v_reversal, v_created, p_request,
    left(coalesce(public.member_display_name(public.acting_uid()), ''), 120))
  returning id into v_audit;
  perform set_config('markazly.amending', 'off', true);
  return v_audit;
end;
$$;

-- ---------------------------------------------------------------------------
-- Read models
-- ---------------------------------------------------------------------------
-- Overview and finance figures for several periods at once (owner and accountant: this is a report).
-- p_windows = [{"from": "2026-11-01", "to": "2026-11-29"}, …]; one row per window, in order (window_index from 0).
--   billed / discounts / payments / refunds  entries of that kind dated in the window, net of reversals dated in it
--   reversed                                  reversals dated in the window (amount and count)
--   outstanding / prepaid / students_owing    student balances as of the window's last day
--   billed_students                           students with an invoice dated in the window
--   payments_by_method / refunds_by_method    {"cash": {"piastres": …, "count": …}, …}; count = payment entries
-- With p_branch, every figure uses only that branch's entries.
create function public.finance_summaries(p_center uuid, p_windows jsonb, p_branch uuid default null)
returns table (window_index integer, from_date date, to_date date, billed_piastres bigint, discounts_piastres bigint,
  payments_piastres bigint, refunds_piastres bigint, reversed_piastres bigint, reversed_count integer,
  outstanding_piastres bigint, prepaid_piastres bigint, students_owing integer, billed_students integer,
  payments_by_method jsonb, refunds_by_method jsonb)
language sql
stable
security invoker
set search_path = public
as $$
  with w as (
    select (a.ord - 1)::integer as i, (a.x ->> 'from')::date as f, (a.x ->> 'to')::date as t
      from jsonb_array_elements(p_windows) with ordinality as a(x, ord)
  ),
  e as (
    select l.* from public.ledger_effects l
     where l.center_id = p_center and (p_branch is null or l.branch_id = p_branch)
       and public.has_center_role(p_center, array['owner', 'accountant'])
  ),
  balances as (
    select w.i, e.student_id, sum(e.balance_delta_piastres) as bal
      from w join e on e.business_date <= w.t and e.student_id is not null
     group by w.i, e.student_id
  )
  select w.i, w.f, w.t,
    coalesce((select sum(e.signed_piastres) from e where e.effect_type = 'invoice' and e.business_date between w.f and w.t), 0)::bigint,
    coalesce((select sum(e.signed_piastres) from e where e.effect_type = 'discount' and e.business_date between w.f and w.t), 0)::bigint,
    coalesce((select sum(e.signed_piastres) from e where e.effect_type = 'payment' and e.business_date between w.f and w.t), 0)::bigint,
    coalesce((select sum(e.signed_piastres) from e where e.effect_type = 'refund' and e.business_date between w.f and w.t), 0)::bigint,
    coalesce((select -sum(e.signed_piastres) from e
               where e.type = 'reversal' and e.effect_type <> 'package_use' and e.business_date between w.f and w.t), 0)::bigint,
    (select count(*) from e where e.type = 'reversal' and e.effect_type <> 'package_use' and e.business_date between w.f and w.t)::integer,
    coalesce((select sum(b.bal) from balances b where b.i = w.i and b.bal > 0), 0)::bigint,
    coalesce((select -sum(b.bal) from balances b where b.i = w.i and b.bal < 0), 0)::bigint,
    (select count(*) from balances b where b.i = w.i and b.bal > 0)::integer,
    (select count(distinct e.student_id) from e where e.type = 'invoice' and e.business_date between w.f and w.t)::integer,
    coalesce((select jsonb_object_agg(m.method, jsonb_build_object('piastres', m.piastres, 'count', m.n))
                from (select e.method, sum(e.signed_piastres) as piastres, count(*) filter (where e.type = 'payment') as n
                        from e where e.effect_type = 'payment' and e.business_date between w.f and w.t
                       group by e.method) m), '{}'::jsonb),
    coalesce((select jsonb_object_agg(m.method, jsonb_build_object('piastres', m.piastres, 'count', m.n))
                from (select e.method, sum(e.signed_piastres) as piastres, count(*) filter (where e.type = 'refund') as n
                        from e where e.effect_type = 'refund' and e.business_date between w.f and w.t
                       group by e.method) m), '{}'::jsonb)
    from w
   order by w.i;
$$;

-- Prepaid sessions left per student and class: sessions bought on non-reversed package invoices minus non-reversed
-- uses (same rule as package_remaining). Runs with the caller's rights: who may read the ledger may read this.
create view public.package_balances with (security_invoker = true) as
  select e.center_id, e.student_id, e.class_id,
         coalesce(sum(e.package_sessions) filter (where e.type = 'invoice'), 0)::integer as bought,
         sum(case when e.type = 'invoice' then e.package_sessions else -1 end)::integer as remaining
    from public.ledger_entries e
   where ((e.type = 'invoice' and e.package_sessions is not null) or e.type = 'package_use')
     and not exists (select 1 from public.ledger_entries r where r.reverses_entry_id = e.id)
   group by e.center_id, e.student_id, e.class_id;

-- Ledger entries as the console lists them: with the student's and class's codes, the branch's name and, on a
-- reversal, the code and type of the entry it reverses; is_reversed when a reversal cancels it. Runs with the
-- caller's rights.
create view public.ledger_lines with (security_invoker = true) as
  select e.id, e.center_id, e.entry_code, e.type, o.entry_code as reverses_code, o.type as reverses_type,
         e.student_id, s.student_code, e.class_id, c.class_code, e.branch_id, b.name as branch_name, e.session_id,
         e.business_date, e.amount_piastres, e.method, e.reference, e.note, e.reason, e.package_sessions,
         e.package_overage, e.session_posting, e.shift_id, e.created_by_name, e.created_at,
         exists (select 1 from public.ledger_entries r where r.reverses_entry_id = e.id) as is_reversed
    from public.ledger_entries e
    left join public.ledger_entries o on o.id = e.reverses_entry_id
    left join public.students s on s.id = e.student_id
    left join public.classes c on c.id = e.class_id
    left join public.branches b on b.id = e.branch_id;

-- Students with their current balance (0 without entries), so the Students list filters, counts and pages by
-- balance in the database. Runs with the caller's rights: who cannot read the ledger sees 0.
create view public.student_list with (security_invoker = true) as
  select s.id, s.center_id, s.branch_id, s.student_code, s.name, s.phone, s.guardian_name, s.guardian_phone,
         s.grade, s.status, s.joined_on, s.class_codes, s.created_by, s.created_at, s.updated_at,
         coalesce(b.balance_piastres, 0)::bigint as balance_piastres
    from public.students s
    left join public.student_balances b on b.student_id = s.id;

-- Present and marked sessions per student (draft and approved), for the students the caller can see. Runs with the
-- owner's rights so front desk sees whole histories, not only today's sessions.
create view public.student_attendance_rates as
  select a.center_id, a.student_id,
         count(*) filter (where a.status = 'present')::integer as present,
         count(*)::integer as marked
    from public.attendance a
   where public.can_see_student(a.student_id)
   group by a.center_id, a.student_id;

-- ---------------------------------------------------------------------------
-- Realtime: a second device sees marks and approvals as they happen (RLS applies to every subscriber).
-- ---------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'attendance') then
      alter publication supabase_realtime add table public.attendance;
    end if;
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'sessions') then
      alter publication supabase_realtime add table public.sessions;
    end if;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------
revoke all on function public.my_open_shift(uuid) from public, anon;
revoke all on function public.record_payment(uuid, uuid, uuid, bigint, text, uuid, text, text) from public, anon;
revoke all on function public.reverse_entry(uuid, uuid, text) from public, anon;
revoke all on function public.correct_entry(uuid, uuid, uuid, text, bigint) from public, anon;
revoke all on function public.sell_package(uuid, uuid) from public, anon;
revoke all on function public.mark_attendance(uuid, uuid, date, jsonb, boolean) from public, anon;
revoke all on function public.approve_session(uuid, uuid) from public, anon;
revoke all on function public.amend_attendance(uuid, uuid, text, text, uuid, uuid) from public, anon;
revoke all on function public.finance_summaries(uuid, jsonb, uuid) from public, anon;
grant execute on function public.my_open_shift(uuid) to authenticated;
grant execute on function public.record_payment(uuid, uuid, uuid, bigint, text, uuid, text, text) to authenticated;
grant execute on function public.reverse_entry(uuid, uuid, text) to authenticated;
grant execute on function public.correct_entry(uuid, uuid, uuid, text, bigint) to authenticated;
grant execute on function public.sell_package(uuid, uuid) to authenticated;
grant execute on function public.mark_attendance(uuid, uuid, date, jsonb, boolean) to authenticated;
grant execute on function public.approve_session(uuid, uuid) to authenticated;
grant execute on function public.amend_attendance(uuid, uuid, text, text, uuid, uuid) to authenticated;
grant execute on function public.finance_summaries(uuid, jsonb, uuid) to authenticated;

revoke all on table public.package_balances, public.student_attendance_rates, public.ledger_lines, public.student_list
  from public, anon, authenticated;
grant select on table public.package_balances, public.student_attendance_rates, public.ledger_lines, public.student_list
  to authenticated;
