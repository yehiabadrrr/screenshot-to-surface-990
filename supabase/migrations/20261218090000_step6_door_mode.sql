-- Step 6: Door Mode (plan: docs/STEP-6-PLAN.md, approved with changes on 2026-12-17).
--
--  1. Receipt numbers: every new payment gets the center's next receipt number in its own insert.
--  2. door_check_in: present + payment in one transaction, idempotent by key; two devices at once give one attendance
--     row and one payment; an offline replay that finds another device's payment keeps both and flags the second.
--  3. door_undo: the 10-second Undo (a reversal entry, and the attendance mark that check-in created).
--  4. door_snapshot: today's sessions, roster, balances and door payments in one call (search, cards, offline cache).
--  5. close_my_shift: cash counted by note; a difference needs a note. shift_summary for the screen.
--  6. center_owner_contact: the owner's number for the WhatsApp shift summary.
--  7. quick_enroll: student, enrollment and opening charge in one transaction, idempotent by client ids.
--  8. Possible duplicates: flagged on the payment, reviewed by the owner in duplicate_reviews (append-only).
-- Additive: no existing row changes, no money rule changes.

-- ---------------------------------------------------------------------------
-- 1. Receipt numbers
-- ---------------------------------------------------------------------------
alter table public.centers add column next_receipt_number bigint not null default 1 check (next_receipt_number > 0);

alter table public.ledger_entries
  add column receipt_no bigint check (receipt_no is null or receipt_no > 0),
  -- A payment collected at the door for this session (the live counter, and one door payment per student).
  add column door_session_id uuid,
  -- A payment recorded although another one was already collected at the door for the same student and session
  -- (an offline replay): kept, never dropped, and listed for the owner.
  add column possible_duplicate_of uuid,
  add constraint ledger_entries_receipt_payment check (receipt_no is null or type = 'payment'),
  add constraint ledger_entries_door_payment check (door_session_id is null or type = 'payment'),
  add constraint ledger_entries_duplicate_payment check (possible_duplicate_of is null or type = 'payment'),
  add constraint ledger_entries_door_session_fk foreign key (door_session_id, center_id)
    references public.sessions (id, center_id),
  add constraint ledger_entries_duplicate_fk foreign key (possible_duplicate_of, center_id)
    references public.ledger_entries (id, center_id);
create unique index ledger_receipt_idx on public.ledger_entries (center_id, receipt_no) where receipt_no is not null;
create index ledger_door_session_idx on public.ledger_entries (door_session_id, student_id) where door_session_id is not null;

-- Runs after ledger_entries_prepare (triggers fire in name order). The counter row is updated in the same
-- transaction, so a rolled-back payment takes no number and two payments never share one.
create function public.ledger_entries_receipt()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.type = 'payment' then
    update public.centers set next_receipt_number = next_receipt_number + 1
     where id = new.center_id
     returning next_receipt_number - 1 into new.receipt_no;
  else
    new.receipt_no := null;
  end if;
  return new;
end;
$$;
create trigger ledger_entries_receipt before insert on public.ledger_entries
  for each row execute function public.ledger_entries_receipt();

-- Attendance remembers the door check-in that created it, so Undo removes only that mark.
alter table public.attendance add column checkin_id uuid;
create unique index attendance_checkin_idx on public.attendance (checkin_id) where checkin_id is not null;
grant insert (checkin_id) on table public.attendance to authenticated;
grant insert (door_session_id, possible_duplicate_of) on table public.ledger_entries to authenticated;

-- The console's ledger list, with the new columns at the end (as 20261129100000 otherwise).
create or replace view public.ledger_lines with (security_invoker = true) as
  select e.id, e.center_id, e.entry_code, e.type, o.entry_code as reverses_code, o.type as reverses_type,
         e.student_id, s.student_code, e.class_id, c.class_code, e.branch_id, b.name as branch_name, e.session_id,
         e.business_date, e.amount_piastres, e.method, e.reference, e.note, e.reason, e.package_sessions,
         e.package_overage, e.session_posting, e.shift_id, e.created_by_name, e.created_at,
         exists (select 1 from public.ledger_entries r where r.reverses_entry_id = e.id) as is_reversed,
         e.receipt_no, e.door_session_id, e.possible_duplicate_of
    from public.ledger_entries e
    left join public.ledger_entries o on o.id = e.reverses_entry_id
    left join public.students s on s.id = e.student_id
    left join public.classes c on c.id = e.class_id
    left join public.branches b on b.id = e.branch_id;

-- ---------------------------------------------------------------------------
-- 2. Door check-in: present + payment, one transaction
-- ---------------------------------------------------------------------------
create function public.door_payment_json(p_entry public.ledger_entries)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  select case when p_entry.id is null then null else jsonb_build_object(
    'id', p_entry.id, 'entry_code', p_entry.entry_code, 'receipt_no', p_entry.receipt_no,
    'amount_piastres', p_entry.amount_piastres, 'method', p_entry.method, 'reference', p_entry.reference,
    'by', p_entry.created_by_name, 'at', p_entry.created_at, 'possible_duplicate_of', p_entry.possible_duplicate_of) end;
$$;

-- p_id is the check-in's idempotency key: the payment's id when an amount is given, and attendance.checkin_id.
-- p_enrollment: for a make-up, the student's own enrollment in another class. p_additional: "Collect more" (a
-- second door payment in the same session). p_offline: the call is a replay from the offline queue; if another
-- device already collected from this student in this session, the payment is still recorded (the cash was taken)
-- and flagged as a possible duplicate. Online, the second device instead gets the first device's result.
create function public.door_check_in(p_id uuid, p_center uuid, p_class uuid, p_date date, p_student uuid,
  p_enrollment uuid default null, p_amount_piastres bigint default 0, p_method text default 'cash',
  p_reference text default null, p_additional boolean default false, p_offline boolean default false)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_session uuid;
  v_att public.attendance%rowtype;
  v_mine public.ledger_entries%rowtype;
  v_first public.ledger_entries%rowtype;
  v_branch uuid;
  v_shift uuid;
  v_created boolean := false;
begin
  if p_id is null then
    raise exception 'A request key is required' using errcode = '22023';
  end if;
  if coalesce(p_amount_piastres, 0) < 0 then
    raise exception 'Amount must be zero or more' using errcode = '22023';
  end if;
  if p_amount_piastres > 0 and p_method not in ('cash', 'instapay', 'wallet', 'fawry', 'bank') then
    raise exception 'Choose how they paid' using errcode = '22023';
  end if;

  insert into public.sessions (center_id, class_id, session_date) values (p_center, p_class, p_date)
  on conflict (class_id, session_date) do nothing;
  select s.id into v_session from public.sessions s
   where s.class_id = p_class and s.session_date = p_date and s.center_id = p_center;
  if v_session is null then
    raise exception 'Session not found' using errcode = '42501';
  end if;

  -- One check-in at a time per student and session, whichever device sends it.
  perform pg_advisory_xact_lock(hashtextextended(v_session::text || ':' || p_student::text, 0));

  -- Retry of this same check-in: return what it wrote.
  select * into v_mine from public.ledger_entries where id = p_id;
  if v_mine.id is not null and (v_mine.type <> 'payment' or v_mine.student_id <> p_student
                                or v_mine.door_session_id is distinct from v_session) then
    raise exception 'This request key was already used for another entry' using errcode = '23505';
  end if;
  select * into v_att from public.attendance where session_id = v_session and student_id = p_student;
  if v_mine.id is not null or (v_att.checkin_id = p_id) then
    return jsonb_build_object('session_id', v_session, 'attendance_id', v_att.id, 'created', v_att.checkin_id = p_id,
      'payment', public.door_payment_json(v_mine), 'already', null, 'replayed', true);
  end if;

  -- Present (a mark someone else made stays theirs; an absent or excused mark becomes present).
  if v_att.id is null then
    insert into public.attendance (center_id, session_id, student_id, enrollment_id, status, checkin_id)
    values (p_center, v_session, p_student, p_enrollment, 'present', p_id)
    returning * into v_att;
    v_created := true;
  elsif v_att.status <> 'present' then
    update public.attendance set status = 'present' where id = v_att.id returning * into v_att;
  end if;

  -- The first non-reversed door payment for this student and session, if any.
  select e.* into v_first from public.ledger_entries e
   where e.door_session_id = v_session and e.student_id = p_student and e.type = 'payment'
     and not exists (select 1 from public.ledger_entries r where r.reverses_entry_id = e.id)
   order by e.created_at limit 1;

  if coalesce(p_amount_piastres, 0) = 0 then
    return jsonb_build_object('session_id', v_session, 'attendance_id', v_att.id, 'created', v_created,
      'payment', null, 'already', public.door_payment_json(v_first), 'replayed', false);
  end if;
  if v_first.id is not null and not p_additional and not p_offline then
    -- Another device collected a moment ago: no second payment.
    return jsonb_build_object('session_id', v_session, 'attendance_id', v_att.id, 'created', v_created,
      'payment', null, 'already', public.door_payment_json(v_first), 'replayed', false);
  end if;

  select c.branch_id into v_branch from public.classes c where c.id = p_class and c.center_id = p_center;
  v_shift := public.my_open_shift(p_center);
  if v_shift is null and public.member_role(p_center) = 'front_desk' then
    insert into public.shifts (center_id, branch_id) values (p_center, v_branch) returning id into v_shift;
  end if;
  insert into public.ledger_entries (id, center_id, type, student_id, class_id, branch_id, amount_piastres, method,
    reference, shift_id, door_session_id, possible_duplicate_of, note)
  values (p_id, p_center, 'payment', p_student, p_class, v_branch, p_amount_piastres, p_method,
    nullif(btrim(coalesce(p_reference, '')), ''), v_shift, v_session,
    case when v_first.id is not null and not p_additional then v_first.id end, 'Door')
  returning * into v_mine;
  return jsonb_build_object('session_id', v_session, 'attendance_id', v_att.id, 'created', v_created,
    'payment', public.door_payment_json(v_mine),
    'already', case when v_first.id is not null then public.door_payment_json(v_first) end, 'replayed', false);
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Undo
-- ---------------------------------------------------------------------------
-- Reverses the check-in's payment (a reversal entry, never a delete) and removes the attendance mark that check-in
-- created, while the session is a draft. p_id: the Undo's own key (the reversal's id).
create function public.door_undo(p_id uuid, p_check_in uuid)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_payment public.ledger_entries%rowtype;
  v_reversal public.ledger_entries%rowtype;
  v_removed integer := 0;
begin
  if p_id is null or p_check_in is null then
    raise exception 'A request key is required' using errcode = '22023';
  end if;
  select * into v_payment from public.ledger_entries where id = p_check_in;
  if v_payment.id is not null then
    select * into v_reversal from public.ledger_entries where reverses_entry_id = v_payment.id;
    if v_reversal.id is null then
      v_reversal := public.reverse_entry(p_id, p_check_in, 'Undo at the door');
    end if;
  end if;
  delete from public.attendance a
   using public.sessions s
   where a.checkin_id = p_check_in and s.id = a.session_id and s.status = 'draft';
  get diagnostics v_removed = row_count;
  return jsonb_build_object('reversal', public.door_payment_json(v_reversal), 'attendance_removed', v_removed > 0);
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Snapshot for search, cards and the offline cache
-- ---------------------------------------------------------------------------
create function public.door_snapshot(p_center uuid, p_date date)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  with today_classes as (
    select c.id, c.class_code, c.name, c.branch_id, b.name as branch_name, c.teacher_id, c.rule_kind, c.fee_piastres,
           c.session_rate_piastres, c.charge_no_show, c.package_sessions, c.package_price_piastres, c.count_no_show,
           c.term_price_piastres, c.term_installments, cs.start_time, cs.duration_minutes
      from public.classes c
      join public.class_schedules cs on cs.class_id = c.id and cs.weekday = extract(dow from p_date)::int
      join public.branches b on b.id = c.branch_id
     where c.center_id = p_center and c.active
  ),
  today_sessions as (
    select s.id, s.class_id, s.status from public.sessions s where s.center_id = p_center and s.session_date = p_date
  )
  select jsonb_build_object(
    'date', p_date,
    'taken_at', now(),
    'classes', coalesce((select jsonb_agg(to_jsonb(t)) from today_classes t), '[]'),
    'sessions', coalesce((select jsonb_agg(to_jsonb(t)) from today_sessions t), '[]'),
    'all_classes', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'class_code', c.class_code, 'name', c.name,
        'branch_id', c.branch_id, 'rule_kind', c.rule_kind, 'fee_piastres', c.fee_piastres,
        'session_rate_piastres', c.session_rate_piastres, 'charge_no_show', c.charge_no_show,
        'package_sessions', c.package_sessions, 'package_price_piastres', c.package_price_piastres,
        'count_no_show', c.count_no_show, 'term_price_piastres', c.term_price_piastres,
        'term_installments', c.term_installments))
        from public.classes c where c.center_id = p_center and c.active), '[]'),
    'enrollments', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'student_id', e.student_id,
        'class_id', e.class_id, 'rule_kind', e.rule_kind, 'fee_piastres', e.fee_piastres,
        'session_rate_piastres', e.session_rate_piastres, 'charge_no_show', e.charge_no_show,
        'package_sessions', e.package_sessions, 'package_price_piastres', e.package_price_piastres,
        'count_no_show', e.count_no_show, 'term_price_piastres', e.term_price_piastres,
        'term_installments', e.term_installments))
        from public.enrollments e where e.center_id = p_center and e.status = 'active'), '[]'),
    'students', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'code', s.student_code, 'name', s.name,
        'phone', s.phone, 'parent_phone', s.guardian_phone, 'grade', s.grade, 'status', s.status,
        'branch_id', s.branch_id))
        from public.students s where s.center_id = p_center), '[]'),
    'balances', coalesce((select jsonb_object_agg(b.student_id, b.balance_piastres)
        from public.student_balances b where b.center_id = p_center), '{}'),
    'packages', coalesce((select jsonb_agg(jsonb_build_object('student_id', p.student_id, 'class_id', p.class_id,
        'remaining', p.remaining))
        from public.package_balances p where p.center_id = p_center), '[]'),
    'attendance', coalesce((select jsonb_agg(jsonb_build_object('session_id', a.session_id, 'student_id', a.student_id,
        'status', a.status, 'checkin_id', a.checkin_id))
        from public.attendance a join today_sessions t on t.id = a.session_id), '[]'),
    'door_payments', coalesce((select jsonb_agg(jsonb_build_object('session_id', e.door_session_id,
        'student_id', e.student_id, 'payment', public.door_payment_json(e)))
        from public.ledger_entries e join today_sessions t on t.id = e.door_session_id
       where e.type = 'payment'
         and not exists (select 1 from public.ledger_entries r where r.reverses_entry_id = e.id)), '[]')
  )
  where public.has_center_role(p_center, array['owner', 'accountant', 'front_desk']);
$$;

-- ---------------------------------------------------------------------------
-- 5. Shift close by note
-- ---------------------------------------------------------------------------
alter table public.shifts add column cash_counts jsonb;

-- Expected cash and the totals by method for a shift (front desk: their own; owner and accountant: any).
create function public.shift_summary(p_shift uuid)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  with lines as (
    select coalesce(o.type, e.type) as kind, e.method,
           case when e.type = 'reversal' then -1 else 1 end * e.amount_piastres as signed
      from public.ledger_entries e left join public.ledger_entries o on o.id = e.reverses_entry_id
     where e.shift_id = p_shift
  )
  select jsonb_build_object(
    'shift_id', s.id, 'opened_at', s.opened_at, 'closed_at', s.closed_at,
    'expected_cash_piastres', coalesce((select sum(case kind when 'payment' then 1 when 'refund' then -1
        when 'teacher_payout' then -1 else 0 end * signed) from lines where method = 'cash'), 0),
    'by_method', coalesce((select jsonb_object_agg(m.method, m.total) from (
        select method, sum(case kind when 'payment' then 1 when 'refund' then -1 else 0 end * signed) as total
          from lines where method is not null and kind in ('payment', 'refund') group by method) m), '{}'),
    'payments', (select count(*) from public.ledger_entries e where e.shift_id = p_shift and e.type = 'payment'))
    from public.shifts s where s.id = p_shift;
$$;

-- Counts by note ({"200": 3, "100": 7, …}); a difference from expected needs a note.
create function public.close_my_shift(p_shift uuid, p_counts jsonb, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shift public.shifts%rowtype;
  v_counted bigint := 0;
  v_expected bigint;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_key text;
  v_n numeric;
begin
  select * into v_shift from public.shifts where id = p_shift for update;
  if v_shift.id is null
     or not (v_shift.opened_by = public.acting_uid() or public.has_center_role(v_shift.center_id, array['owner', 'accountant'])) then
    raise exception 'Shift not found' using errcode = '42501';
  end if;
  if v_shift.closed_at is not null then
    raise exception 'This shift is already closed' using errcode = '55000';
  end if;
  for v_key, v_n in select key, value::numeric from jsonb_each_text(coalesce(p_counts, '{}'::jsonb)) loop
    if v_key not in ('200', '100', '50', '20', '10', '5') or v_n < 0 or v_n <> trunc(v_n) then
      raise exception 'Count whole notes of 200, 100, 50, 20, 10 and 5' using errcode = '22023';
    end if;
    v_counted := v_counted + v_key::bigint * 100 * v_n::bigint;
  end loop;
  select coalesce(sum(
           case coalesce(o.type, e.type) when 'payment' then 1 when 'refund' then -1 when 'teacher_payout' then -1 else 0 end
           * case when e.type = 'reversal' then -1 else 1 end * e.amount_piastres), 0)
    into v_expected
    from public.ledger_entries e left join public.ledger_entries o on o.id = e.reverses_entry_id
   where e.shift_id = p_shift and e.method = 'cash';
  if v_counted <> v_expected and v_note is null then
    raise exception 'Write a note for the difference' using errcode = '22023';
  end if;
  update public.shifts
     set closed_at = now(), counted_cash_piastres = v_counted, expected_cash_piastres = v_expected,
         note = coalesce(v_note, note), cash_counts = coalesce(p_counts, '{}'::jsonb)
   where id = p_shift;
  return jsonb_build_object('expected_piastres', v_expected, 'counted_piastres', v_counted,
    'difference_piastres', v_counted - v_expected);
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Owner's contact for the shift summary
-- ---------------------------------------------------------------------------
create function public.center_owner_contact(p_center uuid)
returns table (name text, phone text)
language sql
stable
security definer
set search_path = public
as $$
  select public.member_display_name(m.user_id),
         (select regexp_replace(u.phone, '^\+?20', '0') from auth.users u where u.id = m.user_id and nullif(u.phone, '') is not null)
    from public.memberships m
   where m.center_id = p_center and m.role = 'owner' and not m.is_device and m.deactivated_at is null
     and public.is_center_member(p_center)
   order by m.created_at
   limit 1;
$$;

-- ---------------------------------------------------------------------------
-- 7. Quick enroll
-- ---------------------------------------------------------------------------
-- Owner, accountant, front desk. Client-generated ids make a retry return the first result. Opening charge: the
-- existing triggers post this month's fee (monthly) or installment 1 (term); a package class sells the first package
-- (p_package_key); per session charges nothing until the session is approved; p_registration_key charges the
-- center's active registration fee.
create function public.quick_enroll(p_student uuid, p_enrollment uuid, p_center uuid, p_branch uuid, p_name text,
  p_phone text, p_parent_phone text, p_grade text, p_class uuid, p_package_key uuid default null,
  p_registration_key uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_student public.students%rowtype;
  v_extra uuid;
  v_rule public.billing_rule;
begin
  if p_student is null or p_enrollment is null then
    raise exception 'A request key is required' using errcode = '22023';
  end if;
  if public.is_device_caller() and public.acting_uid() is null then
    raise exception 'Switch in with your PIN first' using errcode = '42501';
  end if;
  if not public.has_center_role(p_center, array['owner', 'accountant', 'front_desk']) then
    raise exception 'You do not have permission to add students' using errcode = '42501';
  end if;
  select * into v_student from public.students where id = p_student;
  if v_student.id is not null then
    if v_student.center_id <> p_center then
      raise exception 'This request key was already used for another student' using errcode = '23505';
    end if;
    return jsonb_build_object('student_id', v_student.id, 'student_code', v_student.student_code,
      'enrollment_id', p_enrollment, 'replayed', true);
  end if;
  if not exists (select 1 from public.classes c where c.id = p_class and c.center_id = p_center and c.active) then
    raise exception 'Choose a class' using errcode = '22023';
  end if;
  insert into public.students (id, center_id, branch_id, name, phone, guardian_phone, grade, status, joined_on,
    created_by)
  values (p_student, p_center, p_branch, btrim(p_name), p_phone, nullif(btrim(coalesce(p_parent_phone, '')), ''),
    btrim(p_grade), 'Active', public.cairo_today(), public.acting_uid())
  returning * into v_student;
  insert into public.enrollments (id, center_id, student_id, class_id, created_by)
  values (p_enrollment, p_center, p_student, p_class, public.acting_uid());
  v_rule := public.effective_rule(p_enrollment);
  if v_rule.kind = 'package' and p_package_key is not null then
    perform public.sell_package(p_enrollment, p_package_key);
  end if;
  if p_registration_key is not null then
    select x.id into v_extra from public.extras x
     where x.center_id = p_center and x.kind = 'registration_fee' and x.active order by x.created_at limit 1;
    if v_extra is not null then
      perform public.charge_extra(p_registration_key, p_center, p_student, v_extra, 1);
    end if;
  end if;
  return jsonb_build_object('student_id', v_student.id, 'student_code', v_student.student_code,
    'enrollment_id', p_enrollment, 'replayed', false);
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. Possible duplicates: the owner reviews them (refunds go through the existing reversal)
-- ---------------------------------------------------------------------------
create table public.duplicate_reviews (
  id uuid primary key default gen_random_uuid(),
  center_id uuid not null references public.centers (id) on delete cascade,
  entry_id uuid not null,
  note text check (note is null or char_length(note) <= 300),
  reviewed_by uuid default public.acting_uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (entry_id),
  foreign key (entry_id, center_id) references public.ledger_entries (id, center_id)
);
alter table public.duplicate_reviews enable row level security;
create policy duplicate_reviews_select on public.duplicate_reviews for select to authenticated
  using (public.has_center_role(center_id, array['owner', 'accountant']));
create policy duplicate_reviews_insert on public.duplicate_reviews for insert to authenticated
  with check (public.has_center_role(center_id, array['owner', 'accountant'])
              and exists (select 1 from public.ledger_entries e
                           where e.id = entry_id and e.center_id = duplicate_reviews.center_id
                             and e.possible_duplicate_of is not null));
revoke all on table public.duplicate_reviews from public, anon, authenticated;
grant select on table public.duplicate_reviews to authenticated;
grant insert (center_id, entry_id, note) on table public.duplicate_reviews to authenticated;

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------
revoke all on function public.ledger_entries_receipt() from public, anon, authenticated;
revoke all on function public.door_payment_json(public.ledger_entries) from public, anon;
revoke all on function public.door_check_in(uuid, uuid, uuid, date, uuid, uuid, bigint, text, text, boolean, boolean) from public, anon;
revoke all on function public.door_undo(uuid, uuid) from public, anon;
revoke all on function public.door_snapshot(uuid, date) from public, anon;
revoke all on function public.shift_summary(uuid) from public, anon;
revoke all on function public.close_my_shift(uuid, jsonb, text) from public, anon;
revoke all on function public.center_owner_contact(uuid) from public, anon;
revoke all on function public.quick_enroll(uuid, uuid, uuid, uuid, text, text, text, text, uuid, uuid, uuid) from public, anon;
grant execute on function public.door_payment_json(public.ledger_entries) to authenticated;
grant execute on function public.door_check_in(uuid, uuid, uuid, date, uuid, uuid, bigint, text, text, boolean, boolean) to authenticated;
grant execute on function public.door_undo(uuid, uuid) to authenticated;
grant execute on function public.door_snapshot(uuid, date) to authenticated;
grant execute on function public.shift_summary(uuid) to authenticated;
grant execute on function public.close_my_shift(uuid, jsonb, text) to authenticated;
grant execute on function public.center_owner_contact(uuid) to authenticated;
grant execute on function public.quick_enroll(uuid, uuid, uuid, uuid, text, text, text, text, uuid, uuid, uuid) to authenticated;
