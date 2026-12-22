# Step 7: from attendance to teacher pay (plan, 19 December 2026; approved as written with additions the same day)

Branch `step-7-payouts`, from `main` at `1fb3550`. Goal: every month each teacher gets a statement the database
computes (sessions, students present, collections, the payable under their rule, adjustments, what was paid). The
owner or accountant approves it, which locks it, and records payouts. Teachers read their own statement on their phone.
The owner gets a monthly report per branch that exports to Excel.

## Approved additions (owner, 19 December 2026)

Every decision below was approved with the recommended option. These additions override the sections below where
they differ.

1. **Approval shows the full statement as a preview before locking** (every line, the formula and the totals), and
   locks only from there. A wrong approved month is corrected only by an adjustment, with a reason, in the next
   month; the stored statement is never edited.
2. **"Unassigned collections" on the owner report**: payments that could not be linked to a class (students in two
   or more classes who paid without choosing one), net of their refunds and reversals, so they are visible.
3. **An advance automatically reduces the teacher's next statement.** An advance is recorded without choosing a
   month. The next statement approved for that teacher deducts the advances not yet deducted, up to its due amount.
   Anything left over is deducted from the statement after that. Until approval, the open statement previews the
   deduction. Reversing an advance that was already deducted adds it back on the next statement.
4. **Pay rules are versions with an effective date.** Editing a rule adds a new version (no row is ever updated or
   deleted, and two edits on the same day are two versions). A new version cannot start before the current month,
   so past months never change. A teacher who left gets an end date (`teachers.left_on`, set when they are
   deactivated and editable). Fixed monthly pay stops after the month of that date.
5. **`fflate` is pinned** to an exact version (0.8.4).

## What exists today

| Need | Today |
| --- | --- |
| Pay rules | `teacher_pay_rules`: percentage, per present student, per session, fixed monthly, room rent (step 5). The rule in force for a month is the latest with `effective_from` on or before the month's last day. **Rows can be UPDATEd in place**, which silently rewrites past months. |
| Payable | View `teacher_payables_monthly`: per teacher and calendar month: approved sessions taught (`sessions.teacher_id`, so substitutes are paid), present marks in those sessions (make-ups included), collections of the teacher's classes (payments net of reversals, each on its own date, split between the teachers who taught the class that month by sessions taught), payable, paid, outstanding. **Refunds are not subtracted.** **Payments recorded without a class count for no teacher.** |
| Make-ups | A make-up payment at the door is already recorded against the student's own class (step 6 fix). The make-up attendance counts as present in the session the student attended. |
| Payouts | Ledger type `teacher_payout` (teacher, `payout_month`, method), insertable by owner/accountant. No screen and no function. No adjustments, no approval, no lock. |
| Who sees payouts | `ledger_select`: front desk only rows with no teacher, a teacher only their own teacher rows, assistants no ledger rows. The payables view filters to owner, accountant or the teacher themselves. |
| Screens | Teachers page shows the pay agreement only. Overview and Finance show one "Teacher payables" figure. Reports lists "Teacher payouts" and "Excel export" as planned. A teacher sees Attendance and Classes. |
| Fixed monthly | Accrues until the current month, or for an inactive teacher until the month of `teachers.updated_at` (any later edit moves it). |
| Exports | CSV with a BOM (`downloadCsv`). No Excel or PDF library. |

## Decisions

1. **(decide) Period = calendar month (Cairo).** Every statement, approval and lock is per teacher and month. No
   custom ranges in step 7: fixed monthly and room rent are monthly agreements. Weekly cycles can come later on the
   same tables.
2. **(decide) An approved statement is frozen as an append-only record.** Approving stores what was approved
   (figures, rule, session lines) in `teacher_statements`, which nobody can update or delete, the owner included.
   A locked month always shows that record. After approval, the database still recomputes the month from live data
   (a late-approved session, an attendance amendment). The difference from what was approved appears automatically
   in the **next** month as a "late changes to November" line, with what changed. It is frozen when that month is
   approved. Nothing in a locked month is ever edited, and student billing never has to stop.
   This stores figures, which CLAUDE.md otherwise avoids, so it is your call. They are an approval record that is
   written once by the approval function, never an editable number, and balances stay derived from the ledger.
   Rejected alternatives: (a) refusing late session approvals and amendments in a locked month, which would stop
   students being billed; (b) rebuilding a month "as of" the approval time from history, which is fragile because
   class teachers and draft marks have no history.
3. **(decide) Approval rules.** Owner or accountant. Only after the month has ended. In month order per teacher (an
   earlier month with activity must be approved first). Draft sessions of that month are listed as a warning but do
   not block: if approved later they become late changes. The approver's screen sends the due amount it showed, and
   approval is refused if the live figure moved meanwhile. No un-approve: mistakes are corrected in the next month.
4. **(decide) Collections base = payments − refunds** for the class, each on its own date, net of reversals.
   Refunds are new to the base. Payments without a class still count for no teacher. The owner report shows them as
   "not linked to a class". **Recommended:** `record_payment` links the class itself when the student has exactly one
   active enrollment and none was chosen. This changes how money is written, hence the question.
5. **(decide) Rounding:** the collections share is rounded to the piastre first, then the rule applies, rounding
   half away from zero (as PostgreSQL does), once. That way the formula line multiplies exactly
   (`35% × 2,707.50 = 947.63`). It differs from today by at most 1 piastre per teacher-month. The release check
   confirms no real center has entries.
6. **(decide) Adjustments and payouts in the ledger:**
   - **Bonus** and **deduction**: new type `teacher_adjustment` with `adjustment_kind`, a reason required, no method,
     no cash. They count toward the month they are recorded for (`payout_month`).
   - **Advance already paid**: a `teacher_payout` with `payout_kind = 'advance'`, method, date, and a reason. It is
     money that left the center before approval, so it reduces "remaining" and counts as cash out in its shift.
   - **Payout** (`payout_kind = 'payout'`): only for an approved month, never more than its remaining, with method and
     date (today or earlier). On an open month the screen offers "advance" instead.
   - A payout or advance can be reversed at any time (that changes "paid", not the approved calculation). An
     adjustment of a locked month cannot be reversed: record the opposite adjustment in the open month.
7. **A locked month refuses:** adjustments, advances, reversing its adjustments, a second approval, and pay-rule
   changes that would apply to it (a new rule effective on or before its last day, or an update to a rule in force
   for it). Changing a rule from the next month on stays allowed. This closes the "edit a rule in place" hole.
8. **(decide) Room rent below zero** (the teacher owes the center): shown as "owes the center", no payout possible.
   Each statement stands alone, and the teacher's page shows the running balance over all months. Recovering it is a
   deduction the owner records. No automatic carry.
9. **(decide) Branches:** a teacher's payable belongs to their home branch (as Overview does today); teachers
   without a branch appear under "No branch" in the per-branch report, and the total is exact. Payout entries take
   the teacher's branch, else the center's first branch. Splitting one teacher's pay across branches comes later.
10. **(decide) Net for the center = collected − teacher dues** for the month (what the center keeps). The report
    also shows payouts made in the month (cash out), for the cash view.
11. **(decide) PDF through the browser's print** ("Save as PDF") from a print layout of the statement. Arabic
    shapes and reads right to left correctly, with no new dependency. In-browser PDF libraries break Arabic letter
    joining. **WhatsApp**: click-to-chat with a short text summary (to the teacher's number from the owner's screen,
    or to a chosen contact from the teacher's own).
12. **(decide) Excel:** a real `.xlsx` (right-to-left sheet in Arabic, number formats) written by a small module on
    `fflate` (MIT, about 8 KB, pinned, loaded only when exporting). Alternative: the existing CSV, which Excel opens
    but cannot show per-branch sections or right to left.
13. **Fixed monthly end date:** new `teachers.inactive_since`, set by a trigger when a teacher is deactivated and
    cleared on reactivation. It is backfilled from `updated_at` for teachers who are already inactive. It replaces
    `updated_at` in the accrual.
14. **(decide) Teacher home = "My week".** Teachers keep Attendance and Classes.
15. **Present students include make-up students** in the session the teacher taught; make-up **payments** go to the
    student's own class (already so).

## Migration (needs approval: schema, RLS and money)

One file, `supabase/migrations/<ts>_step7_teacher_payouts.sql`. It changes no ledger rows (only widens check
constraints) and no money rule except decisions 4 and 5.

1. **Ledger.** Add type `teacher_adjustment`. New columns `adjustment_kind` (`bonus` | `deduction`) and
   `payout_kind` (`payout` | `advance`; existing payouts read as `payout`). Widen the checks: teacher entries have a
   teacher, a `payout_month` and no student; adjustments have no method and need a reason; advances need a reason.
   `ledger_lines` gains the teacher, `payout_month` and the kinds, so Finance lists them.
2. **Guard trigger on teacher entries**, for every insert path, under a per teacher-month advisory lock:
   - refuses adjustments, advances and adjustment reversals for a locked month;
   - refuses a payout for an open month or above the month's remaining.
3. **Guard trigger on `teacher_pay_rules`** (decision 7).
4. **`teachers.inactive_since`** with its trigger and backfill (decision 13).
5. **`teacher_statements`** (append-only, `unique (teacher_id, month)`, `request_id` unique):
   - figures: sessions held, present students, collections, the rule (kind, amount, percent), base payable, late
     changes, bonuses, deductions, due;
   - `lines` (jsonb): sessions with present counts, substitute and make-up flags; collections per class with the
     share; adjustments; late-change details;
   - who and when (`acting_uid()`, name).

   RLS: read for owner, accountant and the teacher themselves. No client insert, update or delete. A trigger refuses
   update, delete and truncate for everyone.
6. **`teacher_pay_live(p_teacher, p_month)`** (internal, not callable by clients). The one place the payable is
   computed; the view, the statement and approval all use it.
7. **`teacher_payables_monthly`** recreated (dropped and created again):
   - columns: status (`open` | `approved`), sessions held, present students, collections, rule, base payable, late
     changes, bonuses, deductions, due, advances, payouts, paid, remaining, approved at and by;
   - an approved month shows its frozen record, with "paid" and "remaining" live;
   - same access rule as today.
8. **`teacher_statement(p_teacher, p_month)`** → one JSON document:
   - header, formula inputs, session lines, collections per class (totals only, never per-student payments),
     adjustments, payouts, late changes, draft sessions;
   - owner, accountant or that teacher; anyone else gets "not found" (42501).
9. **`approve_teacher_statement(p_id, p_teacher, p_month, p_expected_due_piastres)`**: idempotent by key
   (decision 3).
10. **`record_teacher_payout(p_id, p_center, p_teacher, p_month, p_kind, p_amount_piastres, p_method, p_date, p_reference, p_note, p_reason)`**
    and **`record_teacher_adjustment(p_id, p_center, p_teacher, p_month, p_kind, p_amount_piastres, p_reason)`**.
    Security invoker (the ledger policies decide who). Idempotent by key: the same key returns the first entry, the
    same key with other details is refused. A cash payout dated today goes into the caller's open shift.
11. **`owner_monthly_report(p_center, p_month)`**: owner and accountant. Returns one row per branch, a "No branch"
    row and a total:
    - billed, discounts, collected (payments − refunds), outstanding at month end, payments not linked to a class;
    - teacher dues, payouts made in the month, net for the center.

    It reuses `finance_summaries`' definitions, so the figures agree with Overview and Finance.

"My week" needs no new object: the teacher already reads their schedules, the sessions they teach and those sessions'
attendance under existing RLS.

## Engine (tests first)

`src/lib/money-engine.ts` keeps running the Demo Center and `/demo` (decided in step 4). It gains
`teacherMonth()` (sessions, present, collection shares, base payable with the same rounding helper as SQL),
`statementTotals()` and `lateChanges()`. `format.ts` gains `payFormula()`, which only formats the numbers the database
returned. Examples:

- `35% × 2,707.50 = 947.63 ج.م`
- `46 طالب × 25 = 1,150 ج.م`
- `4 حصص × 600 = 2,400 ج.م`
- `مرتب ثابت 3,000 ج.م`
- `3,450 − 4 حصص × 150 = 2,850 ج.م`

For real centers the browser never computes a payable: it shows what the SQL returns.

## Screens

- **Teachers** (owner, accountant): each card adds this month's status (open / approved), due, paid and remaining,
  and a Statement button.
- **Statement** `/teachers/$id?month=2026-11` (owner, accountant):
  - month switcher, status, the formula line, then calculated → late changes → bonuses → deductions → due → paid →
    remaining;
  - sessions (date, class, present, substitute and make-up badges), collections by class, adjustments;
  - the draft-sessions warning;
  - actions: Add bonus / deduction / advance (amount and reason, rest under "More details"); Approve (shows the due
    amount once; approval cannot be undone, so this one step confirms); Record payout (amount pre-filled with
    remaining, cash, today, reference collapsed); WhatsApp; PDF.

  Writes go through the save queue with one key per submission.
- **My week / My statement** `/me` (teacher, built for 375 px in Arabic):
  - this week's sessions (day, time, class, branch, present count, finalized or not, substitute sessions included);
  - the current month's statement and past months, read-only, with WhatsApp and PDF.
- **Overview**: "Teacher dues" shows calculated · paid · remaining for the period and branch.
- **Reports**: "Monthly owner report" (month picker, per branch and total, Excel download) replaces the "Teacher
  payouts" and "Excel export" placeholders.
- **Finance**: payouts and adjustments appear in the transactions list with the teacher's name.
- **Access** (`src/lib/access.ts`, mirrors RLS): `/me` for teachers only; statements, payouts and reports for owner
  and accountant. Front desk and assistants get none of them.
- **`/demo`**: the same screens on in-browser data (engine). Approvals and payouts live in memory and reset on refresh.

## Tests

One set of cases, `src/test/fixtures/teacher-pay-cases.ts`, drives all three layers, so they cannot drift:

- **Unit** (`money-engine.payouts.test.ts`): the engine on every case.
- **PGlite** (`teacher-pay-sql.test.ts`): each case is loaded through the real functions, as the right roles, and
  the view and `teacher_statement` are compared with the expected figures.
- **pgTAP** `supabase/tests/09_step7_teacher_pay.test.sql`: generated from the same cases by
  `scripts/gen-teacher-pay-pgtap.ts`. A test fails if the file is stale, and CI runs it on real pgTAP
  (`supabase test db`).

Cases:

- each rule (percentage, per present student, per session, fixed monthly, room rent) with partial payments, a
  reversal in the same month, a reversal the next month (counts on its own date), a refund, a make-up payment and
  make-up attendance, and a substitute session;
- also: a draft session ignored; a rule change between months; fixed monthly for a deactivated teacher; room rent
  below zero; rounding at half a piastre;
- **the hand-calculated month below, to the piastre.**

Lock and payout:

- approval freezes the month;
- refused on a locked month: a bonus, an advance, reversing an adjustment, a rule effective inside it, an update to
  a rule in force for it, and a second approval;
- update and delete of `teacher_statements` are refused for the owner too;
- approval is refused for a stale expected figure, a month not yet ended, or a month out of order;
- a late session approval and an amendment appear in the next month and freeze with it;
- refused payouts: on an open month, or above remaining; the same key twice gives one entry.

Access:

- teacher A reads their own statement but not teacher B's (function refused, no view rows, no ledger rows);
- front desk and assistants see no payouts or adjustments (`ledger_entries`, `ledger_lines`, the view,
  `teacher_statements`) and cannot call the statement, report, payout or approval functions;
- the accountant can approve and pay; front desk cannot.

Live suite (test project only):

- a teacher signs in and reads only their own statement;
- front desk and assistant see no payouts;
- the same payout key twice gives one entry;
- a locked month refuses a bonus;
- the hand month gives the same figures on Supabase.

Browser: owner flow and teacher flow in Arabic at 375 px, PDF printed, the Excel file opened.

### The hand-calculated month (November 2026, in EGP; the fixture stores piastres)

| Teacher (rule) | Inputs | Payable | Adjustments | Due |
| --- | --- | --- | --- | --- |
| A, 35% (C-101, monthly 400, Main) | Payments 8 × 400 + 250 + 200 + 160 + a 400 make-up payment collected at the C-102 door = 4,210; an October payment reversed on 9 Nov −400; a refund on 20 Nov −200 → **3,610**. C-101 held 4 sessions: A taught 3, C substituted on 17 Nov → A's share ¾ = **2,707.50** | 35% × 2,707.50 = 947.625 → **947.63** | bonus +200 (exam marking) | **1,147.63** |
| B, 25 per present student (C-102, per session 60, Main) | Approved sessions on 4, 11, 18, 25 Nov: present 12 + 11 + 13 (one a make-up from C-101) + 10 = **46**. The 30 Nov session is still a draft and does not count | 46 × 25 = **1,150.00** | deduction −100 (late twice) | **1,050.00** |
| C, 600 per session (C-103, package, Nasr City) | Own sessions on 5, 12, 19 Nov + the C-101 substitute session on 17 Nov = **4** | 4 × 600 = **2,400.00** | none (an advance of 500 cash on 15 Nov is a payment, not an adjustment) | **2,400.00** |
| D, fixed 3,000 (Nasr City) | none | **3,000.00** | none | **3,000.00** |
| E, room rent 150 (C-104, monthly 300, Nasr City) | Payments 12 × 300 + 150 = 3,750; a 13 Nov payment reversed on 14 Nov −300 → **3,450**; 4 sessions | 3,450 − 4 × 150 = **2,850.00** | none | **2,850.00** |
| **Total** | | | | **10,447.63** |

Paid for November: C's advance of 500 (15 Nov). After approval on 1 Dec, payouts on 2 Dec: A 1,147.63 (InstaPay) and
D 1,500 (cash, partial). Paid **3,147.63**, remaining **7,300.00**. Dues by home branch: Main 2,197.63, Nasr City 8,250.00.

After approval:

- 2 Dec: a 24 Nov C-101 payment of 400 is reversed. It counts in A's **December** collections; November is unchanged.
- 3 Dec: the 30 Nov C-102 session is approved with 9 present. B's November statement still says 1,150 (due 1,050);
  B's December statement shows "late changes to November: +1 session, +9 present = **+225.00**".
- 4 Dec: a bonus for November is refused. B's rule changed to 30 from 15 Nov is refused; from 1 Dec it is accepted.

Billed, collected and outstanding for the owner report will be added to the same fixture by hand, before any SQL is
written.

## Order of work after approval

1. Cases, the hand month and the generated pgTAP file, all failing first.
2. Migration; PGlite and pgTAP green.
3. Engine functions; the engine cases green.
4. Data layer (`money/db.ts`, `api/money.ts`, `money/hooks.ts`), then the screens.
5. `db push` to the **test project** (it is `ACTIVE_HEALTHY` today; if it reports `INACTIVE` I stop and tell you),
   the live suite, then the browser walkthrough.
6. Code review of the branch (as for step 6), with fixes.
7. Release by `docs/RELEASE.md`. Before anything touches production, a read-only check of whether any real center
   (not the Demo Center) has ledger entries. **If one does, I stop: a full backup is required first.** Otherwise I
   ask for your yes before `db push` to production, then merge, and you publish in Lovable.

## Changes after the review (approved 22 December 2026)

Migration `20261222193000_step7_review_fixes.sql` (the first one was already on the test project, so it fixes forward).

1. **Coming back after leaving.** The leaving date is kept and the return date recorded (`teacher_leave_periods`,
   written by the database when a teacher is reactivated). Fixed monthly pay counts the months of leaving and
   returning, and nothing for the whole months between.
2. **Collections in a month without an approved session** go to the teacher of the class's nearest approved session,
   counted in days from the month (the earlier one when two are as near), not to the class's current teacher. A class
   that never had an approved session: its teacher. If a nearer session is approved later, the money moves to its
   teacher: the first teacher's next statement gives it back, so it is never paid twice.
3. **"Changes to earlier months"** lists a month only while something of it is not settled. Each line is now −
   approved − already settled, and the lines add up to the statement's late changes.
4. **A retry that crosses its first attempt** gets the saved approval or payout, not a refusal. The approve and
   payout buttons wait while a pay write of that teacher is saving and until the new figures are read.
5. **Speed:** a statement goes over the teacher's earlier months at most twice, instead of up to five times. Storing
   each month's figure, so that they are not computed again at all, comes after the release.

## Out of scope

- recording refunds from a screen (today only a direct insert);
- splitting one teacher's pay across branches;
- pay cycles other than the calendar month;
- teacher sign-off of their statement;
- automatic recovery of rent a teacher owes.
