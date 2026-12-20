-- Tenant isolation: members see and write only their own center.
-- Run with `supabase test db` (pgTAP). Also runs in `npm test` on PGlite (src/test/pgtap.test.ts).
begin;
create extension if not exists pgtap with schema extensions;
select plan(30);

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
-- Owner of Center A sees and writes nothing of Center B
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;

select is((select count(*)::int from public.centers), 1, 'owner A sees exactly one center');
select is((select name from public.centers), 'Center A', 'and it is Center A');
select is((select count(*)::int from public.students), 2, 'owner A sees both students of Center A');
select is_empty($$ select 1 from public.branches where center_id = 'cb000000-0000-4000-8000-000000000000' $$, 'no branch of Center B');
select is_empty($$ select 1 from public.memberships where center_id = 'cb000000-0000-4000-8000-000000000000' $$, 'no membership of Center B');
select is_empty($$ select 1 from public.students where center_id = 'cb000000-0000-4000-8000-000000000000' $$, 'no student of Center B');
select is_empty($$ select 1 from public.guardians where center_id = 'cb000000-0000-4000-8000-000000000000' $$, 'no guardian of Center B');
select is_empty($$ select 1 from public.teachers where center_id = 'cb000000-0000-4000-8000-000000000000' $$, 'no teacher of Center B');
select is_empty($$ select 1 from public.classes where center_id = 'cb000000-0000-4000-8000-000000000000' $$, 'no class of Center B');
select is_empty($$ select 1 from public.class_directory where center_id = 'cb000000-0000-4000-8000-000000000000' $$, 'no class of Center B in the directory');
select is_empty($$ select 1 from public.enrollments where center_id = 'cb000000-0000-4000-8000-000000000000' $$, 'no enrollment of Center B');
select is_empty($$ select 1 from public.sessions where center_id = 'cb000000-0000-4000-8000-000000000000' $$, 'no session of Center B');
select is_empty($$ select 1 from public.ledger_entries where center_id = 'cb000000-0000-4000-8000-000000000000' $$, 'no ledger entry of Center B');
select is_empty($$ select 1 from public.student_balances where center_id = 'cb000000-0000-4000-8000-000000000000' $$, 'no balance of Center B');
select is_empty($$ select 1 from public.student_payment_status where center_id = 'cb000000-0000-4000-8000-000000000000' $$, 'no payment status of Center B');

select throws_ok($$ insert into public.students (center_id, branch_id, name, phone, grade)
                    values ('cb000000-0000-4000-8000-000000000000', 'bb000000-0000-4000-8000-000000000001', 'Intruder', '01012345679', 'Prep 1') $$,
  '42501', null, 'owner A cannot add a student to Center B');
select throws_ok($$ insert into public.ledger_entries (center_id, type, student_id, branch_id, amount_piastres, method)
                    values ('cb000000-0000-4000-8000-000000000000', 'payment', '5b000000-0000-4000-8000-000000000001', 'bb000000-0000-4000-8000-000000000001', 10000, 'cash') $$,
  '42501', null, 'owner A cannot record a payment in Center B');
select throws_ok($$ insert into public.ledger_entries (center_id, type, student_id, branch_id, amount_piastres, method)
                    values ('ca000000-0000-4000-8000-000000000000', 'payment', '5b000000-0000-4000-8000-000000000001', 'ba000000-0000-4000-8000-000000000001', 10000, 'cash') $$,
  '23503', null, 'a payment in Center A cannot reference a student of Center B');
select throws_ok($$ insert into public.enrollments (center_id, student_id, class_id) values ('ca000000-0000-4000-8000-000000000000', '5a000000-0000-4000-8000-000000000001', 'fb000000-0000-4000-8000-000000000001') $$,
  '23503', null, 'a student of Center A cannot be enrolled in a class of Center B');
select throws_ok($$ select public.approve_session('9b000000-0000-4000-8000-000000000001') $$,
  '42501', null, 'owner A cannot approve a session of Center B');
select throws_ok($$ select public.post_monthly_invoices('cb000000-0000-4000-8000-000000000000', date_trunc('month', public.cairo_today())::date) $$,
  '42501', null, 'owner A cannot post monthly fees for Center B');

-- ---------------------------------------------------------------------------
-- Owner of Center B sees only Center B
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"b0000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select is((select count(*)::int from public.ledger_entries), 1, 'owner B sees only its own invoice');
select is_empty($$ select 1 from public.ledger_entries where center_id = 'ca000000-0000-4000-8000-000000000000' $$, 'owner B sees no ledger entry of Center A');
select is_empty($$ select 1 from public.students where center_id = 'ca000000-0000-4000-8000-000000000000' $$, 'owner B sees no student of Center A');
select is_empty($$ select 1 from public.teacher_payables_monthly where center_id = 'ca000000-0000-4000-8000-000000000000' $$, 'owner B sees no payable of Center A');
select is_empty($$ select 1 from public.shifts where center_id = 'ca000000-0000-4000-8000-000000000000' $$, 'owner B sees no shift of Center A');

-- ---------------------------------------------------------------------------
-- The anonymous role has no access at all
-- ---------------------------------------------------------------------------
reset role;
select ok(not has_table_privilege('anon', 'public.ledger_entries', 'SELECT'), 'anon cannot read the ledger');
select ok(not has_table_privilege('anon', 'public.students', 'SELECT'), 'anon cannot read students');
select ok(not has_table_privilege('anon', 'public.student_balances', 'SELECT'), 'anon cannot read balances');
select ok(not has_table_privilege('anon', 'public.teacher_payables_monthly', 'SELECT'), 'anon cannot read payables');

select * from finish();
rollback;
