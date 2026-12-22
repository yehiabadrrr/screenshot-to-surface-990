-- Role limits inside a center: front desk, assistant, teacher, accountant, owner.
-- Run with `supabase test db` (pgTAP). Also runs in `npm test` on PGlite (src/test/pgtap.test.ts).
begin;
create extension if not exists pgtap with schema extensions;
select plan(58);

-- ---------------------------------------------------------------------------
-- Fixture (as the table owner, before switching to API roles)
--   Center A: owner, accountant, front desk, assistant (linked to Teacher One), two teachers.
--     C1 Physics, Teacher One, per session 100 EGP · C2 Chemistry, Teacher Two, monthly 500 EGP
--     S1 enrolled in C1 · S2 enrolled in C2 (joining today invoices 500 EGP)
--     Sessions: C1 today (S1 present), C1 yesterday, C2 today. Payouts to both teachers. Accountant's shift.
--   Center B: owner; CB Math monthly 300 EGP; SB enrolled in CB; a session today.
-- ---------------------------------------------------------------------------
insert into auth.users (id, email, email_confirmed_at) values
  ('a0000000-0000-4000-8000-000000000001', 'owner-a@test.local', now()),
  ('a0000000-0000-4000-8000-000000000002', 'accountant-a@test.local', now()),
  ('a0000000-0000-4000-8000-000000000003', 'desk-a@test.local', now()),
  ('a0000000-0000-4000-8000-000000000004', 'assistant-a@test.local', now()),
  ('a0000000-0000-4000-8000-000000000005', 'teacher-one@test.local', now()),
  ('a0000000-0000-4000-8000-000000000006', 'teacher-two@test.local', now()),
  ('b0000000-0000-4000-8000-000000000001', 'owner-b@test.local', now());

insert into public.centers (id, name) values
  ('ca000000-0000-4000-8000-000000000000', 'Center A'),
  ('cb000000-0000-4000-8000-000000000000', 'Center B');
insert into public.branches (id, center_id, name) values
  ('ba000000-0000-4000-8000-000000000001', 'ca000000-0000-4000-8000-000000000000', 'Main'),
  ('bb000000-0000-4000-8000-000000000001', 'cb000000-0000-4000-8000-000000000000', 'Downtown');
insert into public.memberships (center_id, user_id, role) values
  ('ca000000-0000-4000-8000-000000000000', 'a0000000-0000-4000-8000-000000000001', 'owner'),
  ('ca000000-0000-4000-8000-000000000000', 'a0000000-0000-4000-8000-000000000002', 'accountant'),
  ('ca000000-0000-4000-8000-000000000000', 'a0000000-0000-4000-8000-000000000003', 'front_desk'),
  ('ca000000-0000-4000-8000-000000000000', 'a0000000-0000-4000-8000-000000000004', 'assistant'),
  ('ca000000-0000-4000-8000-000000000000', 'a0000000-0000-4000-8000-000000000005', 'teacher'),
  ('ca000000-0000-4000-8000-000000000000', 'a0000000-0000-4000-8000-000000000006', 'teacher'),
  ('cb000000-0000-4000-8000-000000000000', 'b0000000-0000-4000-8000-000000000001', 'owner');

insert into public.teachers (id, center_id, branch_id, user_id, name, subject) values
  ('ea000000-0000-4000-8000-000000000001', 'ca000000-0000-4000-8000-000000000000', 'ba000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000005', 'Teacher One', 'Physics'),
  ('ea000000-0000-4000-8000-000000000002', 'ca000000-0000-4000-8000-000000000000', 'ba000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000006', 'Teacher Two', 'Chemistry'),
  ('eb000000-0000-4000-8000-000000000001', 'cb000000-0000-4000-8000-000000000000', 'bb000000-0000-4000-8000-000000000001', null, 'Teacher Bee', 'Math');
insert into public.teacher_pay_rules (center_id, teacher_id, kind, amount_piastres, percent, effective_from) values
  ('ca000000-0000-4000-8000-000000000000', 'ea000000-0000-4000-8000-000000000001', 'per_present_student', 2000, null, '2026-01-01'),
  ('ca000000-0000-4000-8000-000000000000', 'ea000000-0000-4000-8000-000000000002', 'percentage', null, 40, '2026-01-01');
insert into public.assistant_teachers (center_id, user_id, teacher_id) values
  ('ca000000-0000-4000-8000-000000000000', 'a0000000-0000-4000-8000-000000000004', 'ea000000-0000-4000-8000-000000000001');

insert into public.classes (id, center_id, branch_id, teacher_id, name, subject, grade, rule_kind, fee_piastres, session_rate_piastres) values
  ('fa000000-0000-4000-8000-000000000001', 'ca000000-0000-4000-8000-000000000000', 'ba000000-0000-4000-8000-000000000001', 'ea000000-0000-4000-8000-000000000001', 'Physics T3', 'Physics', 'Thanaweya 3', 'per_session', null, 10000),
  ('fa000000-0000-4000-8000-000000000002', 'ca000000-0000-4000-8000-000000000000', 'ba000000-0000-4000-8000-000000000001', 'ea000000-0000-4000-8000-000000000002', 'Chemistry T3', 'Chemistry', 'Thanaweya 3', 'monthly', 50000, null),
  ('fb000000-0000-4000-8000-000000000001', 'cb000000-0000-4000-8000-000000000000', 'bb000000-0000-4000-8000-000000000001', 'eb000000-0000-4000-8000-000000000001', 'Math Prep 3', 'Math', 'Prep 3', 'monthly', 30000, null);

insert into public.students (id, center_id, branch_id, name, phone, grade, guardian_name, guardian_phone) values
  ('5a000000-0000-4000-8000-000000000001', 'ca000000-0000-4000-8000-000000000000', 'ba000000-0000-4000-8000-000000000001', 'Student One', '01012345671', 'Thanaweya 3', 'Parent One', '01112345671'),
  ('5a000000-0000-4000-8000-000000000002', 'ca000000-0000-4000-8000-000000000000', 'ba000000-0000-4000-8000-000000000001', 'Student Two', '01012345672', 'Thanaweya 3', null, null),
  ('5b000000-0000-4000-8000-000000000001', 'cb000000-0000-4000-8000-000000000000', 'bb000000-0000-4000-8000-000000000001', 'Student Bee', '01012345673', 'Prep 3', 'Parent Bee', '01112345673');

insert into public.enrollments (id, center_id, student_id, class_id) values
  ('0a000000-0000-4000-8000-000000000001', 'ca000000-0000-4000-8000-000000000000', '5a000000-0000-4000-8000-000000000001', 'fa000000-0000-4000-8000-000000000001'),
  ('0a000000-0000-4000-8000-000000000002', 'ca000000-0000-4000-8000-000000000000', '5a000000-0000-4000-8000-000000000002', 'fa000000-0000-4000-8000-000000000002'),
  ('0b000000-0000-4000-8000-000000000001', 'cb000000-0000-4000-8000-000000000000', '5b000000-0000-4000-8000-000000000001', 'fb000000-0000-4000-8000-000000000001');

insert into public.sessions (id, center_id, class_id, session_date) values
  ('9a000000-0000-4000-8000-000000000001', 'ca000000-0000-4000-8000-000000000000', 'fa000000-0000-4000-8000-000000000001', public.cairo_today()),
  ('9a000000-0000-4000-8000-000000000000', 'ca000000-0000-4000-8000-000000000000', 'fa000000-0000-4000-8000-000000000001', public.cairo_today() - 1),
  ('9a000000-0000-4000-8000-000000000002', 'ca000000-0000-4000-8000-000000000000', 'fa000000-0000-4000-8000-000000000002', public.cairo_today()),
  ('9b000000-0000-4000-8000-000000000001', 'cb000000-0000-4000-8000-000000000000', 'fb000000-0000-4000-8000-000000000001', public.cairo_today());
insert into public.attendance (center_id, session_id, student_id, status) values
  ('ca000000-0000-4000-8000-000000000000', '9a000000-0000-4000-8000-000000000001', '5a000000-0000-4000-8000-000000000001', 'present');

insert into public.shifts (id, center_id, branch_id, opened_by) values
  ('cc000000-0000-4000-8000-000000000002', 'ca000000-0000-4000-8000-000000000000', 'ba000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000002');
-- Payouts for an open month are history (step 7 needs an approved statement): load them as such.
select set_config('markazly.history_load', 'on', true);
insert into public.ledger_entries (center_id, type, teacher_id, branch_id, amount_piastres, method, payout_month) values
  ('ca000000-0000-4000-8000-000000000000', 'teacher_payout', 'ea000000-0000-4000-8000-000000000001', 'ba000000-0000-4000-8000-000000000001', 30000, 'cash', date_trunc('month', public.cairo_today())::date),
  ('ca000000-0000-4000-8000-000000000000', 'teacher_payout', 'ea000000-0000-4000-8000-000000000002', 'ba000000-0000-4000-8000-000000000001', 40000, 'cash', date_trunc('month', public.cairo_today())::date);
select set_config('markazly.history_load', 'off', true);

-- ---------------------------------------------------------------------------
-- Front desk: students, balances, today's sessions, their own shift. No payouts, no reports.
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
set local role authenticated;

select is((select count(*)::int from public.students), 2, 'front desk sees every student of the center');
select is((select balance_piastres::int from public.student_balances where student_id = '5a000000-0000-4000-8000-000000000002'), 50000, 'front desk sees balances');
select is((select count(*)::int from public.sessions), 2, 'front desk sees only today''s sessions');
select is_empty($$ select 1 from public.collections_daily $$, 'front desk cannot read daily collections (a report)');
select is_empty($$ select 1 from public.teacher_payables_monthly $$, 'front desk cannot read teacher payables');
select is_empty($$ select 1 from public.teacher_pay_rules $$, 'front desk cannot read teacher pay rules');
select is_empty($$ select 1 from public.ledger_entries where type = 'teacher_payout' $$, 'front desk cannot see teacher payouts');
select throws_ok($$ insert into public.ledger_entries (center_id, type, student_id, class_id, branch_id, amount_piastres, method)
                    values ('ca000000-0000-4000-8000-000000000000', 'payment', '5a000000-0000-4000-8000-000000000002', 'fa000000-0000-4000-8000-000000000002', 'ba000000-0000-4000-8000-000000000001', 20000, 'cash') $$,
  '42501', null, 'front desk cannot record a payment outside an open shift of their own');
select lives_ok($$ insert into public.shifts (id, center_id, branch_id) values ('cc000000-0000-4000-8000-000000000001', 'ca000000-0000-4000-8000-000000000000', 'ba000000-0000-4000-8000-000000000001') $$,
  'front desk opens a shift');
select lives_ok($$ insert into public.ledger_entries (id, center_id, type, student_id, class_id, branch_id, amount_piastres, method, shift_id)
                   values ('dd000000-0000-4000-8000-000000000001', 'ca000000-0000-4000-8000-000000000000', 'payment', '5a000000-0000-4000-8000-000000000002', 'fa000000-0000-4000-8000-000000000002', 'ba000000-0000-4000-8000-000000000001', 20000, 'cash', 'cc000000-0000-4000-8000-000000000001') $$,
  'front desk records a payment in their shift');
select throws_ok($$ insert into public.ledger_entries (center_id, type, student_id, branch_id, amount_piastres, method, reason, shift_id)
                    values ('ca000000-0000-4000-8000-000000000000', 'refund', '5a000000-0000-4000-8000-000000000002', 'ba000000-0000-4000-8000-000000000001', 5000, 'cash', 'Overpaid', 'cc000000-0000-4000-8000-000000000001') $$,
  '42501', null, 'front desk cannot record a refund');
select throws_ok($$ insert into public.ledger_entries (center_id, type, student_id, branch_id, amount_piastres, reason)
                    values ('ca000000-0000-4000-8000-000000000000', 'discount', '5a000000-0000-4000-8000-000000000002', 'ba000000-0000-4000-8000-000000000001', 5000, 'Sibling') $$,
  '42501', null, 'front desk cannot grant a discount');
select throws_ok($$ insert into public.ledger_entries (center_id, type, teacher_id, branch_id, amount_piastres, method, payout_month, shift_id)
                    values ('ca000000-0000-4000-8000-000000000000', 'teacher_payout', 'ea000000-0000-4000-8000-000000000001', 'ba000000-0000-4000-8000-000000000001', 5000, 'cash', date_trunc('month', public.cairo_today())::date, 'cc000000-0000-4000-8000-000000000001') $$,
  '42501', null, 'front desk cannot pay teachers');
select lives_ok($$ insert into public.ledger_entries (center_id, type, branch_id, reverses_entry_id, reason, shift_id)
                   values ('ca000000-0000-4000-8000-000000000000', 'reversal', 'ba000000-0000-4000-8000-000000000001', 'dd000000-0000-4000-8000-000000000001', 'Undo', 'cc000000-0000-4000-8000-000000000001') $$,
  'front desk undoes their own payment in their open shift');
select throws_ok($$ insert into public.ledger_entries (center_id, type, branch_id, reverses_entry_id, reason, shift_id)
                    select 'ca000000-0000-4000-8000-000000000000', 'reversal', 'ba000000-0000-4000-8000-000000000001', id, 'Not allowed', 'cc000000-0000-4000-8000-000000000001'
                      from public.ledger_entries where type = 'invoice' and student_id = '5a000000-0000-4000-8000-000000000002' $$,
  '42501', null, 'front desk cannot reverse an invoice');
select throws_ok($$ insert into public.sessions (center_id, class_id, session_date) values ('ca000000-0000-4000-8000-000000000000', 'fa000000-0000-4000-8000-000000000002', public.cairo_today() - 1) $$,
  '42501', null, 'front desk cannot open a session for another day');
select is((select count(*)::int from public.shifts), 1, 'front desk sees only their own shift');

-- ---------------------------------------------------------------------------
-- Assistant (linked to Teacher One): only C1, and paid/owes without amounts
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000004","role":"authenticated"}', true);
select is((select count(*)::int from public.class_directory), 1, 'assistant sees only the linked teacher''s class');
select is_empty($$ select 1 from public.classes $$, 'assistant cannot read classes directly (they carry prices)');
select is_empty($$ select 1 from public.enrollments $$, 'assistant cannot read enrollments directly (they carry prices)');
select is_empty($$ select 1 from public.teacher_pay_rules $$, 'assistant cannot read pay rules');
select is_empty($$ select 1 from public.ledger_entries $$, 'assistant reads no ledger entries');
select is_empty($$ select 1 from public.student_balances $$, 'assistant sees no balance amounts');
select is((select count(*)::int from public.student_payment_status), 1, 'assistant sees paid/owes for their own students only');
select is((select count(*)::int from public.students), 1, 'assistant sees only students of linked classes');
select is((select count(*)::int from public.class_roster), 1, 'assistant sees the roster of linked classes');
select lives_ok($$ update public.attendance set status = 'present' where session_id = '9a000000-0000-4000-8000-000000000001' and student_id = '5a000000-0000-4000-8000-000000000001' $$,
  'assistant marks attendance in a linked class');
select is_empty($$ select 1 from public.sessions where class_id = 'fa000000-0000-4000-8000-000000000002' $$, 'assistant cannot see sessions of other teachers');
select throws_ok($$ insert into public.ledger_entries (center_id, type, student_id, branch_id, amount_piastres, method)
                    values ('ca000000-0000-4000-8000-000000000000', 'payment', '5a000000-0000-4000-8000-000000000001', 'ba000000-0000-4000-8000-000000000001', 10000, 'cash') $$,
  '42501', null, 'assistant cannot record payments');

-- ---------------------------------------------------------------------------
-- Teacher One: own classes, attendance and statement
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000005","role":"authenticated"}', true);
select is((select count(*)::int from public.classes), 1, 'teacher sees only their own class');
select is((select count(*)::int from public.students), 1, 'teacher sees only their own students');
select is((select count(*)::int from public.ledger_entries), 1, 'teacher sees only their own payout');
select is((select count(*)::int from public.teacher_pay_rules), 1, 'teacher sees only their own pay rule');
select is_empty($$ select 1 from public.student_balances $$, 'teacher sees no student balances');
select lives_ok($$ select public.approve_session('9a000000-0000-4000-8000-000000000001') $$, 'teacher approves their own session');
select is((select count(*)::int from public.teacher_payables_monthly), 1, 'teacher sees only their own payable');
select is((select payable_piastres::int from public.teacher_payables_monthly), 2000, 'payable = 20 EGP per present student × 1');
select is((select outstanding_piastres::int from public.teacher_payables_monthly), -28000, 'outstanding = payable − 300 EGP paid');
select throws_ok($$ select public.approve_session('9a000000-0000-4000-8000-000000000001') $$, '55000', null, 'a session is approved once');
select throws_ok($$ update public.attendance set status = 'absent' where session_id = '9a000000-0000-4000-8000-000000000001' $$,
  '55000', null, 'approved attendance changes only through an amendment with a reason');
select throws_ok($$ insert into public.ledger_entries (center_id, type, student_id, branch_id, amount_piastres, method)
                    values ('ca000000-0000-4000-8000-000000000000', 'payment', '5a000000-0000-4000-8000-000000000001', 'ba000000-0000-4000-8000-000000000001', 10000, 'cash') $$,
  '42501', null, 'teacher cannot record payments');

-- ---------------------------------------------------------------------------
-- Accountant: everything in the center except staff and branches
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
select is((select amount_piastres::int from public.ledger_entries where session_id = '9a000000-0000-4000-8000-000000000001' and session_posting), 10000,
  'approval posted the session charge under the class rule');
select ok((select count(*) from public.collections_daily) > 0, 'accountant reads daily collections');
select is((select count(*)::int from public.teacher_payables_monthly), 2, 'accountant sees payables of every teacher');
select lives_ok($$ insert into public.ledger_entries (center_id, type, student_id, branch_id, amount_piastres, method, reason)
                   values ('ca000000-0000-4000-8000-000000000000', 'refund', '5a000000-0000-4000-8000-000000000002', 'ba000000-0000-4000-8000-000000000001', 5000, 'cash', 'Overpaid') $$,
  'accountant records a refund');
select throws_ok($$ insert into public.branches (center_id, name) values ('ca000000-0000-4000-8000-000000000000', 'Annex') $$,
  '42501', null, 'accountant cannot add branches');
select throws_ok($$ select * from public.create_invitation('ca000000-0000-4000-8000-000000000000', 'front_desk', '01012340000', 'New') $$,
  '42501', null, 'accountant cannot invite staff');
select lives_ok($$ select public.amend_attendance('9a000000-0000-4000-8000-000000000001', '5a000000-0000-4000-8000-000000000001', 'absent', 'Marked by mistake') $$,
  'accountant amends an approved mark with a reason');
select is((select balance_piastres::int from public.student_balances where student_id = '5a000000-0000-4000-8000-000000000001'), 0,
  'the amendment reversed the session charge');
select is((select count(*)::int from public.attendance_amendments), 1, 'the amendment is audited');

-- ---------------------------------------------------------------------------
-- Owner: everything, including branches; makeups bill under the student's own enrollment
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select is((select count(*)::int from public.shifts), 2, 'owner sees every shift');
select lives_ok($$ insert into public.branches (center_id, name) values ('ca000000-0000-4000-8000-000000000000', 'Annex') $$, 'owner adds a branch');
select lives_ok($$ insert into public.attendance (center_id, session_id, student_id, enrollment_id, status)
                   values ('ca000000-0000-4000-8000-000000000000', '9a000000-0000-4000-8000-000000000002', '5a000000-0000-4000-8000-000000000001', '0a000000-0000-4000-8000-000000000001', 'present') $$,
  'a makeup is recorded against the student''s own enrollment');
select ok((select is_makeup from public.attendance where session_id = '9a000000-0000-4000-8000-000000000002' and student_id = '5a000000-0000-4000-8000-000000000001'),
  'the database flags it as a makeup');
select throws_ok($$ insert into public.attendance (center_id, session_id, student_id, status)
                    values ('ca000000-0000-4000-8000-000000000000', '9a000000-0000-4000-8000-000000000000', '5a000000-0000-4000-8000-000000000002', 'present') $$,
  '23514', null, 'a student who is not enrolled needs the enrollment the makeup replaces');
select lives_ok($$ select public.approve_session('9a000000-0000-4000-8000-000000000002') $$, 'owner approves the makeup session');
select is((select amount_piastres::int from public.ledger_entries where session_id = '9a000000-0000-4000-8000-000000000002' and student_id = '5a000000-0000-4000-8000-000000000001'), 10000,
  'the makeup is billed like a normal session under the student''s own rule');
select is((select class_id from public.ledger_entries where session_id = '9a000000-0000-4000-8000-000000000002' and student_id = '5a000000-0000-4000-8000-000000000001'), 'fa000000-0000-4000-8000-000000000001'::uuid,
  'and charged to the student''s own class');

select * from finish();
rollback;
