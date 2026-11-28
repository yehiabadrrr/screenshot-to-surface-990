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

Keep `backups\` out of git (it holds customer data) and somewhere safe. On a paid plan, also check that the
dashboard shows a recent daily backup (Database → Backups).

`db dump` runs `pg_dump` in Docker. Without Docker (as on the owner's Windows machine), export every public table
and the schema objects with read-only queries instead, one file each:

```powershell
npx.cmd --yes supabase@2 db query --linked --output-format json "select * from public.students order by 1" > backups\prod-students-YYYYMMDD.json
npx.cmd --yes supabase@2 db query --linked --output-format json "select schemaname, tablename, policyname, cmd, roles::text, qual, with_check from pg_policies where schemaname = 'public'" > backups\prod-policies-YYYYMMDD.json
npx.cmd --yes supabase@2 db query --linked --output-format json "select p.proname, pg_get_functiondef(p.oid) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'" > backups\prod-functions-YYYYMMDD.json
```

Repeat the first line for every table in `public` (list them from `information_schema.tables`) and for
`supabase_migrations.schema_migrations`. This copy does not include `auth.users`.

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
3. Smoke test the live site (`https://markezlycom.lovable.app`):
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
