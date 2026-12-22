# Production release runbook

How a database change reaches production. Production is updated **by hand, by the owner, with the Supabase
CLI**. Nothing automatic applies migrations: CI only uses throwaway databases, and merging to `main` only
syncs app code into Lovable. The live site changes when someone presses **Publish → Update** in Lovable. That is
why the order below matters: **database first, then merge, then publish.**

| | Ref | Region | Used for |
| --- | --- | --- | --- |
| Production | `woyazulvvgxilsawkved` ("markezly") | eu-west-1 | Customer data. Never seeded. |
| Test | `gtgzndksvkrorxrvvuko` ("screenshot-to-surface-990 test") | eu-central-1 | Every migration first; demo seed; live checks |

Commands are for PowerShell on this machine. Use `npx.cmd`, not `npx` (script execution is disabled, so
`npx.ps1` is blocked). Run them from the repository root.

## 0. One-time safety settings

Do these once; re-check them before each release.

1. **Supabase GitHub integration off for production.** Supabase dashboard → production project → Project
   Settings → Integrations → GitHub. It must be *not connected*, or connected with automatic production
   deployment disabled. If it were on, merging to `main` could apply migrations without this runbook.
   (It is connected for preview branches only: pull requests show a "Supabase Preview" check, which is skipped.)
2. **Protect `main` on GitHub.** Settings → Branches → Add branch protection rule for `main`: require a pull
   request before merging, and require the status checks `check` and `database` to pass. Lovable syncs
   `main`, so nothing should reach it without CI.
3. **Never put production credentials in GitHub secrets.** CI only ever gets `SUPABASE_TEST_*` values.

## 1. Before you start

- The change is on a branch (for example `step-2-database`) and CI is green on its latest commit: both the
  `check` job and the `database` job (real pgTAP on Supabase Postgres).
- Nobody else is changing the production database. Lovable is not editing the same screens.
- You know which migrations are pending. Compare `supabase/migrations/` with production's history (step 3.2).

## 2. Test project

```powershell
git switch step-2-database
npx.cmd --yes supabase@2 link --project-ref gtgzndksvkrorxrvvuko
Get-Content supabase\.temp\project-ref      # must print gtgzndksvkrorxrvvuko
npx.cmd --yes supabase@2 migration list --linked
npx.cmd --yes supabase@2 db push --linked   # add --include-seed only on a fresh test project
npx.cmd --yes supabase@2 migration list --linked   # local and remote columns must match
```

Then check, on the test project:

- `npx.cmd --yes supabase@2 db query --linked "select count(*) from public.teachers"` and the same for
  `classes` and `students`: the Demo Center has 12 teachers, 18 classes and 300 students.
- Balances: the `student_balances` view must equal the app's calculation for all 300 demo students
  (`src/test/demo-db-seed.test.ts` proves the same thing on PGlite; on a live project, compare the view's
  `balance_piastres` per `student_code` with `balancesAsOf` from `src/lib/ledger.ts`).
- The ledger refuses changes. Each statement must fail with error 42501 and change nothing:
  ```powershell
  npx.cmd --yes supabase@2 db query --linked "begin; update public.ledger_entries set note = 'x' where entry_code = 'TX-41000'; rollback;"
  npx.cmd --yes supabase@2 db query --linked "begin; delete from public.ledger_entries where entry_code = 'TX-41000'; rollback;"
  ```
- Auth settings: `config diff`, then `config push` with `--workdir supabase/remote/test` (see `supabase/README.md`).
- With the `SUPABASE_TEST_*` values set (`.env.test.local`): `npm run test:rls-live` passes. It signs in one test
  user per role in two centers and also creates a teacher and a class.

Stop here if anything fails. Fix it on the branch with a new migration, never by editing one that a project has
already applied.

## 3. Production database

### 3.1 Back up

Take a copy you can restore from before any migration:

```powershell
npx.cmd --yes supabase@2 link --project-ref woyazulvvgxilsawkved
Get-Content supabase\.temp\project-ref      # must print woyazulvvgxilsawkved
npx.cmd --yes supabase@2 db dump --linked -f backups\prod-schema-YYYYMMDD.sql
npx.cmd --yes supabase@2 db dump --linked --data-only -f backups\prod-data-YYYYMMDD.sql
```

Keep `backups\` out of git (it holds customer data) and somewhere safe.

**From step 4 on, production holds real money, and only a full backup will do.** The JSON export used for steps 2
and 3 (read-only `select *` per table) is no longer accepted: it misses `auth.users`, sequences and the exact
schema, and cannot be restored with one command. Use one of these, and stop if none is available:

1. **Docker installed**: the two `db dump` commands above (they run `pg_dump` in Docker). Also dump the auth
   schema: `npx.cmd --yes supabase@2 db dump --linked --schema auth --data-only -f backups\prod-auth-YYYYMMDD.sql`.
2. **Supabase's own backups** (Pro plan or higher): `npx.cmd --yes supabase@2 backups list --project-ref
   woyazulvvgxilsawkved` must list a completed backup from the last 24 hours (or point-in-time recovery must be
   on). An empty `backups` list, as on the free plan, does not count.
3. **Native `pg_dump` 17** (PostgreSQL client tools, no Docker): the owner runs it against the session pooler
   connection string from the dashboard (Connect → Session pooler) and types the database password at the prompt:
   `pg_dump --format=custom --no-owner --file backups\prod-YYYYMMDD.dump "postgresql://postgres.woyazulvvgxilsawkved@<pooler-host>:5432/postgres"`.

Check the backup before going on: the file is not empty, and `pg_restore --list` (option 3) or the dump's
`CREATE TABLE public.ledger_entries` line (option 1) is there.

### 3.2 Check what will run

```powershell
npx.cmd --yes supabase@2 migration list --linked
```

- Every migration already on production must also be in the repository. A remote-only migration means the
  database was changed outside this workflow: stop and reconcile it first.
- The pending ones must be exactly the ones that passed on the test project.

### 3.3 Apply

```powershell
npx.cmd --yes supabase@2 db push --linked
```

- **Never** pass `--include-seed` to production. `supabase/seed.sql` is demo data for local, CI and test only.
- The CLI lists the migrations and asks for confirmation. Read the list before answering.

### 3.4 Verify

```powershell
npx.cmd --yes supabase@2 migration list --linked   # local and remote must match
```

Read-only checks:

- The new tables exist: `select to_regclass('public.ledger_entries'), to_regclass('public.sessions')` returns
  both names.
- Customer data is intact: the number of `students` per center is the same as before the push.
- Roles: `select role, count(*) from public.memberships group by role` shows no `admin`.
- The ledger refuses changes: run the two `begin; … rollback;` statements from step 2 (they must fail).

### 3.4b Auth settings

```powershell
npx.cmd --yes supabase@2 config diff --workdir supabase/remote/production --project-ref woyazulvvgxilsawkved
npx.cmd --yes supabase@2 config push --workdir supabase/remote/production --project-ref woyazulvvgxilsawkved
```

Read the diff first: only the properties declared in that file may change.

### 3.5 Relink to the test project

```powershell
npx.cmd --yes supabase@2 link --project-ref gtgzndksvkrorxrvvuko
```

The CLI should stay linked to the test project between releases, so a forgotten command never reaches
production.

## 4. Merge and deploy the app

Only after step 3 succeeded:

1. Open a pull request from the branch to `main`, wait for CI, then merge. Never force-push `main`.
2. Lovable syncs `main` into the project (the merge appears in the project's history), but the live site does
   not change until it is published: in the Lovable project, **Publish → Update**. Wait until the live site
   serves a new `assets/index-*.js` bundle.
3. Smoke test the live site (`https://markazly.dev`; `https://markezlycom.lovable.app` redirects to it):
   - signing in with an email code (or the link in the email) works; Overview, Students, Classes and Teachers load
     without "Could not load…";
   - creating a class and a teacher works (needs a customer center: the Demo Center's catalog is read-only);
   - `/demo` opens without signing in.

## 5. If something goes wrong

- **A migration fails during `db push`:** the CLI stops at that file; earlier files stay applied. Do not edit
  the failed file if any project applied it. Fix forward with a new migration, test it on the test project,
  then push again.
- **The app misbehaves after the merge:** revert the merge commit on `main` with `git revert` (a new commit, no
  force push). The database changes stay; they are additive, and the previous app keeps working with them.
- **Data is wrong:** fix forward with a migration. Money is never edited in place; corrections are reversal
  entries. Restore from the backup only as a last resort, and only after deciding what happens to changes made
  since it was taken.

## Release log

Record each production release here: date, migrations applied, who applied them, checks run.

| Date | Migrations | By | Checks |
| --- | --- | --- | --- |
| 2026-11-28 | `20261127090000` … `20261128130000` (7 migrations: step 2, schema v2) | yehiabadrrr, with Claude Code | Test project first: counts, 300 balances to the piastre, ledger UPDATE/DELETE refused. Production: read-only JSON backup (no Docker), history 11/11 in sync, 300 students unchanged, no `admin` left, 300 guardians, ledger UPDATE/DELETE/TRUNCATE refused. PR #1 merged as `3e7aa66` after CI; published in Lovable; smoke test: `/demo` and the signed-in console (Overview, Students, Classes, Teachers, Finance, Attendance, Settings) load. Not checked: creating a class and a teacher (no customer center in production). Checked on the test project on 28 November 2026 with step 3 (live suite and in the browser). |
| 2026-11-28 | `20261128200000`, `20261128210000` (step 3: sign-in, invitations, devices, PINs) + production auth settings (anonymous sign-ins on, redirect URLs) | yehiabadrrr, with Claude Code | Test project first: both migrations, auth settings, live RLS suite 13/13 twice (one phone user per role in two centers; creating a teacher and a class included), browser walkthrough in Arabic at 375 px (code sign-in, onboarding, teacher + class, invitation link, PIN, device pairing, writes name the PIN person), Demo Center 12/18/300, ledger UPDATE/DELETE refused. Production: read-only JSON backup, history 13/13 in sync, 300 students unchanged, new tables and functions present, TRUNCATE on the ledger refused, `config push` changed exactly the 2 declared properties. PR #3 merged as `cea8335` after CI; published in Lovable. Smoke test found that Sign out froze the page (redirect loop); fixed in PR #4 and published. Live checks after the fix: `/demo` without sign-in; signed-in Overview, Students, Classes, Teachers, Settings, Attendance load; Sign out lands on `/login`; email sign-in by link works end to end. Not checked on production: creating a class and a teacher (only the read-only Demo Center exists there; checked on the test project). |
| 2026-11-29 | `20261129100000` (step 4: keyed money writes, per-student attendance, read models; `amend_attendance` fix) | yehiabadrrr, with Claude Code | Test project first: migration, history 14/14, Demo Center 292 balances = 6,497,000 piastres (the engine's figure), live RLS suite 14/14 (two devices included), browser walkthrough of a real center (two browsers on one session, 375 px Arabic; four bugs found and fixed before release). Production: **no full backup** (none available; the owner chose to go ahead): read-only JSON export of every table, the history, policies, functions, views and columns; production held only the Demo Center (300 students, no money, no customer center). `db push` with the owner's go; history 14/14, 300 students unchanged, 8 functions and 4 views present, realtime on attendance and sessions, no `admin`, ledger guard triggers present (ledger empty, so UPDATE/DELETE had no row to refuse; TRUNCATE refused). PR #6 merged as `b327970` (one `check` run red on the test project's 20-pairings-a-day limit; the same commit's other `check` run and both `database` runs green); published in Lovable. Smoke test: live site serves `<html lang="ar" dir="rtl">`; `/demo` opens without sign-in, Overview/Attendance/Finance load in Arabic with no errors, no pending items, figures reconcile, Finalize label readable; signed-out `/overview` goes to `/login`. Not checked on production: a signed-in real center (none exists yet). |
| 2026-12-17 | `20261130090000` (step 5: center profile and presets, members deactivated never deleted, `set_member_role`, room-rent pay, term fees in installments, extras and `charge_extra`, `center_progress`, limits counting only unused codes and invitations) | yehiabadrrr, with Claude Code | Test project (resumed after Supabase paused it for inactivity): history 15/15, Demo Center 12/18/300, live RLS suite 16/16 locally and in CI (one CI run failed only because three copies of the suite signed in the same test numbers at once; rerun green), browser walkthrough of a new owner at 375 px in Arabic in 17 min 34 s (four bugs found and fixed before release). Production: **no full backup** (none available; by the owner's rule none is needed while no real center has ledger entries, checked read-only the same day: only the Demo Center, 0 ledger entries, 0 customer students or members). `db push` with the owner's go; history 15/15, counts unchanged (1 center, 300 students, 1 membership, 0 entries), `extras` with RLS and 3 policies, 8 new functions, 10 new columns, no client UPDATE/DELETE on `memberships`, ledger guard triggers present, TRUNCATE refused. PR #8 merged as `a486152` after CI; published in Lovable. Smoke test: new bundle `index-Dli85uve.js`, `/setup` and `/members` 200, `<html lang="ar" dir="rtl">`; signed-out `/overview` goes to `/login`; `/demo` opens without sign-in, Overview, Classes (extras section) and Members load in Arabic at 375 px with no console errors. Not checked on production: a signed-in real center (none exists yet). |
| 2026-12-17 | none (step 5b: brand renamed to Markezly in text and assets; Arabic name مركزلي unchanged) | yehiabadrrr, with Claude Code | No database or auth change (the sign-in email templates were updated in the repo but are not enabled on either project). `npm test` 209/209 including `src/test/brand-name.test.ts` (fails on the old name), tsc and lint clean, build; browser pass on the test project in Arabic at 375 px (landing, sign-in, /demo, an invitation message in Arabic and English). The 8 landing screenshots recaptured from /demo with the clock fixed at 26 November 2026. PR #10 merged as `0cbf248` after CI; published in Lovable (the first check still saw the previous build; the new one was live about a minute later). Smoke test: bundle `index-Um5evYEM.js`, titles on /login, /demo and /members say Markezly, no old name in the landing HTML, landing image is the new capture. Unchanged on purpose: storage keys, database settings, `markazly.dev` and the redirect URLs. |
| 2026-12-17 | `20261218090000` (step 6: Door Mode — `door_check_in`, `door_undo`, `door_snapshot`, receipt numbers, `shift_summary`/`close_my_shift`, `center_owner_contact`, `quick_enroll`, `duplicate_reviews`), `20261218150000` (review fixes: make-up payments credited to the student's own class; two first check-ins of a shift at once share one shift) | yehiabadrrr, with Claude Code | Test project first: both migrations, history 17/17, pgTAP 49 Door Mode checks, live RLS suite 20/20 (two devices at once → one attendance row and one payment; offline queue replayed twice → no duplicates, a payment collected meanwhile kept and flagged; concurrent receipt numbers distinct; first two check-ins of a shift at once). Search 5.5–15 ms on a 2,000-student test center with no ledger entries; stopwatch walkthrough in Arabic at 375 px: paid student 0.74 s, cash payment 0.70 s, quick enroll 7.6 s (tool-driven typing). Code review before release: 5 bugs and 2 minor issues, all fixed. Production: **no full backup** (by the owner's rule none is needed while no real center has ledger entries; checked read-only just before the push: 0 real centers, 0 ledger entries). `db push` with the owner's go; history 17/17, counts unchanged (1 center, 300 students, 1 membership, 0 entries), 9 functions, 6 columns, receipt trigger, review fix present, `duplicate_reviews` with RLS and 2 policies, door functions not executable by `anon`, ledger guard triggers present. PR #12 merged as `af93fbb` after CI; published in Lovable. Smoke test on the live site: Door appears in the menu; in `/demo` Door Mode opens on the next session (0 / 26), finds a student by code, checks them in (1 / 26, Undo bar, focus back on search), no console errors. Not checked on production: a signed-in real center, camera scanning on a real phone, and a person typing the stopwatch walkthrough. |
| 2026-12-22 | `20261219120000` (step 7: teacher statements with approval locks, bonuses, deductions, advances and payouts, pay-rule versions, `owner_monthly_report`, `teacher_week`), `20261222193000` (review fixes: time away in `teacher_leave_periods`, collections without a session go to the nearest approved session's teacher, changes to earlier months listed once, retries that cross their first attempt get the saved result) | yehiabadrrr, with Claude Code | Test project first: both migrations, history 19/19, the 96 teacher-month figures identical before and after the second one, live RLS suite 26/26 (four copies of one approval or payout at once save it once; one run failed only because CI signed in the same test numbers in the same minute), `/demo` walkthrough in Arabic at 375 px. 314 tests; the engine and pgTAP share the pay cases. Code review before release: 6 findings, 5 fixed; open: Overview and the teachers list recalculate all history. Production: **no full backup** (by the owner's rule none is needed while no real center has ledger entries; checked read-only in the same script just before the push: 0 real centers, 0 ledger entries). `db push` with the owner's go; history 19/19, counts unchanged (1 center, 300 students, 1 membership, 0 entries), the 19 step 7 functions, policies, grants and triggers identical to the test project, 2 new tables with RLS and no client writes, no pay function executable by `anon`, TRUNCATE refused on the ledger and on approved statements. No auth settings changed. PR #14 merged as `d9a8a17` after CI; published in Lovable. Smoke test on the live site the same day: new bundle `index-BrDQGx-e.js`; `/demo`, `/login`, `/me`, `/reports` and a teacher statement answer 200; signed-out calls to `teacher_pay_months`, `teacher_statement`, `teacher_week` and `owner_monthly_report` refused (42501); in `/demo`, Arabic at 375 px, the statement, My week and the owner report open with no console errors or sideways scroll, and a change to an earlier month is listed once. Seen there: the "Edit with Lovable" badge covers part of the phone's bottom menu until closed. Not checked on production: a signed-in real center (none exists yet), the Excel file in Excel, PDF printing, WhatsApp from a phone. |

### Step 5 (editable setup and a guided start), released 17 December 2026

Pending migration: `20261130090000_step5_setup`. Additive for data, with one rule change for clients: memberships
can no longer be updated or deleted through the API (owners use `set_member_role` and `deactivate_member`).

Test project, 6 and 17 December 2026 (Claude Code, at the owner's request): migration applied on 29 November, history
15/15. Two test numbers added for new-center walkthroughs (`201000000401` owner, `201000000402` member; `config push`
changed exactly those 2 properties). The project was **paused by Supabase after 11 days without use** and had to be
resumed from the dashboard of the account that owns it (GitHub sign-in as yehiabadrrr; a second Supabase account,
"YehiaBadrr's Org", owns an unrelated project). While it was paused, the read-only production check could not relink
the CLI to it and left it linked to production; the check script now unlinks when that relink fails.

Walkthrough of a new owner (01000000401), Arabic, 375 px, 17 min 34 s from first visit to a completed first-day
checklist (target: under 20 minutes; about 5 of those minutes were spent diagnosing the first bug below): sign-up, the
setup wizard (monthly, percentage), 2 teachers (phone typed as +20; percentage in Arabic digits), 3 classes (monthly,
per session, term fee 1,500 in 3 installments), center renamed, a branch renamed and one added, a member invited by
WhatsApp link, joined and deactivated, a student enrolled (December fee 400 + installment 1 of 500 posted), a booklet
charged with a double tap (one charge, 75), a payment of 500, a check-in. Found and fixed before release:

1. Deactivate and Reactivate, and approve / decline / cancel on invitations (since step 3, so also on production
   until this release), ran in the browser without the signed-in client ("reading 'rpc'"): they were server functions
   built inside helper functions. Each is now a top-level export; `src/lib/api/server-fns.test.ts` fails otherwise.
2. "Create center" went to Overview instead of the setup wizard (a redirect race in `/onboarding`).
3. Member actions in Arabic addressed a man ("أوقفه"); now about the account ("وقّف الحساب").
4. Add student showed the optional guardian fields open; now under "More details", and its class checkboxes are named.

Not reproduced: once, a new center's first class appeared only after a reload (first call to that server function on a
freshly started dev server); a second new center showed its first class at once. Not changed: Record payment (step 4)
still shows its optional fields open; the demo's sample extras keep English names in the Arabic interface.

Main has no branch protection yet (section 0, item 2), and production still has no full backup: set one up before
the first customer center records a payment.

### Step 4 (the console on real data), released 29 November 2026 without a full backup

The first release that writes real money to production. In addition to sections 1–4:

- **Backup first (3.1): a full backup only** (Docker `db dump`, a Supabase backup from the last 24 hours, or native
  `pg_dump`). None was available on 29 November 2026 (no Docker, no `pg_dump`, no Supabase backups); with only the
  Demo Center in production the owner chose to release with the read-only JSON export. **Set up a full backup before
  customer centers record payments**: from then on, no release without one.
- Pending migration: `20261129100000_step4_money_writes_read_models` (keyed money writes, `mark_attendance`,
  `finance_summaries`, `ledger_lines`, `student_list`, `package_balances`, `student_attendance_rates`, realtime on
  `attendance` and `sessions`; `approve_session`, `amend_attendance` and `sell_package` recreated with an optional
  key; fixes `amend_attendance` posting nothing for unmarked → billable). Additive for data: no row changes.
- Test project: `npm run test:rls-live` includes "two devices record payments and approve a session"; then by hand,
  in Arabic at 375 px, on two browsers signed in to the same center: record a payment on one and see it on the
  other after a refresh; mark different students in one session on both at once; finalize; turn the network off,
  record a payment, see "not saved yet", turn it back on and Retry (one entry, not two).
- After publishing: the header shows no "demo data" strip for real centers; `/demo` still opens without sign-in.

Test project, 29 November 2026 (Claude Code, at the owner's request): `20261129100000` applied with `db push`,
history 14/14 in sync; the five new write and read functions, `ledger_lines` and `student_list` present; realtime
publication holds `attendance` and `sessions`; Demo Center 5,332 entries, 292 student balances totalling
6,497,000 piastres (the engine's figure); ledger UPDATE/DELETE refused. `npm run test:rls-live` 14/14 on three runs
(the first rerun found the two-device test changed the teacher fixture; fixed in the suite).
Browser walkthrough (Chrome, signed in as RLS Owner A, Arabic): found that every money server function ran in the
browser without the auth middleware, so real centers could load and save no money ("reading 'rpc'"); fixed in
`e5c934d`. After the fix: Overview shows the center's figures from the database and reconciles; a payment recorded
from a student profile saved as TX-30 and the balance moved from 400 to 250 EGP; the profile's tiles no longer say
"demo". Attendance: the finalized session shows who approved it and the posted charges; changing a student from
present to absent with a reason reversed INV-14 as TX-31, and the audit line now names it (fixed in `aa34cfb`).
Finance: billed 700 (800 − the reversed 100), collections reconcile, the list pages in the database (1–20 of 23).
Unsaved path (the payment call made to fail in the tab): the balance moved at once, the row and the header said
"not saved yet", Retry saved it once as TX-32 and nothing stayed queued; a lost connection now reads "Could not save.
Check the connection."
Two browsers, 29 November: Chrome as RLS Owner A and the built-in browser as RLS Accountant A (375 px, Arabic) on
the same draft session of RLS Other class A. Each marked a different student; each saw the other's mark without a
reload, neither overwrote the other; the accountant approved and both showed "finalized by RLS Accountant A" with
INV-53 and INV-54. Found and fixed: each browser's first write failed with "session expired" while reads (retried
by React Query) worked, so the save queue now retries transient failures itself (`10da68e`); the Finalize button's
label was invisible because `cn` dropped `text-primary-foreground` next to `text-section-title` (`fcb3969`, also on
main). Overview, Students and Finance at 375 px in Arabic: right to left, no sideways scroll, no "demo" text.

### Step 3 (sign-in and roles), released 28 November 2026

Production was at `20261128130000`. Applied, in order:

1. `20261128200000_auth_invites_devices_pins`: invitations become single-use links (open email invitations, if any,
   are closed; there were none); `staff_pins`, `device_sessions`, `device_pairings`; `memberships.is_device`;
   `acting_uid()` records the switched-in person on ledger entries, shifts, students and attendance.
2. `20261128210000_acting_person_everywhere`: the same for enrollments, sessions, catalog rows and approvals.

No customer rows changed. Auth settings (`supabase/remote/production`): anonymous sign-ins on for shared
front-desk devices; redirect URLs `https://markazly.dev/**`, `https://markezlycom.lovable.app/**`,
`http://localhost:8080/**` so email sign-in links return to `/login`. Email codes need an own SMTP sender (free plan);
until then the email carries a sign-in link, which the app accepts.

### Step 2 (database schema v2), released 28 November 2026

Production was at `20261126150000`. Applied, in order:

1. `20261127090000_customer_centers_no_sample_classes`: clears sample class codes from customer students.
2. `20261127100000_membership_hardening`: invitations, last-owner rule, center creation limits.
3. `20261128090000_roles_owner_accountant_assistant`: existing `admin` memberships become `owner`.
4. `20261128100000_catalog_teachers_classes_enrollments`
5. `20261128110000_sessions_attendance_guardians`: copies each student's guardian into `guardians`.
6. `20261128120000_ledger_shifts_posting`
7. `20261128130000_balances_collections_payables_views`

No migration deletes customer rows. Items 1 and 3 change existing values as described. All seven passed on the
test project on 28 November 2026 (Demo Center counts, balances to the piastre, ledger UPDATE/DELETE refused).
After this release the app still keeps money and attendance in browser memory: the new ledger tables start empty
until the console is wired to them.
