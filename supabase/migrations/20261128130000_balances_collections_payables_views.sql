-- Read models derived only from the ledger and attendance. Nothing here is stored or editable.
--
-- Effective-date rule: every entry counts on its own business date, and a reversal subtracts the original's
-- effect on the reversal's date. So a closed month never changes after the fact.
--
-- Views marked security_invoker run with the caller's rights: the ledger and shift policies decide what each
-- role sees. The others run with the owner's rights and state their access rule in the where clause.

-- One row per entry with its effect. balance_delta: + the student owes more, − the student owes less.
create view public.ledger_effects with (security_invoker = true) as
  select e.id, e.center_id, e.entry_code, e.type, coalesce(o.type, e.type) as effect_type,
         e.student_id, e.teacher_id, e.class_id, e.branch_id, e.shift_id, e.session_id, e.business_date, e.method,
         case when e.type = 'reversal' then -e.amount else e.amount end as signed_amount,
         case coalesce(o.type, e.type)
           when 'invoice' then 1 when 'refund' then 1 when 'payment' then -1 when 'discount' then -1 else 0
         end * case when e.type = 'reversal' then -1 else 1 end * e.amount as balance_delta
    from public.ledger_entries e
    left join public.ledger_entries o on o.id = e.reverses_entry_id;

-- Current balance per student (owner, accountant, front desk). Positive = owes, negative = prepaid credit.
create view public.student_balances with (security_invoker = true) as
  select center_id, student_id,
         coalesce(sum(signed_amount) filter (where effect_type = 'invoice'), 0) as invoiced,
         coalesce(sum(signed_amount) filter (where effect_type = 'discount'), 0) as discounts,
         coalesce(sum(signed_amount) filter (where effect_type = 'payment'), 0) as paid,
         coalesce(sum(signed_amount) filter (where effect_type = 'refund'), 0) as refunded,
         coalesce(sum(balance_delta), 0) as balance
    from public.ledger_effects
   where student_id is not null
   group by center_id, student_id;

-- Balances as of a date, optionally for one branch (period reports).
create function public.student_balances_as_of(p_center uuid, p_as_of date, p_branch uuid default null)
returns table (student_id uuid, balance numeric)
language sql
stable
security invoker
set search_path = public
as $$
  select e.student_id, sum(e.balance_delta)
    from public.ledger_effects e
   where e.center_id = p_center and e.student_id is not null and e.business_date <= p_as_of
     and (p_branch is null or e.branch_id = p_branch)
   group by e.student_id;
$$;

-- Money in and out per day, branch and method (owner and accountant: this is a report).
create view public.collections_daily with (security_invoker = true) as
  select center_id, branch_id, business_date, method,
         coalesce(sum(signed_amount) filter (where effect_type = 'payment'), 0) as payments,
         coalesce(sum(signed_amount) filter (where effect_type = 'refund'), 0) as refunds,
         coalesce(sum(signed_amount) filter (where effect_type = 'payment'), 0)
           - coalesce(sum(signed_amount) filter (where effect_type = 'refund'), 0) as net,
         count(*) filter (where type = 'payment') as payment_count
    from public.ledger_effects
   where effect_type in ('payment', 'refund')
     and public.has_center_role(center_id, array['owner', 'accountant'])
   group by center_id, branch_id, business_date, method;

-- Money per shift and method. Front desk sees only shifts they opened (shift policy); owner and accountant all.
create view public.collections_by_shift with (security_invoker = true) as
  select s.id as shift_id, s.center_id, s.branch_id, s.opened_by, s.opened_at, s.closed_at, e.method,
         coalesce(sum(e.signed_amount) filter (where e.effect_type = 'payment'), 0) as payments,
         coalesce(sum(e.signed_amount) filter (where e.effect_type = 'refund'), 0) as refunds,
         coalesce(sum(e.signed_amount) filter (where e.effect_type = 'teacher_payout'), 0) as payouts,
         coalesce(sum(e.signed_amount) filter (where e.effect_type = 'payment'), 0)
           - coalesce(sum(e.signed_amount) filter (where e.effect_type in ('refund', 'teacher_payout')), 0) as net
    from public.shifts s
    join public.ledger_effects e on e.shift_id = s.id
   where e.effect_type in ('payment', 'refund', 'teacher_payout')
   group by s.id, s.center_id, s.branch_id, s.opened_by, s.opened_at, s.closed_at, e.method;

-- Paid or owes per student, without amounts: what an assistant may see, for the students they can see.
create view public.student_payment_status as
  select s.id as student_id, s.center_id, s.student_code,
         case when coalesce((
           select sum(case coalesce(o.type, e.type)
                        when 'invoice' then 1 when 'refund' then 1 when 'payment' then -1 when 'discount' then -1 else 0
                      end * case when e.type = 'reversal' then -1 else 1 end * e.amount)
             from public.ledger_entries e
             left join public.ledger_entries o on o.id = e.reverses_entry_id
            where e.student_id = s.id), 0) > 0 then 'owes' else 'paid' end as status
    from public.students s
   where public.can_see_student(s.id);

-- Teacher payables per month (owner and accountant; a teacher sees their own rows).
-- Inputs, all from approved sessions and the ledger:
--   sessions_held     approved sessions of the teacher's classes in the month
--   present_students  present marks in those sessions (makeups included)
--   collections       payments for the teacher's classes in the month, net of their reversals
-- The pay rule is the one in force on the month's last day. Payable is rounded to whole EGP, like
-- teacherPayout() in src/lib/finance.ts. Fixed monthly pay accrues each month from the rule's start until the
-- current month (or until the teacher was deactivated). Class ↔ teacher uses the class's current teacher.
create view public.teacher_payables_monthly as
  with activity as (
    select c.center_id, c.teacher_id, date_trunc('month', s.session_date)::date as month
      from public.sessions s join public.classes c on c.id = s.class_id
     where s.status = 'approved' and c.teacher_id is not null
    union
    select c.center_id, c.teacher_id, date_trunc('month', e.business_date)::date
      from public.ledger_entries e join public.classes c on c.id = e.class_id
     where c.teacher_id is not null and e.type = 'payment'
    union
    select e.center_id, e.teacher_id, e.payout_month
      from public.ledger_entries e where e.type = 'teacher_payout'
    union
    select t.center_id, t.id, m::date
      from public.teachers t
      join public.teacher_pay_rules r on r.teacher_id = t.id and r.kind = 'fixed_monthly'
      cross join lateral generate_series(
        date_trunc('month', r.effective_from),
        case when t.active then date_trunc('month', public.cairo_today()::timestamp)
             else date_trunc('month', t.updated_at at time zone 'Africa/Cairo') end,
        interval '1 month') as m
  ),
  months as (
    select a.center_id, a.teacher_id, a.month, (a.month + interval '1 month - 1 day')::date as month_end
      from activity a
     where public.has_center_role(a.center_id, array['owner', 'accountant']) or public.is_my_teacher(a.teacher_id)
  ),
  inputs as (
    select m.*,
           (select count(*) from public.sessions s join public.classes c on c.id = s.class_id
             where c.teacher_id = m.teacher_id and s.status = 'approved'
               and s.session_date between m.month and m.month_end) as sessions_held,
           (select count(*) from public.attendance a join public.sessions s on s.id = a.session_id
              join public.classes c on c.id = s.class_id
             where c.teacher_id = m.teacher_id and s.status = 'approved' and a.status = 'present'
               and s.session_date between m.month and m.month_end) as present_students,
           (select coalesce(sum(case when e.type = 'reversal' then -e.amount else e.amount end), 0)
              from public.ledger_entries e
              left join public.ledger_entries o on o.id = e.reverses_entry_id
              join public.classes c on c.id = e.class_id
             where c.teacher_id = m.teacher_id and coalesce(o.type, e.type) = 'payment'
               and e.business_date between m.month and m.month_end) as collections,
           (select coalesce(sum(case when e.type = 'reversal' then -e.amount else e.amount end), 0)
              from public.ledger_entries e
              left join public.ledger_entries o on o.id = e.reverses_entry_id
             where coalesce(o.teacher_id, e.teacher_id) = m.teacher_id
               and coalesce(o.type, e.type) = 'teacher_payout'
               and coalesce(o.payout_month, e.payout_month) = m.month) as paid,
           r.kind as pay_kind, r.amount as pay_amount, r.percent as pay_percent
      from months m
      left join lateral (
        select r.kind, r.amount, r.percent from public.teacher_pay_rules r
         where r.teacher_id = m.teacher_id and r.effective_from <= m.month_end
         order by r.effective_from desc limit 1
      ) r on true
  )
  select center_id, teacher_id, month, sessions_held, present_students, collections, pay_kind, pay_amount, pay_percent,
         payable, paid, payable - paid as outstanding
    from (
      select i.*,
             round(case i.pay_kind
                     when 'percentage' then i.pay_percent / 100 * i.collections
                     when 'per_session' then i.pay_amount * i.sessions_held
                     when 'per_present_student' then i.pay_amount * i.present_students
                     when 'fixed_monthly' then i.pay_amount
                     else 0 end, 0) as payable
        from inputs i
    ) x;

revoke all on table public.ledger_effects, public.student_balances, public.collections_daily,
  public.collections_by_shift, public.student_payment_status, public.teacher_payables_monthly
  from public, anon, authenticated;
grant select on table public.ledger_effects, public.student_balances, public.collections_daily,
  public.collections_by_shift, public.student_payment_status, public.teacher_payables_monthly to authenticated;
revoke all on function public.student_balances_as_of(uuid, date, uuid) from public, anon;
grant execute on function public.student_balances_as_of(uuid, date, uuid) to authenticated;
