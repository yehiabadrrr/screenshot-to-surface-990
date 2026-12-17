-- Step 6 follow-up (code review of the Door Mode branch, 2026-12-17). Replaces door_check_in; nothing else changes.
--
--  1. A make-up payment is recorded against the student's own class (p_enrollment's class), so the teacher who
--     teaches them is credited in collections-based pay. door_session_id still names the session they attended, so
--     the door counter and "already collected" are unchanged. The enrollment must be the student's own.
--  2. Opening the front desk's shift no longer fails when two check-ins by the same person arrive at once: the
--     second waits for the first one's shift (shifts_one_open_idx) and uses it.

create or replace function public.door_check_in(p_id uuid, p_center uuid, p_class uuid, p_date date, p_student uuid,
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
  v_pay_class uuid := p_class;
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

  -- A make-up is paid for the student's own class (its teacher's collections), not the class they visited.
  if p_enrollment is not null then
    select e.class_id into v_pay_class from public.enrollments e
     where e.id = p_enrollment and e.center_id = p_center and e.student_id = p_student;
    if v_pay_class is null then
      raise exception 'Enrollment not found' using errcode = '42501';
    end if;
  end if;
  select c.branch_id into v_branch from public.classes c where c.id = v_pay_class and c.center_id = p_center;
  v_shift := public.my_open_shift(p_center);
  if v_shift is null and public.member_role(p_center) = 'front_desk' then
    -- Two check-ins at once by the same person (two devices) may both find no open shift: one opens it, the
    -- other waits for that insert and then uses the same shift.
    insert into public.shifts (center_id, branch_id) values (p_center, v_branch)
    on conflict (center_id, opened_by) where closed_at is null do nothing;
    v_shift := public.my_open_shift(p_center);
  end if;
  insert into public.ledger_entries (id, center_id, type, student_id, class_id, branch_id, amount_piastres, method,
    reference, shift_id, door_session_id, possible_duplicate_of, note)
  values (p_id, p_center, 'payment', p_student, v_pay_class, v_branch, p_amount_piastres, p_method,
    nullif(btrim(coalesce(p_reference, '')), ''), v_shift, v_session,
    case when v_first.id is not null and not p_additional then v_first.id end, 'Door')
  returning * into v_mine;
  return jsonb_build_object('session_id', v_session, 'attendance_id', v_att.id, 'created', v_created,
    'payment', public.door_payment_json(v_mine),
    'already', case when v_first.id is not null then public.door_payment_json(v_first) end, 'replayed', false);
end;
$$;
