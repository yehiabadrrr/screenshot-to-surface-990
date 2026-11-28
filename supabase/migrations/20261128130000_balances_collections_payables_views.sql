-- Read models derived only from the ledger and attendance. Nothing here is stored or editable.
-- All money is integer piastres (1 EGP = 100 piastres); the app rounds only for display.
--
-- Effective-date rule: every entry counts on its own business date, and a reversal subtracts the original's
-- effect on the reversal's date. So a closed month never changes after the fact.
--
-- Views marked security_invoker run with the caller's rights: the ledger and shift policies decide what each
-- role sees. The others run with the owner's rights and state their access rule in the where clause.

-- One row per entry with its effect. balance_delta_piastres: + the student owes more, − the student owes less.
create view public.ledger_effects with (security_invoker = true) as
  select e.id, e.center_id, e.entry_code, e.type, coalesce(o.type, e.type) as effect_type,
         e.student_id, e.teacher_id, e.class_id, e.branch_id, e.shift_id, e.session_id, e.business_date, e.method,
         case when e.type = 'reversal' then -e.amount_piastres else e.amount_piastres end as signed_piastres,
         case coalesce(o.type, e.type)
           when 'invoice' then 1 when 'refund' then 1 when 'payment' then -1 when 'discount' then -1 else 0
         end * case when e.type = 'reversal' then -1 else 1 end * e.amount_piastres as balance_delta_piastres
    from public.ledger_entries e
    left join public.ledger_entries o on o.id = e.reverses_entry_id;

-- Current balance per student (owner, accountant, front desk). Positive = owes, negative = prepaid credit.
create view public.student_balances with (security_invoker = true) as
  select center_id, student_id,
         coalesce(sum(signed_piastres) filter (where effect_type = 'invoice'), 0)::bigint as invoiced_piastres,
         coalesce(sum(signed_piastres) filter (where effect_type = 'discount'), 0)::bigint as discounts_piastres,
         coalesce(sum(signed_piastres) filter (where effect_type = 'payment'), 0)::bigint as paid_piastres,
         coalesce(sum(signed_piastres) filter (where effect_type = 'refund'), 0)::bigint as refunded_piastres,
         coalesce(sum(balance_delta_piastres), 0)::bigint as balance_piastres
    from public.ledger_effects
   where student_id is not null
   group by center_id, student_id;

-- Balances as of a date, optionally for one branch (period reports).
create function public.student_balances_as_of(p_center uuid, p_as_of date, p_branch uuid default null)
returns table (student_id uuid, balance_piastres bigint)
language sql
stable
security invoker
set search_path = public
as $$
  select e.student_id, sum(e.balance_delta_piastres)::bigint
    from public.ledger_effects e
   where e.center_id = p_center and e.student_id is not null and e.business_date <= p_as_of
     and (p_branch is null or e.branch_id = p_branch)
   group by e.student_id;
$$;

-- Money in and out per day, branch and method (owner and accountant: this is a report).
create view public.collections_daily with (security_invoker = true) as
  select center_id, branch_id, business_date, method,
         coalesce(sum(signed_piastres) filter (where effect_type = 'payment'), 0)::bigint as payments_piastres,
         coalesce(sum(signed_piastres) filter (where effect_type = 'refund'), 0)::bigint as refunds_piastres,
         (coalesce(sum(signed_piastres) filter (where effect_type = 'payment'), 0)
           - coalesce(sum(signed_piastres) filter (where effect_type = 'refund'), 0))::bigint as net_piastres,
         count(*) filter (where type = 'payment') as payment_count
    from public.ledger_effects
   where effect_type in ('payment', 'refund')
     and public.has_center_role(center_id, array['owner', 'accountant'])
   group by center_id, branch_id, business_date, method;

-- Money per shift and method. Front desk sees only shifts they opened (shift policy); owner and accountant all.
create view public.collections_by_shift with (security_invoker = true) as
  select s.id as shift_id, s.center_id, s.branch_id, s.opened_by, s.opened_at, s.closed_at, e.method,
         coalesce(sum(e.signed_piastres) filter (where e.effect_type = 'payment'), 0)::bigint as payments_piastres,
         coalesce(sum(e.signed_piastres) filter (where e.effect_type = 'refund'), 0)::bigint as refunds_piastres,
         coalesce(sum(e.signed_piastres) filter (where e.effect_type = 'teacher_payout'), 0)::bigint as payouts_piastres,
         (coalesce(sum(e.signed_piastres) filter (where e.effect_type = 'payment'), 0)
           - coalesce(sum(e.signed_piastres) filter (where e.effect_type in ('refund', 'teacher_payout')), 0))::bigint
           as net_piastres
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
                      end * case when e.type = 'reversal' then -1 else 1 end * e.amount_piastres)
             from public.ledger_entries e
             left join public.ledger_entries o on o.id = e.reverses_entry_id
            where e.student_id = s.id), 0) > 0 then 'owes' else 'paid' end as status
    from public.students s
   where public.can_see_student(s.id);

-- Teacher payables per month (owner and accountant; a teacher sees their own rows).
-- Pay follows who taught each session (sessions.teacher_id), never the class's current teacher:
--   sessions_held     approved sessions the teacher taught in the month
--   present_students  present marks in those sessions (makeups included)
--   collections       payments for a class in the month, net of their reversals, shared between the teachers
--                     who taught its approved sessions that month in proportion to sessions taught. A month in
--                     which the class held no approved session goes to the class's teacher.
-- The pay rule is the one in force on the month's last day. Fixed monthly pay accrues each month from the rule's
-- start until the current month (or until the teacher was deactivated). Payable is rounded once, to the piastre.
create view public.teacher_payables_monthly as
  with taught as (
    select s.center_id, s.class_id, s.teacher_id, date_trunc('month', s.session_date)::date as month,
           count(*) as sessions
      from public.sessions s
     where s.status = 'approved' and s.teacher_id is not null
     group by s.center_id, s.class_id, s.teacher_id, date_trunc('month', s.session_date)
  ),
  class_collections as (
    select e.center_id, e.class_id, date_trunc('month', e.business_date)::date as month,
           sum(case when e.type = 'reversal' then -e.amount_piastres else e.amount_piastres end) as piastres
      from public.ledger_entries e
      left join public.ledger_entries o on o.id = e.reverses_entry_id
     where e.class_id is not null and coalesce(o.type, e.type) = 'payment'
     group by e.center_id, e.class_id, date_trunc('month', e.business_date)
  ),
  collection_shares as (
    select cc.center_id, coalesce(t.teacher_id, c.teacher_id) as teacher_id, cc.month,
           cc.piastres::numeric * coalesce(t.sessions::numeric / sum(t.sessions) over (partition by cc.class_id, cc.month), 1)
             as share
      from class_collections cc
      join public.classes c on c.id = cc.class_id
      left join taught t on t.class_id = cc.class_id and t.month = cc.month
  ),
  activity as (
    select center_id, teacher_id, month from taught
    union
    select center_id, teacher_id, month from collection_shares where teacher_id is not null
    union
    select e.center_id, e.teacher_id, e.payout_month from public.ledger_entries e where e.type = 'teacher_payout'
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
           coalesce((select sum(t.sessions) from taught t where t.teacher_id = m.teacher_id and t.month = m.month), 0)::integer
             as sessions_held,
           (select count(*) from public.attendance a join public.sessions s on s.id = a.session_id
             where s.teacher_id = m.teacher_id and s.status = 'approved' and a.status = 'present'
               and s.session_date between m.month and m.month_end)::integer as present_students,
           coalesce((select sum(cs.share) from collection_shares cs
                      where cs.teacher_id = m.teacher_id and cs.month = m.month), 0) as collections_share,
           (select coalesce(sum(case when e.type = 'reversal' then -e.amount_piastres else e.amount_piastres end), 0)
              from public.ledger_entries e
              left join public.ledger_entries o on o.id = e.reverses_entry_id
             where coalesce(o.teacher_id, e.teacher_id) = m.teacher_id
               and coalesce(o.type, e.type) = 'teacher_payout'
               and coalesce(o.payout_month, e.payout_month) = m.month)::bigint as paid_piastres,
           r.kind as pay_kind, r.amount_piastres as pay_amount_piastres, r.percent as pay_percent
      from months m
      left join lateral (
        select r.kind, r.amount_piastres, r.percent from public.teacher_pay_rules r
         where r.teacher_id = m.teacher_id and r.effective_from <= m.month_end
         order by r.effective_from desc limit 1
      ) r on true
  )
  select center_id, teacher_id, month, sessions_held, present_students,
         round(collections_share)::bigint as collections_piastres,
         pay_kind, pay_amount_piastres, pay_percent, payable_piastres, paid_piastres,
         payable_piastres - paid_piastres as outstanding_piastres
    from (
      select i.*,
             round(case i.pay_kind
                     when 'percentage' then i.pay_percent / 100 * i.collections_share
                     when 'per_session' then i.pay_amount_piastres::numeric * i.sessions_held
                     when 'per_present_student' then i.pay_amount_piastres::numeric * i.present_students
                     when 'fixed_monthly' then i.pay_amount_piastres::numeric
                     else 0 end)::bigint as payable_piastres
        from inputs i
    ) x;

revoke all on table public.ledger_effects, public.student_balances, public.collections_daily,
  public.collections_by_shift, public.student_payment_status, public.teacher_payables_monthly
  from public, anon, authenticated;
grant select on table public.ledger_effects, public.student_balances, public.collections_daily,
  public.collections_by_shift, public.student_payment_status, public.teacher_payables_monthly to authenticated;
revoke all on function public.student_balances_as_of(uuid, date, uuid) from public, anon;
grant execute on function public.student_balances_as_of(uuid, date, uuid) to authenticated;
