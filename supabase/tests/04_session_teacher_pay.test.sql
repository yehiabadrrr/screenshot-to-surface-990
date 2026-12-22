-- Teacher pay follows who taught each session, not the class's current teacher.
-- Run with `supabase test db` (pgTAP). Also runs in `npm test` on PGlite (src/test/pgtap.test.ts).
begin;
create extension if not exists pgtap with schema extensions;
select plan(20);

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

-- ---------------------------------------------------------------------------
-- Pay follows who taught the session (sessions.teacher_id), not the class's current teacher
-- ---------------------------------------------------------------------------
-- Teacher Two is paid per session (500 EGP) from February; Teacher One per present student (20 EGP).
insert into public.teacher_pay_rules (center_id, teacher_id, kind, amount_piastres, effective_from)
  values ('ca000000-0000-4000-8000-000000000000', 'ea000000-0000-4000-8000-000000000002', 'per_session', 50000, '2026-02-01');
select set_config('markazly.history_load', 'off', true);

select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;
select is((select teacher_id from public.sessions where id = '9a000000-0000-4000-8000-000000000001'), 'ea000000-0000-4000-8000-000000000001'::uuid,
  'a new session is taught by the class''s teacher by default');
select lives_ok($$ update public.sessions set teacher_id = 'ea000000-0000-4000-8000-000000000002' where id = '9a000000-0000-4000-8000-000000000001' $$,
  'owner assigns a substitute before approval');

select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000006","role":"authenticated"}', true);
select is((select count(*)::int from public.sessions where id = '9a000000-0000-4000-8000-000000000001'), 1, 'the substitute sees the session they teach');
select is((select count(*)::int from public.class_roster where class_id = 'fa000000-0000-4000-8000-000000000001'), 1, 'and the roster of its class');
select lives_ok($$ update public.attendance set status = 'present' where session_id = '9a000000-0000-4000-8000-000000000001' and student_id = '5a000000-0000-4000-8000-000000000001' $$,
  'the substitute takes the register');
select lives_ok($$ select public.approve_session('9a000000-0000-4000-8000-000000000001') $$, 'the substitute approves the session');

select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000005","role":"authenticated"}', true);
select is_empty($$ select 1 from public.sessions where id = '9a000000-0000-4000-8000-000000000001' $$,
  'the class''s own teacher does not see a session someone else taught');

select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select throws_ok($$ update public.sessions set teacher_id = 'ea000000-0000-4000-8000-000000000001' where id = '9a000000-0000-4000-8000-000000000001' $$,
  '55000', null, 'an approved session keeps its teacher');
select is((select sessions_held from public.teacher_payables_monthly
            where teacher_id = 'ea000000-0000-4000-8000-000000000002' and month = date_trunc('month', public.cairo_today())::date), 1,
  'the substitute is credited with the session');
select is((select payable_piastres::int from public.teacher_payables_monthly
            where teacher_id = 'ea000000-0000-4000-8000-000000000002' and month = date_trunc('month', public.cairo_today())::date), 50000,
  'and paid for it under their own rule (500 EGP per session)');
select is((select coalesce(sum(sessions_held), 0)::int from public.teacher_payables_monthly where teacher_id = 'ea000000-0000-4000-8000-000000000001'), 0,
  'the class''s teacher is not paid for the substituted session');
select is((select coalesce(sum(present_students), 0)::int from public.teacher_payables_monthly where teacher_id = 'ea000000-0000-4000-8000-000000000001'), 0,
  'nor for its present students');

-- Teacher Two teaches C2 today; then C2 moves to Teacher One.
select lives_ok($$ insert into public.attendance (center_id, session_id, student_id, status) values ('ca000000-0000-4000-8000-000000000000', '9a000000-0000-4000-8000-000000000002', '5a000000-0000-4000-8000-000000000002', 'present') $$,
  'owner marks the C2 session');
select lives_ok($$ select public.approve_session('9a000000-0000-4000-8000-000000000002') $$, 'owner approves it');
select lives_ok($$ update public.classes set teacher_id = 'ea000000-0000-4000-8000-000000000001' where id = 'fa000000-0000-4000-8000-000000000002' $$, 'owner moves C2 to Teacher One');
select is((select sessions_held from public.teacher_payables_monthly
            where teacher_id = 'ea000000-0000-4000-8000-000000000002' and month = date_trunc('month', public.cairo_today())::date), 2,
  'changing a class''s teacher does not move past sessions'' pay');
select is((select payable_piastres::int from public.teacher_payables_monthly
            where teacher_id = 'ea000000-0000-4000-8000-000000000002' and month = date_trunc('month', public.cairo_today())::date), 100000,
  'Teacher Two is still owed both sessions');
select is((select coalesce(sum(sessions_held), 0)::int from public.teacher_payables_monthly where teacher_id = 'ea000000-0000-4000-8000-000000000001'), 0,
  'Teacher One gains none of them');
select lives_ok($$ insert into public.sessions (center_id, class_id, session_date) values ('ca000000-0000-4000-8000-000000000000', 'fa000000-0000-4000-8000-000000000002', public.cairo_today() - 1) $$,
  'owner opens a new C2 session');
select is((select teacher_id from public.sessions where class_id = 'fa000000-0000-4000-8000-000000000002' and session_date = public.cairo_today() - 1),
  'ea000000-0000-4000-8000-000000000001'::uuid, 'new sessions default to the class''s new teacher');

select * from finish();
rollback;
