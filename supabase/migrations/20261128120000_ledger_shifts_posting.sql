-- The ledger: one append-only table for every money event, cash shifts, and the functions that post
-- attendance, monthly fees and packages to it.
--
-- Append-only, enforced in the database:
--   * no UPDATE or DELETE privilege and no UPDATE/DELETE policy for any API role;
--   * a trigger rejects UPDATE, DELETE and TRUNCATE for everyone, the table owner included.
-- Corrections are reversal entries (reverses_entry_id + reason), at most one per entry, for the full amount.
-- A reversal takes effect on its own business date, so closed months never change.
-- Clients may supply the entry id (uuid): retrying the same insert can never create a second entry.

alter table public.centers add column next_entry_number bigint not null default 1 check (next_entry_number > 0);

-- ---------------------------------------------------------------------------
-- Shifts (a front-desk cash drawer session)
-- ---------------------------------------------------------------------------
create table public.shifts (
  id uuid primary key default gen_random_uuid(),
  center_id uuid not null references public.centers (id),
  branch_id uuid not null,
  opened_by uuid not null default auth.uid() references auth.users (id),
  opened_at timestamptz not null default now(),
  closed_at timestamptz,
  counted_cash_piastres bigint check (counted_cash_piastres is null or counted_cash_piastres >= 0),
  -- Computed from the ledger when the shift closes: cash in − cash out recorded in this shift.
  expected_cash_piastres bigint,
  note text check (note is null or char_length(note) <= 300),
  unique (id, center_id),
  foreign key (branch_id, center_id) references public.branches (id, center_id),
  check ((closed_at is null) = (counted_cash_piastres is null)),
  check ((closed_at is null) = (expected_cash_piastres is null))
);
-- One open shift per person per center.
create unique index shifts_one_open_idx on public.shifts (center_id, opened_by) where closed_at is null;

create function public.is_my_open_shift(p_shift uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.shifts s where s.id = p_shift and s.opened_by = auth.uid() and s.closed_at is null);
$$;

-- ---------------------------------------------------------------------------
-- Ledger entries
-- ---------------------------------------------------------------------------
create table public.ledger_entries (
  id uuid primary key default gen_random_uuid(),
  -- No cascade: a center that has money history cannot be deleted.
  center_id uuid not null references public.centers (id),
  -- INV-<n> for invoices, TX-<n> otherwise; one counter per center.
  entry_code text not null,
  type text not null check (type in ('invoice', 'payment', 'reversal', 'refund', 'discount', 'package_use', 'teacher_payout')),
  student_id uuid,
  teacher_id uuid,
  class_id uuid,
  session_id uuid,
  shift_id uuid,
  branch_id uuid not null,
  business_date date not null default public.cairo_today(),
  amount_piastres bigint not null check (amount_piastres >= 0),
  method text check (method is null or method in ('cash', 'instapay', 'wallet', 'fawry', 'bank')),
  reference text check (reference is null or char_length(reference) <= 60),
  note text check (note is null or char_length(note) <= 300),
  reason text check (reason is null or char_length(reason) <= 300),
  reverses_entry_id uuid,
  -- On a package invoice: prepaid sessions bought.
  package_sessions integer check (package_sessions is null or package_sessions between 1 and 200),
  -- On a monthly-fee invoice: the month billed (first day). One per student, class and month.
  billing_month date check (billing_month is null or extract(day from billing_month) = 1),
  -- On a teacher payout: the month it pays for (first day).
  payout_month date check (payout_month is null or extract(day from payout_month) = 1),
  -- True for the one entry an approval posts per (session, student).
  session_posting boolean not null default false,
  -- On an invoice: a session charged at the package's per-session price because the package was used up.
  package_overage boolean not null default false,
  -- Null only for entries posted by the system (scheduled monthly invoices, seed data).
  created_by uuid default auth.uid() references auth.users (id),
  created_by_name text not null default '' check (char_length(created_by_name) <= 120),
  created_at timestamptz not null default now(),
  unique (center_id, entry_code),
  unique (id, center_id),
  foreign key (student_id, center_id) references public.students (id, center_id),
  foreign key (teacher_id, center_id) references public.teachers (id, center_id),
  foreign key (class_id, center_id) references public.classes (id, center_id),
  foreign key (session_id, center_id) references public.sessions (id, center_id),
  foreign key (shift_id, center_id) references public.shifts (id, center_id),
  foreign key (branch_id, center_id) references public.branches (id, center_id),
  foreign key (reverses_entry_id, center_id) references public.ledger_entries (id, center_id),
  check ((type = 'reversal') = (reverses_entry_id is not null)),
  check (type in ('package_use', 'reversal') or amount_piastres > 0),
  check (type <> 'package_use' or amount_piastres = 0),
  check (type not in ('payment', 'refund', 'teacher_payout') or method is not null),
  check (type not in ('refund', 'discount', 'reversal') or char_length(btrim(coalesce(reason, ''))) > 0),
  -- Student money has a student; a teacher payout has a teacher and no student. Reversals copy the original.
  check (type = 'reversal' or (type = 'teacher_payout') = (student_id is null)),
  check (type <> 'teacher_payout' or (teacher_id is not null and payout_month is not null)),
  check (type in ('teacher_payout', 'reversal') or teacher_id is null),
  check (package_sessions is null or type = 'invoice'),
  check (billing_month is null or type = 'invoice'),
  check (payout_month is null or type = 'teacher_payout'),
  check (not session_posting or (session_id is not null and type in ('invoice', 'package_use'))),
  check (not package_overage or (type = 'invoice' and session_id is not null))
);
create unique index ledger_reversed_once_idx on public.ledger_entries (reverses_entry_id) where reverses_entry_id is not null;
create unique index ledger_session_posting_idx on public.ledger_entries (session_id, student_id) where session_posting;
create unique index ledger_monthly_fee_idx on public.ledger_entries (center_id, student_id, class_id, billing_month)
  where billing_month is not null;
create index ledger_center_date_idx on public.ledger_entries (center_id, business_date);
create index ledger_student_idx on public.ledger_entries (center_id, student_id);
create index ledger_shift_idx on public.ledger_entries (shift_id) where shift_id is not null;

-- Display name for "who did it" (auth metadata name, else email).
create function public.member_display_name(p_user uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select left(coalesce(nullif(btrim(u.raw_user_meta_data ->> 'full_name'), ''),
                       nullif(btrim(u.raw_user_meta_data ->> 'name'), ''),
                       u.email, ''), 120)
    from auth.users u where u.id = p_user;
$$;

-- Validates and completes every new entry, whoever inserts it.
create function public.ledger_entries_prepare()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_original public.ledger_entries%rowtype;
  v_no bigint;
begin
  if new.business_date > public.cairo_today() then
    raise exception 'An entry cannot be dated in the future' using errcode = '22023';
  end if;

  if new.type = 'reversal' then
    select * into v_original from public.ledger_entries
     where id = new.reverses_entry_id and center_id = new.center_id;
    if v_original.id is null then
      raise exception 'The entry to reverse was not found' using errcode = '23503';
    end if;
    if v_original.type = 'reversal' then
      raise exception 'A reversal cannot be reversed; record a new entry instead' using errcode = '23514';
    end if;
    -- (Re-inserting the same reversal, e.g. a retried request, is left to the primary key.)
    if exists (select 1 from public.ledger_entries r where r.reverses_entry_id = v_original.id and r.id <> new.id) then
      raise exception 'This entry is already reversed' using errcode = '23505';
    end if;
    if new.business_date < v_original.business_date then
      raise exception 'A reversal cannot be dated before the entry it reverses' using errcode = '22023';
    end if;
    -- A reversal always cancels the whole original and inherits what it is about.
    new.amount_piastres := v_original.amount_piastres;
    new.student_id := v_original.student_id;
    new.teacher_id := v_original.teacher_id;
    new.class_id := v_original.class_id;
    new.branch_id := v_original.branch_id;
    new.method := v_original.method;
    new.session_id := v_original.session_id;
  end if;

  if new.shift_id is not null and not exists (
    select 1 from public.shifts s where s.id = new.shift_id and s.center_id = new.center_id and s.closed_at is null
  ) then
    raise exception 'Entries can only be added to an open shift' using errcode = '23514';
  end if;

  if new.entry_code is null then
    update public.centers set next_entry_number = next_entry_number + 1
     where id = new.center_id
     returning next_entry_number - 1 into v_no;
    if v_no is null then
      raise exception 'Unknown center' using errcode = '23503';
    end if;
    new.entry_code := case when new.type = 'invoice' then 'INV-' else 'TX-' end || v_no;
  else
    update public.centers
       set next_entry_number = greatest(next_entry_number, substring(new.entry_code from '[0-9]+$')::bigint + 1)
     where id = new.center_id;
  end if;

  if new.created_by_name = '' then
    new.created_by_name := coalesce(public.member_display_name(new.created_by), 'System');
  end if;
  return new;
end;
$$;
create trigger ledger_entries_prepare before insert on public.ledger_entries
  for each row execute function public.ledger_entries_prepare();

-- Append-only for everyone, including the table owner and functions running as it.
create function public.ledger_entries_immutable()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  raise exception 'Ledger entries are append-only; record a reversal instead' using errcode = '42501';
end;
$$;
create trigger ledger_entries_no_update before update or delete on public.ledger_entries
  for each row execute function public.ledger_entries_immutable();
create trigger ledger_entries_no_truncate before truncate on public.ledger_entries
  for each statement execute function public.ledger_entries_immutable();

-- Who may reverse an entry: owner and accountant any entry they can see; front desk only a payment they
-- recorded themselves in the shift they still have open (the 10-second Undo).
create function public.can_reverse(p_entry uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.ledger_entries e
     where e.id = p_entry
       and (public.has_center_role(e.center_id, array['owner', 'accountant'])
            or (public.has_center_role(e.center_id, array['front_desk'])
                and e.type = 'payment' and e.created_by = auth.uid() and public.is_my_open_shift(e.shift_id)))
  );
$$;

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------
alter table public.shifts enable row level security;
alter table public.ledger_entries enable row level security;

create policy shifts_select on public.shifts for select to authenticated
  using (public.has_center_role(center_id, array['owner', 'accountant'])
         or (opened_by = auth.uid() and public.has_center_role(center_id, array['front_desk'])));
create policy shifts_insert on public.shifts for insert to authenticated
  with check (opened_by = auth.uid() and public.has_center_role(center_id, array['owner', 'accountant', 'front_desk']));

-- Read: owner and accountant everything; front desk all student money but no teacher payouts; a teacher only
-- their own payouts (their statement). Assistants read no ledger rows (see student_payment_status).
create policy ledger_select on public.ledger_entries for select to authenticated
  using (public.has_center_role(center_id, array['owner', 'accountant'])
         or (teacher_id is null and public.has_center_role(center_id, array['front_desk']))
         or (teacher_id is not null and student_id is null and public.is_my_teacher(teacher_id)));

-- Insert: always as yourself, never a session posting (only approval does that), never a package use.
create policy ledger_insert on public.ledger_entries for insert to authenticated
  with check (
    created_by = auth.uid()
    and not session_posting
    and (
      (type = 'payment' and (public.has_center_role(center_id, array['owner', 'accountant'])
                             or (public.has_center_role(center_id, array['front_desk']) and public.is_my_open_shift(shift_id))))
      or (type in ('invoice', 'refund', 'discount', 'teacher_payout') and public.has_center_role(center_id, array['owner', 'accountant']))
      or (type = 'reversal' and public.can_reverse(reverses_entry_id)
          and (public.has_center_role(center_id, array['owner', 'accountant']) or public.is_my_open_shift(shift_id)))
    )
  );
-- No UPDATE or DELETE policy exists, and no API role has those privileges.

revoke all on table public.shifts, public.ledger_entries from public, anon, authenticated;
grant select on table public.shifts, public.ledger_entries to authenticated;
grant insert (id, center_id, branch_id, note) on table public.shifts to authenticated;
grant insert (id, center_id, type, student_id, teacher_id, class_id, branch_id, business_date, amount_piastres, method, reference,
  note, reason, reverses_entry_id, shift_id, package_sessions, billing_month, payout_month)
  on table public.ledger_entries to authenticated;

-- ---------------------------------------------------------------------------
-- Billing (mirrors sessionOutcome in src/lib/billing.ts)
-- ---------------------------------------------------------------------------
create type public.billing_rule as (
  kind text, fee_piastres bigint, session_rate_piastres bigint, charge_no_show boolean,
  package_sessions integer, package_price_piastres bigint, count_no_show boolean
);

-- The enrollment's override, else its class's rule.
create function public.effective_rule(p_enrollment uuid)
returns public.billing_rule
language sql
stable
security definer
set search_path = public
as $$
  select case when e.rule_kind is not null
              then row(e.rule_kind, e.fee_piastres, e.session_rate_piastres, coalesce(e.charge_no_show, false), e.package_sessions,
                       e.package_price_piastres, coalesce(e.count_no_show, false))::public.billing_rule
              else row(c.rule_kind, c.fee_piastres, c.session_rate_piastres, c.charge_no_show, c.package_sessions, c.package_price_piastres,
                       c.count_no_show)::public.billing_rule end
    from public.enrollments e join public.classes c on c.id = e.class_id
   where e.id = p_enrollment;
$$;

-- Prepaid sessions left for a student in a class: bought on non-reversed invoices minus non-reversed uses.
create function public.package_remaining(p_student uuid, p_class uuid)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(sum(case when e.type = 'invoice' then e.package_sessions else -1 end), 0)::integer
    from public.ledger_entries e
   where e.student_id = p_student and e.class_id = p_class
     and ((e.type = 'invoice' and e.package_sessions is not null) or e.type = 'package_use')
     and not exists (select 1 from public.ledger_entries r where r.reverses_entry_id = e.id);
$$;

-- Sessions already charged at the package's per-session price (package used up), non-reversed.
create function public.package_overage_count(p_student uuid, p_class uuid)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select count(*)::integer
    from public.ledger_entries e
   where e.student_id = p_student and e.class_id = p_class and e.package_overage
     and not exists (select 1 from public.ledger_entries r where r.reverses_entry_id = e.id);
$$;

-- The k-th (0-based) session charged at a package's per-session price. Every run of n such sessions adds up
-- exactly to the package price: each is floor(price / n) piastres and the n-th takes the remainder.
-- Mirrors packageSessionPiastres() in src/lib/billing.ts.
create function public.package_session_piastres(p_price bigint, p_sessions integer, p_index integer)
returns bigint
language sql
immutable
set search_path = public
as $$
  select case when p_index % p_sessions = p_sessions - 1
              then p_price - (p_price / p_sessions) * (p_sessions - 1)
              else p_price / p_sessions end;
$$;

-- What a mark bills: kind 'none' | 'invoice' (amount) | 'package_use'. Mirrors sessionOutcome in src/lib/billing.ts.
-- monthly: nothing per session. excused: nothing. per_session: present charges the rate; absent only if
-- charge_no_show. package: present (or absent with count_no_show) uses a session; with none left it is charged
-- at the package's per-session price (package_session_piastres), flagged as an overage.
create function public.session_outcome(p_rule public.billing_rule, p_status text, p_remaining integer,
  p_overage_count integer, out kind text, out amount_piastres bigint, out overage boolean)
language plpgsql
immutable
set search_path = public
as $$
begin
  kind := 'none';
  amount_piastres := 0;
  overage := false;
  if p_status is null or p_rule.kind = 'monthly' or p_status = 'excused' then
    return;
  end if;
  if p_rule.kind = 'per_session' then
    if p_status = 'present' or p_rule.charge_no_show then
      kind := 'invoice';
      amount_piastres := p_rule.session_rate_piastres;
    end if;
    return;
  end if;
  if p_status = 'present' or p_rule.count_no_show then
    if p_remaining > 0 then
      kind := 'package_use';
    else
      kind := 'invoice';
      overage := true;
      amount_piastres := public.package_session_piastres(p_rule.package_price_piastres, p_rule.package_sessions,
                                                        p_overage_count);
    end if;
  end if;
end;
$$;

-- Posts one mark (internal). Makeups bill like a normal session under the student's own enrollment.
create function public.post_mark(p_session public.sessions, p_mark public.attendance, p_date date, p_posting boolean,
  p_note text, p_reason text, p_extra_remaining integer default 0)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_enrollment public.enrollments%rowtype;
  v_branch uuid;
  v_rule public.billing_rule;
  v_out record;
  v_id uuid;
begin
  select * into v_enrollment from public.enrollments where id = p_mark.enrollment_id;
  select branch_id into v_branch from public.classes where id = v_enrollment.class_id;
  v_rule := public.effective_rule(v_enrollment.id);
  select * into v_out from public.session_outcome(v_rule, p_mark.status,
    case when v_rule.kind = 'package'
         then public.package_remaining(p_mark.student_id, v_enrollment.class_id) + p_extra_remaining else 0 end,
    public.package_overage_count(p_mark.student_id, v_enrollment.class_id));
  if v_out.kind = 'none' then
    return null;
  end if;
  insert into public.ledger_entries (center_id, type, student_id, class_id, session_id, branch_id, business_date,
    amount_piastres, note, reason, session_posting, package_overage)
  values (p_session.center_id, v_out.kind, p_mark.student_id, v_enrollment.class_id, p_session.id, v_branch, p_date,
    v_out.amount_piastres, p_note, p_reason, p_posting, v_out.overage)
  returning id into v_id;
  return v_id;
end;
$$;

-- Approves a draft session: posts each mark once (invoice or package use), in student-code order, then locks it.
-- Unmarked students are not billed. Returns the number of entries posted.
create function public.approve_session(p_session uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_session public.sessions%rowtype;
  v_mark public.attendance%rowtype;
  v_count integer := 0;
begin
  select * into v_session from public.sessions where id = p_session for update;
  if v_session.id is null
     or not public.can_mark_session(v_session.class_id, v_session.session_date, v_session.teacher_id) then
    raise exception 'Session not found' using errcode = '42501';
  end if;
  if v_session.status = 'approved' then
    raise exception 'This session is already approved' using errcode = '55000';
  end if;
  for v_mark in
    select a.* from public.attendance a join public.students s on s.id = a.student_id
     where a.session_id = p_session order by s.student_code
  loop
    if public.post_mark(v_session, v_mark, v_session.session_date, true,
                        'Session ' || v_session.session_date, null) is not null then
      v_count := v_count + 1;
    end if;
  end loop;
  update public.sessions set status = 'approved', approved_at = now(), approved_by = auth.uid() where id = p_session;
  return v_count;
end;
$$;

-- Audit of every change to an approved session.
create table public.attendance_amendments (
  id uuid primary key default gen_random_uuid(),
  center_id uuid not null references public.centers (id),
  session_id uuid not null,
  student_id uuid not null,
  from_status text,
  to_status text not null,
  reason text not null check (char_length(btrim(reason)) between 1 and 300),
  reversal_id uuid references public.ledger_entries (id),
  created_entry_id uuid references public.ledger_entries (id),
  amended_by uuid default auth.uid() references auth.users (id),
  amended_at timestamptz not null default now(),
  foreign key (session_id, center_id) references public.sessions (id, center_id)
);

-- Changes a mark on an approved session (owner, accountant, or front desk on the day). Never edits money:
-- reverses the linked entry and posts the new outcome, dated today, only when the billing effect changes.
create function public.amend_attendance(p_session uuid, p_student uuid, p_status text, p_reason text,
  p_enrollment uuid default null)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_session public.sessions%rowtype;
  v_mark public.attendance%rowtype;
  v_from text;
  v_linked public.ledger_entries%rowtype;
  v_rule public.billing_rule;
  v_out record;
  v_enrollment public.enrollments%rowtype;
  v_reversal uuid;
  v_created uuid;
  v_audit uuid;
begin
  if char_length(btrim(coalesce(p_reason, ''))) = 0 then
    raise exception 'A reason is required' using errcode = '22023';
  end if;
  if p_status not in ('present', 'absent', 'excused') then
    raise exception 'Unknown attendance status' using errcode = '22023';
  end if;
  select * into v_session from public.sessions where id = p_session for update;
  if v_session.id is null
     or not (public.has_center_role(v_session.center_id, array['owner', 'accountant'])
             or (public.has_center_role(v_session.center_id, array['front_desk']) and v_session.session_date = public.cairo_today())) then
    raise exception 'Session not found' using errcode = '42501';
  end if;
  if v_session.status <> 'approved' then
    raise exception 'This session is not approved; mark attendance directly' using errcode = '55000';
  end if;

  perform set_config('markazly.amending', 'on', true);
  select * into v_mark from public.attendance where session_id = p_session and student_id = p_student;
  v_from := v_mark.status;
  if v_from = p_status then
    raise exception 'The status is unchanged' using errcode = '22023';
  end if;
  if v_mark.id is null then
    insert into public.attendance (center_id, session_id, student_id, enrollment_id, status, marked_by)
    values (v_session.center_id, p_session, p_student, p_enrollment, p_status, auth.uid())
    returning * into v_mark;
  else
    update public.attendance set status = p_status, marked_by = auth.uid(), marked_at = now()
     where id = v_mark.id returning * into v_mark;
  end if;

  select e.* into v_linked from public.ledger_entries e
   where e.session_id = p_session and e.student_id = p_student and e.type in ('invoice', 'package_use')
     and not exists (select 1 from public.ledger_entries r where r.reverses_entry_id = e.id)
   order by e.created_at desc limit 1;

  select * into v_enrollment from public.enrollments where id = v_mark.enrollment_id;
  v_rule := public.effective_rule(v_enrollment.id);
  select * into v_out from public.session_outcome(v_rule, p_status,
    case when v_rule.kind = 'package'
         then public.package_remaining(p_student, v_enrollment.class_id) + case when v_linked.type = 'package_use' then 1 else 0 end
         else 0 end,
    public.package_overage_count(p_student, v_enrollment.class_id) - case when v_linked.package_overage then 1 else 0 end);

  if not ((v_linked.id is null and v_out.kind = 'none')
          or (v_linked.type = 'package_use' and v_out.kind = 'package_use')
          or (v_linked.type = 'invoice' and v_out.kind = 'invoice' and v_linked.amount_piastres = v_out.amount_piastres)) then
    if v_linked.id is not null then
      insert into public.ledger_entries (center_id, type, branch_id, business_date, reverses_entry_id, reason)
      values (v_session.center_id, 'reversal', v_linked.branch_id, public.cairo_today(), v_linked.id,
              btrim(p_reason) || ' (attendance ' || coalesce(v_from, 'unmarked') || ' → ' || p_status || ')')
      returning id into v_reversal;
    end if;
    v_created := public.post_mark(v_session, v_mark, public.cairo_today(), false,
      'Adjustment · session ' || v_session.session_date || ' · ' || coalesce(v_from, 'unmarked') || ' → ' || p_status,
      btrim(p_reason), case when v_linked.type = 'package_use' then 1 else 0 end);
  end if;

  insert into public.attendance_amendments (center_id, session_id, student_id, from_status, to_status, reason,
    reversal_id, created_entry_id)
  values (v_session.center_id, p_session, p_student, v_from, p_status, btrim(p_reason), v_reversal, v_created)
  returning id into v_audit;
  perform set_config('markazly.amending', 'off', true);
  return v_audit;
end;
$$;

-- ---------------------------------------------------------------------------
-- Monthly fees: a full-month invoice on the 1st for every active enrollment billed monthly, and one on the
-- enrollment day for students who join after the 1st (decision of 2026-11-28). One per student, class and month.
-- ---------------------------------------------------------------------------
create function public.post_monthly_invoice(p_enrollment uuid, p_month date, p_date date)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_enrollment public.enrollments%rowtype;
  v_rule public.billing_rule;
  v_branch uuid;
  v_id uuid;
begin
  select * into v_enrollment from public.enrollments where id = p_enrollment;
  v_rule := public.effective_rule(p_enrollment);
  if v_rule.kind <> 'monthly' or coalesce(v_rule.fee_piastres, 0) <= 0 then
    return null;
  end if;
  select branch_id into v_branch from public.classes where id = v_enrollment.class_id;
  insert into public.ledger_entries (center_id, type, student_id, class_id, branch_id, business_date, amount_piastres,
    billing_month, note)
  values (v_enrollment.center_id, 'invoice', v_enrollment.student_id, v_enrollment.class_id, v_branch, p_date,
    v_rule.fee_piastres, p_month, 'Monthly fee ' || to_char(p_month, 'YYYY-MM'))
  on conflict (center_id, student_id, class_id, billing_month) where billing_month is not null do nothing
  returning id into v_id;
  return v_id;
end;
$$;

-- Owner or accountant, or the system (no signed-in user, e.g. a scheduled job). Returns invoices created.
create function public.post_monthly_invoices(p_center uuid, p_month date)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_month date := date_trunc('month', p_month)::date;
  v_end date := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
  v_enrollment uuid;
  v_count integer := 0;
begin
  if auth.uid() is not null and not public.has_center_role(p_center, array['owner', 'accountant']) then
    raise exception 'You do not have permission to post monthly fees' using errcode = '42501';
  end if;
  if v_month > public.cairo_today() then
    raise exception 'Monthly fees cannot be posted for a future month' using errcode = '22023';
  end if;
  for v_enrollment in
    select e.id from public.enrollments e
     where e.center_id = p_center and e.started_on <= v_end
       and (e.status = 'active' or e.ended_on >= v_month)
  loop
    if public.post_monthly_invoice(v_enrollment, v_month, greatest(v_month,
         (select started_on from public.enrollments where id = v_enrollment))) is not null then
      v_count := v_count + 1;
    end if;
  end loop;
  return v_count;
end;
$$;

-- Joining after the 1st of the current month invoices that month on the enrollment day.
-- Seed scripts set markazly.skip_auto_invoice to load history without new invoices.
create function public.enrollments_invoice_on_join()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(current_setting('markazly.skip_auto_invoice', true), '') <> 'on'
     and new.status = 'active'
     and new.started_on <= public.cairo_today()
     and date_trunc('month', new.started_on) = date_trunc('month', public.cairo_today()) then
    perform public.post_monthly_invoice(new.id, date_trunc('month', new.started_on)::date, new.started_on);
  end if;
  return new;
end;
$$;
create trigger enrollments_invoice_on_join after insert on public.enrollments
  for each row execute function public.enrollments_invoice_on_join();

-- Sells the enrollment's package (owner, accountant, front desk). The price comes from the rule, not the caller.
create function public.sell_package(p_enrollment uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_enrollment public.enrollments%rowtype;
  v_rule public.billing_rule;
  v_branch uuid;
  v_id uuid;
begin
  select * into v_enrollment from public.enrollments where id = p_enrollment;
  if v_enrollment.id is null
     or not public.has_center_role(v_enrollment.center_id, array['owner', 'accountant', 'front_desk']) then
    raise exception 'Enrollment not found' using errcode = '42501';
  end if;
  v_rule := public.effective_rule(p_enrollment);
  if v_rule.kind <> 'package' then
    raise exception 'This enrollment is not on a package' using errcode = '22023';
  end if;
  select branch_id into v_branch from public.classes where id = v_enrollment.class_id;
  insert into public.ledger_entries (center_id, type, student_id, class_id, branch_id, amount_piastres, package_sessions, note)
  values (v_enrollment.center_id, 'invoice', v_enrollment.student_id, v_enrollment.class_id, v_branch,
    v_rule.package_price_piastres, v_rule.package_sessions, 'Package · ' || v_rule.package_sessions || ' sessions')
  returning id into v_id;
  return v_id;
end;
$$;

-- Closes the caller's shift (or any shift, for owner/accountant) with the counted cash.
-- Expected cash = cash payments − cash refunds − cash teacher payouts in the shift, net of their reversals.
create function public.close_shift(p_shift uuid, p_counted_cash numeric, p_note text default null)
returns numeric
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shift public.shifts%rowtype;
  v_expected bigint;
begin
  select * into v_shift from public.shifts where id = p_shift for update;
  if v_shift.id is null
     or not (v_shift.opened_by = auth.uid() or public.has_center_role(v_shift.center_id, array['owner', 'accountant'])) then
    raise exception 'Shift not found' using errcode = '42501';
  end if;
  if v_shift.closed_at is not null then
    raise exception 'This shift is already closed' using errcode = '55000';
  end if;
  if p_counted_cash is null or p_counted_cash < 0 then
    raise exception 'Enter the counted cash' using errcode = '22023';
  end if;
  select coalesce(sum(
           case coalesce(o.type, e.type) when 'payment' then 1 when 'refund' then -1 when 'teacher_payout' then -1 else 0 end
           * case when e.type = 'reversal' then -1 else 1 end * e.amount_piastres), 0)
    into v_expected
    from public.ledger_entries e left join public.ledger_entries o on o.id = e.reverses_entry_id
   where e.shift_id = p_shift and e.method = 'cash';
  update public.shifts
     set closed_at = now(), counted_cash_piastres = p_counted_cash, expected_cash_piastres = v_expected,
         note = coalesce(nullif(btrim(p_note), ''), note)
   where id = p_shift;
  return v_expected;
end;
$$;

alter table public.attendance_amendments enable row level security;
create policy attendance_amendments_select on public.attendance_amendments for select to authenticated
  using (public.can_see_session(session_id));
revoke all on table public.attendance_amendments from public, anon, authenticated;
grant select on table public.attendance_amendments to authenticated;

revoke all on function public.is_my_open_shift(uuid) from public, anon;
revoke all on function public.can_reverse(uuid) from public, anon;
revoke all on function public.member_display_name(uuid) from public, anon, authenticated;
revoke all on function public.ledger_entries_prepare() from public, anon, authenticated;
revoke all on function public.ledger_entries_immutable() from public, anon, authenticated;
revoke all on function public.effective_rule(uuid) from public, anon, authenticated;
revoke all on function public.package_remaining(uuid, uuid) from public, anon, authenticated;
revoke all on function public.session_outcome(public.billing_rule, text, integer, integer) from public, anon, authenticated;
revoke all on function public.package_overage_count(uuid, uuid) from public, anon, authenticated;
revoke all on function public.package_session_piastres(bigint, integer, integer) from public, anon, authenticated;
revoke all on function public.post_mark(public.sessions, public.attendance, date, boolean, text, text, integer) from public, anon, authenticated;
revoke all on function public.post_monthly_invoice(uuid, date, date) from public, anon, authenticated;
revoke all on function public.enrollments_invoice_on_join() from public, anon, authenticated;
revoke all on function public.approve_session(uuid) from public, anon;
revoke all on function public.amend_attendance(uuid, uuid, text, text, uuid) from public, anon;
revoke all on function public.post_monthly_invoices(uuid, date) from public, anon;
revoke all on function public.sell_package(uuid) from public, anon;
revoke all on function public.close_shift(uuid, numeric, text) from public, anon;
grant execute on function public.is_my_open_shift(uuid) to authenticated;
grant execute on function public.can_reverse(uuid) to authenticated;
grant execute on function public.approve_session(uuid) to authenticated;
grant execute on function public.amend_attendance(uuid, uuid, text, text, uuid) to authenticated;
grant execute on function public.post_monthly_invoices(uuid, date) to authenticated;
grant execute on function public.sell_package(uuid) to authenticated;
grant execute on function public.close_shift(uuid, numeric, text) to authenticated;
