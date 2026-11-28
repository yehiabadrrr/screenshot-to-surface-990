-- Invitations by link, teacher-invited assistants awaiting approval, shared front-desk devices and PINs, and
-- "who did it" on a device. Run with `supabase test db` (pgTAP); also runs in `npm test` on PGlite.
begin;
create extension if not exists pgtap with schema extensions;
select plan(46);

-- ---------------------------------------------------------------------------
-- Fixture: center A with owner, front desk, teacher (linked to Teacher One), a second unlinked teacher record,
-- one student; future staff accounts; an anonymous device user; center B with its owner.
-- ---------------------------------------------------------------------------
insert into auth.users (id, email, email_confirmed_at, phone, phone_confirmed_at, is_anonymous) values
  ('a5000000-0000-4000-8000-000000000001', 'owner5@test.local', now(), null, null, false),
  ('a5000000-0000-4000-8000-000000000002', null, null, '201000000502', now(), false),
  ('a5000000-0000-4000-8000-000000000003', null, null, '201000000503', now(), false),
  ('a5000000-0000-4000-8000-000000000004', null, null, '201000000504', now(), false),
  ('a5000000-0000-4000-8000-000000000005', null, null, '201000000505', now(), false),
  ('a5000000-0000-4000-8000-000000000006', null, null, '201000000506', now(), false),
  ('a5000000-0000-4000-8000-0000000000d1', null, null, null, null, true),
  ('a5000000-0000-4000-8000-0000000000d2', null, null, null, null, true),
  ('b5000000-0000-4000-8000-000000000001', 'owner5b@test.local', now(), null, null, false);
update auth.users set raw_user_meta_data = '{"full_name": "Desk Dina"}' where id = 'a5000000-0000-4000-8000-000000000002';

insert into public.centers (id, name) values
  ('c5a00000-0000-4000-8000-000000000000', 'Center Five A'),
  ('c5b00000-0000-4000-8000-000000000000', 'Center Five B');
insert into public.branches (id, center_id, name) values
  ('b5a00000-0000-4000-8000-000000000001', 'c5a00000-0000-4000-8000-000000000000', 'Main'),
  ('b5b00000-0000-4000-8000-000000000001', 'c5b00000-0000-4000-8000-000000000000', 'Main');
insert into public.memberships (center_id, user_id, role) values
  ('c5a00000-0000-4000-8000-000000000000', 'a5000000-0000-4000-8000-000000000001', 'owner'),
  ('c5a00000-0000-4000-8000-000000000000', 'a5000000-0000-4000-8000-000000000002', 'front_desk'),
  ('c5a00000-0000-4000-8000-000000000000', 'a5000000-0000-4000-8000-000000000003', 'teacher'),
  ('c5b00000-0000-4000-8000-000000000000', 'b5000000-0000-4000-8000-000000000001', 'owner');
insert into public.teachers (id, center_id, user_id, name) values
  ('e5a00000-0000-4000-8000-000000000001', 'c5a00000-0000-4000-8000-000000000000', 'a5000000-0000-4000-8000-000000000003', 'Teacher One'),
  ('e5a00000-0000-4000-8000-000000000002', 'c5a00000-0000-4000-8000-000000000000', null, 'Teacher Two');
insert into public.classes (id, center_id, branch_id, teacher_id, name, rule_kind, session_rate_piastres) values
  ('f5a00000-0000-4000-8000-000000000001', 'c5a00000-0000-4000-8000-000000000000', 'b5a00000-0000-4000-8000-000000000001', 'e5a00000-0000-4000-8000-000000000001', 'Physics Five', 'per_session', 10000);
insert into public.students (id, center_id, branch_id, name, phone, grade) values
  ('55a00000-0000-4000-8000-000000000001', 'c5a00000-0000-4000-8000-000000000000', 'b5a00000-0000-4000-8000-000000000001', 'Student Five', '01012345675', 'Prep 3');

create temporary table t (k text primary key, v text);
grant all on t to authenticated;

-- ---------------------------------------------------------------------------
-- Owner invites a teacher (for an existing teacher record) and an accountant
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"a5000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;

select throws_ok($$ select * from public.create_invitation('c5a00000-0000-4000-8000-000000000000', 'teacher', '01000000504', 'Two', null) $$,
  '23514', null, 'a teacher invitation must name the teacher record');
insert into t select 'teacher_inv', token::text from public.create_invitation('c5a00000-0000-4000-8000-000000000000', 'teacher', '01000000504', 'Teacher Two', 'e5a00000-0000-4000-8000-000000000002');
insert into t select 'acct_inv', token::text from public.create_invitation('c5a00000-0000-4000-8000-000000000000', 'accountant', null, 'Acc', null);
select throws_ok($$ select * from public.create_invitation('c5a00000-0000-4000-8000-000000000000', 'teacher', null, 'x', 'e5a00000-0000-4000-8000-000000000001') $$,
  '23505', null, 'a teacher record that already has an account cannot be invited again');
select is((select count(*)::int from public.invitations), 2, 'the owner sees the center''s invitations');

-- The teacher accepts: membership plus link to the teacher record.
select set_config('request.jwt.claims', '{"sub":"a5000000-0000-4000-8000-000000000004","role":"authenticated"}', true);
select is((public.invitation_preview((select v::uuid from t where k = 'teacher_inv')) ->> 'teacher_name'), 'Teacher Two',
  'the preview names the teacher record');
select is((public.accept_invitation((select v::uuid from t where k = 'teacher_inv')) ->> 'status'), 'joined',
  'the invited teacher joins');
select is((select user_id::text from public.teachers where id = 'e5a00000-0000-4000-8000-000000000002'),
  'a5000000-0000-4000-8000-000000000004', 'the teacher record is linked to the new account');
select is_empty($$ select 1 from public.invitations $$, 'a teacher does not see the owner''s invitations');

-- ---------------------------------------------------------------------------
-- Teacher One invites their own assistant: it waits for the owner
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"a5000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
select throws_ok($$ select * from public.create_invitation('c5a00000-0000-4000-8000-000000000000', 'front_desk', null, 'x', null) $$,
  '42501', null, 'a teacher cannot invite front desk staff');
select throws_ok($$ select * from public.create_invitation('c5a00000-0000-4000-8000-000000000000', 'assistant', null, 'x', 'e5a00000-0000-4000-8000-000000000002') $$,
  '42501', null, 'a teacher cannot invite an assistant for another teacher');
insert into t select 'asst_inv', token::text from public.create_invitation('c5a00000-0000-4000-8000-000000000000', 'assistant', '01000000505', 'Asst', 'e5a00000-0000-4000-8000-000000000001');
select is((select needs_approval from public.invitations), true, 'the teacher sees their own invitation, marked for approval');

select set_config('request.jwt.claims', '{"sub":"a5000000-0000-4000-8000-000000000006","role":"authenticated"}', true);
select throws_ok($$ select public.accept_invitation((select v::uuid from t where k = 'asst_inv')) $$,
  '42501', 'This invitation was sent to a different phone number', 'another phone number cannot use the link');
select set_config('request.jwt.claims', '{"sub":"a5000000-0000-4000-8000-000000000005","role":"authenticated"}', true);
select is((public.accept_invitation((select v::uuid from t where k = 'asst_inv')) ->> 'status'), 'pending_approval',
  'the assistant accepts and waits for approval');
select is_empty($$ select 1 from public.memberships where center_id = 'c5a00000-0000-4000-8000-000000000000' $$,
  'before approval the assistant has no access to the center');
select is(public.invitation_preview((select v::uuid from t where k = 'asst_inv')) ->> 'state', 'pending_approval',
  'the assistant sees that approval is pending');

select set_config('request.jwt.claims', '{"sub":"a5000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
select throws_ok($$ select public.approve_invitation((select id from public.invitations limit 1)) $$,
  '42501', null, 'the teacher cannot approve their own invitation');

select set_config('request.jwt.claims', '{"sub":"a5000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select is((select accepted_by_name from public.list_invitations('c5a00000-0000-4000-8000-000000000000') where role = 'assistant'),
  '01000000505', 'the owner sees who is waiting (phone when no name)');
select lives_ok($$ select public.approve_invitation((select id from public.invitations where role = 'assistant')) $$,
  'the owner approves');
select is((select role from public.memberships where user_id = 'a5000000-0000-4000-8000-000000000005'), 'assistant',
  'after approval the assistant is a member');
select is((select teacher_id::text from public.assistant_teachers where user_id = 'a5000000-0000-4000-8000-000000000005'),
  'e5a00000-0000-4000-8000-000000000001', 'and is linked to the inviting teacher');

-- ---------------------------------------------------------------------------
-- Pairing a shared front-desk device
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"a5000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
select throws_ok($$ select public.create_device_pairing('c5a00000-0000-4000-8000-000000000000', 'Desk') $$,
  '42501', null, 'front desk staff cannot pair a device');
select set_config('request.jwt.claims', '{"sub":"a5000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
insert into t values ('code', public.create_device_pairing('c5a00000-0000-4000-8000-000000000000', 'Front desk 1'));
select throws_ok($$ select public.claim_device((select v from t where k = 'code')) $$,
  '42501', null, 'a staff account cannot claim a device code');

select set_config('request.jwt.claims', '{"sub":"a5000000-0000-4000-8000-0000000000d1","role":"authenticated","is_anonymous":true}', true);
select throws_ok($$ select public.create_center('Sneaky', array['Main']) $$,
  '42501', null, 'an anonymous user cannot create a center');
select is(public.claim_device(lower((select v from t where k = 'code')))::text, 'c5a00000-0000-4000-8000-000000000000',
  'the device joins the center with the code');
select is((select role || ':' || is_device from public.memberships where user_id = auth.uid()), 'front_desk:true',
  'the device is a front-desk seat');
select set_config('request.jwt.claims', '{"sub":"a5000000-0000-4000-8000-0000000000d2","role":"authenticated","is_anonymous":true}', true);
select throws_ok($$ select public.claim_device((select v from t where k = 'code')) $$,
  '22023', null, 'a pairing code works once');

-- ---------------------------------------------------------------------------
-- PINs
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"a5000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
select throws_ok($$ select public.set_my_pin('c5a00000-0000-4000-8000-000000000000', '1111') $$,
  '42501', null, 'teachers do not get a PIN');
select set_config('request.jwt.claims', '{"sub":"a5000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
select throws_ok($$ select public.set_my_pin('c5a00000-0000-4000-8000-000000000000', '12a4') $$,
  '22023', null, 'a PIN is 4 digits');
select lives_ok($$ select public.set_my_pin('c5a00000-0000-4000-8000-000000000000', '2468') $$, 'front desk sets a PIN');
select set_config('request.jwt.claims', '{"sub":"a5000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select lives_ok($$ select public.set_my_pin('c5a00000-0000-4000-8000-000000000000', '1357') $$, 'the owner sets a PIN');
select throws_ok($$ select * from public.staff_pins $$, '42501', null, 'PIN hashes are not readable');

-- On the device: locked until someone switches in.
select set_config('request.jwt.claims', '{"sub":"a5000000-0000-4000-8000-0000000000d1","role":"authenticated","is_anonymous":true}', true);
select is((select count(*)::int from public.device_staff('c5a00000-0000-4000-8000-000000000000')), 2,
  'the device lists the staff who have a PIN');
select is(public.acting_uid(), null, 'a locked device has no acting person');
select throws_ok($$ insert into public.shifts (center_id, branch_id) values ('c5a00000-0000-4000-8000-000000000000', 'b5a00000-0000-4000-8000-000000000001') $$,
  '42501', null, 'a locked device cannot open a shift');
select throws_ok($$ select * from public.create_invitation('c5a00000-0000-4000-8000-000000000000', 'accountant', null, 'x', null) $$,
  '42501', null, 'a device cannot invite staff');

select is(public.switch_staff('c5a00000-0000-4000-8000-000000000000', 'a5000000-0000-4000-8000-000000000003', '1111') ->> 'reason',
  'no_pin', 'teachers cannot switch in on the device');
select is((select string_agg(public.switch_staff('c5a00000-0000-4000-8000-000000000000', 'a5000000-0000-4000-8000-000000000002', p) ->> 'reason', ',')
             from unnest(array['0000', '0001', '0002', '0003']) p), 'wrong_pin,wrong_pin,wrong_pin,wrong_pin',
  'wrong PINs are refused');
select is(public.switch_staff('c5a00000-0000-4000-8000-000000000000', 'a5000000-0000-4000-8000-000000000002', '0004') ->> 'reason',
  'locked', 'the fifth wrong PIN locks it');
select is(public.switch_staff('c5a00000-0000-4000-8000-000000000000', 'a5000000-0000-4000-8000-000000000002', '2468') ->> 'reason',
  'locked', 'even the right PIN waits out the lock');

select is(public.switch_staff('c5a00000-0000-4000-8000-000000000000', 'a5000000-0000-4000-8000-000000000001', '1357') ->> 'ok',
  'true', 'the owner switches in with the right PIN');
select is(public.acting_uid()::text, 'a5000000-0000-4000-8000-000000000001', 'the acting person is the owner');

-- Front-desk powers only, but every entry names the person.
insert into public.shifts (id, center_id, branch_id) values
  ('c5c00000-0000-4000-8000-000000000001', 'c5a00000-0000-4000-8000-000000000000', 'b5a00000-0000-4000-8000-000000000001');
insert into public.ledger_entries (center_id, type, student_id, branch_id, amount_piastres, method, shift_id) values
  ('c5a00000-0000-4000-8000-000000000000', 'payment', '55a00000-0000-4000-8000-000000000001', 'b5a00000-0000-4000-8000-000000000001', 20000, 'cash', 'c5c00000-0000-4000-8000-000000000001');
select is((select created_by::text || ' ' || created_by_name from public.ledger_entries where type = 'payment'),
  'a5000000-0000-4000-8000-000000000001 owner5@test.local', 'the payment records the switched-in person');
select throws_ok($$ insert into public.ledger_entries (center_id, type, student_id, branch_id, amount_piastres, reason)
                    values ('c5a00000-0000-4000-8000-000000000000', 'discount', '55a00000-0000-4000-8000-000000000001', 'b5a00000-0000-4000-8000-000000000001', 1000, 'x') $$,
  '42501', null, 'even with the owner switched in, the device cannot post a discount');

insert into public.enrollments (center_id, student_id, class_id) values
  ('c5a00000-0000-4000-8000-000000000000', '55a00000-0000-4000-8000-000000000001', 'f5a00000-0000-4000-8000-000000000001');
select is((select created_by::text from public.enrollments where class_id = 'f5a00000-0000-4000-8000-000000000001'),
  'a5000000-0000-4000-8000-000000000001', 'an enrollment made on the device records the switched-in person');

select lives_ok($$ select public.lock_device() $$, 'the device locks');
select throws_ok($$ update public.enrollments set status = 'ended', ended_on = public.cairo_today()
                    where class_id = 'f5a00000-0000-4000-8000-000000000001' $$,
  '42501', 'Switch in with your PIN first', 'a locked device cannot change enrollments');
select throws_ok($$ insert into public.ledger_entries (center_id, type, student_id, branch_id, amount_piastres, method)
                    values ('c5a00000-0000-4000-8000-000000000000', 'payment', '55a00000-0000-4000-8000-000000000001', 'b5a00000-0000-4000-8000-000000000001', 100, 'cash') $$,
  '42501', 'Switch in with your PIN first', 'a locked device cannot record a payment');

select * from finish();
rollback;
