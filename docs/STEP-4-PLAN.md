# Step 4: the console on real data (plan, 29 November 2026)

Branch `step-4-data`, from `origin/main` at `5dd327d`. Goal: real centers keep money and attendance in Supabase;
`/demo` (and the Demo Center) stays in the browser. No screen changes how it looks, except the copy and the
"awaiting confirmation" items the brief removes.

## What the code and database have today (differences from the brief)

1. **There are no `record` or `reverse` database functions.** Migration `20261128120000` lets the API insert
   payments and reversals directly into `ledger_entries` (RLS decides who may), with a client-supplied uuid so a
   retried insert fails instead of duplicating. `approve_session`, `amend_attendance` and `sell_package` exist but
   take no idempotency key: a retried approval fails with "already approved", a retried amendment with "status is
   unchanged", and a retried package sale **sells a second package**.
2. **The overview and finance figures have no aggregate read model.** `collections_daily` has payments and
   refunds only; billed, discounts, reversed, outstanding, prepaid, students owing and billed students need sums
   over the ledger. PostgREST aggregates are off on Supabase, so without a function the browser would have to
   download every per-student row, which item 8 rules out.
3. **Low packages and attendance rates have no read model either** (`package_remaining` is internal, and the
   attendance rate beside each student is computed from in-memory sessions).
4. **Realtime is not enabled for any table** (no table is in the `supabase_realtime` publication).
5. **The backup precondition is not in place.** Docker is not installed on this machine, and production
   (`woyazulvvgxilsawkved`) has no Supabase backups: `supabase backups list` returns an empty list with point-in-time
   recovery off (free plan). See "Release" below.
6. The demo numbers change with items 6 and 7, on purpose: the demo seed has 9 pending payments (the database
   seed already leaves them out), and reversals now count on their own date. Every demo reversal falls in the same
   month as its original, so whole-month figures do not move; balances on a date between an original and its
   reversal, and month-to-date comparison windows, can.

## Migration needed (needs approval: schema and money)

One new migration, `supabase/migrations/<ts>_step4_money_writes_read_models.sql`, additive only:

| Object | Purpose |
| --- | --- |
| `record_payment(p_id uuid, …)` | Records a payment. `p_id` is the idempotency key and the entry id: the same key returns the same entry, a key reused with different details is refused. |
| `reverse_entry(p_id uuid, p_entry uuid, p_reason text, …)` | Reverses one entry on today's date, same key rule. |
| `correct_payment(p_reversal_id, p_replacement_id, p_entry, p_reason, p_amount)` | Reversal plus replacement payment in one transaction (today: two separate writes). |
| `sell_package(p_enrollment, p_id uuid)` | Same as today plus the key, so a retry never sells twice. |
| `approve_session(p_session, p_request uuid)` | Stores the request id on the session; a retry with the same id returns the first result. |
| `amend_attendance(…, p_request uuid)` | Stores the request id on the amendment (unique); a retry returns the first amendment. |
| `finance_summary(p_center, p_from, p_to, p_branch)` | One row: billed, discounts, gross, refunds, net, reversed, outstanding, prepaid, students owing, billed students, by method. Security invoker: RLS decides. |
| `finance_months(p_center, p_months date[], p_branch)` | The six-month series for the overview chart. |
| `package_balances` view | Prepaid sessions left per student and class (low-package alerts, profile). |
| `student_attendance_rates` view | Present / marked per student, from approved and draft marks. |
| `supabase_realtime` publication | Adds `attendance` and `sessions`, so a second device sees marks within a second. |

The old direct-insert grants stay (the live site uses none of them yet), so the migration is safe to apply before
the app is merged. pgTAP and PGlite tests cover each function, every role, retries with the same key, and the
two-device case.

## Engine (items 1 and 7)

`src/lib/money-engine.ts` holds every money and attendance calculation as pure functions: balances, metrics,
attendance outcomes, package usage, posting and amendment, teacher payouts and payables, the overview's
reconciliation, periods. `ledger.ts`, `billing.ts` and `finance.ts` fold into it; weekday helpers move to
`schedule.ts`. Tests first, with the current demo numbers as expected values; they pass before and after the move
and after the Supabase swap. For real centers the engine only previews (what a mark will charge, the balance after
a payment); the database computes the figures. A shared case table runs through the engine and through the SQL
on PGlite, so both give the same piastres.

Rule changes, each in its own commit with the expected numbers updated in the diff:

- no "Pending" status: removed from the type, the seed, the record-payment dialog, overview and finance;
- a reversal counts on its own date and the original stays in its own period (as `ledger_effects` does).

## Data layer (items 2 to 5, 9)

- `src/lib/data/`: server functions (`requireSupabaseAuth`, so RLS applies) for every read and write, React Query
  hooks on top, and the same interface implemented in memory for the Demo Center and `/demo` (the
  `StudentSource` pattern). Screens call hooks only.
- Writes are optimistic: the change shows at once, saves in the background, and on failure stays on screen
  marked "not saved yet" with Retry. Each form submission gets one key (uuid) that every retry reuses.
- Attendance saves one row per student (upsert on `(session_id, student_id)`), never the whole session;
  realtime on `attendance`/`sessions`, plus refetch on focus and on reconnect as a fallback.
- Paged reads: student balances for the visible page from `student_balances`, figures from `finance_summary`,
  collections from `collections_daily`/`collections_by_shift`, payables from `teacher_payables_monthly`, the
  transaction list from `ledger_entries` by range. The console stops loading every student and entry.

## Screens, one commit each (tests passing)

students → classes → attendance → finance → overview → communications → reports. Then: copy (no "Demo only" or
"resets on refresh" for real centers), Arabic by default with `<html lang="ar" dir="rtl">` from the server, the
live two-device test (item 11), and `ARCHITECTURE.md`/`AGENTS.md`.

## Release

`docs/RELEASE.md` 3.1 now requires a full backup and no longer accepts the JSON export. Before this step reaches
production one of these must be in place:

1. Docker Desktop installed, so `supabase db dump` (pg_dump) works; or
2. production on the Pro plan, with a daily backup listed by `supabase backups list` (point-in-time recovery
   optional); or
3. PostgreSQL 17 client tools installed natively and `pg_dump` run against the production connection string by
   the owner (who types the database password).
