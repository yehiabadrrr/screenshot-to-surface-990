# Markazly architecture (as of 28 November 2026, step 3: sign-in and roles)

This describes the working tree at `104606b`. Four of its commits (`9ca8797`…`104606b`: persisted catalog,
ledger/attendance schema, sprint report) are not on `origin/main` yet. The live site matches `cb00437`.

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
| `onboarding.tsx` | `/onboarding` | First center (name + first branch) via `createCenter`; the creator is owner |
| `invite.$token.tsx` | `/invite/$token` | Invitation link from WhatsApp: sign in, preview, accept; teacher-invited assistants wait for the owner |
| `device.tsx` | `/device` | Pairs a shared front-desk device (anonymous account) with the owner's one-time code |
| `_console.tsx` | layout | Guard + shell. Loads the user's centers (`getMyCenters`), students, and the persisted catalog for customer centers, then mounts `LedgerProvider`. On a shared device, `DeviceGate` (`src/components/app/device-gate.tsx`) shows the PIN screen until someone switches in; that person is the console's user. `RoleGuard` sends screens a role may not open to its home (`src/lib/access.ts`, mirroring RLS) |
| `_console.*.tsx` | `/overview`, `/students`, `/students/$id`, `/classes`, `/attendance`, `/finance`, `/teachers`, `/reports`, `/communications`, `/settings` | The console |

`src/lib/`: domain logic (`ledger.ts`, `billing.ts`, `finance.ts`, `business-date.ts`), the store
(`ledger-store.tsx`), seed data (`data.ts`, `ledger-seed.ts`, `demo-seed.ts`), data access (`api/*.ts` server
functions, `students/*`, `catalog/*`), i18n (`i18n*.ts(x)`, `l10n.ts`, `format.ts`).

## Where state lives

| State | Customer center | Demo (`/demo`, in-browser) |
| --- | --- | --- |
| Account, center, branches, role | Supabase (`memberships`, `centers`, `branches`) via `useCenter()` (`src/lib/center-context.tsx`); staff, invitations, PINs and devices through `src/lib/api/staff.ts` (Settings) | `LOCAL_DEMO_CENTER`, role `owner`, no account |
| Students | Supabase `students`, via `src/lib/students/source.ts` (server functions in `src/lib/api/students.ts`) | Same hooks, local store seeded from `data.ts` `students` |
| Teachers, classes, schedules, enrollments, billing rules | Supabase (migration `20261127110000`), `src/lib/api/catalog.ts` → `buildCatalog` (`src/lib/catalog/model.ts`) | `data.ts` `teachers`, `classes`, `seedEnrollmentRules`; rule edits in memory |
| Ledger entries | **Browser memory, starts empty** (`useState` in `LedgerProvider`) | `seedLedger` from `ledger-seed.ts` (Jun → 17 Nov 2026) |
| Attendance sessions and marks | **Browser memory, starts empty** | `seedSessions` (empty; marks made in the tab) |
| Period and branch filter | `LedgerProvider` (`period`, `branch`, `filter`, `compare`) | Same |
| Language, theme, sidebar | `localStorage` (`centeros-lang`, theme, sidebar) | Same |

A refresh loses every ledger entry and attendance mark in both kinds of center. The schema for them exists
(migration `20261127120000`) but no code calls it.

`LedgerProvider` (`src/lib/ledger-store.tsx`) is the one store. Writes run synchronously against
`ref.current` so callers get the new id back: `recordPayment`, `correct`, `sellPackage`, `setMark(s)`,
`finalize`, `amend`, `setClassRule`, `setEnrollmentRule` (the last two write to Supabase for customer centers
via `CatalogActions`). Business "today" is `todayIso()` = `cairoToday()` (`src/lib/business-date.ts`).

## Ledger model (`src/lib/ledger.ts`)

`LedgerEntry`: `id`, `type`, `studentId`, `classId?`, `branch` (name), `date` (business date), `amount`
(always positive), `method?`, `status` (`Completed` | `Pending`), `reference?`, `note?`, `enteredBy`
(display name), `enteredAt`, `reversesId?`, `replacesId?`, `reason?`, `sessionId?`, `packageSessions?`.

| Type | What it is | Created by | Balance effect |
| --- | --- | --- | --- |
| `Charge` ("invoice", ids `INV-n`) | Tuition billed: monthly fee, session charge, package sale (`packageSessions` set) | Seed (monthly fees); `finalizeSession`/`amendAttendance` (session charges); `sellPackage` | + |
| `Payment` (`TX-n`) | Money received; method Cash, InstaPay, Fawry, Bank transfer or Other | `appendPayment` (Record payment dialog); replacement in `correctEntry` | − |
| `Refund` | Money returned; needs a method | **Seed only**, no UI | + |
| `Discount` | Reduction on charges | **Seed only**, no UI | − |
| `Reversal` | Cancels one entry (`reversesId`, `reason`); amount copies the original | `correctEntry` (payments, refunds, discounts), `amendAttendance` (session entries) | none itself; excludes the original |
| `PackageUse` | One prepaid session consumed, amount 0 | `finalizeSession`, `amendAttendance` | none |

Rules in code: entries are never edited; `correctEntry` refuses `Charge`, `Reversal` and `PackageUse` and
anything already reversed, and requires a reason. Ids come from `nextId` (max existing + 1).

Derived figures (all in `ledger.ts`, consumed through `useFinance()` in `src/lib/use-finance.ts`):

- `counts(e)`: completed, not reversed, not `Reversal`/`PackageUse`. `reversedIds` covers all time, so a
  reversal also removes the original from past periods.
- `balancesAsOf(entries, asOf, branch)`: per student, Charge + Refund − Payment − Discount, entries dated ≤ `asOf`.
- `computeMetrics(entries, filter)`: billed, discounts, net billed, gross collections, refunds, net
  collections, pending (count and sum), reversed, outstanding (sum of positive balances at `filter.to`),
  prepaid, students owing, `byMethod`, `refundsByMethod`.
- `collectionsForClasses`, `billedByClass`; periods: `periodFilter` (month to date), `comparisonFilter`
  (same number of days, previous month), `monthEnd`, `prevMonth`.
- `useFinance()` also returns a six-month series, `billedStudents`, and `teacherPayables`.

## Billing models per class (`src/lib/billing.ts`)

`BillingRule` = `monthly {fee}` | `per_session {rate, chargeNoShow}` | `package {sessions, price, countNoShow}`.
A class has a default rule; an enrollment may override it (`ruleFor` returns the rule and its source).

`sessionOutcome(rule, mark, packageRemaining)`:

| Rule | Present | Absent | Excused | Unmarked |
| --- | --- | --- | --- | --- |
| Monthly | nothing | nothing | nothing | nothing |
| Per session | charge `rate` | charge only if `chargeNoShow` | nothing | nothing |
| Package | 1 `PackageUse` | 1 use only if `countNoShow` | nothing | nothing |

A package with no sessions left charges `packageSessionPiastres(price, sessions, k)`: floor(price / n) piastres, with
every n-th such session taking the remainder, so n of them add up exactly to the package price. All money in the
app and the database is integer piastres (`src/lib/money.ts`); only `formatMoney` and form inputs use pounds.
`packageRemaining` = sessions bought − uses (non-reversed). `finalizeSession` posts one entry per rostered
student and skips students who already have a live linked entry; `amendAttendance` reverses the linked entry
and posts the new outcome dated today, only when the billing effect changes. Monthly fees are **not** posted by
any code path except the demo seed.

## Teacher pay (`src/lib/finance.ts`, `src/lib/data.ts`)

`CompensationModel` = `monthly {amount}` (fixed) | `per_session {amount}` | `per_student {amount}` |
`percentage {percent}`. `teacherPayout(model, {sessions, attendingStudentSessions, collectedTuition})`,
in integer piastres, rounded once to the piastre. `payableOf(teacher, collected)` takes `collected` from the ledger
(`collectionsForClasses` over the teacher's classes) but `sessions` and `attending` from fields on the
`Teacher` object, which are random sample numbers in `data.ts`. Persisted teachers get 0 for both
(`modelFromTeacher`), so only percentage payouts are meaningful. Payouts are never recorded as paid.

## Screens

| Screen | Reads | Writes | State |
| --- | --- | --- | --- |
| Overview `_console.overview.tsx` | `useFinance`, `useLedger` (sessions, classes), `useAttention` (`src/lib/attention.ts`), `overview-display.ts` | none (links into Attendance and Students; wa.me reminder links) | Money is demo/in-memory |
| Students `_console.students.index.tsx` | Students (Supabase), balances from the in-memory ledger | Add student (`add-student.tsx`, Supabase, enrolls in persisted classes); CSV export | Balance sort disabled |
| Student profile `_console.students.$id.tsx` | Student, enrollments, statement (`TxnList`), rules | Edit student (Supabase); enroll / end enrollment (Supabase); per-student rule; sell package, record payment, correct entry (memory) | Mixed |
| Classes `_console.classes.tsx` | Catalog, `billedByClass` | New / Edit class (`class-dialog.tsx`, Supabase); rule editor (`rule-editor.tsx`) | Demo catalog read-only |
| Attendance `_console.attendance.tsx` | Classes for the day, roster, rules, outcome preview | `setMark(s)`, Mark all present, `finalize`, `amend` with reason | All in memory; "acting as" a teacher is a UI switch |
| Finance `_console.finance.tsx` | `useFinance`, entries list with type filter | Record payment, Correct (`correct-entry.tsx`); CSV export | In memory; no refund/discount entry, no pending confirmation |
| Teachers `_console.teachers.tsx` | Teachers, payables | Add / Edit (`teacher-dialog.tsx`, Supabase) for customer centers | Demo roster read-only; no payout statement or settlement |
| Reports `_console.reports.tsx` | Links to Finance and Students exports | none | "Planned reports" placeholder |
| Communications `_console.communications.tsx` | Students with balances | wa.me click-to-chat links | Templates and send queue placeholder ("Not built yet") |
| Settings `_console.settings.tsx` | `useCenter` | Language, theme | Center profile and branches read-only |
| Shell `shell.tsx`, `command-search.tsx` | Students, classes | none | |

## Arabic and RTL

- `I18nProvider` (`src/lib/i18n.tsx`): `t(key, vars)` looks the English string up in one merged map
  (`arBase` + `arExtra` in `i18n-ar.ts` + `arUi` in `i18n-ar-ui.ts`); a missing key falls back to English.
  Keys are the English source strings. Default language is **English**; the choice is saved in `localStorage`
  (`centeros-lang`) and sets `<html lang dir>`.
- `src/lib/l10n.ts`: localized dates, times, weekdays, rule summaries (`ruleSummary`), billing outcomes
  (`outcomeText`), ledger notes (`noteText`), error text. `src/lib/format.ts`: `formatMoney` (`EGP 1,200` /
  `1,200 ج.م`, Latin digits in both), `formatPercent`, `formatNumber`.
- RTL uses logical Tailwind utilities, `dir` on Radix selects, and `<bdi>`/`dir="ltr"` for codes and phone numbers.
- Student search (`src/lib/api/students.ts`) is a plain `ilike` on name, code and phone: no Arabic letter
  normalization and no Arabic-Indic digits.
