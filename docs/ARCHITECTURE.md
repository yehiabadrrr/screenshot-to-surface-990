# Markazly architecture (as of 29 November 2026, step 5: editable setup and a guided start)

This describes branch `step-5-setup`. Real centers keep money and attendance in Supabase; the Demo Center and
`/demo` keep them in the browser. Migration `20261130090000` (step 5) is applied to the test project only.

## Stack

- **Framework**: TanStack Start (SSR + server functions) with TanStack Router file routes, React 19, Vite 8
  via `@lovable.dev/vite-tanstack-config` (`vite.config.ts`). Entry points `src/start.ts`, `src/server.ts`,
  `src/router.tsx`; the route tree `src/routeTree.gen.ts` is generated.
- **UI**: Tailwind v4 (`src/styles.css`), shadcn components in `src/components/ui/`, app components in
  `src/components/app/`, landing in `src/components/landing/`. Toasts: `sonner`. Charts: `recharts` (shadcn `chart.tsx`).
- **Data**: Supabase (Postgres + Auth). Browser client `src/lib/supabase/client.ts` (publishable key only);
  server functions use `requireSupabaseAuth` (`src/lib/supabase/auth-middleware.ts`), which builds a client
  from the signed-in user's JWT, so RLS applies to every query. Hand-written types: `src/lib/supabase/types.ts`.
  Server state: TanStack Query. Validation: Zod.
- **Tests**: Vitest + Testing Library; database tests run every migration on PGlite (`src/test/rls.test.ts`,
  `src/test/ledger-db.test.ts`); a live RLS suite (`src/test/rls-live.test.ts`) skips without a test project.

## Routing and folders

| Route file | Path | Notes |
| --- | --- | --- |
| `index.tsx` | `/` | Landing page (light/dark), CTA to `/demo` |
| `demo.tsx` | `/demo` | Sets the session flag (`enterDemo`, `src/lib/demo-mode.tsx`) and redirects to `/overview` |
| `login.tsx` | `/login` | One-time code by SMS (`VITE_AUTH_CHANNEL=sms`) or email, Egyptian numbers with Arabic digits (`src/lib/phone.ts`); name asked once. No passwords: `signup`, `forgot-password`, `reset-password` redirect here. Signed out 30 days after the code (`src/lib/auth-session.ts`) |
| `onboarding.tsx` | `/onboarding` | First center (name + first branch) via `createCenter`; the creator is owner; then `/setup` |
| `setup.tsx` | `/setup` | Setup wizard (owner): "how do students pay?" and "how are teachers paid?" become `centers.preset_billing` / `preset_pay`, the starting model of new class and teacher forms (`src/lib/setup/presets.ts`); Skip allowed |
| `invite.$token.tsx` | `/invite/$token` | Invitation link from WhatsApp: sign in, preview, accept; teacher-invited assistants wait for the owner |
| `device.tsx` | `/device` | Pairs a shared front-desk device (anonymous account) with the owner's one-time code |
| `_console.tsx` | layout | Guard + shell. Loads the user's centers (`getMyCenters`), students, and the persisted catalog for customer centers, then mounts `LedgerProvider`. On a shared device, `DeviceGate` (`src/components/app/device-gate.tsx`) shows the PIN screen until someone switches in; that person is the console's user. `RoleGuard` sends screens a role may not open to its home (`src/lib/access.ts`, mirroring RLS) |
| `_console.*.tsx` | `/overview`, `/students`, `/students/$id`, `/classes`, `/attendance`, `/finance`, `/teachers`, `/reports`, `/communications`, `/settings` | The console |

`src/lib/`: domain logic (`money-engine.ts`, `schedule.ts`, `business-date.ts`), the data layer (`money/`), the store
(`ledger-store.tsx`), seed data (`data.ts`, `ledger-seed.ts`, `demo-seed.ts`), data access (`api/*.ts` server
functions, `students/*`, `catalog/*`), i18n (`i18n*.ts(x)`, `l10n.ts`, `format.ts`).

## Where state lives

| State | Real center | Demo Center and `/demo` (in-browser) |
| --- | --- | --- |
| Account, center, branches, role | Supabase (`memberships`, `centers`, `branches`) via `useCenter()` (`src/lib/center-context.tsx`); staff, invitations, PINs and devices through `src/lib/api/staff.ts` (Settings) | `/demo`: `LOCAL_DEMO_CENTER`, role `owner`, no account |
| Students | Supabase `students`; the list reads the `student_list` view (students + balance), paged and filtered in the database (`src/lib/api/students.ts`) | Same hooks; `/demo` uses a local store seeded from `data.ts` `students` |
| Teachers, classes, schedules, enrollments, billing rules | Supabase, `src/lib/api/catalog.ts` → `buildCatalog` (`src/lib/catalog/model.ts`) | `data.ts` `teachers`, `classes`, `seedEnrollmentRules`; rule edits in memory |
| Ledger entries | Supabase `ledger_entries`, read as `ledger_lines`, written only through the database functions | `seedLedger` from `ledger-seed.ts` (Jun → 17 Nov 2026), in `LedgerProvider` |
| Attendance sessions and marks | Supabase `sessions`, `attendance`, `attendance_amendments` | `seedSessions` (empty; marks made in the tab) |
| Unsaved writes | The save queue (`src/lib/money/save-queue.tsx`), kept in `localStorage` per center and person until saved | none (writes apply at once) |
| Period and branch filter | `LedgerProvider` (`period`, `branch`, `filter`, `compare`) | Same |
| Language, theme, sidebar | `localStorage` (`centeros-lang`, theme, sidebar) | Same |

The console still loads the center's whole student roster once (`useAllStudents`) for search, rosters and code ↔
uuid lookups; money and attendance are never loaded wholesale for real centers.

## Data layer (`src/lib/money/`, step 4)

Screens read and write money and attendance only through the hooks in `src/lib/money/hooks.ts`. Each hook
returns the same shape in both modes: real centers query Supabase through the server functions in
`src/lib/api/money.ts` (`requireSupabaseAuth`, so RLS applies; the queries themselves are in
`src/lib/money/db.ts`, which the live suite also uses), cached with React Query under `["money", centerId, …]`;
the Demo Center and `/demo` compute the same results with the money engine over `LedgerProvider`.

| Hook | Real center reads | Used by |
| --- | --- | --- |
| `usePeriodFigures(filters)` | `finance_summaries` (any number of periods in one call) | `useFinance` (Overview, Finance), today's collections |
| `usePayables(filters)` | `teacher_payables_monthly` | `useFinance` |
| `useBalances(codes)`, `useQueuedBalanceDelta()` | `student_balances` for the given students | Student profile, Record payment |
| `useStudentEntries(code)` | `ledger_lines` for one student | Student profile (statement) |
| `useLedgerPage(q)`, `useLedgerExport()` | `ledger_lines`, filtered and paged (type, status via `is_reversed`, method) | Finance, Overview activity |
| `useOwing(q)` | `student_balances_as_of`, positive, largest 200, with the total | `useAttention` |
| `usePackageLeft(codes)` | `package_balances` | Profile, Attendance, `useAttention` |
| `useAttendanceRates(codes)` | `student_attendance_rates` | Students list |
| `useSessions(q)` | `sessions` + `attendance` + `attendance_amendments` (+ posted entries); `live`: realtime on both tables, refetch on focus and every 20 s | Attendance, Overview, profile history, `useAttention` |

Writes (`useMoneyWrites()`): `recordPayment`, `correct`, `sellPackage`, `setMarks`, `approve`, `amend`. For real
centers each becomes a save-queue job with the idempotency key of its form submission (one per opening of a
dialog). Jobs run one at a time, in order; the change shows at once (queued entries and marks are laid over the
query results, with a "Saving…" or "Not saved yet · Retry" badge, and the header strip counts unsaved changes);
on success every money query of the center is invalidated. Failed jobs stay in `localStorage` and are sent
again, with the same keys, when the console opens or the browser comes back online. A newer mark for a student
replaces an unsaved older one.

Database functions (migration `20261129100000`): `record_payment` (dated today; front desk payments go into the
person's open shift, opened if needed; branch = the class's, else the student's), `reverse_entry`,
`correct_entry` (reversal + replacement, both today, one transaction), `sell_package(p_enrollment, p_id)`,
`mark_attendance` (opens the session, saves one row per student; `p_only_unmarked` for "Mark all present"),
`approve_session(p_session, p_request)`, `amend_attendance(…, p_request)`. The key is the new entry's id or is
stored on the row it created, so a retry returns the first result and a key reused with other details is refused.

## Ledger model (`src/lib/money-engine.ts`)

`LedgerEntry`: `id` (entry code), `type`, `studentId` (code), `classId?` (code), `branch` (name), `date` (business
date), `amount` (always positive), `method?`, `reference?`, `note?`, `enteredBy` (display name), `enteredAt`,
`reversesId?`, `reversesType?`, `replacesId?`, `reason?`, `sessionId?`, `packageSessions?`, `packageOverage?`.
There is no status: a payment is recorded once received.

| Type (database) | What it is | Balance effect |
| --- | --- | --- |
| `Charge` (`invoice`, `INV-n`) | Monthly fee, session charge, package sale (`packageSessions` set) | + |
| `Payment` (`payment`, `TX-n`) | Money received; Cash, InstaPay, Fawry, Bank transfer or Wallet | − |
| `Refund` (`refund`) | Money returned; needs a method | + |
| `Discount` (`discount`) | Reduction on charges | − |
| `Reversal` (`reversal`) | Cancels one entry (`reversesId`, `reason`), same amount and method | the opposite of the original, on its own date |
| `PackageUse` (`package_use`) | One prepaid session consumed, amount 0 | none |

Effective date (the same in the engine and the SQL views): every entry counts on its own business date, and a
reversal subtracts its original's effect on the reversal's date, so a closed month never changes. Corrections
(`correctEntry` / `correct_entry`) date the reversal and the replacement today. `src/test/engine-sql-parity.test.ts`
runs the demo ledger through both and finds the same figures to the piastre.

Derived figures: `balancesAsOf`, `computeMetrics` (billed, discounts, net billed, gross collections, refunds, net
collections, reversed in the period, outstanding and prepaid at the period's end, students owing, by method: amount
net of reversals and count of payments recorded), `billedByClass`, `collectionsForClasses`, `billedStudents`,
`collectionsReconcile` (the overview's check that methods add up to gross collections), periods (`periodFilter`,
`comparisonFilter`, `monthEnd`, `prevMonth`).

## Billing models per class (`src/lib/money-engine.ts`)

`BillingRule` = `monthly {fee}` | `per_session {rate, chargeNoShow}` | `package {sessions, price, countNoShow}`.
A class has a default rule; an enrollment may override it (`ruleFor` returns the rule and its source).

`sessionOutcome(rule, mark, packageRemaining)` (SQL: `session_outcome`):

| Rule | Present | Absent | Excused | Unmarked |
| --- | --- | --- | --- | --- |
| Monthly | nothing | nothing | nothing | nothing |
| Per session | charge `rate` | charge only if `chargeNoShow` | nothing | nothing |
| Package | 1 `PackageUse` | 1 use only if `countNoShow` | nothing | nothing |

A package with no sessions left charges `packageSessionPiastres(price, sessions, k)`: floor(price / n) piastres, with
every n-th such session taking the remainder, so n of them add up exactly to the package price. All money in the
app and the database is integer piastres (`src/lib/money.ts`); only `formatMoney` and form inputs use pounds.
`packageRemaining` = sessions bought − uses (non-reversed). Approval posts one entry per marked student; an
amendment reverses the linked entry and posts the new outcome dated today, only when the billing effect changes
(fixed in `20261129100000`: changing an unmarked or absent student to a billable status used to post nothing).
Monthly fees for real centers are posted only when a student joins after the 1st (`enrollments_invoice_on_join`);
nothing calls `post_monthly_invoices` on the 1st yet.

Term fee (`term {price, installments}`): attendance bills nothing; installment k is due k − 1 months after the term
starts (`enrollments.term_from`: the enrollment's start, or the day its rule became a term fee) and is
floor(price / n), the last taking the remainder (`termInstallmentPiastres` / `term_installment_piastres`). Each is
posted once (unique per enrollment and number), dated the day it is posted so closed months never change: the first
on enrollment, the rest by `post_due_installments`, which the console calls once a day per browser.

Extras (`extras` table; `src/lib/extras.ts`): booklets, exam and registration fees, charged by `charge_extra` as one
invoice of price × quantity with the form's idempotency key. Add student offers the registration fee, ticked.

## Teacher pay

Real centers: `teacher_payables_monthly`. Pay follows who taught each approved session (`sessions.teacher_id`),
per the rule in force on the month's last day: fixed monthly, per session, per present student, or a percentage
of the collections of the classes taught (shared by sessions taught), or room rent (that collections share minus
rent × sessions taught, not clamped: negative means the teacher owes the center). Demo: `payableOf(teacher, collected)` in the
engine, with the sample session and attendance counts in `data.ts`. Payouts are never recorded as paid in the UI.

## Screens

| Screen | Reads | Writes |
| --- | --- | --- |
| Overview `_console.overview.tsx` | `useFinance`, `usePeriodFigures` (today), `useSessions` (period, comparison, ten weeks), `useLedgerPage` (activity), `useAttention`, `overview-display.ts` | none (links into Attendance and Students; wa.me reminder links) |
| Students `_console.students.index.tsx` | `student_list` (balances, segments, balance filter, paged), `useAttendanceRates` | Add student (Supabase); CSV export (every matching page) |
| Student profile `_console.students.$id.tsx` | Student, enrollments, `useStudentEntries`, `useBalances`, `usePackageLeft`, `useSessions` (history) | Edit student, enroll / end enrollment, per-student rule (Supabase); sell package, record payment, correct entry, charge an extra (save queue) |
| Classes `_console.classes.tsx` | Catalog, `useExtras` | New / Edit class (required: name, branch, price; the rest under More details), rule editor incl. term fee in installments, closed classes reopened; Extras and fees (owner, accountant); Demo catalog read-only |
| Attendance `_console.attendance.tsx` | `useSessions` (live, with postings), `usePackageLeft`, rules, outcome preview | Marks per student, Mark all present (unmarked only), finalize, amend with reason (save queue) |
| Finance `_console.finance.tsx` | `useFinance`, `useLedgerPage` | Record payment, Correct (save queue); CSV export (`useLedgerExport`) |
| Teachers `_console.teachers.tsx` | Teachers and pay rules | Add / Edit (required: name, pay rule from the preset; phone, subjects, branch, active under More details); former teachers listed to reactivate; no payout statement or settlement |
| Reports `_console.reports.tsx` | Links to Finance and Students exports | none |
| Communications `_console.communications.tsx` | `useAttention` (owing guardians) | wa.me click-to-chat links |
| Settings `_console.settings.tsx` | `useCenter` | Owner: center name, logo (`centers.logo_data`, resized in the browser), default language, branches (add, rename), presets; everyone: language, theme, PIN |
| Members `_console.members.tsx` | `center_staff`, `list_invitations` | Owner: invite (WhatsApp link), change role (`set_member_role`), deactivate / reactivate, approve assistants, pair and unpair devices |
| Home screens (Overview, Students, Attendance) | `center_progress` | First-day checklist per role (`src/lib/setup/checklist.ts`), dismissible per person and center in this browser |
| Shell `shell.tsx`, `command-search.tsx`, `unsaved.tsx` | Students, classes, `useAttention`, save queue | Retry unsaved changes |

## Arabic and RTL

- `I18nProvider` (`src/lib/i18n.tsx`): `t(key, vars)` looks the English string up in one merged map
  (`arBase` + `arExtra` in `i18n-ar.ts` + `arUi` in `i18n-ar-ui.ts`); a missing key falls back to English.
  Keys are the English source strings. Default language is **Arabic**, right to left (the server HTML is
  `<html lang="ar" dir="rtl">`; `langBootScript` applies a saved English choice before first paint); the choice is saved in `localStorage`
  (`centeros-lang`) and sets `<html lang dir>`.
- `src/lib/l10n.ts`: localized dates, times, weekdays, rule summaries (`ruleSummary`), billing outcomes
  (`outcomeText`), ledger notes (`noteText`), error text. `src/lib/format.ts`: `formatMoney` (`EGP 1,200` /
  `1,200 ج.م`, Latin digits in both), `formatPercent`, `formatNumber`.
- RTL uses logical Tailwind utilities, `dir` on Radix selects, and `<bdi>`/`dir="ltr"` for codes and phone numbers.
- Student search (`src/lib/api/students.ts`) is a plain `ilike` on name, code and phone: no Arabic letter
  normalization and no Arabic-Indic digits.
