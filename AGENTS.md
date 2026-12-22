<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.

## What Lovable manages

Rules outside this block are the project's own. Change the pieces below in
Lovable, not by hand. With the [Lovable MCP](https://mcp.lovable.dev)
connected, `send_message` asks Lovable to do it; otherwise ask the user to
use the editor.

- **Database.** Do not add or edit `supabase/migrations/` or `drizzle/`.
  Ask Lovable to change the schema.
- **Generated files.** Do not edit a file whose header says it is automatically
  generated.
- **AI gateway.** Keep model calls on Lovable's gateway, and keep
  `LOVABLE_API_KEY` out of browser code.
- **Connectors.** Lovable provides native connectors. `list_connectors` shows
  which are enabled; `add_connector` only returns the dashboard link. When a
  connector is enabled, calls go through the connector gateway and need
  `LOVABLE_API_KEY`. When Lovable does not provide one, users can bring their
  own key and store it in Secrets.
- **Secrets.** Lovable manages them. Do not put secret values in the repo.
<!-- LOVABLE:END -->

## Database, migrations and secrets (repository-managed)
This section **supersedes the Lovable "Database" and "Secrets" rules above** (decision of 2026-11-25). The schema is owned by this repository, not by the Lovable editor. Full runbook: `supabase/README.md`.
- **Create** a migration as a new file `supabase/migrations/<UTC yyyymmddHHMMSS>_<snake_case_purpose>.sql`. Never edit a migration that has been applied anywhere; fix forward with a new one. Every table gets `center_id`, RLS enabled and policies `TO authenticated` only, in the same migration that creates it.
- **Apply** with the Supabase CLI against a linked project (`supabase link --project-ref <ref>`, then `supabase db push`). Apply to the test project first, production second, following `docs/RELEASE.md`: production is migrated by hand before the branch is merged to `main` and published in Lovable (Publish → Update), so the app never reaches the live site before its schema. Do not use the dashboard SQL editor or table editor for schema or data changes: the database must never contain changes that are not in a migration.
- **History** is the `supabase_migrations.schema_migrations` table on each project plus git history of `supabase/migrations/`. `supabase migration list` must show local and remote in sync before and after every push.
- **Verify** every schema change with `npm test` (PGlite policy tests in `src/test/rls.test.ts` and the pgTAP files in `supabase/tests` run every migration on a real PostgreSQL engine), with `supabase test db` (CI job `database`, real pgTAP) and, before production, with the live RLS suite against the test project (`npm run test:rls-live`, see the runbook). PGlite results are not proof of Supabase security on their own.
- **Secrets**: only the project URL and the publishable (anon) key may reach the browser, as `VITE_SUPABASE_URL` / `VITE_SUPABASE_PUBLISHABLE_KEY` in `.env.local` (gitignored) or the host's environment settings. Because Lovable cannot set build variables, these two public values are also committed in `.env.production` (read by `vite build`); nothing else may go in that file. The service-role key, database password and access tokens never enter the repo, `.env.example`, logs or client code. App code uses only the publishable key plus the signed-in user's JWT, so RLS applies to every query.
- **Tenancy**: users reach data only through `memberships`. Security-definer helpers (`is_center_member`, `has_center_role`, `create_center`) pin `search_path = public`. Customer centers are never seeded; sample data lives only in the dedicated Demo Center (`centers.is_demo`).

## Sign-in, roles and devices
- No passwords anywhere: staff sign in with a one-time code (SMS when `VITE_AUTH_CHANNEL=sms`, else email). Staff are signed out 30 days after entering a code.
- Staff join only through invitation links (`create_invitation`/`accept_invitation`), sent with WhatsApp click-to-chat. Owners invite any role but owner; a teacher invites only their own assistant, which the owner approves.
- Members are deactivated, never deleted (`deactivate_member`/`reactivate_member`, migration 20261130090000): a deactivated membership grants nothing, and every access helper checks `deactivated_at is null`; new helpers that read `memberships` must too. Roles change only through `set_member_role` (owner, Members page), which keeps teacher and assistant links consistent; clients have no update or delete on `memberships`.
- Screens follow the role through `src/lib/access.ts`, which must mirror RLS; the database is the boundary. Assistants never read class prices (they use `class_directory`/`class_roster`).
- A shared front-desk device is an anonymous account paired as a `front_desk` membership (`is_device`); it never has more than front-desk access. Staff switch in with a 4-digit PIN; every write records `acting_uid()` (the switched-in person). New "who did it" columns default to `public.acting_uid()`, and new tables a device can write get the `require_acting_person` trigger.
- Auth settings are files under `supabase/remote/<project>`, applied with `supabase config push` (test project first). The live RLS suite uses only the test project's test phone numbers.
- `/demo` stays in-browser: no sign-in, no Supabase, and its "Viewing as" switcher exists only there.

## Finance
- Overview display selectors stay in `overview-display.ts` and never calculate money; attendance deep links select an existing class/date without changing posting rules.
- Center name, branches and the signed-in user come from the center context (`src/lib/center-context.tsx`), loaded from Supabase; `center-config.ts` remains only for helpers and sample identity used by the demo seed.
- Business dates are Africa/Cairo calendar dates (`src/lib/business-date.ts`); reporting months are a rolling window ending with the current Cairo month. Never use `toISOString().slice(0, 10)` for a business date.
- Setup (step 5): the owner edits the center profile, branches and the wizard's presets (`centers.preset_billing`/`preset_pay`, which only pick the model new class and teacher forms start with, never a price). Extras (booklets, exam and registration fees) are charged only through `charge_extra` with the form's idempotency key. A term fee is posted as installments (`post_installments_for`, one per enrollment and number, dated the day it is posted); the console calls `post_due_installments` once a day because nothing runs on a schedule. Room-rent pay = the teacher's collections share − rent × sessions taught, not clamped. Every form shows required fields first and the rest under "More details".
- Customer centers have a persisted catalog (teachers, classes, weekly schedules, enrollments with optional per-student billing rules; migration 20261127110000). It is loaded in `_console.tsx`, mapped by `src/lib/catalog/model.ts` (class ids in the UI are class codes, C-101) and written through `src/lib/api/catalog.ts`. Customer students' classes come from active enrollments, never `class_codes`.
- The sample class and teacher catalog (`src/lib/data.ts`) belongs to the Demo Center only. Screens read the catalog from `useLedger()` (`classes`, `teachers`, `classById`, `teacherById`), never by importing `data.ts`; customer centers start empty. The database refuses `students.class_codes` outside the Demo Center (migration 20261127090000).
- Real centers keep students, the catalog, the ledger and attendance in Supabase (step 4). The Demo Center and `/demo` keep their ledger and attendance in the browser (`LedgerProvider`), from the original sample students with their original `S-` codes.
- Money is integer piastres everywhere, in the database (`*_piastres` bigint columns) and in every TypeScript money function (`src/lib/money.ts`); only `format.ts` and form inputs convert to pounds. Why: one rounding rule, and the database and the app agree to the piastre.
- Teacher pay follows who taught each session (`sessions.teacher_id`, substitutes included), never the class's current teacher. Collections of a class in a month without an approved session go to the teacher of its nearest approved session (`class_month_teacher`); only a class that never had one falls back to its teacher. Fixed monthly pay skips whole months away: a teacher's leaving date is `teachers.left_on`, and coming back records the time away in `teacher_leave_periods`.
- Presentation formatting lives in `format.ts`; `Money` and localization helpers delegate to it, without changing ledger calculations.
- The shell command search uses the ledger store's live students and read-only class catalog; sidebar preference is hydrated after mount to avoid SSR mismatches.
- One money engine. For real centers the database is the source of truth: balances, Overview, Finance and teacher payables are read from the SQL views and `finance_summaries`, paged or aggregated in the database, never by loading every entry into the browser. `src/lib/money-engine.ts` holds every money and attendance calculation as pure functions; it runs the Demo Center and previews changes, and `src/test/engine-sql-parity.test.ts` proves it gives the SQL's figures to the piastre. Change the engine and the SQL together, tests first; never hardcode totals. Why: hardcoded KPIs drifted from the transaction list, and two rule sets drift from each other.
- The ledger is append-only: corrections add a Reversal (with reason) and optionally a replacement payment, both dated today; a reversal counts on its own date, so a closed month never changes; entries are never edited and IDs are never reused. Why: audit trail.
- Overview and Finance share one period + branch filter from `LedgerProvider`. Why: both screens must show the same numbers.
- Screens read and write money and attendance only through `src/lib/money/hooks.ts` (queries in `src/lib/money/db.ts`, server functions in `src/lib/api/money.ts`); never Supabase directly. Every money write goes through a database function (`record_payment`, `correct_entry`/`reverse_entry`, `sell_package`, `approve_session`, `amend_attendance`) with one idempotency key per form submission, via the save queue (`src/lib/money/save-queue.tsx`): shown at once, saved in the background, "not saved yet" with Retry on failure. Attendance saves one row per student (`mark_attendance`). There is no pending payment status. Demo copy ("demo data", "resets on refresh") appears only in the Demo Center and `/demo`. Why: a retry must never record money twice, and two devices must never overwrite each other.
- Door Mode (step 6) is the one exception to that path: it reads one snapshot (`door_snapshot`) and writes check-ins, Undo and quick enroll through `src/lib/door/hooks.tsx` and `src/lib/api/door.ts`, with its own offline outbox (`src/lib/door/outbox.ts`) instead of the save queue. The same rules hold: database functions only (`door_check_in`, `door_undo`, `quick_enroll`), one client key per check-in, Undo is a reversal. Why: it must keep checking in and collecting offline, and replay the queue without duplicates.
