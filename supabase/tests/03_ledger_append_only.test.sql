-- The ledger is append-only: UPDATE, DELETE and TRUNCATE fail for every role.
-- Run with `supabase test db` (pgTAP). Also runs in `npm test` on PGlite (src/test/pgtap.test.ts).
begin;
create extension if not exists pgtap with schema extensions;
select plan(27);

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
-- Through the API (owner of Center A): append only, corrections by reversal
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;

select lives_ok($$ insert into public.ledger_entries (id, center_id, type, student_id, class_id, branch_id, amount_piastres, method)
                   values ('dd000000-0000-4000-8000-000000000002', 'ca000000-0000-4000-8000-000000000000', 'payment', '5a000000-0000-4000-8000-000000000002', 'fa000000-0000-4000-8000-000000000002', 'ba000000-0000-4000-8000-000000000001', 30000, 'cash') $$,
  'owner records a payment with a client-generated id');
select throws_ok($$ update public.ledger_entries set amount_piastres = 1 where id = 'dd000000-0000-4000-8000-000000000002' $$,
  '42501', null, 'no API role can update a ledger entry');
select throws_ok($$ delete from public.ledger_entries where id = 'dd000000-0000-4000-8000-000000000002' $$,
  '42501', null, 'no API role can delete a ledger entry');
select throws_ok($$ insert into public.ledger_entries (id, center_id, type, student_id, class_id, branch_id, amount_piastres, method)
                    values ('dd000000-0000-4000-8000-000000000002', 'ca000000-0000-4000-8000-000000000000', 'payment', '5a000000-0000-4000-8000-000000000002', 'fa000000-0000-4000-8000-000000000002', 'ba000000-0000-4000-8000-000000000001', 30000, 'cash') $$,
  '23505', null, 'retrying with the same id cannot create a second entry');
select is((select count(*)::int from public.ledger_entries where id = 'dd000000-0000-4000-8000-000000000002'), 1, 'the payment exists once');
select lives_ok($$ insert into public.ledger_entries (center_id, type, branch_id, amount_piastres, reverses_entry_id, reason)
                   values ('ca000000-0000-4000-8000-000000000000', 'reversal', 'ba000000-0000-4000-8000-000000000001', 1, 'dd000000-0000-4000-8000-000000000002', 'Wrong student') $$,
  'owner corrects the payment with a reversal');
select is((select amount_piastres::int from public.ledger_entries where reverses_entry_id = 'dd000000-0000-4000-8000-000000000002'), 30000,
  'a reversal always cancels the full original amount');
select throws_ok($$ insert into public.ledger_entries (center_id, type, branch_id, reverses_entry_id, reason)
                    values ('ca000000-0000-4000-8000-000000000000', 'reversal', 'ba000000-0000-4000-8000-000000000001', 'dd000000-0000-4000-8000-000000000002', 'Again') $$,
  '23505', null, 'an entry can be reversed only once');
select throws_ok($$ insert into public.ledger_entries (center_id, type, branch_id, reverses_entry_id, reason)
                    select 'ca000000-0000-4000-8000-000000000000', 'reversal', 'ba000000-0000-4000-8000-000000000001', id, 'Undo the undo' from public.ledger_entries where reverses_entry_id = 'dd000000-0000-4000-8000-000000000002' $$,
  '23514', null, 'a reversal cannot be reversed');
select throws_ok($$ insert into public.ledger_entries (center_id, type, student_id, branch_id, amount_piastres, method)
                    values ('ca000000-0000-4000-8000-000000000000', 'refund', '5a000000-0000-4000-8000-000000000002', 'ba000000-0000-4000-8000-000000000001', 5000, 'cash') $$,
  '23514', null, 'a refund needs a reason');
select throws_ok($$ insert into public.ledger_entries (center_id, type, student_id, branch_id, amount_piastres, method, business_date)
                    values ('ca000000-0000-4000-8000-000000000000', 'payment', '5a000000-0000-4000-8000-000000000002', 'ba000000-0000-4000-8000-000000000001', 5000, 'cash', public.cairo_today() + 1) $$,
  '22023', null, 'an entry cannot be dated in the future');
select throws_ok($$ insert into public.ledger_entries (center_id, type, student_id, branch_id, amount_piastres, method)
                    values ('ca000000-0000-4000-8000-000000000000', 'payment', '5a000000-0000-4000-8000-000000000002', 'ba000000-0000-4000-8000-000000000001', 0, 'cash') $$,
  '23514', null, 'a payment must be greater than zero');
select throws_ok($$ insert into public.ledger_entries (center_id, type, student_id, branch_id, amount_piastres)
                    values ('ca000000-0000-4000-8000-000000000000', 'payment', '5a000000-0000-4000-8000-000000000002', 'ba000000-0000-4000-8000-000000000001', 5000) $$,
  '23514', null, 'a payment needs a method');
select throws_ok($$ insert into public.ledger_entries (center_id, type, student_id, class_id, branch_id, amount_piastres)
                    values ('ca000000-0000-4000-8000-000000000000', 'package_use', '5a000000-0000-4000-8000-000000000001', 'fa000000-0000-4000-8000-000000000001', 'ba000000-0000-4000-8000-000000000001', 0) $$,
  '42501', null, 'package uses are posted only by session approval');
select throws_ok($$ insert into public.ledger_entries (center_id, type, student_id, branch_id, amount_piastres, method, session_posting)
                    values ('ca000000-0000-4000-8000-000000000000', 'payment', '5a000000-0000-4000-8000-000000000002', 'ba000000-0000-4000-8000-000000000001', 5000, 'cash', true) $$,
  '42501', null, 'clients cannot write session postings');
select throws_ok($$ insert into public.ledger_entries (center_id, type, student_id, branch_id, amount_piastres, method, entry_code)
                    values ('ca000000-0000-4000-8000-000000000000', 'payment', '5a000000-0000-4000-8000-000000000002', 'ba000000-0000-4000-8000-000000000001', 5000, 'cash', 'TX-1') $$,
  '42501', null, 'clients cannot choose entry codes');
select is((select balance_piastres::int from public.student_balances where student_id = '5a000000-0000-4000-8000-000000000002'), 50000,
  'balance = invoice 500 − payment 300 + its reversal 300 (EGP, in piastres)');
select is((select public.post_monthly_invoices('ca000000-0000-4000-8000-000000000000', date_trunc('month', public.cairo_today())::date)), 0,
  'the monthly fee already invoiced on joining is not invoiced again');
select throws_ok($$ select public.post_monthly_invoices('ca000000-0000-4000-8000-000000000000', (date_trunc('month', public.cairo_today()) + interval '1 month')::date) $$,
  '22023', null, 'monthly fees cannot be posted for a future month');

-- ---------------------------------------------------------------------------
-- As the table owner: the trigger refuses UPDATE, DELETE and TRUNCATE for everyone
-- ---------------------------------------------------------------------------
reset role;
select throws_ok($$ update public.ledger_entries set note = 'edited' where id = 'dd000000-0000-4000-8000-000000000002' $$,
  '42501', 'Ledger entries are append-only; record a reversal instead', 'not even the table owner can update an entry');
select throws_ok($$ delete from public.ledger_entries where id = 'dd000000-0000-4000-8000-000000000002' $$,
  '42501', 'Ledger entries are append-only; record a reversal instead', 'not even the table owner can delete an entry');
select throws_ok($$ truncate public.ledger_entries cascade $$,
  '42501', 'Ledger entries are append-only; record a reversal instead', 'not even the table owner can truncate the ledger');
select is((select note from public.ledger_entries where id = 'dd000000-0000-4000-8000-000000000002'), null::text, 'the entry is unchanged');
select ok(not has_table_privilege('authenticated', 'public.ledger_entries', 'UPDATE'), 'no API role holds UPDATE');
select ok(not has_table_privilege('authenticated', 'public.ledger_entries', 'DELETE'), 'no API role holds DELETE');
select ok(not has_table_privilege('authenticated', 'public.ledger_entries', 'TRUNCATE'), 'no API role holds TRUNCATE');
select is_empty($$ select 1 from pg_policies where schemaname = 'public' and tablename = 'ledger_entries'
                     and cmd in ('UPDATE', 'DELETE', 'ALL') $$, 'no UPDATE or DELETE policy exists on the ledger');

select * from finish();
rollback;
