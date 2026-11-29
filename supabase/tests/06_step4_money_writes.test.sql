-- Step 4 writes and read models: idempotency keys, who may write, per-student attendance from two devices,
-- and the finance figures. Run with `supabase test db` (pgTAP). Also runs in `npm test` on PGlite.
begin;
create extension if not exists pgtap with schema extensions;
select plan(45);

-- ---------------------------------------------------------------------------
-- Fixture: Center A with owner, front desk (two devices: the desk and the owner's phone), assistant and teacher.
--   C1 Physics per session 100 EGP (Teacher One) · C2 English package 4 sessions for 400 EGP (Teacher One)
--   S1 in C1 and C2 · S2 in C1. Center B: owner only.
-- ---------------------------------------------------------------------------
insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
  ('a6000000-0000-4000-8000-000000000001', 'owner@test.local', now(), '{"full_name":"Owner A"}'),
  ('a6000000-0000-4000-8000-000000000003', 'desk@test.local', now(), '{"full_name":"Desk A"}'),
  ('a6000000-0000-4000-8000-000000000004', 'assistant@test.local', now(), null),
  ('a6000000-0000-4000-8000-000000000005', 'teacher@test.local', now(), null),
  ('b6000000-0000-4000-8000-000000000001', 'owner-b@test.local', now(), null);
insert into public.centers (id, name) values
  ('c6a00000-0000-4000-8000-000000000000', 'Center A'),
  ('c6b00000-0000-4000-8000-000000000000', 'Center B');
insert into public.branches (id, center_id, name) values
  ('b6a00000-0000-4000-8000-000000000001', 'c6a00000-0000-4000-8000-000000000000', 'Main'),
  ('b6b00000-0000-4000-8000-000000000001', 'c6b00000-0000-4000-8000-000000000000', 'Downtown');
insert into public.memberships (center_id, user_id, role) values
  ('c6a00000-0000-4000-8000-000000000000', 'a6000000-0000-4000-8000-000000000001', 'owner'),
  ('c6a00000-0000-4000-8000-000000000000', 'a6000000-0000-4000-8000-000000000003', 'front_desk'),
  ('c6a00000-0000-4000-8000-000000000000', 'a6000000-0000-4000-8000-000000000004', 'assistant'),
  ('c6a00000-0000-4000-8000-000000000000', 'a6000000-0000-4000-8000-000000000005', 'teacher'),
  ('c6b00000-0000-4000-8000-000000000000', 'b6000000-0000-4000-8000-000000000001', 'owner');
insert into public.teachers (id, center_id, branch_id, user_id, name, subject) values
  ('e6a00000-0000-4000-8000-000000000001', 'c6a00000-0000-4000-8000-000000000000', 'b6a00000-0000-4000-8000-000000000001',
   'a6000000-0000-4000-8000-000000000005', 'Teacher One', 'Physics');
insert into public.assistant_teachers (center_id, user_id, teacher_id) values
  ('c6a00000-0000-4000-8000-000000000000', 'a6000000-0000-4000-8000-000000000004', 'e6a00000-0000-4000-8000-000000000001');
insert into public.classes (id, center_id, branch_id, teacher_id, name, subject, grade, rule_kind, session_rate_piastres,
  package_sessions, package_price_piastres) values
  ('f6a00000-0000-4000-8000-000000000001', 'c6a00000-0000-4000-8000-000000000000', 'b6a00000-0000-4000-8000-000000000001',
   'e6a00000-0000-4000-8000-000000000001', 'Physics', 'Physics', 'Thanaweya 3', 'per_session', 10000, null, null),
  ('f6a00000-0000-4000-8000-000000000002', 'c6a00000-0000-4000-8000-000000000000', 'b6a00000-0000-4000-8000-000000000001',
   'e6a00000-0000-4000-8000-000000000001', 'English', 'English', 'Adult', 'package', null, 4, 40000);
insert into public.students (id, center_id, branch_id, name, phone, grade) values
  ('56a00000-0000-4000-8000-000000000001', 'c6a00000-0000-4000-8000-000000000000', 'b6a00000-0000-4000-8000-000000000001', 'Student One', '01012345601', 'Thanaweya 3'),
  ('56a00000-0000-4000-8000-000000000002', 'c6a00000-0000-4000-8000-000000000000', 'b6a00000-0000-4000-8000-000000000001', 'Student Two', '01012345602', 'Thanaweya 3');
insert into public.enrollments (id, center_id, student_id, class_id) values
  ('06a00000-0000-4000-8000-000000000001', 'c6a00000-0000-4000-8000-000000000000', '56a00000-0000-4000-8000-000000000001', 'f6a00000-0000-4000-8000-000000000001'),
  ('06a00000-0000-4000-8000-000000000002', 'c6a00000-0000-4000-8000-000000000000', '56a00000-0000-4000-8000-000000000001', 'f6a00000-0000-4000-8000-000000000002'),
  ('06a00000-0000-4000-8000-000000000003', 'c6a00000-0000-4000-8000-000000000000', '56a00000-0000-4000-8000-000000000002', 'f6a00000-0000-4000-8000-000000000001');

set local role authenticated;

-- ---------------------------------------------------------------------------
-- Payments
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"a6000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select lives_ok($$ select public.record_payment('d6000000-0000-4000-8000-000000000001', 'c6a00000-0000-4000-8000-000000000000',
  '56a00000-0000-4000-8000-000000000001', 50000, 'cash', 'f6a00000-0000-4000-8000-000000000001', 'R-1', 'November') $$,
  'owner records a payment');
select is((select (public.record_payment('d6000000-0000-4000-8000-000000000001', 'c6a00000-0000-4000-8000-000000000000',
  '56a00000-0000-4000-8000-000000000001', 50000, 'cash', 'f6a00000-0000-4000-8000-000000000001', 'R-1', 'November')).id),
  'd6000000-0000-4000-8000-000000000001'::uuid, 'retrying with the same key returns the same entry');
select is((select count(*)::int from public.ledger_entries where center_id = 'c6a00000-0000-4000-8000-000000000000' and type = 'payment'), 1,
  'and writes nothing new');
select is((select created_by_name from public.ledger_entries where id = 'd6000000-0000-4000-8000-000000000001'), 'Owner A',
  'the entry names who recorded it');
select throws_ok($$ select public.record_payment('d6000000-0000-4000-8000-000000000001', 'c6a00000-0000-4000-8000-000000000000',
  '56a00000-0000-4000-8000-000000000001', 60000, 'cash') $$, '23505', null, 'a key reused for another amount is refused');
select throws_ok($$ select public.record_payment('d6000000-0000-4000-8000-000000000009', 'c6a00000-0000-4000-8000-000000000000',
  '56a00000-0000-4000-8000-000000000001', 0, 'cash') $$, '22023', null, 'a zero amount is refused');
select is((select shift_id from public.ledger_entries where id = 'd6000000-0000-4000-8000-000000000001'), null::uuid,
  'an owner without an open shift records outside a shift');

select set_config('request.jwt.claims', '{"sub":"a6000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
select lives_ok($$ select public.record_payment('d6000000-0000-4000-8000-000000000002', 'c6a00000-0000-4000-8000-000000000000',
  '56a00000-0000-4000-8000-000000000002', 30000, 'instapay', null, 'IP-77') $$, 'front desk records a payment');
select is((select count(*)::int from public.shifts where opened_by = 'a6000000-0000-4000-8000-000000000003' and closed_at is null), 1,
  'which opens their shift');
select lives_ok($$ select public.record_payment('d6000000-0000-4000-8000-000000000003', 'c6a00000-0000-4000-8000-000000000000',
  '56a00000-0000-4000-8000-000000000002', 20000, 'cash') $$, 'front desk records a second payment');
select is((select count(distinct shift_id)::int from public.ledger_entries
            where id in ('d6000000-0000-4000-8000-000000000002', 'd6000000-0000-4000-8000-000000000003')), 1,
  'both payments are in the same open shift');

select set_config('request.jwt.claims', '{"sub":"a6000000-0000-4000-8000-000000000004","role":"authenticated"}', true);
select throws_ok($$ select public.record_payment('d6000000-0000-4000-8000-000000000008', 'c6a00000-0000-4000-8000-000000000000',
  '56a00000-0000-4000-8000-000000000001', 10000, 'cash') $$, '42501', null, 'an assistant cannot record payments');
select set_config('request.jwt.claims', '{"sub":"b6000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select throws_ok($$ select public.record_payment('d6000000-0000-4000-8000-000000000007', 'c6a00000-0000-4000-8000-000000000000',
  '56a00000-0000-4000-8000-000000000001', 10000, 'cash') $$, '42501', null, 'another center''s owner cannot either');

-- ---------------------------------------------------------------------------
-- Reversals and corrections
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"a6000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
select throws_ok($$ select public.reverse_entry('d6100000-0000-4000-8000-000000000001', 'd6000000-0000-4000-8000-000000000001', 'Wrong') $$,
  '42501', null, 'front desk cannot reverse someone else''s payment');
select lives_ok($$ select public.reverse_entry('d6100000-0000-4000-8000-000000000002', 'd6000000-0000-4000-8000-000000000002', 'Entered twice') $$,
  'front desk undoes their own payment in their open shift');
select is((select (public.reverse_entry('d6100000-0000-4000-8000-000000000002', 'd6000000-0000-4000-8000-000000000002', 'Entered twice')).id),
  'd6100000-0000-4000-8000-000000000002'::uuid, 'retrying the undo returns the same reversal');
select is((select count(*)::int from public.ledger_entries where reverses_entry_id = 'd6000000-0000-4000-8000-000000000002'), 1,
  'the payment is reversed once');
select throws_ok($$ select public.reverse_entry('d6100000-0000-4000-8000-000000000003', 'd6000000-0000-4000-8000-000000000002', 'Again') $$,
  '23505', null, 'a second reversal with a new key is refused');
select throws_ok($$ select public.reverse_entry('d6100000-0000-4000-8000-000000000004', 'd6000000-0000-4000-8000-000000000003', ' ') $$,
  '22023', null, 'a reversal needs a reason');

select set_config('request.jwt.claims', '{"sub":"a6000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select is((select count(*)::int from public.correct_entry('d6100000-0000-4000-8000-000000000005', 'd6100000-0000-4000-8000-000000000006',
  'd6000000-0000-4000-8000-000000000001', 'Wrong amount', 40000)), 2, 'owner corrects a payment: a reversal and a replacement');
select is((select count(*)::int from public.correct_entry('d6100000-0000-4000-8000-000000000005', 'd6100000-0000-4000-8000-000000000006',
  'd6000000-0000-4000-8000-000000000001', 'Wrong amount', 40000)), 2, 'retrying returns the same two entries');
select is((select count(*)::int from public.ledger_entries
            where id in ('d6100000-0000-4000-8000-000000000005', 'd6100000-0000-4000-8000-000000000006')), 2, 'and writes no more');
select is((select paid_piastres::int from public.student_balances where student_id = '56a00000-0000-4000-8000-000000000001'), 40000,
  'the student has paid the corrected amount');
select is((select business_date from public.ledger_entries where id = 'd6100000-0000-4000-8000-000000000006'), public.cairo_today(),
  'the replacement is dated today, so earlier periods do not change');

-- ---------------------------------------------------------------------------
-- Packages
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"a6000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
select is(public.sell_package('06a00000-0000-4000-8000-000000000002', 'd6200000-0000-4000-8000-000000000001'),
  'd6200000-0000-4000-8000-000000000001'::uuid, 'front desk sells a package');
select is(public.sell_package('06a00000-0000-4000-8000-000000000002', 'd6200000-0000-4000-8000-000000000001'),
  'd6200000-0000-4000-8000-000000000001'::uuid, 'retrying the sale returns the same invoice');
select is((select remaining from public.package_balances where student_id = '56a00000-0000-4000-8000-000000000001'
            and class_id = 'f6a00000-0000-4000-8000-000000000002'), 4, 'one package is sold: 4 sessions left');

-- ---------------------------------------------------------------------------
-- Attendance from two devices, one row per student
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"a6000000-0000-4000-8000-000000000005","role":"authenticated"}', true);
select lives_ok($$ select public.mark_attendance('c6a00000-0000-4000-8000-000000000000', 'f6a00000-0000-4000-8000-000000000001',
  public.cairo_today(), '{"56a00000-0000-4000-8000-000000000001": "present"}') $$, 'the teacher marks Student One on their phone');
select set_config('request.jwt.claims', '{"sub":"a6000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
select lives_ok($$ select public.mark_attendance('c6a00000-0000-4000-8000-000000000000', 'f6a00000-0000-4000-8000-000000000001',
  public.cairo_today(), '{"56a00000-0000-4000-8000-000000000002": "absent"}') $$, 'the front desk marks Student Two at the same time');
select is((select string_agg(st.name || '=' || a.status, ', ' order by st.name) from public.attendance a
             join public.students st on st.id = a.student_id join public.sessions s on s.id = a.session_id
            where s.class_id = 'f6a00000-0000-4000-8000-000000000001'), 'Student One=present, Student Two=absent',
  'neither device overwrote the other');
select lives_ok($$ select public.mark_attendance('c6a00000-0000-4000-8000-000000000000', 'f6a00000-0000-4000-8000-000000000001',
  public.cairo_today(), '{"56a00000-0000-4000-8000-000000000001": "present", "56a00000-0000-4000-8000-000000000002": "present"}', true) $$,
  '"Mark all present" from a device that had not seen the other marks');
select is((select a.status from public.attendance a join public.sessions s on s.id = a.session_id
            where s.class_id = 'f6a00000-0000-4000-8000-000000000001' and a.student_id = '56a00000-0000-4000-8000-000000000002'),
  'absent', 'keeps a mark someone else already made');

select is(public.approve_session((select id from public.sessions where class_id = 'f6a00000-0000-4000-8000-000000000001'),
  'd6300000-0000-4000-8000-000000000001'), 1, 'front desk approves: one charge (Student One present)');
select is(public.approve_session((select id from public.sessions where class_id = 'f6a00000-0000-4000-8000-000000000001'),
  'd6300000-0000-4000-8000-000000000001'), 1, 'retrying the approval returns the same result');
select is((select count(*)::int from public.ledger_entries e join public.sessions s on s.id = e.session_id
            where s.class_id = 'f6a00000-0000-4000-8000-000000000001'), 1, 'and posts nothing twice');
select throws_ok($$ select public.approve_session((select id from public.sessions where class_id = 'f6a00000-0000-4000-8000-000000000001'),
  'd6300000-0000-4000-8000-000000000002') $$, '55000', null, 'a different approval of the same session is refused');
select is((select approved_by_name from public.sessions where class_id = 'f6a00000-0000-4000-8000-000000000001'), 'Desk A',
  'the session names who approved it');

select set_config('request.jwt.claims', '{"sub":"a6000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select is(public.amend_attendance((select id from public.sessions where class_id = 'f6a00000-0000-4000-8000-000000000001'),
  '56a00000-0000-4000-8000-000000000002', 'present', 'Came late', null, 'd6400000-0000-4000-8000-000000000001'),
  public.amend_attendance((select id from public.sessions where class_id = 'f6a00000-0000-4000-8000-000000000001'),
  '56a00000-0000-4000-8000-000000000002', 'present', 'Came late', null, 'd6400000-0000-4000-8000-000000000001'),
  'retrying an amendment returns the same amendment');
select is((select count(*)::int from public.attendance_amendments where request_id = 'd6400000-0000-4000-8000-000000000001'), 1,
  'which is recorded once');
select is((select amended_by_name from public.attendance_amendments where request_id = 'd6400000-0000-4000-8000-000000000001'), 'Owner A',
  'and names who made it');

-- ---------------------------------------------------------------------------
-- Read models
-- ---------------------------------------------------------------------------
-- Payments today: 500 → corrected to 400 (owner), 300 reversed, 200 (desk) = 600 EGP net.
-- Invoices today: package 400 + session 100 (Student One) + amendment 100 (Student Two) = 600 EGP.
select is((select array[billed_piastres, payments_piastres, reversed_piastres, reversed_count::bigint, billed_students::bigint]
             from public.finance_summaries('c6a00000-0000-4000-8000-000000000000',
               jsonb_build_array(jsonb_build_object('from', public.cairo_today(), 'to', public.cairo_today())))),
  array[60000, 60000, 80000, 2, 2]::bigint[], 'finance summary: billed, collected, reversed, billed students');
select is((select array[outstanding_piastres, prepaid_piastres, students_owing::bigint]
             from public.finance_summaries('c6a00000-0000-4000-8000-000000000000',
               jsonb_build_array(jsonb_build_object('from', public.cairo_today(), 'to', public.cairo_today())))),
  -- Student One: 400 + 100 − 400 = 100 owed. Student Two: 100 − 200 = 100 prepaid.
  array[10000, 10000, 1]::bigint[], 'finance summary: outstanding and prepaid balances');
select is((select payments_by_method from public.finance_summaries('c6a00000-0000-4000-8000-000000000000',
               jsonb_build_array(jsonb_build_object('from', public.cairo_today(), 'to', public.cairo_today())))),
  '{"cash": {"count": 3, "piastres": 60000}, "instapay": {"count": 1, "piastres": 0}}'::jsonb,
  'collections by method add up to the total');
select is((select present from public.student_attendance_rates where student_id = '56a00000-0000-4000-8000-000000000002'), 1,
  'attendance rates follow the amended mark');

select set_config('request.jwt.claims', '{"sub":"b6000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select is((select payments_piastres from public.finance_summaries('c6a00000-0000-4000-8000-000000000000',
               jsonb_build_array(jsonb_build_object('from', public.cairo_today(), 'to', public.cairo_today())))),
  0::bigint, 'another center sees none of these figures');

select * from finish();
rollback;
