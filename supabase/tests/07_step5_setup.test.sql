-- Step 5: center profile and presets, members deactivated (never deleted) and role changes, room rent, term fees in
-- installments, extras, first-day progress and the daily limits. Run with `supabase test db` (pgTAP); also runs in
-- `npm test` on PGlite.
begin;
create extension if not exists pgtap with schema extensions;
select plan(62);

-- ---------------------------------------------------------------------------
-- Fixture: Center A with owner, accountant, front desk, teacher (Teacher One), assistant (to Teacher One) and a staff
-- member whose role changes. Teacher Two has no account and pays room rent.
--   P1 Physics per session 100 EGP (Teacher Two) · T1 Term 3,000.01 EGP in 3 installments (Teacher One)
-- Center B: owner only.
-- ---------------------------------------------------------------------------
insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data, phone, phone_confirmed_at) values
  ('a7000000-0000-4000-8000-000000000001', 'owner7@test.local', now(), '{"full_name":"Owner Seven"}', null, null),
  ('a7000000-0000-4000-8000-000000000002', 'acct7@test.local', now(), null, null, null),
  ('a7000000-0000-4000-8000-000000000003', 'desk7@test.local', now(), '{"full_name":"Desk Seven"}', null, null),
  ('a7000000-0000-4000-8000-000000000004', 'teacher7@test.local', now(), null, null, null),
  ('a7000000-0000-4000-8000-000000000005', null, null, null, '201000000705', now()),
  ('a7000000-0000-4000-8000-000000000006', 'staff7@test.local', now(), null, null, null),
  ('b7000000-0000-4000-8000-000000000001', 'owner7b@test.local', now(), null, null, null);
insert into public.centers (id, name) values
  ('c7a00000-0000-4000-8000-000000000000', 'Center Seven A'),
  ('c7b00000-0000-4000-8000-000000000000', 'Center Seven B');
insert into public.branches (id, center_id, name) values
  ('b7a00000-0000-4000-8000-000000000001', 'c7a00000-0000-4000-8000-000000000000', 'Main'),
  ('b7b00000-0000-4000-8000-000000000001', 'c7b00000-0000-4000-8000-000000000000', 'Main');
insert into public.memberships (center_id, user_id, role) values
  ('c7a00000-0000-4000-8000-000000000000', 'a7000000-0000-4000-8000-000000000001', 'owner'),
  ('c7a00000-0000-4000-8000-000000000000', 'a7000000-0000-4000-8000-000000000002', 'accountant'),
  ('c7a00000-0000-4000-8000-000000000000', 'a7000000-0000-4000-8000-000000000003', 'front_desk'),
  ('c7a00000-0000-4000-8000-000000000000', 'a7000000-0000-4000-8000-000000000004', 'teacher'),
  ('c7a00000-0000-4000-8000-000000000000', 'a7000000-0000-4000-8000-000000000005', 'assistant'),
  ('c7a00000-0000-4000-8000-000000000000', 'a7000000-0000-4000-8000-000000000006', 'accountant'),
  ('c7b00000-0000-4000-8000-000000000000', 'b7000000-0000-4000-8000-000000000001', 'owner');
insert into public.teachers (id, center_id, user_id, name, subject) values
  ('e7a00000-0000-4000-8000-000000000001', 'c7a00000-0000-4000-8000-000000000000', 'a7000000-0000-4000-8000-000000000004', 'Teacher One', 'Math'),
  ('e7a00000-0000-4000-8000-000000000002', 'c7a00000-0000-4000-8000-000000000000', null, 'Teacher Two', 'Physics');
insert into public.assistant_teachers (center_id, user_id, teacher_id) values
  ('c7a00000-0000-4000-8000-000000000000', 'a7000000-0000-4000-8000-000000000005', 'e7a00000-0000-4000-8000-000000000001');
insert into public.teacher_pay_rules (center_id, teacher_id, kind, amount_piastres, effective_from) values
  ('c7a00000-0000-4000-8000-000000000000', 'e7a00000-0000-4000-8000-000000000002', 'room_rent', 5000, '2026-01-01');
insert into public.classes (id, center_id, branch_id, teacher_id, name, rule_kind, session_rate_piastres) values
  ('f7a00000-0000-4000-8000-000000000001', 'c7a00000-0000-4000-8000-000000000000', 'b7a00000-0000-4000-8000-000000000001', 'e7a00000-0000-4000-8000-000000000002', 'Physics Seven', 'per_session', 10000);
insert into public.classes (id, center_id, branch_id, teacher_id, name, rule_kind, term_price_piastres, term_installments) values
  ('f7a00000-0000-4000-8000-000000000002', 'c7a00000-0000-4000-8000-000000000000', 'b7a00000-0000-4000-8000-000000000001', 'e7a00000-0000-4000-8000-000000000001', 'Term Seven', 'term', 300001, 3);
insert into public.students (id, center_id, branch_id, name, phone, grade) values
  ('57a00000-0000-4000-8000-000000000001', 'c7a00000-0000-4000-8000-000000000000', 'b7a00000-0000-4000-8000-000000000001', 'Student Seven', '01012345677', 'Sec 1'),
  ('57a00000-0000-4000-8000-000000000002', 'c7a00000-0000-4000-8000-000000000000', 'b7a00000-0000-4000-8000-000000000001', 'Student Eight', '01012345678', 'Sec 1');
insert into public.enrollments (center_id, student_id, class_id) values
  ('c7a00000-0000-4000-8000-000000000000', '57a00000-0000-4000-8000-000000000001', 'f7a00000-0000-4000-8000-000000000001');

create temporary table t (k text primary key, v text);
grant all on t to authenticated;

-- ---------------------------------------------------------------------------
-- Center profile and presets: the owner only
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"a7000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;
select lives_ok($$ update public.centers set name = 'Center Seven', default_lang = 'en', preset_billing = 'term',
  preset_pay = 'room_rent', setup_done_at = now(), logo_data = 'data:image/png;base64,iVBORw0KGgo='
  where id = 'c7a00000-0000-4000-8000-000000000000' $$, 'the owner edits the profile and presets');
select throws_ok($$ update public.centers set logo_data = 'https://example.com/logo.png' where id = 'c7a00000-0000-4000-8000-000000000000' $$,
  '23514', null, 'a logo must be an embedded image');
select throws_ok($$ update public.centers set preset_pay = 'fixed_monthly' where id = 'c7a00000-0000-4000-8000-000000000000' $$,
  '23514', null, 'presets are the wizard''s answers only');
select lives_ok($$ insert into public.branches (center_id, name) values ('c7a00000-0000-4000-8000-000000000000', 'Nasr City') $$,
  'the owner adds a branch');

select set_config('request.jwt.claims', '{"sub":"a7000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
update public.centers set name = 'Hacked', preset_billing = 'monthly' where id = 'c7a00000-0000-4000-8000-000000000000';
select is((select name || '/' || preset_billing || '/' || default_lang from public.centers where id = 'c7a00000-0000-4000-8000-000000000000'),
  'Center Seven/term/en', 'an accountant cannot change the profile or presets');
select throws_ok($$ insert into public.branches (center_id, name) values ('c7a00000-0000-4000-8000-000000000000', 'Other') $$,
  '42501', null, 'an accountant cannot add a branch');

-- ---------------------------------------------------------------------------
-- Roles: only the owner changes them, and teacher / assistant links follow
-- ---------------------------------------------------------------------------
select throws_ok($$ select public.set_member_role('c7a00000-0000-4000-8000-000000000000', 'a7000000-0000-4000-8000-000000000006', 'front_desk') $$,
  '42501', null, 'an accountant cannot change roles');
select set_config('request.jwt.claims', '{"sub":"a7000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select throws_ok($$ select public.set_member_role('c7a00000-0000-4000-8000-000000000000', 'a7000000-0000-4000-8000-000000000001', 'accountant') $$,
  '42501', null, 'the owner cannot change their own role');
select throws_ok($$ select public.set_member_role('c7a00000-0000-4000-8000-000000000000', 'a7000000-0000-4000-8000-000000000006', 'owner') $$,
  '22023', null, 'nobody is made owner this way');
select lives_ok($$ select public.set_member_role('c7a00000-0000-4000-8000-000000000000', 'a7000000-0000-4000-8000-000000000006', 'front_desk') $$,
  'accountant → front desk');
select throws_ok($$ select public.set_member_role('c7a00000-0000-4000-8000-000000000000', 'a7000000-0000-4000-8000-000000000006', 'assistant') $$,
  '22023', null, 'an assistant needs a teacher');
select lives_ok($$ select public.set_member_role('c7a00000-0000-4000-8000-000000000000', 'a7000000-0000-4000-8000-000000000006', 'assistant', 'e7a00000-0000-4000-8000-000000000002') $$,
  'front desk → assistant to Teacher Two');
select is((select count(*)::int from public.assistant_teachers where user_id = 'a7000000-0000-4000-8000-000000000006'
            and teacher_id = 'e7a00000-0000-4000-8000-000000000002'), 1, 'the assistant link exists');
select throws_ok($$ select public.set_member_role('c7a00000-0000-4000-8000-000000000000', 'a7000000-0000-4000-8000-000000000006', 'teacher', 'e7a00000-0000-4000-8000-000000000001') $$,
  '23505', null, 'a teacher record that has an account cannot be taken over');
select lives_ok($$ select public.set_member_role('c7a00000-0000-4000-8000-000000000000', 'a7000000-0000-4000-8000-000000000006', 'teacher', 'e7a00000-0000-4000-8000-000000000002') $$,
  'assistant → teacher of the Teacher Two record');
select is((select count(*)::int from public.assistant_teachers where user_id = 'a7000000-0000-4000-8000-000000000006'), 0,
  'leaving the assistant role removes the link');
select is((select user_id::text from public.teachers where id = 'e7a00000-0000-4000-8000-000000000002'),
  'a7000000-0000-4000-8000-000000000006', 'the teacher record is linked to the account');
select lives_ok($$ select public.set_member_role('c7a00000-0000-4000-8000-000000000000', 'a7000000-0000-4000-8000-000000000006', 'accountant') $$,
  'teacher → accountant');
select is((select user_id from public.teachers where id = 'e7a00000-0000-4000-8000-000000000002'), null,
  'leaving the teacher role unlinks the teacher record');

-- ---------------------------------------------------------------------------
-- Deactivate, never delete
-- ---------------------------------------------------------------------------
select throws_ok($$ delete from public.memberships where user_id = 'a7000000-0000-4000-8000-000000000003' $$,
  '42501', null, 'memberships cannot be deleted');
select throws_ok($$ update public.memberships set role = 'accountant' where user_id = 'a7000000-0000-4000-8000-000000000003' $$,
  '42501', null, 'roles cannot be edited directly');
select throws_ok($$ select public.deactivate_member('c7a00000-0000-4000-8000-000000000000', 'a7000000-0000-4000-8000-000000000001') $$,
  '42501', null, 'the owner cannot deactivate themself');
select lives_ok($$ select public.deactivate_member('c7a00000-0000-4000-8000-000000000000', 'a7000000-0000-4000-8000-000000000003') $$,
  'the owner deactivates the front desk');
select ok((select deactivated_at is not null from public.memberships where user_id = 'a7000000-0000-4000-8000-000000000003'),
  'the membership stays, marked deactivated');

select set_config('request.jwt.claims', '{"sub":"a7000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
select is_empty($$ select 1 from public.students $$, 'a deactivated member reads no students');
select is_empty($$ select 1 from public.centers $$, 'a deactivated member reads no center');
select throws_ok($$ select public.record_payment(gen_random_uuid(), 'c7a00000-0000-4000-8000-000000000000',
  '57a00000-0000-4000-8000-000000000001', 1000, 'cash') $$, '42501', null, 'a deactivated member records nothing');
select is(public.member_role('c7a00000-0000-4000-8000-000000000000'), null, 'a deactivated member has no role');

select set_config('request.jwt.claims', '{"sub":"a7000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select is((select deactivated_at is not null from public.center_staff('c7a00000-0000-4000-8000-000000000000')
            where user_id = 'a7000000-0000-4000-8000-000000000003'), true, 'the staff list shows who is deactivated');
select lives_ok($$ select public.reactivate_member('c7a00000-0000-4000-8000-000000000000', 'a7000000-0000-4000-8000-000000000003') $$,
  'the owner reactivates the front desk');
select set_config('request.jwt.claims', '{"sub":"a7000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
select is((select count(*)::int from public.students), 2, 'a reactivated member reads the center again');

-- A deactivated assistant invited again comes back with the new role, without the old link.
select set_config('request.jwt.claims', '{"sub":"a7000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select public.deactivate_member('c7a00000-0000-4000-8000-000000000000', 'a7000000-0000-4000-8000-000000000005');
insert into t select 'reinvite', token::text
  from public.create_invitation('c7a00000-0000-4000-8000-000000000000', 'front_desk', '01000000705', 'Back', null);
select set_config('request.jwt.claims', '{"sub":"a7000000-0000-4000-8000-000000000005","role":"authenticated"}', true);
select is((public.accept_invitation((select v::uuid from t where k = 'reinvite')) ->> 'status'), 'joined',
  'a former member accepts a new invitation');
select is(public.member_role('c7a00000-0000-4000-8000-000000000000'), 'front_desk', 'and is active again with the invited role');
select is((select count(*)::int from public.assistant_teachers where user_id = 'a7000000-0000-4000-8000-000000000005'), 0,
  'the old assistant link is gone');

-- ---------------------------------------------------------------------------
-- Extras: prices are for owner, accountant and front desk; charging is idempotent
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"a7000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
insert into public.extras (id, center_id, kind, name, price_piastres, class_id) values
  ('e7e00000-0000-4000-8000-000000000001', 'c7a00000-0000-4000-8000-000000000000', 'booklet', 'Physics booklet', 7500, 'f7a00000-0000-4000-8000-000000000001'),
  ('e7e00000-0000-4000-8000-000000000002', 'c7a00000-0000-4000-8000-000000000000', 'registration_fee', 'Registration', 10000, null);
select is((select count(*)::int from public.extras), 2, 'the accountant adds extras');

select set_config('request.jwt.claims', '{"sub":"a7000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
select is((select count(*)::int from public.extras), 2, 'front desk reads extras');
select throws_ok($$ insert into public.extras (center_id, kind, name, price_piastres) values ('c7a00000-0000-4000-8000-000000000000', 'other', 'Free stuff', 100) $$,
  '42501', null, 'front desk cannot add extras');
select is((public.charge_extra('e7c00000-0000-4000-8000-000000000001', 'c7a00000-0000-4000-8000-000000000000',
  '57a00000-0000-4000-8000-000000000001', 'e7e00000-0000-4000-8000-000000000001', 2)).amount_piastres, 15000::bigint,
  'front desk charges two booklets: price × quantity');
select is((public.charge_extra('e7c00000-0000-4000-8000-000000000001', 'c7a00000-0000-4000-8000-000000000000',
  '57a00000-0000-4000-8000-000000000001', 'e7e00000-0000-4000-8000-000000000001', 2)).entry_code,
  (select entry_code from public.ledger_entries where id = 'e7c00000-0000-4000-8000-000000000001'),
  'a retry with the same key returns the same entry');
select is((select count(*)::int from public.ledger_entries where extra_id = 'e7e00000-0000-4000-8000-000000000001'), 1,
  'and charges once');
select throws_ok($$ select public.charge_extra('e7c00000-0000-4000-8000-000000000001', 'c7a00000-0000-4000-8000-000000000000',
  '57a00000-0000-4000-8000-000000000002', 'e7e00000-0000-4000-8000-000000000001', 1) $$,
  '23505', null, 'a key reused for another student is refused');
select throws_ok($$ select public.charge_extra(gen_random_uuid(), 'c7a00000-0000-4000-8000-000000000000',
  '57a00000-0000-4000-8000-000000000002', 'e7e00000-0000-4000-8000-000000000001', 0) $$,
  '22023', null, 'quantity must be at least 1');
select is((select created_by_name from public.ledger_entries where id = 'e7c00000-0000-4000-8000-000000000001'), 'Desk Seven',
  'the charge names who made it');

select set_config('request.jwt.claims', '{"sub":"a7000000-0000-4000-8000-000000000004","role":"authenticated"}', true);
select is_empty($$ select 1 from public.extras $$, 'a teacher reads no prices of extras');
select throws_ok($$ select public.charge_extra(gen_random_uuid(), 'c7a00000-0000-4000-8000-000000000000',
  '57a00000-0000-4000-8000-000000000001', 'e7e00000-0000-4000-8000-000000000002', 1) $$,
  '42501', null, 'a teacher cannot charge extras');

select set_config('request.jwt.claims', '{"sub":"a7000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
update public.extras set active = false where id = 'e7e00000-0000-4000-8000-000000000002';
select throws_ok($$ select public.charge_extra(gen_random_uuid(), 'c7a00000-0000-4000-8000-000000000000',
  '57a00000-0000-4000-8000-000000000001', 'e7e00000-0000-4000-8000-000000000002', 1) $$,
  '22023', null, 'a deactivated extra is no longer charged');

-- ---------------------------------------------------------------------------
-- Term fee in installments
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"a7000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
insert into public.enrollments (id, center_id, student_id, class_id) values
  ('e7f00000-0000-4000-8000-000000000001', 'c7a00000-0000-4000-8000-000000000000', '57a00000-0000-4000-8000-000000000001', 'f7a00000-0000-4000-8000-000000000002');
select is((select string_agg(installment_no || ':' || amount_piastres, ',' order by installment_no) from public.ledger_entries
            where enrollment_id = 'e7f00000-0000-4000-8000-000000000001'), '1:100000',
  'joining today posts the first installment only');
insert into public.enrollments (id, center_id, student_id, class_id, started_on) values
  ('e7f00000-0000-4000-8000-000000000002', 'c7a00000-0000-4000-8000-000000000000', '57a00000-0000-4000-8000-000000000002', 'f7a00000-0000-4000-8000-000000000002',
   (public.cairo_today() - interval '2 months')::date);
select is((select string_agg(installment_no || ':' || amount_piastres, ',' order by installment_no) from public.ledger_entries
            where enrollment_id = 'e7f00000-0000-4000-8000-000000000002'), '1:100000,2:100000,3:100001',
  'a start two months ago posts all three; the last takes the remainder');
select is((select bool_and(business_date = public.cairo_today()) from public.ledger_entries
            where enrollment_id = 'e7f00000-0000-4000-8000-000000000002'), true,
  'installments are dated the day they are posted, so closed months never change');
select is(public.post_due_installments('c7a00000-0000-4000-8000-000000000000'), 0, 'the catch-up posts nothing twice');
select set_config('request.jwt.claims', '{"sub":"a7000000-0000-4000-8000-000000000005","role":"authenticated"}', true);
select is(public.post_due_installments('c7a00000-0000-4000-8000-000000000000'), 0, 'front desk may run the catch-up');
select set_config('request.jwt.claims', '{"sub":"a7000000-0000-4000-8000-000000000004","role":"authenticated"}', true);
select throws_ok($$ select public.post_due_installments('c7a00000-0000-4000-8000-000000000000') $$,
  '42501', null, 'a teacher cannot post fees');

-- ---------------------------------------------------------------------------
-- Room rent: collections of the classes taught minus rent per session
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"a7000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
insert into t select 'session', public.mark_attendance('c7a00000-0000-4000-8000-000000000000', 'f7a00000-0000-4000-8000-000000000001',
  public.cairo_today(), '{"57a00000-0000-4000-8000-000000000001": "present"}'::jsonb)::text;
select public.approve_session((select v::uuid from t where k = 'session'), gen_random_uuid());
select public.record_payment(gen_random_uuid(), 'c7a00000-0000-4000-8000-000000000000', '57a00000-0000-4000-8000-000000000001',
  30000, 'cash', 'f7a00000-0000-4000-8000-000000000001');
select is((select payable_piastres::int from public.teacher_payables_monthly
            where teacher_id = 'e7a00000-0000-4000-8000-000000000002' and month = date_trunc('month', public.cairo_today())::date),
  25000, 'room rent: 300 EGP collected − 50 EGP rent for one session');

-- ---------------------------------------------------------------------------
-- First-day progress
-- ---------------------------------------------------------------------------
select is((select setup_done and has_teacher and has_class and has_student and has_staff and has_attendance and has_payment
             from public.center_progress('c7a00000-0000-4000-8000-000000000000')), true, 'every first-day step is done');
select set_config('request.jwt.claims', '{"sub":"b7000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select is_empty($$ select * from public.center_progress('c7a00000-0000-4000-8000-000000000000') $$,
  'another center''s owner learns nothing');
select is((select has_class from public.center_progress('c7b00000-0000-4000-8000-000000000000')), false,
  'a new center has nothing yet');

-- ---------------------------------------------------------------------------
-- Daily limits count only unused codes and invitations
-- ---------------------------------------------------------------------------
select is((select count(*)::int from generate_series(1, 20) g,
             lateral public.create_device_pairing('c7b00000-0000-4000-8000-000000000000', 'Desk ' || g)), 20,
  'twenty unused pairing codes in a day');
select throws_ok($$ select public.create_device_pairing('c7b00000-0000-4000-8000-000000000000', 'Desk 21') $$,
  '54000', null, 'the twenty-first unused code is refused');
reset role;
update public.device_pairings set claimed_at = now() where center_id = 'c7b00000-0000-4000-8000-000000000000'
  and id = (select id from public.device_pairings where center_id = 'c7b00000-0000-4000-8000-000000000000' limit 1);
update public.invitations set accepted_at = now() where center_id = 'c7b00000-0000-4000-8000-000000000000';
set local role authenticated;
select lives_ok($$ select public.create_device_pairing('c7b00000-0000-4000-8000-000000000000', 'Desk 21') $$,
  'a claimed code no longer counts');
select is((select count(*)::int from generate_series(1, 30) g,
             lateral public.create_invitation('c7b00000-0000-4000-8000-000000000000', 'front_desk', null, 'Person ' || g, null)), 30,
  'thirty open invitations in a day');
select throws_ok($$ select * from public.create_invitation('c7b00000-0000-4000-8000-000000000000', 'front_desk', null, 'Person 31', null) $$,
  '54000', null, 'the thirty-first open invitation is refused');
reset role;
update public.invitations set accepted_at = now()
 where id = (select id from public.invitations where center_id = 'c7b00000-0000-4000-8000-000000000000' limit 1);
set local role authenticated;
select lives_ok($$ select * from public.create_invitation('c7b00000-0000-4000-8000-000000000000', 'front_desk', null, 'Person 31', null) $$,
  'an accepted invitation no longer counts');

select * from finish();
rollback;
