-- Step 6 Door Mode: check-in and payment in one transaction, idempotency, one payment per student and session
-- online, possible duplicates kept offline, receipt numbers, Undo, make-ups, front-desk limits, snapshot, shift
-- close by note, owner contact, quick enroll, duplicate review. Run with `supabase test db`; also on PGlite.
begin;
create extension if not exists pgtap with schema extensions;
select plan(49);

insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data, phone, phone_confirmed_at) values
  ('a8000000-0000-4000-8000-000000000001', 'owner8@test.local', now(), '{"full_name":"Owner Eight"}', '201000000801', now()),
  ('a8000000-0000-4000-8000-000000000002', 'desk8@test.local', now(), '{"full_name":"Desk Eight"}', null, null),
  ('a8000000-0000-4000-8000-000000000003', 'teacher8@test.local', now(), null, null, null),
  ('a8000000-0000-4000-8000-000000000004', 'acct8@test.local', now(), null, null, null);
insert into public.centers (id, name) values ('c8a00000-0000-4000-8000-000000000000', 'Center Eight');
insert into public.branches (id, center_id, name) values
  ('b8a00000-0000-4000-8000-000000000001', 'c8a00000-0000-4000-8000-000000000000', 'Main');
insert into public.memberships (center_id, user_id, role) values
  ('c8a00000-0000-4000-8000-000000000000', 'a8000000-0000-4000-8000-000000000001', 'owner'),
  ('c8a00000-0000-4000-8000-000000000000', 'a8000000-0000-4000-8000-000000000002', 'front_desk'),
  ('c8a00000-0000-4000-8000-000000000000', 'a8000000-0000-4000-8000-000000000003', 'teacher'),
  ('c8a00000-0000-4000-8000-000000000000', 'a8000000-0000-4000-8000-000000000004', 'accountant');
insert into public.teachers (id, center_id, user_id, name) values
  ('e8a00000-0000-4000-8000-000000000001', 'c8a00000-0000-4000-8000-000000000000', 'a8000000-0000-4000-8000-000000000003', 'Teacher Eight');
insert into public.classes (id, center_id, branch_id, teacher_id, name, rule_kind, session_rate_piastres) values
  ('f8a00000-0000-4000-8000-000000000001', 'c8a00000-0000-4000-8000-000000000000', 'b8a00000-0000-4000-8000-000000000001', 'e8a00000-0000-4000-8000-000000000001', 'Physics Eight', 'per_session', 10000),
  ('f8a00000-0000-4000-8000-000000000003', 'c8a00000-0000-4000-8000-000000000000', 'b8a00000-0000-4000-8000-000000000001', null, 'Chemistry Eight', 'per_session', 12000);
insert into public.classes (id, center_id, branch_id, name, rule_kind, fee_piastres) values
  ('f8a00000-0000-4000-8000-000000000002', 'c8a00000-0000-4000-8000-000000000000', 'b8a00000-0000-4000-8000-000000000001', 'Math Eight', 'monthly', 40000);
insert into public.class_schedules (center_id, class_id, weekday, start_time) values
  ('c8a00000-0000-4000-8000-000000000000', 'f8a00000-0000-4000-8000-000000000001', extract(dow from public.cairo_today())::int, '16:00');
insert into public.students (id, center_id, branch_id, name, phone, guardian_phone, grade) values
  ('58a00000-0000-4000-8000-000000000001', 'c8a00000-0000-4000-8000-000000000000', 'b8a00000-0000-4000-8000-000000000001', 'Student One', '01012340001', '01112340001', 'Sec 1'),
  ('58a00000-0000-4000-8000-000000000002', 'c8a00000-0000-4000-8000-000000000000', 'b8a00000-0000-4000-8000-000000000001', 'Student Two', '01012340002', null, 'Sec 1'),
  ('58a00000-0000-4000-8000-000000000003', 'c8a00000-0000-4000-8000-000000000000', 'b8a00000-0000-4000-8000-000000000001', 'Student Three', '01012340003', null, 'Sec 1');
select set_config('markazly.skip_auto_invoice', 'on', true);
insert into public.enrollments (id, center_id, student_id, class_id) values
  ('e8e00000-0000-4000-8000-000000000001', 'c8a00000-0000-4000-8000-000000000000', '58a00000-0000-4000-8000-000000000001', 'f8a00000-0000-4000-8000-000000000001'),
  ('e8e00000-0000-4000-8000-000000000002', 'c8a00000-0000-4000-8000-000000000000', '58a00000-0000-4000-8000-000000000002', 'f8a00000-0000-4000-8000-000000000001'),
  ('e8e00000-0000-4000-8000-000000000003', 'c8a00000-0000-4000-8000-000000000000', '58a00000-0000-4000-8000-000000000003', 'f8a00000-0000-4000-8000-000000000003');
select set_config('markazly.skip_auto_invoice', '', true);

create temporary table t (k text primary key, v jsonb);
grant all on t to authenticated;

-- ---------------------------------------------------------------------------
-- Front desk at the door
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"a8000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
set local role authenticated;

insert into t select 'c1', public.door_check_in('d8000000-0000-4000-8000-000000000001', 'c8a00000-0000-4000-8000-000000000000',
  'f8a00000-0000-4000-8000-000000000001', public.cairo_today(), '58a00000-0000-4000-8000-000000000001', null, 10000, 'cash');
select is((select v -> 'payment' ->> 'receipt_no' from t where k = 'c1'), '1', 'the first payment gets receipt 1');
select is((select status from public.attendance where student_id = '58a00000-0000-4000-8000-000000000001'), 'present',
  'check-in and payment in one call: the student is present');
select is((select count(*)::int from public.ledger_entries where student_id = '58a00000-0000-4000-8000-000000000001'), 1,
  'one payment');
select is((select created_by_name from public.ledger_entries where id = 'd8000000-0000-4000-8000-000000000001'), 'Desk Eight',
  'the payment names who collected it');
select ok((select shift_id is not null from public.ledger_entries where id = 'd8000000-0000-4000-8000-000000000001'),
  'front desk payments go into their shift');

-- Retry with the same key (a timeout, or an offline queue replayed twice).
insert into t select 'c1r', public.door_check_in('d8000000-0000-4000-8000-000000000001', 'c8a00000-0000-4000-8000-000000000000',
  'f8a00000-0000-4000-8000-000000000001', public.cairo_today(), '58a00000-0000-4000-8000-000000000001', null, 10000, 'cash', null, false, true);
select is((select (v ->> 'replayed')::boolean from t where k = 'c1r'), true, 'a replay with the same key returns the first result');
select is((select count(*)::int from public.ledger_entries where student_id = '58a00000-0000-4000-8000-000000000001'), 1,
  'and writes nothing twice');

-- Another device, another key, same student and session, online: gets the first result.
insert into t select 'c2', public.door_check_in('d8000000-0000-4000-8000-000000000002', 'c8a00000-0000-4000-8000-000000000000',
  'f8a00000-0000-4000-8000-000000000001', public.cairo_today(), '58a00000-0000-4000-8000-000000000001', null, 10000, 'cash');
select is((select v -> 'already' ->> 'receipt_no' from t where k = 'c2'), '1', 'a second device online gets the first payment back');
select is((select v -> 'payment' from t where k = 'c2'), 'null'::jsonb, 'and records no second payment');
select is((select count(*)::int from public.attendance where student_id = '58a00000-0000-4000-8000-000000000001'), 1,
  'one attendance row');

-- The same thing arriving from an offline queue: the cash was taken, so it is kept and flagged.
insert into t select 'c3', public.door_check_in('d8000000-0000-4000-8000-000000000003', 'c8a00000-0000-4000-8000-000000000000',
  'f8a00000-0000-4000-8000-000000000001', public.cairo_today(), '58a00000-0000-4000-8000-000000000001', null, 10000, 'cash', null, false, true);
select is((select possible_duplicate_of::text from public.ledger_entries where id = 'd8000000-0000-4000-8000-000000000003'),
  'd8000000-0000-4000-8000-000000000001', 'an offline payment after another device''s is kept and flagged');
select is((select receipt_no::int from public.ledger_entries where id = 'd8000000-0000-4000-8000-000000000003'), 2,
  'and gets the next receipt number');

-- "Collect more" (partial payments): an additional payment, not a duplicate.
select public.door_check_in('d8000000-0000-4000-8000-000000000004', 'c8a00000-0000-4000-8000-000000000000',
  'f8a00000-0000-4000-8000-000000000001', public.cairo_today(), '58a00000-0000-4000-8000-000000000001', null, 2500, 'instapay', 'REF-9', true);
select is((select possible_duplicate_of from public.ledger_entries where id = 'd8000000-0000-4000-8000-000000000004'), null,
  '"Collect more" is an additional payment, not a duplicate');
select is((select reference from public.ledger_entries where id = 'd8000000-0000-4000-8000-000000000004'), 'REF-9',
  'with its reference');

-- Present only (nothing collected), then pay later via record_payment: receipts continue.
select public.door_check_in('d8000000-0000-4000-8000-000000000005', 'c8a00000-0000-4000-8000-000000000000',
  'f8a00000-0000-4000-8000-000000000001', public.cairo_today(), '58a00000-0000-4000-8000-000000000002');
select is((select count(*)::int from public.ledger_entries where student_id = '58a00000-0000-4000-8000-000000000002'), 0,
  'present only writes no money');
select is((public.record_payment('d8000000-0000-4000-8000-000000000006', 'c8a00000-0000-4000-8000-000000000000',
  '58a00000-0000-4000-8000-000000000002', 5000, 'cash')).receipt_no::int, 4, 'every payment gets the next receipt number');
select is((select count(distinct receipt_no)::int from public.ledger_entries
            where center_id = 'c8a00000-0000-4000-8000-000000000000' and type = 'payment'),
  (select count(*)::int from public.ledger_entries where center_id = 'c8a00000-0000-4000-8000-000000000000' and type = 'payment'),
  'receipt numbers never repeat');

-- Make-up: Student Three (Chemistry) attends Physics against their own enrollment.
select public.door_check_in('d8000000-0000-4000-8000-000000000007', 'c8a00000-0000-4000-8000-000000000000',
  'f8a00000-0000-4000-8000-000000000001', public.cairo_today(), '58a00000-0000-4000-8000-000000000003',
  'e8e00000-0000-4000-8000-000000000003', 12000, 'cash');
select is((select is_makeup from public.attendance where student_id = '58a00000-0000-4000-8000-000000000003'), true,
  'a make-up is recorded against the student''s own class');
select is((select class_id::text from public.ledger_entries where id = 'd8000000-0000-4000-8000-000000000007'),
  'f8a00000-0000-4000-8000-000000000003', 'a make-up payment is credited to the student''s own class');
select throws_ok($$ select public.door_check_in(gen_random_uuid(), 'c8a00000-0000-4000-8000-000000000000',
  'f8a00000-0000-4000-8000-000000000001', public.cairo_today(), '58a00000-0000-4000-8000-000000000003',
  'e8e00000-0000-4000-8000-000000000001', 10000, 'cash', null, true) $$,
  '42501', null, 'a make-up cannot be paid against another student''s enrollment');
select throws_ok($$ select public.door_check_in(gen_random_uuid(), 'c8a00000-0000-4000-8000-000000000000',
  'f8a00000-0000-4000-8000-000000000002', public.cairo_today(), '58a00000-0000-4000-8000-000000000001') $$,
  '23514', null, 'a student not in the group needs a make-up against their own enrollment');

-- Front desk: today only.
select throws_ok($$ select public.door_check_in(gen_random_uuid(), 'c8a00000-0000-4000-8000-000000000000',
  'f8a00000-0000-4000-8000-000000000001', public.cairo_today() - 1, '58a00000-0000-4000-8000-000000000002') $$,
  '42501', null, 'front desk checks in today''s sessions only');
select throws_ok($$ select public.door_check_in(gen_random_uuid(), 'c8a00000-0000-4000-8000-000000000000',
  'f8a00000-0000-4000-8000-000000000001', public.cairo_today(), '58a00000-0000-4000-8000-000000000002', null, -5) $$,
  '22023', null, 'no negative amounts');

-- ---------------------------------------------------------------------------
-- Undo
-- ---------------------------------------------------------------------------
select public.door_check_in('d8000000-0000-4000-8000-000000000008', 'c8a00000-0000-4000-8000-000000000000',
  'f8a00000-0000-4000-8000-000000000003', public.cairo_today(), '58a00000-0000-4000-8000-000000000003', null, 12000, 'cash');
insert into t select 'u1', public.door_undo('d8000000-0000-4000-8000-000000000009', 'd8000000-0000-4000-8000-000000000008');
select is((select type from public.ledger_entries where reverses_entry_id = 'd8000000-0000-4000-8000-000000000008'), 'reversal',
  'Undo writes a reversal entry');
select ok(exists (select 1 from public.ledger_entries where id = 'd8000000-0000-4000-8000-000000000008'),
  'the payment itself is never deleted');
select is((select count(*)::int from public.attendance a join public.sessions s on s.id = a.session_id
            where a.student_id = '58a00000-0000-4000-8000-000000000003' and s.class_id = 'f8a00000-0000-4000-8000-000000000003'), 0,
  'and the attendance mark that check-in created is removed');
select lives_ok($$ select public.door_undo('d8000000-0000-4000-8000-000000000009', 'd8000000-0000-4000-8000-000000000008') $$,
  'Undo again with the same key is harmless');
select is((select count(*)::int from public.ledger_entries where reverses_entry_id = 'd8000000-0000-4000-8000-000000000008'), 1,
  'one reversal');
-- Undo of a check-in that found someone else's mark keeps the mark.
select public.door_undo('d8000000-0000-4000-8000-00000000000a', 'd8000000-0000-4000-8000-000000000002');
select is((select count(*)::int from public.attendance where student_id = '58a00000-0000-4000-8000-000000000001'), 1,
  'Undo never removes a mark another check-in made');

-- ---------------------------------------------------------------------------
-- Snapshot, shift, owner contact
-- ---------------------------------------------------------------------------
select is((select jsonb_array_length(public.door_snapshot('c8a00000-0000-4000-8000-000000000000', public.cairo_today()) -> 'students')), 3,
  'the snapshot carries the roster');
select is((select jsonb_array_length(public.door_snapshot('c8a00000-0000-4000-8000-000000000000', public.cairo_today()) -> 'classes')), 1,
  'and today''s scheduled classes');
select ok((select (public.door_snapshot('c8a00000-0000-4000-8000-000000000000', public.cairo_today()) -> 'balances') ? '58a00000-0000-4000-8000-000000000001'),
  'and balances');
select is((select owner.name from public.center_owner_contact('c8a00000-0000-4000-8000-000000000000') owner), 'Owner Eight',
  'front desk can find the owner for the shift summary');
select is((select owner.phone from public.center_owner_contact('c8a00000-0000-4000-8000-000000000000') owner), '01000000801',
  'with their number');

insert into t select 'shift', to_jsonb(public.my_open_shift('c8a00000-0000-4000-8000-000000000000'));
select ok((select (public.shift_summary((select (v #>> '{}')::uuid from t where k = 'shift')) ->> 'expected_cash_piastres')::int > 0),
  'the shift summary knows the expected cash');
select throws_ok($$ select public.close_my_shift((select (v #>> '{}')::uuid from t where k = 'shift'), '{"100": 1}') $$,
  '22023', null, 'a difference without a note is refused');
select throws_ok($$ select public.close_my_shift((select (v #>> '{}')::uuid from t where k = 'shift'), '{"25": 1}', 'x') $$,
  '22023', null, 'only notes of 200, 100, 50, 20, 10 and 5');
select is((public.close_my_shift((select (v #>> '{}')::uuid from t where k = 'shift'), '{"100": 2, "50": 1}', 'Short; checked twice') ->> 'counted_piastres')::int,
  25000, 'counted from the notes');
select is((select cash_counts from public.shifts where id = (select (v #>> '{}')::uuid from t where k = 'shift')),
  '{"50": 1, "100": 2}'::jsonb, 'the counts are kept on the shift');

-- ---------------------------------------------------------------------------
-- Quick enroll
-- ---------------------------------------------------------------------------
insert into t select 'q1', public.quick_enroll('58a00000-0000-4000-8000-000000000009', 'e8e00000-0000-4000-8000-000000000009',
  'c8a00000-0000-4000-8000-000000000000', 'b8a00000-0000-4000-8000-000000000001', 'New Student', '01012349999',
  '01112349999', 'Sec 2', 'f8a00000-0000-4000-8000-000000000002');
select ok((select v ->> 'student_code' from t where k = 'q1') ~ '^S-[0-9]+$', 'quick enroll returns the new student code');
select is((select count(*)::int from public.enrollments where student_id = '58a00000-0000-4000-8000-000000000009'), 1,
  'and the enrollment');
select is((select amount_piastres::int from public.ledger_entries where student_id = '58a00000-0000-4000-8000-000000000009'
            and type = 'invoice'), 40000, 'and the opening charge (this month''s fee)');
insert into t select 'q2', public.quick_enroll('58a00000-0000-4000-8000-000000000009', 'e8e00000-0000-4000-8000-000000000009',
  'c8a00000-0000-4000-8000-000000000000', 'b8a00000-0000-4000-8000-000000000001', 'New Student', '01012349999',
  '01112349999', 'Sec 2', 'f8a00000-0000-4000-8000-000000000002');
select is((select (v ->> 'replayed')::boolean from t where k = 'q2'), true, 'a retry returns the first result');
select is((select count(*)::int from public.students where phone = '01012349999'), 1, 'one student, not two');

-- ---------------------------------------------------------------------------
-- Teacher limits and duplicate review
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"a8000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
select throws_ok($$ select public.door_check_in(gen_random_uuid(), 'c8a00000-0000-4000-8000-000000000000',
  'f8a00000-0000-4000-8000-000000000001', public.cairo_today(), '58a00000-0000-4000-8000-000000000002', null, 1000, 'cash') $$,
  '42501', null, 'a teacher cannot collect money');
select is(public.door_snapshot('c8a00000-0000-4000-8000-000000000000', public.cairo_today()), null,
  'a teacher gets no door snapshot (balances)');

select set_config('request.jwt.claims', '{"sub":"a8000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
select throws_ok($$ insert into public.duplicate_reviews (center_id, entry_id) values
  ('c8a00000-0000-4000-8000-000000000000', 'd8000000-0000-4000-8000-000000000003') $$,
  '42501', null, 'front desk cannot clear a possible duplicate');
select set_config('request.jwt.claims', '{"sub":"a8000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select lives_ok($$ insert into public.duplicate_reviews (center_id, entry_id, note) values
  ('c8a00000-0000-4000-8000-000000000000', 'd8000000-0000-4000-8000-000000000003', 'Both paid; kept') $$,
  'the owner marks a possible duplicate reviewed');
select throws_ok($$ insert into public.duplicate_reviews (center_id, entry_id) values
  ('c8a00000-0000-4000-8000-000000000000', 'd8000000-0000-4000-8000-000000000001') $$,
  '42501', null, 'only flagged payments can be reviewed');

select * from finish();
rollback;
