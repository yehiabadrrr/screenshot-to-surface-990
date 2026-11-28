# Moving Markazly to Supabase without changing the UI

Status: students, centers, branches and memberships are already in Supabase (production project). The
catalog (`20261127110000`) and ledger/attendance (`20261127120000`) schemas are written and tested on PGlite
but **not applied to any Supabase project**. Nothing in the console calls the ledger or attendance schema yet.
This plan is for review before anything is applied: per CLAUDE.md, schema, RLS and money changes wait for approval.

## 1. Tables mapped from the in-memory model

| In-memory (file · type) | Table | Status | Mapping notes |
| --- | --- | --- | --- |
| `center-config.ts`, `MyCenter` | `centers`, `branches`, `memberships`, `invitations` | Applied (except `invitations`) | Branch is a uuid in the DB, a name in `LedgerEntry.branch` |
| `data.ts` `Student` | `students` | Applied | `id` in the UI = `student_code` (`S-1001`); `classIds` now come from active `enrollments` |
| `data.ts` `Teacher` | `teachers` | Written | `model` → `pay_model` + `pay_amount`/`pay_percent`. `sessions`/`attending` are not stored: they must be derived from attendance |
| `data.ts` `ClassItem` | `classes`, `class_schedules` | Written | `id` = `class_code` (`C-101`, from `centers.next_class_number`); `days`/`time` → one row per weekday slot; `rule` → rule columns; `enrolled`, `revenue`, `attendance` are derived, never stored |
| `seedEnrollmentRules` (`studentId|classId`) | `enrollments` | Written | Rule override columns; one active enrollment per student and class; ending keeps the row |
| `ledger.ts` `LedgerEntry` | `ledger_entries` | Written | `id` → uuid + `entry_code` (`TX-n` from `centers.next_entry_number`); `date` → `business_date`; `branch` → `branch_id`; `enteredBy` → `entered_by` (auth user) + `entered_by_name`; new: `idempotency_key`, `session_posting`, `billing_month`, `confirmed_at/by` |
| `ledger-seed.ts` `SessionRecord` | `attendance_sessions`, `attendance_marks` | Written | `sessionIdFor(classId, date)` → unique `(class_id, session_date)`; `finalized` → `finalized_at/by` |
| `SessionRecord.audit` (`AuditItem`) | `attendance_amendments` | Written | Links `reversal_id`, `created_id` |
| (none) | Teacher payouts: `payout_statements`, `payout_payments` | **Not designed** | Needed for build step 4 |
| (none) | Staff shifts / PIN users | **Not designed** | Needed if "who did it" must name a PIN-switched front-desk user |

Writes go only through role-checked `security definer` functions: `record_payment`, `record_adjustment`,
`confirm_payment`, `reverse_entry`, `sell_package`, `post_monthly_fees`, `set_mark`, `finalize_session`,
`amend_mark`. Clients have no insert/update/delete on `ledger_entries`; trigger `ledger_entries_immutable`
blocks edits even for the table owner (only Pending → Completed).

## 2. Where each calculation should live

**Pure TypeScript (keep and test as the specification, used for instant UI previews):**
- `sessionOutcome`, `packageSessionPiastres`, `packageRemaining` (`billing.ts`): Attendance shows the charge before
  approval, so this must run in the browser.
- `teacherPayout` (`finance.ts`): payout statement preview.
- `periodFilter`, `comparisonFilter`, `monthEnd`, `prevMonth` (`ledger.ts`), `cairoToday`, `reportingMonths`
  (`business-date.ts`).
- `computeMetrics`, `balancesAsOf`: kept for the Demo Center only.
- A new `normalizeArabic` / digit-folding function for search (shared with a DB expression index).

**Database (one answer for every user and device):**
- Posting: `finalize_session` and `amend_mark` call SQL twins of `session_outcome` and `package_remaining`,
  under a row lock, so two devices cannot double-post.
- Aggregation: `ledger_effects` view, `student_balances(center, as_of, branch)`, `period_metrics(center, from,
  to, branch)`; to add: `teacher_payout_inputs(center, from, to)` (sessions held and attending
  student-sessions per teacher, from attendance) and collections by class.

The TS and SQL twins must not drift: one table of test vectors (rule × mark × package state → outcome),
run in `billing.test.ts` and in `ledger-db.test.ts` on PGlite.

## 3. Risks: what breaks with several users or real persistence

1. **Ids.** `nextId` uses max + 1 over the local array: two devices create the same `TX-n`. Fixed in the DB
   by the per-center counter; the UI must show the server code after save.
2. **Retroactive reversals.** `reversedIds` covers all time, so reversing an October payment in November
   changes October's closed totals and past balances. The SQL `ledger_effects` counts a reversal on its own
   date instead (verified audit defect). The two definitions disagree today; the demo engine should follow.
3. **Double posting.** `finalizeSession` skips students who already have a linked entry in *this tab's*
   array. Two devices finalizing at once both post. The DB unique index `ledger_session_posting_idx` prevents it.
4. **Package price rounding.** Resolved 28 Nov: integer piastres everywhere; n per-session charges add up exactly to the package price.
5. **Floating-point money.** Sums in `computeMetrics` use JS numbers; with fractional amounts totals can
   drift by a piastre. DB uses `numeric(12,2)`.
6. **Client clock.** Every date comes from the browser (`todayIso`). The DB refuses future dates against
   `cairo_today()`; a device with a wrong clock gets errors instead of wrong data.
7. **Roster changes history.** `roster()` uses the student's *current* status and `joined` date, so
   finalizing an old session after a student is paused bills a different roster. Use enrollment dates.
8. **Monthly fees are never posted.** Only the seed creates them. A customer center on monthly billing would
   show zero billed. `post_monthly_fees` exists; it needs a trigger (button or schedule) and a policy for
   mid-month joins.
9. **Corrections dated in the past.** `correctEntry` dates the replacement payment on the original date and
   the reversal today, so a correction changes a closed month's collections.
10. **Teacher payables are partly invented.** `payableOf` uses sample `sessions`/`attending`; for real
    teachers those are 0, so only percentage payouts have a value.
11. **Identity.** `enteredBy` is a name string; the attendance "acting as teacher" switch is UI-only. The DB
    records `auth.uid()`; PIN-switched staff are not modelled.
12. **Optimistic writes.** CLAUDE.md asks for instant writes with a "not saved yet" state and client ids.
    Today writes are synchronous in memory; persisted writes need an idempotency key generated per form or
    mark and a pending/failed state per row.
13. **Scale.** The console loads every entry and computes in the browser. A center with 150 students over a
    year is tens of thousands of rows; Overview and Finance must read the SQL aggregates, and lists must page.
14. **Deploy order.** Commits from `9ca8797` need `20261127110000` in production first, or customer consoles
    fail to load the catalog.

## 4. Open questions

1. **Roles.** CLAUDE.md lists owner, accountant, front_desk, assistant, teacher. The DB has owner, admin,
   accountant, front_desk, teacher. Add `assistant` (linked to teachers)? Keep or drop `admin`? Should the
   accountant manage classes and teachers (today only owner/admin)?
2. **Sign-in.** Phone number sign-in needs Supabase phone auth and an SMS provider (cost per message in
   Egypt). Phone + password, OTP, or keep email for owners and PIN for front desk?
3. **Payment methods.** CLAUDE.md: cash, InstaPay, wallet, Fawry, bank transfer. Code: Cash, InstaPay,
   Fawry, Bank transfer, Other. Add "Wallet"; keep "Other"?
4. **Reversal timing.** Confirm a reversal counts in the month it is made (DB) rather than removing the
   original from its month (current demo).
5. **Monthly fees.** Post on the 1st for every active enrollment, on enrollment day, or when the front desk
   collects? Prorate mid-month joins?
6. **Package unit price.** Resolved: integer piastres, last session of each run takes the remainder.
7. **Arabic.** CLAUDE.md wants Arabic as the default and Egyptian-dialect copy; the app defaults to English
   and its console Arabic is formal (the landing page is in dialect). Switch both?
8. **Undo vs confirm.** The 10-second Undo on money writes a reversal immediately. Should an undone payment
   still appear in the statement as payment + reversal, or be hidden from the front desk?
9. **CLAUDE.md** is in your Downloads folder, not the repo, and some rules conflict with `AGENTS.md`. Should
   it be committed, and which file wins?
10. **Test project.** The live RLS suite and every migration need a Supabase test project and two test users.
    Who creates it, and when?
