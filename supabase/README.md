# Markazly database runbook

The database schema is managed in this repository. `AGENTS.md` (section "Database, migrations and secrets")
holds the rules; this file holds the procedures.

## Environments

| Environment | Purpose | Who applies migrations |
| --- | --- | --- |
| Local tests (PGlite) | Every `npm test` run replays all migrations on an in-memory PostgreSQL and checks the RLS policies. | Automatic |
| Supabase **test** project | Live RLS verification with real Supabase Auth users. Disposable data only. | Engineer, before production |
| Supabase **production** project | Customer data. | Engineer, after the test project passes |

## Creating a migration

1. Create `supabase/migrations/<UTC timestamp yyyymmddHHMMSS>_<purpose>.sql`, for example
   `20261201093000_add_enrollments.sql`. With the CLI installed, `supabase migration new add_enrollments`
   creates the file with the right timestamp.
2. Write forward-only SQL. Every new business table:
   - has `center_id uuid not null references public.centers (id) on delete cascade`;
   - runs `alter table … enable row level security` and defines policies `to authenticated`;
   - grants only the privileges the app needs to `authenticated` and nothing to `anon`.
3. Never edit or delete a migration that has been applied to any Supabase project. Fix mistakes with a new
   migration.
4. Run `npm test`. `src/test/rls.test.ts` applies every file in this folder, in order, to PGlite and must pass.
   Add tests there for every new policy.

## Applying migrations

Requires the [Supabase CLI](https://supabase.com/docs/guides/cli) and access to the project. The first time
on a checkout without `supabase/config.toml`, run `supabase init` in the repository root (it keeps the existing
`migrations/` folder) and commit the generated `config.toml`.

```sh
supabase login                                   # opens the browser; the token stays on your machine
supabase link --project-ref <test-project-ref>   # asks for the database password; not stored in the repo
supabase migration list                          # local and remote columns must match before pushing
supabase db push                                 # applies pending migrations in order
supabase migration list                          # confirm the new migration is recorded remotely
```

Production releases follow [docs/RELEASE.md](../docs/RELEASE.md): test project first, back up, apply to production
by hand, verify, and only then merge to `main` (Lovable syncs `main` and publishing it updates the live site, so the app must never arrive before its
schema).

## Tracking history

- Each Supabase project records applied migrations in `supabase_migrations.schema_migrations`.
- Git history of `supabase/migrations/` is the source of truth for what should be applied.
- `supabase migration list` compares the two. Any remote-only migration means someone changed the database
  outside this workflow; reconcile it into a migration file before doing anything else.
- Never use the dashboard SQL editor or table editor for schema or data changes.

## Verifying a schema change

1. **PGlite (every run):** `npm test`. Checks policies, grants, triggers and functions on a real PostgreSQL
   engine with a minimal stand-in for Supabase's `auth` schema. Not proof of Supabase security on its own.
   This includes the pgTAP files below, run through a small stand-in for pgTAP (`src/test/pglite-supabase.ts`).
2. **pgTAP on Supabase's Postgres (CI, job `database`):** `supabase db start` applies every migration and
   `seed.sql`, then `supabase test db` runs `supabase/tests/*.test.sql` with the real pgTAP extension.
   Locally the same two commands need Docker.
3. **Live Supabase (before production):** `npm run test:rls-live` against the **test** project.

### pgTAP files (`supabase/tests`)

| File | Proves |
| --- | --- |
| `01_tenant_isolation.test.sql` | Members see and write only their own center; cross-center references fail; anon has no access |
| `02_role_limits.test.sql` | Front desk, assistant, teacher, accountant and owner limits; approval and amendment; makeups |
| `03_ledger_append_only.test.sql` | UPDATE, DELETE and TRUNCATE on `ledger_entries` fail for every role, the table owner included; reversal rules; retries |
| `04_session_teacher_pay.test.sql` | Pay and access follow `sessions.teacher_id`: a substitute is paid for the session; changing a class's teacher does not move past sessions' pay |
| `07_step5_setup.test.sql` | Center profile and presets (owner only), role changes and their teacher/assistant links, deactivate and reactivate (a deactivated member reads and writes nothing; no deletes), reactivation by invitation, extras and `charge_extra` retries, term installments posted once, room-rent payables, `center_progress`, daily limits counting only unused codes and invitations |
| `05_invites_devices_pins.test.sql` | Invitation links (teacher record link, phone match, single use), teacher-invited assistants waiting for owner approval, device pairing (anonymous only, once), PINs (4 digits, front-desk roles only, 5 tries then a 15-minute lock), entries on a device name the PIN person, a locked device writes nothing |

Each file builds its own fixture inside a transaction and rolls back.

### Live RLS suite (`src/test/rls-live.test.ts`)

Runs only through `npm run test:rls-live` (not `npm test`), and only against the **test** project: it refuses any
other URL. Skipped unless these are set (shell, `.env.test.local`, or GitHub Actions secrets):

| Variable | Value |
| --- | --- |
| `SUPABASE_TEST_URL` | `https://gtgzndksvkrorxrvvuko.supabase.co` |
| `SUPABASE_TEST_PUBLISHABLE_KEY` | Test project publishable key |
| `SUPABASE_TEST_OTP` | The fixed code of the test phone numbers (see below) |

Staff sign in by phone code, so the suite does too: the test project has Supabase **test phone numbers**
(`supabase/remote/test/supabase/config.toml`) that accept one fixed code and never send an SMS. No passwords and
no service-role key; every call uses the publishable key and the signed-in user's token.

| Number | Center A | Number | Center B |
| --- | --- | --- | --- |
| 01000000101 | owner | 01000000201 | owner |
| 01000000102 | accountant | 01000000202 | accountant |
| 01000000103 | front desk | 01000000203 | front desk |
| 01000000104 | teacher | 01000000204 | teacher |
| 01000000105 | assistant | 01000000205 | assistant |
| 01000000106 | assistant candidate (invited by the teacher each run, approved, removed) | 01000000301 | spare, for trying the app by hand |

The users exist after the first run: the suite builds both centers through the real flow (`create_center`, teacher
records, invitations accepted by each person) and reuses them afterwards. It proves:

- every role in each center reads nothing of the other center; owners cannot write to, invite into or join it;
- front desk: students yes, no class writes, no pay rules, no invitations; accountant: no invitations or branches;
- teacher: only their own class and its students; no student writes, no PIN; assistant: only the linked teacher's
  class through `class_directory`, no prices and no ledger;
- a teacher-invited assistant waits for the owner's approval, then sees the teacher's class;
- a shared front-desk device: paired by the owner, wrong PIN refused, the payment and shift name the PIN person,
  no discount from the device, nothing while locked;
- the owner creates a teacher and a class with a schedule through the app's own save code
  (`src/lib/catalog/writes.ts`), visible to the center's front desk and invisible to center B;
- teacher pay (step 7): a teacher reads only their own statements, pay months and week; front desk, assistants
  and the other center read no statement, payable, payout or owner report. Only the owner or accountant
  approves, and only with the figures they saw; the first ended open month is approved each run (on the first
  run, last month after a bonus), then the latest approved month refuses a second approval, bonuses and
  deductions, and any update or delete of its stored statement. Payouts and advances are keyed (a retry records
  nothing more, also when four copies arrive at once) and never exceed what remains; an advance is reversed with a
  reason in the same run; a teacher's time away is written by the database only;
- an anonymous client reads nothing.

To change the test numbers or the code: edit the config file, then
`$env:SUPABASE_TEST_OTP='<code>'; npx.cmd --yes supabase@2 config push --workdir supabase/remote/test --project-ref gtgzndksvkrorxrvvuko`
and update the GitHub secret.

## Demo Center

`20261125120100_demo_center_seed.sql` creates one dedicated Demo Center (`centers.is_demo = true`, fixed id
`d3e00000-0000-4000-8000-000000000001`) with the three sample branches and the 300 deterministic sample
students under their original `S-1001`…`S-1300` codes, so the in-memory demo ledger and attendance still
match them. It is generated from `src/lib/data.ts` by `buildDemoSeedSql()` (`src/lib/demo-seed.ts`).
`src/test/demo-seed.test.ts` fails if the committed file drifts from the generator; regenerate it with
`UPDATE_DEMO_SEED=1 npx vitest run src/test/demo-seed.test.ts` (only before the migration is applied anywhere).

`supabase/seed.sql` (local and CI databases only, never production) adds the rest of the Demo Center: teachers
and pay rules, the 18 sample classes with schedules, enrollments with per-student overrides, and the demo ledger.
It is generated from `src/lib/data.ts` and `src/lib/ledger-seed.ts` by `src/test/demo-db-seed.ts`; regenerate
with `UPDATE_DEMO_SEED=1 npx vitest run src/test/demo-db-seed.test.ts`. The test also proves every student's
balance equals the app's ledger engine. Pending demo payments are left out and "Other" payments become wallet.

Nobody is a member of the Demo Center by default. To give a user access (test or sales accounts only):

```sql
-- as a new migration, never in the SQL editor
insert into public.memberships (center_id, user_id, role)
values ('d3e00000-0000-4000-8000-000000000001', '<auth user id>', 'owner')
on conflict (center_id, user_id) do nothing;
```

Customer-created centers (`create_center`) are always `is_demo = false` and never receive sample records.

## Database-side limits

- `create_center`: at most 3 new centers per user per day and 10 owned (migration 20261127100000).
- `create_invitation`: at most 30 open (never accepted) invitations per center created in the last day (migration 20261130090000; accepted ones do not count). Memberships are created only by `create_center` and `accept_invitation`; clients cannot insert them.
- A center always keeps at least one owner (trigger `memberships_keep_an_owner`).
- Invitations are links (`create_invitation` → `accept_invitation`): single use, 7 days, revocable; a confirmed phone
  must match the invited number. Teachers invite only an assistant for themselves, which the owner approves.
- Members are deactivated (`deactivate_member`), never deleted: their history stays and they can be reactivated or invited again.
- Front-desk devices: `create_device_pairing` (owner, at most 20 unclaimed codes created in the last day, code valid 10 minutes, once; the live suite claims its code at once and unpairs the device at the end, so it never counts) and `claim_device`
  (anonymous accounts only). A device is a `front_desk` membership with `is_device`; whoever switches in, it never
  has more than front-desk access. PINs: 4 digits, owners/accountants/front desk only, 5 wrong tries lock that PIN
  for 15 minutes, a device session lasts at most 12 hours. `acting_uid()` is the person recorded on every write.

## Auth settings (per project)

Authentication settings are not schema. They live as files and are applied with `supabase config push`, which
changes only the properties a file declares (preview first with `config diff`):

| Project | File |
| --- | --- |
| Test | `supabase/remote/test/supabase/config.toml` (needs `SUPABASE_TEST_OTP` in the environment) |
| Production | `supabase/remote/production/supabase/config.toml` |

| Setting | Value |
| --- | --- |
| Sign-in | One-time codes only; the app has no password screens. Phone (SMS) when `VITE_AUTH_CHANNEL=sms` and an SMS provider is configured; otherwise email. Phone numbers are stored as E.164 (`+2010…`). |
| Email | On the free plan, custom email templates need your own SMTP sender. Until then Supabase's default email carries a sign-in **link**, which the app accepts (it returns to `/login`). With SMTP set, enable the templates in the config file (they show the code too). The built-in mailer sends only a few emails an hour: set up SMTP before real staff sign in. |
| Anonymous sign-ins | On: shared front-desk devices are anonymous accounts paired with a center. Anonymous accounts can do nothing else (`create_center` and `accept_invitation` refuse them). |
| Test project only | Phone provider on with placeholder Twilio values and test numbers with one fixed code; sign-in rate limits raised for CI. |
| Session length | The app signs staff out 30 days after they entered a code (`src/lib/auth-session.ts`). A server-side time box needs a paid plan. |
| Redirect URLs | The app's own origin (`<site>/**`) so email sign-in links come back to `/login`; `http://localhost:8080/**` on the test project. |
| Bot protection | Turn on CAPTCHA before public launch (not done yet). |

## Secrets

| Value | Where it lives |
| --- | --- |
| Project URL, publishable key | `.env.local` (gitignored) locally; `.env.production` (committed) for the Lovable build, which cannot set build variables. Public by design. Production project: `woyazulvvgxilsawkved`. |
| Service-role key | Supabase dashboard only. Not used by the app. Never in the repo, `.env.example`, CI logs or client code. |
| Database password, CLI access token | Your machine (`supabase link` / `supabase login`). Never in the repo. |
| Test phone code (`SUPABASE_TEST_OTP`) | `.env.test.local` (gitignored) and the GitHub Actions secret. Test project only. |
