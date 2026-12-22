-- Step 7: who may see and change teacher pay, and approved months stay as approved.
-- Run with `supabase test db` (pgTAP). Also runs in `npm test` on PGlite (src/test/pgtap.test.ts).
-- The pay figures themselves are in 09_step7_teacher_pay_cases.test.sql.
begin;
create extension if not exists pgtap with schema extensions;
select plan(75);

-- ---------------------------------------------------------------------------
-- Fixture (as the table owner)
--   Center A: owner, accountant (with an open shift), front desk, assistant (of Teacher One), Teacher One,
--   Teacher Two. One per session 100 EGP, Two per present student 20 EGP. Last month: one approved session each,
--   one student present in each. Center B: its owner.
-- ---------------------------------------------------------------------------
insert into auth.users (id, email, email_confirmed_at) values
  ('a7000000-0000-4000-8000-000000000001', 'owner-a@test.local', now()),
  ('a7000000-0000-4000-8000-000000000002', 'accountant-a@test.local', now()),
  ('a7000000-0000-4000-8000-000000000003', 'desk-a@test.local', now()),
  ('a7000000-0000-4000-8000-000000000004', 'assistant-a@test.local', now()),
  ('a7000000-0000-4000-8000-000000000005', 'teacher-one@test.local', now()),
  ('a7000000-0000-4000-8000-000000000006', 'teacher-two@test.local', now()),
  ('b7000000-0000-4000-8000-000000000001', 'owner-b@test.local', now());
insert into public.centers (id, name) values
  ('c7a00000-0000-4000-8000-000000000000', 'Center A'),
  ('c7b00000-0000-4000-8000-000000000000', 'Center B');
insert into public.branches (id, center_id, name) values
  ('b7a00000-0000-4000-8000-000000000001', 'c7a00000-0000-4000-8000-000000000000', 'Main'),
  ('b7b00000-0000-4000-8000-000000000001', 'c7b00000-0000-4000-8000-000000000000', 'Downtown');
insert into public.memberships (center_id, user_id, role) values
  ('c7a00000-0000-4000-8000-000000000000', 'a7000000-0000-4000-8000-000000000001', 'owner'),
  ('c7a00000-0000-4000-8000-000000000000', 'a7000000-0000-4000-8000-000000000002', 'accountant'),
  ('c7a00000-0000-4000-8000-000000000000', 'a7000000-0000-4000-8000-000000000003', 'front_desk'),
  ('c7a00000-0000-4000-8000-000000000000', 'a7000000-0000-4000-8000-000000000004', 'assistant'),
  ('c7a00000-0000-4000-8000-000000000000', 'a7000000-0000-4000-8000-000000000005', 'teacher'),
  ('c7a00000-0000-4000-8000-000000000000', 'a7000000-0000-4000-8000-000000000006', 'teacher'),
  ('c7b00000-0000-4000-8000-000000000000', 'b7000000-0000-4000-8000-000000000001', 'owner');
insert into public.teachers (id, center_id, branch_id, user_id, name, subject) values
  ('e7a00000-0000-4000-8000-000000000001', 'c7a00000-0000-4000-8000-000000000000', 'b7a00000-0000-4000-8000-000000000001', 'a7000000-0000-4000-8000-000000000005', 'Teacher One', 'Physics'),
  ('e7a00000-0000-4000-8000-000000000002', 'c7a00000-0000-4000-8000-000000000000', 'b7a00000-0000-4000-8000-000000000001', 'a7000000-0000-4000-8000-000000000006', 'Teacher Two', 'Chemistry');
insert into public.teacher_pay_rules (center_id, teacher_id, kind, amount_piastres, percent, effective_from) values
  ('c7a00000-0000-4000-8000-000000000000', 'e7a00000-0000-4000-8000-000000000001', 'per_session', 10000, null, '2026-01-01'),
  ('c7a00000-0000-4000-8000-000000000000', 'e7a00000-0000-4000-8000-000000000002', 'per_present_student', 2000, null, '2026-01-01');
insert into public.assistant_teachers (center_id, user_id, teacher_id) values
  ('c7a00000-0000-4000-8000-000000000000', 'a7000000-0000-4000-8000-000000000004', 'e7a00000-0000-4000-8000-000000000001');
insert into public.classes (id, center_id, branch_id, teacher_id, name, subject, grade, rule_kind, fee_piastres) values
  ('f7a00000-0000-4000-8000-000000000001', 'c7a00000-0000-4000-8000-000000000000', 'b7a00000-0000-4000-8000-000000000001', 'e7a00000-0000-4000-8000-000000000001', 'Physics T3', 'Physics', 'Thanaweya 3', 'monthly', 0),
  ('f7a00000-0000-4000-8000-000000000002', 'c7a00000-0000-4000-8000-000000000000', 'b7a00000-0000-4000-8000-000000000001', 'e7a00000-0000-4000-8000-000000000002', 'Chemistry T3', 'Chemistry', 'Thanaweya 3', 'monthly', 0);
insert into public.students (id, center_id, branch_id, name, phone, grade) values
  ('57a00000-0000-4000-8000-000000000001', 'c7a00000-0000-4000-8000-000000000000', 'b7a00000-0000-4000-8000-000000000001', 'Student One', '01012345671', 'Thanaweya 3'),
  ('57a00000-0000-4000-8000-000000000002', 'c7a00000-0000-4000-8000-000000000000', 'b7a00000-0000-4000-8000-000000000001', 'Student Two', '01012345672', 'Thanaweya 3');
select set_config('markazly.skip_auto_invoice', 'on', true);
insert into public.enrollments (id, center_id, student_id, class_id) values
  ('07a00000-0000-4000-8000-000000000001', 'c7a00000-0000-4000-8000-000000000000', '57a00000-0000-4000-8000-000000000001', 'f7a00000-0000-4000-8000-000000000001'),
  ('07a00000-0000-4000-8000-000000000002', 'c7a00000-0000-4000-8000-000000000000', '57a00000-0000-4000-8000-000000000002', 'f7a00000-0000-4000-8000-000000000002');
select set_config('markazly.skip_auto_invoice', 'off', true);
insert into public.sessions (id, center_id, class_id, session_date) values
  ('97a00000-0000-4000-8000-000000000001', 'c7a00000-0000-4000-8000-000000000000', 'f7a00000-0000-4000-8000-000000000001', (date_trunc('month', public.cairo_today()) - interval '1 month')::date + 4),
  ('97a00000-0000-4000-8000-000000000002', 'c7a00000-0000-4000-8000-000000000000', 'f7a00000-0000-4000-8000-000000000002', (date_trunc('month', public.cairo_today()) - interval '1 month')::date + 5);
insert into public.attendance (center_id, session_id, student_id, status) values
  ('c7a00000-0000-4000-8000-000000000000', '97a00000-0000-4000-8000-000000000001', '57a00000-0000-4000-8000-000000000001', 'present'),
  ('c7a00000-0000-4000-8000-000000000000', '97a00000-0000-4000-8000-000000000002', '57a00000-0000-4000-8000-000000000002', 'present');
update public.sessions set status = 'approved', approved_at = now() where center_id = 'c7a00000-0000-4000-8000-000000000000';
insert into public.shifts (id, center_id, branch_id, opened_by) values
  ('cc700000-0000-4000-8000-000000000002', 'c7a00000-0000-4000-8000-000000000000', 'b7a00000-0000-4000-8000-000000000001', 'a7000000-0000-4000-8000-000000000002');

-- ---------------------------------------------------------------------------
-- Owner and accountant approve and pay
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"a7000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::int from public.teacher_pay_months('c7a00000-0000-4000-8000-000000000000')), 2,
  'the owner sees last month for both teachers');
select lives_ok($$ select public.approve_teacher_statement('d7000000-0000-4000-8000-000000000001', 'e7a00000-0000-4000-8000-000000000001',
                     (date_trunc('month', public.cairo_today()) - interval '1 month')::date, 10000) $$,
  'the owner approves Teacher One''s last month');
select lives_ok($$ select public.approve_teacher_statement('d7000000-0000-4000-8000-000000000001', 'e7a00000-0000-4000-8000-000000000001',
                     (date_trunc('month', public.cairo_today()) - interval '1 month')::date, 10000) $$,
  'approving again with the same request key returns the same statement');
select is((select count(*)::int from public.teacher_statements where teacher_id = 'e7a00000-0000-4000-8000-000000000001'), 1,
  'and stores it once');
select throws_ok($$ select public.approve_teacher_statement('d7000000-0000-4000-8000-000000000001', 'e7a00000-0000-4000-8000-000000000002',
                      (date_trunc('month', public.cairo_today()) - interval '1 month')::date, 2000) $$,
  '23505', null, 'a request key cannot approve another statement');
select is((select (public.teacher_statement('e7a00000-0000-4000-8000-000000000001', (date_trunc('month', public.cairo_today()) - interval '1 month')::date)->>'approved_by_name') is not null), true,
  'the statement records who approved it');

select set_config('request.jwt.claims', '{"sub":"a7000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
select lives_ok($$ select public.approve_teacher_statement('d7000000-0000-4000-8000-000000000002', 'e7a00000-0000-4000-8000-000000000002',
                     (date_trunc('month', public.cairo_today()) - interval '1 month')::date, 2000) $$,
  'an accountant approves Teacher Two''s last month');
select lives_ok($$ select public.record_teacher_payout('d7000000-0000-4000-8000-000000000003', 'c7a00000-0000-4000-8000-000000000000',
                     'e7a00000-0000-4000-8000-000000000001', 'payout', 4000, 'cash', null,
                     (date_trunc('month', public.cairo_today()) - interval '1 month')::date) $$,
  'an accountant pays Teacher One 40 EGP in cash today');
select is((select shift_id from public.ledger_entries where id = 'd7000000-0000-4000-8000-000000000003'),
  'cc700000-0000-4000-8000-000000000002'::uuid, 'a cash payout dated today goes into the accountant''s open shift');
select lives_ok($$ select public.record_teacher_payout('d7000000-0000-4000-8000-000000000003', 'c7a00000-0000-4000-8000-000000000000',
                     'e7a00000-0000-4000-8000-000000000001', 'payout', 4000, 'cash', null,
                     (date_trunc('month', public.cairo_today()) - interval '1 month')::date) $$,
  'a retried payout returns the saved entry');
select is((select count(*)::int from public.ledger_entries where type = 'teacher_payout' and teacher_id = 'e7a00000-0000-4000-8000-000000000001'), 1,
  'and records the money once');
select throws_ok($$ select public.record_teacher_payout(gen_random_uuid(), 'c7a00000-0000-4000-8000-000000000000',
                      'e7a00000-0000-4000-8000-000000000001', 'advance', 5000, 'cash', null, null, null, null, ' ') $$,
  '22023', null, 'an advance needs a reason');
select throws_ok($$ select public.record_teacher_adjustment(gen_random_uuid(), 'c7a00000-0000-4000-8000-000000000000',
                      'e7a00000-0000-4000-8000-000000000001', public.cairo_today(), 'bonus', 5000, '') $$,
  '22023', null, 'a bonus needs a reason');
select throws_ok($$ select public.record_teacher_payout(gen_random_uuid(), 'c7a00000-0000-4000-8000-000000000000',
                      'e7a00000-0000-4000-8000-000000000001', 'payout', 6001, 'cash', null,
                      (date_trunc('month', public.cairo_today()) - interval '1 month')::date) $$,
  '22023', null, 'a payout cannot exceed what remains (60 EGP)');
-- A retry that waited for its first attempt reaches the insert with a key that is taken and a month already paid: it must
-- end as a duplicate (which record_teacher_payout answers with the saved entry), not as "more than what remains".
select throws_ok($$ insert into public.ledger_entries (id, center_id, type, teacher_id, branch_id, amount_piastres, method, payout_month, payout_kind)
                    values ('d7000000-0000-4000-8000-000000000003', 'c7a00000-0000-4000-8000-000000000000', 'teacher_payout',
                            'e7a00000-0000-4000-8000-000000000001', 'b7a00000-0000-4000-8000-000000000001', 6001, 'cash',
                            (date_trunc('month', public.cairo_today()) - interval '1 month')::date, 'payout') $$,
  '23505', null, 'a payout whose key is already saved is a duplicate, not a refusal');

-- ---------------------------------------------------------------------------
-- Front desk and assistants never see teacher pay
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"a7000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
select is_empty($$ select 1 from public.teacher_pay_months('c7a00000-0000-4000-8000-000000000000') $$, 'front desk sees no teacher pay');
select is_empty($$ select 1 from public.teacher_payables_monthly $$, 'front desk sees no payables');
select is_empty($$ select 1 from public.teacher_statements $$, 'front desk sees no statements');
select is_empty($$ select 1 from public.ledger_entries where type in ('teacher_payout', 'teacher_adjustment') $$, 'front desk sees no payouts');
select is_empty($$ select 1 from public.ledger_lines where teacher_id is not null $$, 'nor in the ledger lines');
select throws_ok($$ select public.teacher_statement('e7a00000-0000-4000-8000-000000000001', public.cairo_today()) $$,
  '42501', null, 'front desk cannot open a statement');
select throws_ok($$ select * from public.owner_monthly_report('c7a00000-0000-4000-8000-000000000000', public.cairo_today()) $$,
  '42501', null, 'front desk cannot open the owner report');
select throws_ok($$ select public.record_teacher_payout(gen_random_uuid(), 'c7a00000-0000-4000-8000-000000000000',
                      'e7a00000-0000-4000-8000-000000000001', 'advance', 5000, 'cash', null, null, null, null, 'Asked') $$,
  '42501', null, 'front desk cannot pay a teacher');
select throws_ok($$ select public.record_teacher_adjustment(gen_random_uuid(), 'c7a00000-0000-4000-8000-000000000000',
                      'e7a00000-0000-4000-8000-000000000001', public.cairo_today(), 'bonus', 5000, 'Good month') $$,
  '42501', null, 'front desk cannot give a bonus');
select throws_ok($$ select public.approve_teacher_statement(gen_random_uuid(), 'e7a00000-0000-4000-8000-000000000001',
                      (date_trunc('month', public.cairo_today()) - interval '2 month')::date, 0) $$,
  '42501', null, 'front desk cannot approve a statement');

select set_config('request.jwt.claims', '{"sub":"a7000000-0000-4000-8000-000000000004","role":"authenticated"}', true);
select is_empty($$ select 1 from public.teacher_pay_months('c7a00000-0000-4000-8000-000000000000') $$, 'an assistant sees no teacher pay');
select is_empty($$ select 1 from public.teacher_statements $$, 'an assistant sees no statements');
select is_empty($$ select 1 from public.ledger_entries where type = 'teacher_payout' $$, 'an assistant sees no payouts');
select throws_ok($$ select public.teacher_statement('e7a00000-0000-4000-8000-000000000001', public.cairo_today()) $$,
  '42501', null, 'an assistant cannot open their teacher''s statement');

-- ---------------------------------------------------------------------------
-- A teacher sees only their own statement
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"a7000000-0000-4000-8000-000000000005","role":"authenticated"}', true);
select is((select count(*)::int from public.teacher_pay_months('c7a00000-0000-4000-8000-000000000000')
            where teacher_id <> 'e7a00000-0000-4000-8000-000000000001'), 0, 'a teacher''s pay months are only their own');
select is((select remaining_piastres::int from public.teacher_pay_months('c7a00000-0000-4000-8000-000000000000')
            where month = (date_trunc('month', public.cairo_today()) - interval '1 month')::date), 6000,
  'their own last month: 100 EGP due, 40 paid, 60 remaining');
select is((select public.teacher_statement('e7a00000-0000-4000-8000-000000000001',
             (date_trunc('month', public.cairo_today()) - interval '1 month')::date)->>'status'), 'approved',
  'a teacher opens their own statement');
select is((select jsonb_array_length(public.teacher_statement('e7a00000-0000-4000-8000-000000000001',
             (date_trunc('month', public.cairo_today()) - interval '1 month')::date)->'payouts')), 1,
  'with their payout');
select is((select position('57a00000-0000-4000-8000-000000000001' in public.teacher_statement('e7a00000-0000-4000-8000-000000000001',
             (date_trunc('month', public.cairo_today()) - interval '1 month')::date)::text)), 0,
  'the statement names no student');
select throws_ok($$ select public.teacher_statement('e7a00000-0000-4000-8000-000000000002',
                      (date_trunc('month', public.cairo_today()) - interval '1 month')::date) $$,
  '42501', null, 'a teacher cannot open another teacher''s statement');
select is((select count(*)::int from public.teacher_statements), 1, 'a teacher reads only their own approved statement');
select is((select count(*)::int from public.teacher_payables_monthly where teacher_id = 'e7a00000-0000-4000-8000-000000000002'), 0,
  'nor another teacher''s payable');
select throws_ok($$ select public.record_teacher_payout(gen_random_uuid(), 'c7a00000-0000-4000-8000-000000000000',
                      'e7a00000-0000-4000-8000-000000000001', 'advance', 5000, 'cash', null, null, null, null, 'Rent') $$,
  '42501', null, 'a teacher cannot pay themselves');
select is((select jsonb_array_length(public.teacher_week('c7a00000-0000-4000-8000-000000000000',
             (date_trunc('month', public.cairo_today()) - interval '1 month')::date + 1)->'sessions')), 1,
  'a teacher''s week lists the sessions they taught');

-- ---------------------------------------------------------------------------
-- An approved month is locked
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"a7000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select throws_ok($$ update public.teacher_statements set due_piastres = 0 $$, '42501', null, 'the owner cannot edit an approved statement');
select throws_ok($$ delete from public.teacher_statements $$, '42501', null, 'nor delete one');
select throws_ok($$ update public.teacher_pay_rules set amount_piastres = 1 $$, '42501', null, 'pay rules are never edited');
select throws_ok($$ select public.record_teacher_adjustment(gen_random_uuid(), 'c7a00000-0000-4000-8000-000000000000',
                      'e7a00000-0000-4000-8000-000000000001', (date_trunc('month', public.cairo_today()) - interval '1 month')::date,
                      'bonus', 5000, 'Late bonus') $$,
  '55000', null, 'an approved month takes no bonus');
select throws_ok($$ insert into public.teacher_pay_rules (center_id, teacher_id, kind, amount_piastres, effective_from)
                    values ('c7a00000-0000-4000-8000-000000000000', 'e7a00000-0000-4000-8000-000000000001', 'per_session', 12000,
                            (date_trunc('month', public.cairo_today()) - interval '1 month')::date) $$,
  '55000', null, 'a new rule cannot start in an approved month');
select lives_ok($$ insert into public.teacher_pay_rules (center_id, teacher_id, kind, amount_piastres, effective_from)
                   values ('c7a00000-0000-4000-8000-000000000000', 'e7a00000-0000-4000-8000-000000000001', 'per_session', 12000,
                           date_trunc('month', public.cairo_today())::date) $$,
  'a raise starts this month');
select is((select max(version) from public.teacher_pay_rules where teacher_id = 'e7a00000-0000-4000-8000-000000000001'), 2,
  'as a new version');
select throws_ok($$ select public.approve_teacher_statement(gen_random_uuid(), 'e7a00000-0000-4000-8000-000000000001',
                      date_trunc('month', public.cairo_today())::date, 0) $$,
  '22023', null, 'the current month cannot be approved before it ends');
select lives_ok($$ select public.record_teacher_adjustment('d7000000-0000-4000-8000-000000000004', 'c7a00000-0000-4000-8000-000000000000',
                     'e7a00000-0000-4000-8000-000000000001', public.cairo_today(), 'deduction', 1500, 'Late twice') $$,
  'a deduction goes to the open month');
reset role;

-- The table owner cannot change them either.
select throws_ok($$ update public.teacher_statements set due_piastres = 0 $$, '42501', null, 'approved statements cannot be updated at all');
select throws_ok($$ delete from public.teacher_statements $$, '42501', null, 'nor deleted');
select throws_ok($$ update public.teacher_pay_rules set amount_piastres = 1 $$, '42501', null, 'pay-rule versions cannot be updated at all');

-- A session of last month approved after its statement: the next statement carries it.
insert into public.sessions (id, center_id, class_id, session_date) values
  ('97a00000-0000-4000-8000-000000000003', 'c7a00000-0000-4000-8000-000000000000', 'f7a00000-0000-4000-8000-000000000001', (date_trunc('month', public.cairo_today()) - interval '1 month')::date + 12);
update public.sessions set status = 'approved', approved_at = now() where id = '97a00000-0000-4000-8000-000000000003';

select set_config('request.jwt.claims', '{"sub":"a7000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;
select is((select due_piastres::int from public.teacher_pay_months('c7a00000-0000-4000-8000-000000000000', 'e7a00000-0000-4000-8000-000000000001')
            where month = (date_trunc('month', public.cairo_today()) - interval '1 month')::date), 10000,
  'last month stays as approved');
select is((select late_changes_piastres::int from public.teacher_pay_months('c7a00000-0000-4000-8000-000000000000', 'e7a00000-0000-4000-8000-000000000001')
            where month = date_trunc('month', public.cairo_today())::date), 10000,
  'this month carries the late session');
select is((select due_piastres::int from public.teacher_pay_months('c7a00000-0000-4000-8000-000000000000', 'e7a00000-0000-4000-8000-000000000001')
            where month = date_trunc('month', public.cairo_today())::date), 8500,
  'less this month''s deduction');
select is((select count(*)::int from public.owner_monthly_report('c7a00000-0000-4000-8000-000000000000',
             (date_trunc('month', public.cairo_today()) - interval '1 month')::date)), 2,
  'the owner report has the branch and the total');

-- A teacher who leaves gets a last day; returning clears it.
select lives_ok($$ update public.teachers set active = false where id = 'e7a00000-0000-4000-8000-000000000002' $$, 'the owner deactivates Teacher Two');
select is((select left_on from public.teachers where id = 'e7a00000-0000-4000-8000-000000000002'), public.cairo_today(),
  'their last day is today');
select lives_ok($$ update public.teachers set active = true where id = 'e7a00000-0000-4000-8000-000000000002' $$, 'and brings them back');
select is((select left_on from public.teachers where id = 'e7a00000-0000-4000-8000-000000000002'), null::date, 'which clears it');
select is_empty($$ select 1 from public.teacher_leave_periods $$, 'back the same day: no time away');
-- Time away is recorded on return, so the months between owe no fixed pay (cases in 09).
select lives_ok($$ update public.teachers set active = false, left_on = public.cairo_today() - 100
                    where id = 'e7a00000-0000-4000-8000-000000000002' $$, 'Teacher Two left 100 days ago');
select lives_ok($$ update public.teachers set active = true where id = 'e7a00000-0000-4000-8000-000000000002' $$, 'and comes back today');
select is((select left_on from public.teachers where id = 'e7a00000-0000-4000-8000-000000000002'), null::date, 'they are teaching again');
select is((select string_agg(concat_ws(' ', teacher_id, left_on, returned_on, created_by), '; ') from public.teacher_leave_periods),
  concat_ws(' ', 'e7a00000-0000-4000-8000-000000000002', public.cairo_today() - 100, public.cairo_today(),
            'a7000000-0000-4000-8000-000000000001'), 'the time away is kept, with who brought them back');
select throws_ok($$ insert into public.teacher_leave_periods (center_id, teacher_id, left_on, returned_on)
                    values ('c7a00000-0000-4000-8000-000000000000', 'e7a00000-0000-4000-8000-000000000001', '2026-01-01', '2026-06-01') $$,
  '42501', null, 'the owner cannot write time away directly');
select throws_ok($$ update public.teacher_leave_periods set returned_on = left_on $$, '42501', null, 'nor change it');
select throws_ok($$ delete from public.teacher_leave_periods $$, '42501', null, 'nor delete it');

-- A payment without a class is linked to the student's only class.
select is((select class_id from public.record_payment('d7000000-0000-4000-8000-000000000005', 'c7a00000-0000-4000-8000-000000000000',
             '57a00000-0000-4000-8000-000000000001', 20000, 'cash')), 'f7a00000-0000-4000-8000-000000000001'::uuid,
  'a payment of a student in one class counts for that class');

-- ---------------------------------------------------------------------------
-- Another center sees nothing
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"b7000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select is_empty($$ select 1 from public.teacher_pay_months('c7a00000-0000-4000-8000-000000000000') $$, 'owner B sees no pay of Center A');
select throws_ok($$ select public.teacher_statement('e7a00000-0000-4000-8000-000000000001', public.cairo_today()) $$,
  '42501', null, 'owner B cannot open a Center A statement');
select throws_ok($$ select * from public.owner_monthly_report('c7a00000-0000-4000-8000-000000000000', public.cairo_today()) $$,
  '42501', null, 'nor its owner report');
select is_empty($$ select 1 from public.teacher_leave_periods $$, 'nor its teachers'' time away');
select set_config('request.jwt.claims', '{"sub":"a7000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
select is_empty($$ select 1 from public.teacher_leave_periods $$, 'front desk sees no time away');
select set_config('request.jwt.claims', '{"sub":"a7000000-0000-4000-8000-000000000005","role":"authenticated"}', true);
select is_empty($$ select 1 from public.teacher_leave_periods $$, 'a teacher sees no other teacher''s time away');
reset role;
select ok(not has_function_privilege('anon', 'public.teacher_pay_months(uuid, uuid)', 'EXECUTE'), 'anon cannot read teacher pay');

select * from finish();
rollback;
