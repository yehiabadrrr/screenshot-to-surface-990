-- Persistent financial engine and attendance for customer centers (audit 2026-11-27, P3 + P4).
--
-- Ledger: append-only. Entries are written only through the functions below (no insert/update/delete grants),
-- a trigger blocks every UPDATE and DELETE except confirming a pending payment, money is numeric(12,2), entry
-- numbers come from a per-center counter, branches and students are referenced by id, business dates are
-- Africa/Cairo dates, and every write accepts an idempotency key.
--
-- Definitions follow src/lib/ledger.ts and src/lib/billing.ts, with two corrections of defects found in the
-- audit:
--   1. A reversal takes effect on its own business date. The original keeps counting in its own period, so
--      closed periods and past balances never change after the fact.
--   2. The per-session price of an exhausted package keeps piastres (round to 2 decimals, not to whole pounds).
--
-- Attendance: sessions and marks are stored; finalization posts one linked entry per billable student under
-- a row lock on the session, and a unique index makes a second posting for the same (session, student)
-- impossible even if two devices race. Changes after finalization reverse and re-post, with an audit row.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
alter table public.centers add column next_entry_number bigint not null default 1 check (next_entry_number > 0);

create table public.attendance_sessions (
  id uuid primary key default gen_random_uuid(),
  center_id uuid not null references public.centers (id) on delete cascade,
  class_id uuid not null,
  session_date date not null,
  finalized_at timestamptz,
  finalized_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (class_id, session_date),
  unique (id, center_id),
  foreign key (class_id, center_id) references public.classes (id, center_id)
);

create table public.attendance_marks (
  id uuid primary key default gen_random_uuid(),
  center_id uuid not null references public.centers (id) on delete cascade,
  session_id uuid not null,
  student_id uuid not null,
  status text not null check (status in ('Present', 'Absent', 'Excused')),
  marked_by uuid default auth.uid() references auth.users (id) on delete set null,
  marked_at timestamptz not null default now(),
  unique (session_id, student_id),
  foreign key (session_id, center_id) references public.attendance_sessions (id, center_id) on delete cascade,
  foreign key (student_id, center_id) references public.students (id, center_id)
);

create table public.ledger_entries (
  id uuid primary key default gen_random_uuid(),
  center_id uuid not null references public.centers (id) on delete cascade,
  entry_no bigint not null,
  entry_code text not null,
  type text not null check (type in ('Charge', 'Payment', 'Refund', 'Discount', 'Reversal', 'PackageUse')),
  student_id uuid not null,
  class_id uuid,
  branch_id uuid not null,
  business_date date not null,
  amount numeric(12, 2) not null check (amount >= 0),
  method text check (method is null or method in ('Cash', 'InstaPay', 'Fawry', 'Bank transfer', 'Other')),
  status text not null default 'Completed' check (status in ('Completed', 'Pending')),
  reference text check (reference is null or char_length(reference) <= 60),
  note text check (note is null or char_length(note) <= 300),
  reason text check (reason is null or char_length(reason) <= 300),
  reverses_id uuid references public.ledger_entries (id),
  replaces_id uuid references public.ledger_entries (id),
  session_id uuid,
  -- True for the one posting a finalization makes per (session, student); adjustments are false.
  session_posting boolean not null default false,
  package_sessions integer check (package_sessions is null or package_sessions between 1 and 200),
  -- Monthly-fee charges: the month billed (first day). One per enrollment and month.
  billing_month date check (billing_month is null or extract(day from billing_month) = 1),
  idempotency_key uuid,
  entered_by uuid not null default auth.uid() references auth.users (id),
  entered_by_name text not null default '' check (char_length(entered_by_name) <= 120),
  entered_at timestamptz not null default now(),
  confirmed_at timestamptz,
  confirmed_by uuid references auth.users (id),
  unique (center_id, entry_no),
  unique (center_id, entry_code),
  unique (id, center_id),
  foreign key (student_id, center_id) references public.students (id, center_id),
  foreign key (class_id, center_id) references public.classes (id, center_id),
  foreign key (branch_id, center_id) references public.branches (id, center_id),
  foreign key (session_id, center_id) references public.attendance_sessions (id, center_id),
  check ((type = 'Reversal') = (reverses_id is not null)),
  check (type in ('PackageUse', 'Reversal') or amount > 0),
  check (type <> 'PackageUse' or amount = 0),
  check (type not in ('Payment', 'Refund') or method is not null),
  check (status = 'Completed' or type = 'Payment')
);
-- An entry can be reversed at most once.
create unique index ledger_reversed_once_idx on public.ledger_entries (reverses_id) where reverses_id is not null;
-- One finalization posting per student per session, whatever happens concurrently.
create unique index ledger_session_posting_idx on public.ledger_entries (session_id, student_id) where session_posting;
-- One monthly fee per student, class and month.
create unique index ledger_monthly_fee_idx on public.ledger_entries (center_id, student_id, class_id, billing_month)
  where billing_month is not null;
-- Retried writes return the original entry.
create unique index ledger_idempotency_idx on public.ledger_entries (center_id, idempotency_key) where idempotency_key is not null;
create index ledger_center_date_idx on public.ledger_entries (center_id, business_date);
create index ledger_student_idx on public.ledger_entries (center_id, student_id);

create table public.attendance_amendments (
  id uuid primary key default gen_random_uuid(),
  center_id uuid not null references public.centers (id) on delete cascade,
  session_id uuid not null,
  student_id uuid not null,
  from_status text,
  to_status text,
  reason text not null check (char_length(btrim(reason)) between 1 and 300),
  reversal_id uuid references public.ledger_entries (id),
  created_id uuid references public.ledger_entries (id),
  amended_by uuid not null default auth.uid() references auth.users (id),
  amended_at timestamptz not null default now(),
  foreign key (session_id, center_id) references public.attendance_sessions (id, center_id)
);

-- ---------------------------------------------------------------------------
-- Immutability
-- ---------------------------------------------------------------------------
create function public.ledger_entries_immutable()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    -- Only a whole center may be removed (cascade from centers); single entries never.
    if exists (select 1 from public.centers c where c.id = old.center_id) then
      raise exception 'Ledger entries cannot be deleted; post a reversal instead' using errcode = '42501';
    end if;
    return old;
  end if;
  -- The single allowed change: a pending payment becomes completed (confirmation), nothing else.
  if old.status = 'Pending' and new.status = 'Completed'
     and (to_jsonb(new) - array['status', 'confirmed_at', 'confirmed_by']) = (to_jsonb(old) - array['status', 'confirmed_at', 'confirmed_by']) then
    return new;
  end if;
  raise exception 'Ledger entries are immutable; post a reversal instead' using errcode = '42501';
end;
$$;
create trigger ledger_entries_immutable before update or delete on public.ledger_entries
  for each row execute function public.ledger_entries_immutable();

-- Marks of a finalized session change only through amend_mark.
create function public.attendance_marks_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_setting('markazly.amending', true) = 'on' then
    return new;
  end if;
  if exists (select 1 from public.attendance_sessions s
              where s.id = new.session_id and s.finalized_at is not null) then
    raise exception 'This session is finalized; change a mark with a reason' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger attendance_marks_guard before insert or update on public.attendance_marks
  for each row execute function public.attendance_marks_guard();

-- ---------------------------------------------------------------------------
-- Internal helpers
-- ---------------------------------------------------------------------------
-- Next entry number and code for a center (the centers row lock serializes concurrent posters).
create function public.next_ledger_code(p_center uuid, p_type text, out o_no bigint, out o_code text)
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.centers set next_entry_number = next_entry_number + 1
   where id = p_center returning next_entry_number - 1 into o_no;
  if o_no is null then
    raise exception 'Unknown center' using errcode = '23503';
  end if;
  o_code := case when p_type = 'Charge' then 'INV-' else 'TX-' end || o_no;
end;
$$;

create function public.member_display_name()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(nullif(btrim(u.raw_user_meta_data ->> 'full_name'), ''), split_part(u.email, '@', 1), '')
    from auth.users u where u.id = auth.uid()
$$;

-- Live (not reversed) package balance for a student in a class.
create function public.package_remaining(p_center uuid, p_student uuid, p_class uuid)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(sum(case when e.type = 'Charge' then coalesce(e.package_sessions, 0)
                           when e.type = 'PackageUse' then -1 else 0 end), 0)::integer
    from public.ledger_entries e
   where e.center_id = p_center and e.student_id = p_student and e.class_id = p_class
     and e.type in ('Charge', 'PackageUse')
     and not exists (select 1 from public.ledger_entries r where r.reverses_id = e.id)
$$;

-- Billing outcome of one mark under one rule (mirrors sessionOutcome in src/lib/billing.ts).
-- Returns kind ('none' | 'charge' | 'package_use') and amount.
create function public.session_outcome(
  p_status text, p_rule_kind text, p_session_rate numeric, p_charge_no_show boolean,
  p_package_sessions integer, p_package_price numeric, p_count_no_show boolean, p_remaining integer,
  out o_kind text, out o_amount numeric)
language plpgsql
immutable
as $$
begin
  o_kind := 'none'; o_amount := 0;
  if p_status is null or p_rule_kind = 'monthly' or p_status = 'Excused' then
    return;
  end if;
  if p_rule_kind = 'per_session' then
    if p_status = 'Present' or coalesce(p_charge_no_show, false) then
      o_kind := 'charge'; o_amount := p_session_rate;
    end if;
    return;
  end if;
  -- package
  if p_status = 'Present' or coalesce(p_count_no_show, false) then
    if p_remaining > 0 then
      o_kind := 'package_use';
    else
      o_kind := 'charge'; o_amount := round(p_package_price / p_package_sessions, 2);
    end if;
  end if;
end;
$$;

-- Effective rule of a student in a class (per-student override, else the class rule).
create function public.effective_rule(p_center uuid, p_student uuid, p_class uuid,
  out rule_kind text, out session_rate numeric, out charge_no_show boolean,
  out package_sessions integer, out package_price numeric, out count_no_show boolean, out fee numeric)
language sql
stable
security definer
set search_path = public
as $$
  select case when e.rule_kind is not null then e.rule_kind else c.rule_kind end,
         case when e.rule_kind is not null then e.session_rate else c.session_rate end,
         case when e.rule_kind is not null then e.charge_no_show else c.charge_no_show end,
         case when e.rule_kind is not null then e.package_sessions else c.package_sessions end,
         case when e.rule_kind is not null then e.package_price else c.package_price end,
         case when e.rule_kind is not null then e.count_no_show else c.count_no_show end,
         case when e.rule_kind is not null then e.fee else c.fee end
    from public.classes c
    left join public.enrollments e
      on e.class_id = c.id and e.student_id = p_student and e.status = 'active'
   where c.id = p_class and c.center_id = p_center
$$;

create function public.require_role(p_center uuid, p_roles text[])
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;
  if not public.has_center_role(p_center, p_roles) then
    raise exception 'You do not have permission to do that' using errcode = '42501';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Money writes
-- ---------------------------------------------------------------------------
create function public.record_payment(
  p_center uuid, p_student uuid, p_branch uuid, p_class uuid, p_date date, p_amount numeric,
  p_method text, p_status text, p_reference text, p_note text, p_idempotency_key uuid)
returns public.ledger_entries
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.ledger_entries;
  v_no bigint; v_code text;
begin
  perform public.require_role(p_center, array['owner', 'admin', 'accountant', 'front_desk']);
  if p_idempotency_key is not null then
    select * into v_row from public.ledger_entries where center_id = p_center and idempotency_key = p_idempotency_key;
    if found then return v_row; end if;
  end if;
  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 2) then
    raise exception 'Enter an amount greater than zero' using errcode = '22023';
  end if;
  if p_date is null or p_date > public.cairo_today() then
    raise exception 'Choose a transaction date that is not in the future' using errcode = '22023';
  end if;
  select * into v_no, v_code from public.next_ledger_code(p_center, 'Payment');
  insert into public.ledger_entries (center_id, entry_no, entry_code, type, student_id, class_id, branch_id, business_date,
    amount, method, status, reference, note, idempotency_key, entered_by, entered_by_name)
  values (p_center, v_no, v_code, 'Payment', p_student, p_class, p_branch, p_date, p_amount, p_method,
    coalesce(p_status, 'Completed'), nullif(btrim(p_reference), ''), nullif(btrim(p_note), ''), p_idempotency_key,
    auth.uid(), public.member_display_name())
  returning * into v_row;
  return v_row;
end;
$$;

-- Refunds (money returned) and discounts (reductions of what is owed).
create function public.record_adjustment(
  p_center uuid, p_type text, p_student uuid, p_branch uuid, p_class uuid, p_date date, p_amount numeric,
  p_method text, p_reason text, p_idempotency_key uuid)
returns public.ledger_entries
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.ledger_entries;
  v_no bigint; v_code text;
begin
  perform public.require_role(p_center, array['owner', 'admin', 'accountant']);
  if p_type not in ('Refund', 'Discount') then
    raise exception 'Unsupported adjustment' using errcode = '22023';
  end if;
  if p_idempotency_key is not null then
    select * into v_row from public.ledger_entries where center_id = p_center and idempotency_key = p_idempotency_key;
    if found then return v_row; end if;
  end if;
  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 2) then
    raise exception 'Enter an amount greater than zero' using errcode = '22023';
  end if;
  if p_date is null or p_date > public.cairo_today() then
    raise exception 'Choose a transaction date that is not in the future' using errcode = '22023';
  end if;
  if char_length(btrim(coalesce(p_reason, ''))) = 0 then
    raise exception 'A reason is required' using errcode = '22023';
  end if;
  if p_type = 'Refund' and p_method is null then
    raise exception 'Choose how the money was returned' using errcode = '22023';
  end if;
  select * into v_no, v_code from public.next_ledger_code(p_center, p_type);
  insert into public.ledger_entries (center_id, entry_no, entry_code, type, student_id, class_id, branch_id, business_date,
    amount, method, note, idempotency_key, entered_by, entered_by_name)
  values (p_center, v_no, v_code, p_type, p_student, p_class, p_branch, p_date, p_amount,
    case when p_type = 'Refund' then p_method end, btrim(p_reason), p_idempotency_key, auth.uid(), public.member_display_name())
  returning * into v_row;
  return v_row;
end;
$$;

create function public.confirm_payment(p_entry uuid)
returns public.ledger_entries
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.ledger_entries;
begin
  select * into v_row from public.ledger_entries where id = p_entry for update;
  if v_row.id is null then
    raise exception 'Transaction not found' using errcode = '42501';
  end if;
  perform public.require_role(v_row.center_id, array['owner', 'admin', 'accountant']);
  if v_row.status <> 'Pending' or exists (select 1 from public.ledger_entries r where r.reverses_id = v_row.id) then
    raise exception 'Only a pending, unreversed payment can be confirmed' using errcode = '22023';
  end if;
  update public.ledger_entries set status = 'Completed', confirmed_at = now(), confirmed_by = auth.uid()
   where id = p_entry returning * into v_row;
  return v_row;
end;
$$;

-- Correct an entry without editing it: a Reversal (with reason) dated today and, for payments, an optional
-- replacement with the corrected amount. Package uses are corrected through amend_mark.
create function public.reverse_entry(p_entry uuid, p_reason text, p_corrected_amount numeric, p_idempotency_key uuid)
returns setof public.ledger_entries
language plpgsql
security definer
set search_path = public
as $$
declare
  v_orig public.ledger_entries;
  v_rev public.ledger_entries;
  v_rep public.ledger_entries;
  v_no bigint; v_code text;
begin
  select * into v_orig from public.ledger_entries where id = p_entry for update;
  if v_orig.id is null then
    raise exception 'Transaction not found' using errcode = '42501';
  end if;
  perform public.require_role(v_orig.center_id, array['owner', 'admin', 'accountant']);
  if p_idempotency_key is not null then
    select * into v_rev from public.ledger_entries where center_id = v_orig.center_id and idempotency_key = p_idempotency_key;
    if found then
      -- Retried call: return what the first call posted (the reversal and any replacement).
      return query select * from public.ledger_entries
        where id = v_rev.id or replaces_id = v_rev.reverses_id order by entry_no;
      return;
    end if;
  end if;
  if v_orig.type in ('Reversal', 'PackageUse') then
    raise exception 'This entry cannot be corrected here' using errcode = '22023';
  end if;
  if char_length(btrim(coalesce(p_reason, ''))) = 0 then
    raise exception 'A reason is required' using errcode = '22023';
  end if;
  if exists (select 1 from public.ledger_entries r where r.reverses_id = v_orig.id) then
    raise exception 'Already reversed' using errcode = '22023';
  end if;
  select * into v_no, v_code from public.next_ledger_code(v_orig.center_id, 'Reversal');
  insert into public.ledger_entries (center_id, entry_no, entry_code, type, student_id, class_id, branch_id, business_date,
    amount, method, reverses_id, session_id, reason, idempotency_key, entered_by, entered_by_name)
  values (v_orig.center_id, v_no, v_code, 'Reversal', v_orig.student_id, v_orig.class_id, v_orig.branch_id, public.cairo_today(),
    v_orig.amount, v_orig.method, v_orig.id, v_orig.session_id, btrim(p_reason), p_idempotency_key, auth.uid(), public.member_display_name())
  returning * into v_rev;
  return next v_rev;
  if p_corrected_amount is not null then
    if v_orig.type <> 'Payment' or p_corrected_amount <= 0 or p_corrected_amount <> round(p_corrected_amount, 2) then
      raise exception 'A corrected amount applies to payments and must be greater than zero' using errcode = '22023';
    end if;
    select * into v_no, v_code from public.next_ledger_code(v_orig.center_id, 'Payment');
    insert into public.ledger_entries (center_id, entry_no, entry_code, type, student_id, class_id, branch_id, business_date,
      amount, method, status, reference, note, reason, replaces_id, entered_by, entered_by_name)
    values (v_orig.center_id, v_no, v_code, 'Payment', v_orig.student_id, v_orig.class_id, v_orig.branch_id, v_orig.business_date,
      p_corrected_amount, v_orig.method, v_orig.status, v_orig.reference, 'Corrects ' || v_orig.entry_code, btrim(p_reason),
      v_orig.id, auth.uid(), public.member_display_name())
    returning * into v_rep;
    return next v_rep;
  end if;
end;
$$;

-- Sell a prepaid package to an enrolled student under their effective package rule.
create function public.sell_package(p_center uuid, p_student uuid, p_class uuid, p_idempotency_key uuid)
returns public.ledger_entries
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rule record;
  v_row public.ledger_entries;
  v_branch uuid;
  v_no bigint; v_code text;
begin
  perform public.require_role(p_center, array['owner', 'admin', 'accountant', 'front_desk']);
  if p_idempotency_key is not null then
    select * into v_row from public.ledger_entries where center_id = p_center and idempotency_key = p_idempotency_key;
    if found then return v_row; end if;
  end if;
  if not exists (select 1 from public.enrollments e where e.center_id = p_center and e.student_id = p_student
                  and e.class_id = p_class and e.status = 'active') then
    raise exception 'The student is not enrolled in this class' using errcode = '22023';
  end if;
  select * into v_rule from public.effective_rule(p_center, p_student, p_class);
  if v_rule.rule_kind is distinct from 'package' then
    raise exception 'This enrollment is not on a package' using errcode = '22023';
  end if;
  select branch_id into v_branch from public.classes where id = p_class;
  select * into v_no, v_code from public.next_ledger_code(p_center, 'Charge');
  insert into public.ledger_entries (center_id, entry_no, entry_code, type, student_id, class_id, branch_id, business_date,
    amount, package_sessions, note, idempotency_key, entered_by, entered_by_name)
  values (p_center, v_no, v_code, 'Charge', p_student, p_class, v_branch, public.cairo_today(), v_rule.package_price,
    v_rule.package_sessions, 'Package · ' || v_rule.package_sessions || ' sessions', p_idempotency_key, auth.uid(), public.member_display_name())
  returning * into v_row;
  return v_row;
end;
$$;

-- Post the monthly fee for every active monthly-rule enrollment of the center for a month. Idempotent: the
-- unique index on (student, class, month) makes a second run post nothing.
create function public.post_monthly_fees(p_center uuid, p_month date)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_month date := date_trunc('month', p_month)::date;
  v_count integer := 0;
  r record;
  v_no bigint; v_code text;
begin
  perform public.require_role(p_center, array['owner', 'admin', 'accountant']);
  if v_month > date_trunc('month', public.cairo_today())::date then
    raise exception 'Fees can be posted up to the current month' using errcode = '22023';
  end if;
  for r in
    select e.student_id, e.class_id, c.branch_id, rule.fee
      from public.enrollments e
      join public.classes c on c.id = e.class_id
      join public.students s on s.id = e.student_id
      cross join lateral public.effective_rule(p_center, e.student_id, e.class_id) rule
     where e.center_id = p_center and e.status = 'active' and c.active and s.status = 'Active'
       and e.started_on <= (v_month + interval '1 month - 1 day')::date
       and rule.rule_kind = 'monthly' and rule.fee > 0
       and not exists (select 1 from public.ledger_entries x where x.center_id = p_center and x.student_id = e.student_id
                        and x.class_id = e.class_id and x.billing_month = v_month)
  loop
    select * into v_no, v_code from public.next_ledger_code(p_center, 'Charge');
    insert into public.ledger_entries (center_id, entry_no, entry_code, type, student_id, class_id, branch_id, business_date,
      amount, billing_month, note, entered_by, entered_by_name)
    values (p_center, v_no, v_code, 'Charge', r.student_id, r.class_id, r.branch_id, v_month,
      r.fee, v_month, 'Monthly fee · ' || to_char(v_month, 'YYYY-MM'), auth.uid(), public.member_display_name())
    on conflict do nothing;
    if found then v_count := v_count + 1; end if;
  end loop;
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------
-- Attendance writes
-- ---------------------------------------------------------------------------
create function public.ensure_session(p_center uuid, p_class uuid, p_date date)
returns public.attendance_sessions
language plpgsql
security definer
set search_path = public
as $$
declare
  v_s public.attendance_sessions;
begin
  if p_date is null or p_date > public.cairo_today() then
    raise exception 'Choose a session date that is not in the future' using errcode = '22023';
  end if;
  insert into public.attendance_sessions (center_id, class_id, session_date) values (p_center, p_class, p_date)
  on conflict (class_id, session_date) do nothing;
  select * into v_s from public.attendance_sessions where class_id = p_class and session_date = p_date for update;
  if v_s.center_id <> p_center then
    raise exception 'Class not found' using errcode = '42501';
  end if;
  return v_s;
end;
$$;

-- Set (or clear, with p_status null) one mark of an open session.
create function public.set_mark(p_center uuid, p_class uuid, p_date date, p_student uuid, p_status text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_s public.attendance_sessions;
begin
  perform public.require_role(p_center, array['owner', 'admin', 'front_desk', 'teacher']);
  v_s := public.ensure_session(p_center, p_class, p_date);
  if v_s.finalized_at is not null then
    raise exception 'This session is finalized; change a mark with a reason' using errcode = '42501';
  end if;
  if p_status is null then
    delete from public.attendance_marks where session_id = v_s.id and student_id = p_student;
  else
    insert into public.attendance_marks (center_id, session_id, student_id, status, marked_by)
    values (p_center, v_s.id, p_student, p_status, auth.uid())
    on conflict (session_id, student_id) do update set status = excluded.status, marked_by = excluded.marked_by, marked_at = now();
  end if;
end;
$$;

-- Finalize a session: one linked posting per billable enrolled student, at most once. Safe to call twice and
-- from two devices at once: the session row lock serializes callers and the unique index forbids a second
-- posting. Returns the number of entries created by this call.
create function public.finalize_session(p_center uuid, p_class uuid, p_date date)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_s public.attendance_sessions;
  v_branch uuid;
  v_count integer := 0;
  r record;
  o record;
  v_no bigint; v_code text;
begin
  perform public.require_role(p_center, array['owner', 'admin', 'front_desk', 'teacher']);
  v_s := public.ensure_session(p_center, p_class, p_date);  -- locks the session row
  if v_s.finalized_at is not null then
    return 0;
  end if;
  select branch_id into v_branch from public.classes where id = p_class;
  for r in
    select e.student_id, m.status, rule.*
      from public.enrollments e
      join public.students s on s.id = e.student_id
      left join public.attendance_marks m on m.session_id = v_s.id and m.student_id = e.student_id
      cross join lateral public.effective_rule(p_center, e.student_id, p_class) rule
     where e.center_id = p_center and e.class_id = p_class and s.status = 'Active'
       and e.started_on <= p_date and (e.ended_on is null or e.ended_on >= p_date)
     order by s.student_code
  loop
    select * into o from public.session_outcome(r.status, r.rule_kind, r.session_rate, r.charge_no_show,
      r.package_sessions, r.package_price, r.count_no_show,
      case when r.rule_kind = 'package' then public.package_remaining(p_center, r.student_id, p_class) else 0 end);
    continue when o.o_kind = 'none';
    select * into v_no, v_code from public.next_ledger_code(p_center, case when o.o_kind = 'charge' then 'Charge' else 'PackageUse' end);
    insert into public.ledger_entries (center_id, entry_no, entry_code, type, student_id, class_id, branch_id, business_date,
      amount, session_id, session_posting, note, entered_by, entered_by_name)
    values (p_center, v_no, v_code, case when o.o_kind = 'charge' then 'Charge' else 'PackageUse' end, r.student_id, p_class,
      v_branch, p_date, case when o.o_kind = 'charge' then o.o_amount else 0 end, v_s.id, true,
      'Session ' || p_date, auth.uid(), public.member_display_name());
    v_count := v_count + 1;
  end loop;
  update public.attendance_sessions set finalized_at = now(), finalized_by = auth.uid() where id = v_s.id;
  return v_count;
end;
$$;

-- Change a mark after finalization: reverse the linked posting (if any) and post the new outcome (if any),
-- both dated today, only when the billing effect changes. Always recorded in attendance_amendments.
create function public.amend_mark(p_center uuid, p_class uuid, p_date date, p_student uuid, p_to text, p_reason text)
returns public.attendance_amendments
language plpgsql
security definer
set search_path = public
as $$
declare
  v_s public.attendance_sessions;
  v_from text;
  v_existing public.ledger_entries;
  v_rule record;
  o record;
  v_rev uuid; v_new uuid;
  v_branch uuid;
  v_no bigint; v_code text;
  v_audit public.attendance_amendments;
begin
  perform public.require_role(p_center, array['owner', 'admin', 'front_desk']);
  if char_length(btrim(coalesce(p_reason, ''))) = 0 then
    raise exception 'A reason is required' using errcode = '22023';
  end if;
  select * into v_s from public.attendance_sessions where center_id = p_center and class_id = p_class and session_date = p_date for update;
  if v_s.id is null or v_s.finalized_at is null then
    raise exception 'Session is not finalized' using errcode = '22023';
  end if;
  select status into v_from from public.attendance_marks where session_id = v_s.id and student_id = p_student;
  if v_from is not distinct from p_to then
    raise exception 'Status is unchanged' using errcode = '22023';
  end if;
  -- The live linked entry: the latest unreversed Charge or PackageUse of this session for the student.
  select * into v_existing from public.ledger_entries e
   where e.session_id = v_s.id and e.student_id = p_student and e.type in ('Charge', 'PackageUse')
     and not exists (select 1 from public.ledger_entries r where r.reverses_id = e.id)
   order by e.entry_no desc limit 1;
  select * into v_rule from public.effective_rule(p_center, p_student, p_class);
  select * into o from public.session_outcome(p_to, v_rule.rule_kind, v_rule.session_rate, v_rule.charge_no_show,
    v_rule.package_sessions, v_rule.package_price, v_rule.count_no_show,
    case when v_rule.rule_kind = 'package'
      then public.package_remaining(p_center, p_student, p_class) + case when v_existing.type = 'PackageUse' then 1 else 0 end
      else 0 end);
  select branch_id into v_branch from public.classes where id = p_class;
  if not ((v_existing.id is not null and ((o.o_kind = 'charge' and v_existing.type = 'Charge' and v_existing.amount = o.o_amount)
                                          or (o.o_kind = 'package_use' and v_existing.type = 'PackageUse')))
          or (v_existing.id is null and o.o_kind = 'none')) then
    if v_existing.id is not null then
      select * into v_no, v_code from public.next_ledger_code(p_center, 'Reversal');
      insert into public.ledger_entries (center_id, entry_no, entry_code, type, student_id, class_id, branch_id, business_date,
        amount, reverses_id, session_id, reason, entered_by, entered_by_name)
      values (p_center, v_no, v_code, 'Reversal', p_student, p_class, v_branch, public.cairo_today(), v_existing.amount,
        v_existing.id, v_s.id, btrim(p_reason) || ' (attendance ' || coalesce(v_from, 'unmarked') || ' → ' || coalesce(p_to, 'unmarked') || ')',
        auth.uid(), public.member_display_name())
      returning id into v_rev;
    end if;
    if o.o_kind <> 'none' then
      select * into v_no, v_code from public.next_ledger_code(p_center, case when o.o_kind = 'charge' then 'Charge' else 'PackageUse' end);
      insert into public.ledger_entries (center_id, entry_no, entry_code, type, student_id, class_id, branch_id, business_date,
        amount, session_id, reason, note, entered_by, entered_by_name)
      values (p_center, v_no, v_code, case when o.o_kind = 'charge' then 'Charge' else 'PackageUse' end, p_student, p_class, v_branch,
        public.cairo_today(), case when o.o_kind = 'charge' then o.o_amount else 0 end, v_s.id, btrim(p_reason),
        'Adjustment · session ' || p_date || ' · ' || coalesce(v_from, 'unmarked') || ' → ' || coalesce(p_to, 'unmarked'),
        auth.uid(), public.member_display_name())
      returning id into v_new;
    end if;
  end if;
  perform set_config('markazly.amending', 'on', true);
  if p_to is null then
    delete from public.attendance_marks where session_id = v_s.id and student_id = p_student;
  else
    insert into public.attendance_marks (center_id, session_id, student_id, status, marked_by)
    values (p_center, v_s.id, p_student, p_to, auth.uid())
    on conflict (session_id, student_id) do update set status = excluded.status, marked_by = excluded.marked_by, marked_at = now();
  end if;
  perform set_config('markazly.amending', 'off', true);
  insert into public.attendance_amendments (center_id, session_id, student_id, from_status, to_status, reason, reversal_id, created_id)
  values (p_center, v_s.id, p_student, v_from, p_to, btrim(p_reason), v_rev, v_new)
  returning * into v_audit;
  return v_audit;
end;
$$;

-- ---------------------------------------------------------------------------
-- SQL aggregation (security invoker: RLS on ledger_entries applies to the caller)
-- ---------------------------------------------------------------------------
-- Every money effect on its business date: counted entries on their own date, and each reversal as the
-- negative of what it reverses on the reversal's date. Pending payments and package uses have no effect.
create view public.ledger_effects with (security_invoker = true) as
  select e.center_id, e.student_id, e.branch_id, e.class_id, e.business_date, e.type, e.method, e.amount as amount, e.id as entry_id
    from public.ledger_entries e
   where e.type in ('Charge', 'Payment', 'Refund', 'Discount') and e.status = 'Completed'
  union all
  select r.center_id, o.student_id, o.branch_id, o.class_id, r.business_date, o.type, o.method, -o.amount, r.id
    from public.ledger_entries r
    join public.ledger_entries o on o.id = r.reverses_id
   where r.type = 'Reversal' and o.type in ('Charge', 'Payment', 'Refund', 'Discount') and o.status = 'Completed';

-- Balance per student as of a date (positive = owes, negative = prepaid credit).
create function public.student_balances(p_center uuid, p_as_of date, p_branch uuid default null)
returns table (student_id uuid, balance numeric)
language sql
stable
security invoker
set search_path = public
as $$
  select x.student_id,
         sum(case when x.type in ('Charge', 'Refund') then x.amount else -x.amount end)::numeric(14, 2)
    from public.ledger_effects x
   where x.center_id = p_center and x.business_date <= p_as_of and (p_branch is null or x.branch_id = p_branch)
   group by x.student_id
$$;

-- Period metrics (mirrors computeMetrics in src/lib/ledger.ts, with period-correct reversals).
create function public.period_metrics(p_center uuid, p_from date, p_to date, p_branch uuid default null)
returns table (
  billed numeric, discounts numeric, net_billed numeric, gross_collections numeric, refunds numeric,
  net_collections numeric, pending numeric, pending_count integer, outstanding numeric, prepaid numeric,
  students_owing integer)
language sql
stable
security invoker
set search_path = public
as $$
  with p as (
    select * from public.ledger_effects x
     where x.center_id = p_center and x.business_date between p_from and p_to and (p_branch is null or x.branch_id = p_branch)
  ), b as (
    select balance from public.student_balances(p_center, p_to, p_branch)
  ), pend as (
    select e.amount from public.ledger_entries e
     where e.center_id = p_center and e.type = 'Payment' and e.status = 'Pending'
       and e.business_date between p_from and p_to and (p_branch is null or e.branch_id = p_branch)
       and not exists (select 1 from public.ledger_entries r where r.reverses_id = e.id)
  )
  select
    coalesce((select sum(amount) from p where type = 'Charge'), 0),
    coalesce((select sum(amount) from p where type = 'Discount'), 0),
    coalesce((select sum(amount) from p where type = 'Charge'), 0) - coalesce((select sum(amount) from p where type = 'Discount'), 0),
    coalesce((select sum(amount) from p where type = 'Payment'), 0),
    coalesce((select sum(amount) from p where type = 'Refund'), 0),
    coalesce((select sum(amount) from p where type = 'Payment'), 0) - coalesce((select sum(amount) from p where type = 'Refund'), 0),
    coalesce((select sum(amount) from pend), 0),
    (select count(*)::integer from pend),
    coalesce((select sum(balance) from b where balance > 0), 0),
    coalesce((select -sum(balance) from b where balance < 0), 0),
    (select count(*)::integer from b where balance > 0)
$$;

-- ---------------------------------------------------------------------------
-- RLS and privileges
-- ---------------------------------------------------------------------------
alter table public.ledger_entries enable row level security;
alter table public.attendance_sessions enable row level security;
alter table public.attendance_marks enable row level security;
alter table public.attendance_amendments enable row level security;

-- Money is visible to the roles that handle it; teachers see attendance only.
create policy ledger_entries_select on public.ledger_entries for select to authenticated
  using (public.has_center_role(center_id, array['owner', 'admin', 'accountant', 'front_desk']));
create policy attendance_sessions_select on public.attendance_sessions for select to authenticated
  using (public.is_center_member(center_id));
create policy attendance_marks_select on public.attendance_marks for select to authenticated
  using (public.is_center_member(center_id));
create policy attendance_amendments_select on public.attendance_amendments for select to authenticated
  using (public.has_center_role(center_id, array['owner', 'admin', 'accountant', 'front_desk']));

-- Reads only; every write goes through the functions above.
revoke all on table public.ledger_entries, public.attendance_sessions, public.attendance_marks, public.attendance_amendments
  from public, anon, authenticated;
grant select on table public.ledger_entries, public.attendance_sessions, public.attendance_marks, public.attendance_amendments
  to authenticated;
revoke all on public.ledger_effects from public, anon, authenticated;
grant select on public.ledger_effects to authenticated;

revoke all on function public.ledger_entries_immutable() from public, anon, authenticated;
revoke all on function public.attendance_marks_guard() from public, anon, authenticated;
revoke all on function public.next_ledger_code(uuid, text) from public, anon, authenticated;
revoke all on function public.member_display_name() from public, anon, authenticated;
revoke all on function public.package_remaining(uuid, uuid, uuid) from public, anon;
revoke all on function public.effective_rule(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.require_role(uuid, text[]) from public, anon, authenticated;
revoke all on function public.ensure_session(uuid, uuid, date) from public, anon, authenticated;
revoke all on function public.session_outcome(text, text, numeric, boolean, integer, numeric, boolean, integer) from public, anon;

grant execute on function public.package_remaining(uuid, uuid, uuid) to authenticated;
grant execute on function public.session_outcome(text, text, numeric, boolean, integer, numeric, boolean, integer) to authenticated;
do $$
declare f text;
begin
  foreach f in array array[
    'record_payment(uuid, uuid, uuid, uuid, date, numeric, text, text, text, text, uuid)',
    'record_adjustment(uuid, text, uuid, uuid, uuid, date, numeric, text, text, uuid)',
    'confirm_payment(uuid)',
    'reverse_entry(uuid, text, numeric, uuid)',
    'sell_package(uuid, uuid, uuid, uuid)',
    'post_monthly_fees(uuid, date)',
    'set_mark(uuid, uuid, date, uuid, text)',
    'finalize_session(uuid, uuid, date)',
    'amend_mark(uuid, uuid, date, uuid, text, text)',
    'student_balances(uuid, date, uuid)',
    'period_metrics(uuid, date, date, uuid)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
