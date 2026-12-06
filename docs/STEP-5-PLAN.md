# Step 5: editable setup and a guided start (plan, 29 November 2026)

Branch `step-5-setup`, from `origin/main` at `b327970`. Goal: an owner can set up and change everything about the
center from the app, and a new center is guided from "create your center" to its first payment.

## What already exists (not rebuilt)

| Prompt item | Today | Missing |
| --- | --- | --- |
| 1. Settings | Name and branches are shown read-only. The database already lets the owner rename the center and add or rename branches (RLS from `20261128090000`). Language and theme switch per browser. | Edit name, logo and default language; add and rename branches. |
| 1. Members | Settings → Staff (owner): list, WhatsApp invitation links, approval of teacher-invited assistants, devices, PINs. "Remove" **deletes** the membership, which cascades the person's PIN, device-session history and assistant links. | Change role, deactivate and reactivate (never delete); its own page. |
| 2. Teachers | Add / Edit for real centers: name, one subject, phone, branch, pay rule (percentage, per present student, per session, fixed monthly) with history in `teacher_pay_rules`. Read-only only in the Demo Center. | Several subjects, deactivate, room rent, presets, optional fields collapsed. The phone box strips Arabic digits instead of reading them. |
| 3. Classes | New / Edit: name, type, branch, teacher, capacity, days, time, length, billing monthly / per session / package. Per-student override on the enrollment. | Subject and grade in the form (the columns exist), **term fee in installments**, presets, optional fields collapsed. |
| 4. Extras | Nothing. | All of it. |
| 5. Wizard | `/onboarding`: center name + first branch, then Overview. | The two questions and their presets. |
| 6. Checklist | Nothing. | All of it. |
| Live suite | Center A is reused on every run; each run pairs one device. CI runs the suite on every push to `step-*` and every PR, so the 21st run in 24 hours fails on `create_device_pairing` (20 a day). The same trap waits at 30 invitations a day (one teacher → assistant invitation per run). The suite also cleans up by deleting a membership, which this step forbids. | Fix. |

## Migration (needs approval: schema, RLS, auth and money)

One file, `supabase/migrations/20261130090000_step5_setup.sql`, additive except where noted.

**Center profile and presets.** `centers.logo_data` (a `data:image/webp|png|jpeg` URL, at most 60,000 characters;
the browser resizes the logo to 256 px first), `centers.default_lang` (`ar` default, or `en`; used when a person has
not chosen a language in this browser), `centers.preset_billing` (`per_session`, `monthly`, `package`, `term`),
`centers.preset_pay` (`percentage`, `per_present_student`, `per_session`, `room_rent`), `centers.setup_done_at`.
Column grants for these; the existing owner-only `centers_update` policy decides.

**Members: deactivate, never delete.**
- `memberships.deactivated_at`, `deactivated_by`. Every access helper treats a deactivated membership as none:
  `is_center_member`, `has_center_role`, `member_role`, `is_device_caller`, `acting_uid`, `device_staff`,
  `switch_staff`, `device_active_person`, `can_see_teacher`, `can_see_class`, `can_mark_session`,
  `can_see_session`, `can_see_student`, `teachers_check_user`, `assistant_teachers_check_role`
  (`create or replace`, same bodies plus `deactivated_at is null`).
- `deactivate_member(p_center, p_user)` / `reactivate_member(…)`: owner only, not from a device, not themself,
  never the last active owner; deactivating ends the person's open device sessions. A device is unpaired the same
  way. Ledger entries, shifts, attendance and device sessions keep naming the person.
- `set_member_role(p_center, p_user, p_role, p_teacher)`: owner only, between accountant, front desk, teacher and
  assistant (owners and devices keep their role). Becoming a teacher links a teacher record that has no account;
  becoming an assistant links a teacher; leaving those roles removes the link; moving to a role without a PIN
  (teacher, assistant) removes the PIN.
- The `memberships_delete` policy and the delete grant are dropped. `memberships_keep_an_owner` counts active owners.
- `accept_invitation`: a deactivated former member who accepts a new invitation is reactivated with the invited
  role (today: "already a member"). `center_staff` returns `deactivated_at`.

**Teacher pay: room rent.** `teacher_pay_rules.kind` adds `room_rent` (amount = rent per approved session taught).
Payable = the teacher's share of their classes' collections (as for percentage, at 100%) − rent × sessions taught.
Not clamped: a negative payable means the teacher owes the center, and Finance shows it that way.
`teacher_payables_monthly` and `teacherPayout` change together, tests first. `teachers.subject` holds several
subjects separated by "، " (limit 80 → 200 characters).

**Term fee in installments.** Billing rule `term {price, installments 1–12}` on classes and enrollment overrides
(`term_price_piastres`, `term_installments`). Installment k is due on the enrollment's start + (k − 1) months; each
is floor(price / n) piastres and the last takes the remainder, so they add up to the price exactly (as packages do).
Attendance posts nothing (like monthly). `ledger_entries.enrollment_id` and `installment_no`, unique per
enrollment and installment, so nothing is billed twice. Installment 1 posts on enrollment (as monthly fees do on
join); later ones post through `post_due_installments(p_center)`, which the console calls once a day when it opens,
because nothing runs on a schedule yet (monthly fees have the same gap). Ending the enrollment stops the rest.
Engine: `termInstallments`, `dueInstallments`; SQL mirror `term_installment_piastres`; parity cases added.

**Extras.** Table `extras`: kind (`booklet`, `exam_fee`, `registration_fee`, `other`), name, price, optional class,
active; `center_id`, RLS `to authenticated`: owner, accountant and front desk read (it holds prices; assistants and
teachers do not), owner and accountant write, no delete. `ledger_entries.extra_id`. `charge_extra(p_id, p_student,
p_extra, p_quantity)`: owner, accountant, front desk; an invoice for price × quantity dated today, branch of the
class or else the student; `p_id` is the idempotency key and entry id, as in `record_payment`. Corrections use the
existing reversal.

**First-day progress.** `center_progress(p_center)`, security invoker (RLS decides what each role can count):
has a teacher, class, student, other member, attendance mark, payment; setup done.

**Limits.** `create_device_pairing` counts only today's codes that were never claimed (wasted codes are the
guessing surface; a claimed code is a device the owner sees and can deactivate). `create_invitation` counts only
today's invitations that were never accepted. Both limits keep their numbers (20, 30).

## App

Every form: required fields first, everything else under a collapsed "More details". Egyptian mobiles through
`normalizeEgyptianMobile` (Arabic digits, +20, spaces). Arabic, right to left, 375 px.

| Screen | Change |
| --- | --- |
| `/settings` | Owner edits name, logo, default language; adds and renames branches (no delete); edits the two presets. Others read. Language, theme and PIN stay. |
| `/members` (new, owner only; `access.ts`) | Active and deactivated people, devices, approvals, WhatsApp invitations (moved from Settings), change role, deactivate / reactivate. The teacher's "invite my assistant" stays in Settings. |
| `/teachers` | New form. Required: name, pay rule (kind from the preset, amount). Optional: phone, subjects (chips), branch, active. Demo stays read-only. |
| `/classes` | New form. Required: name, branch (preselected when there is one), billing (kind from the preset, price). Optional: teacher, subject, grade, days, time, length, capacity, type. Term-in-installments in the rule editor (classes and per-student overrides). An "Extras" section lists booklets and fees (owner and accountant add / edit / deactivate). |
| Student profile, Add student | "Charge an extra" (save queue, one key per dialog). Add student offers the center's registration fee, ticked, when one exists. |
| `/setup` (new) | After "Create center": "الطلبة بيدفعوا إزاي؟" and "المدرسين بياخدوا فلوسهم إزاي؟", one tap each, Skip allowed; saves the presets and `setup_done_at`, then Overview. |
| Home screens | A checklist card per role, from `center_progress`: owner (finish setup, first teacher, first class, first student, invite someone, first check-in, first payment), accountant (first class, first payment), front desk (first student, first check-in, first payment), teacher and assistant (first check-in). Dismiss is remembered per person and center in this browser; the card disappears when everything is done. Not shown in the Demo Center or `/demo`. |
| Demo | Engine and in-memory store gain term installments, room rent and extras so `/demo` keeps working. |

## Tests (written first for money)

Engine: term installments (split, due dates, remainder), room rent, extras charge; parity cases against the SQL.
PGlite and pgTAP (`07_step5_setup.test.sql`): deactivated members read and write nothing (including on a device),
role changes and their links, last-owner rule, no membership delete, reactivation by invitation, presets and
profile only by the owner, extras visibility by role, `charge_extra` retry, installments posted once, the new
limit counting. Live suite: the device it pairs is deactivated at the end, the candidate assistant is deactivated
(not deleted) and reactivated by the next run's invitation, plus a role change and an extra charge. UI tests for
the forms (required-only, phone validation) and the checklist per role.

## Release

As `docs/RELEASE.md`: test project first (`db push`, live suite twice, browser walkthrough in Arabic at 375 px),
read-only production checks, then a pause for your yes before production. Nothing is pushed to any project in the
planning turn.

## Choices made here (say if you want them otherwise)

1. Logo stored in the center row (small resized image), not Supabase Storage: no bucket or storage policies.
2. Installments after the first post when someone opens the console on or after the due date.
3. Room-rent payables are not clamped at zero.
4. Branches can be added and renamed, not deleted.
5. Checklist dismissal is per browser.
