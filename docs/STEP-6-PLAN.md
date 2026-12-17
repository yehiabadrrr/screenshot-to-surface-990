# Step 6: Door Mode (plan, 17 December 2026; approved with changes the same day)

Branch `step-6-door`, from `main` at `a6adc7a`. Goal: the front desk checks in and collects from 40–150 students in
the 10–15 minutes before a session, one hand on a phone, without waiting on the network.

## Approved changes (owner, 17 December 2026)

These override the sections below where they differ.

1. **Offline conflicts keep both payments.** A queued offline payment that reaches the server after another device
   already collected from the same student in that session is still recorded, with
   `ledger_entries.possible_duplicate_of` pointing at the first payment. The owner sees these in a
   "Possible duplicates" list and either marks one reviewed (`duplicate_reviews`, append-only) or corrects or refunds it
   with the existing reversal. A payment that was physically collected is never dropped. Online simultaneous taps
   keep the planned behaviour: the second device gets the first device's result.
2. **Speed test center**: 2,000 generated students and **no enrollments, payments or ledger entries** (the ledger
   cannot be cleaned up). Named "Door speed test (2,000 students, test project only)", on the test project only.
3. **Per-session students never show paid.** Until the session is approved the card suggests the session price
   (amber), or red with the arrears added; prepaid credit is shown beside it, not netted.
4. **Cached roster**: one center per cache entry; cleared on sign-out and when a device is unpaired or loses its
   center; after a long offline stretch (snapshot older than 2 hours) the screen says "balances may be out of date".
5. **Shift close is refused while the offline queue has unsynced items.**
6. **"Collect more" takes any amount (partial payments).** `jsqr` is loaded only when the camera opens. `qrcode` and
   `jsqr` are pinned to exact versions.
7. **Quick enroll offline** shows "no connection, add later" instead of failing.

Before release: a code review of the branch, then `docs/RELEASE.md`.

## What exists today

| Need | Today |
| --- | --- |
| Attendance | `mark_attendance` (one row per student, `unique (session_id, student_id)`), makeups against the student's own enrollment, front desk may mark today's sessions only. Approval posts the charges. |
| Payments | `record_payment(p_id …)`: idempotent by key, opens the front-desk person's shift. No receipt numbers. |
| Reversal | `reverse_entry`: front desk may reverse its own payment in its open shift (the Undo case). Refuses entries that carry `session_id`. |
| Shift | `close_shift(p_shift, p_counted_cash, p_note)` computes expected cash. **No screen**, no per-note count, a note is never required. |
| Search | `ilike` on name, code and phone in the database; no Arabic letter folding, no Arabic-Indic digits, no parent phone. |
| Roster in the browser | The console already loads the center's whole student list (`useAllStudents`); balances are fetched per page. |
| Offline | The save queue keeps failed writes in `localStorage` and retries them with the same keys; reads need the network. |
| QR, camera | Nothing. No QR or barcode library. |
| Front desk home | `/students`. |

## Migration (needs approval: schema, RLS and money)

One file, `supabase/migrations/<ts>_step6_door_mode.sql`. Additive: no row changes, no money rule changes.

1. **Receipt numbers.** `centers.next_receipt_number` and `ledger_entries.receipt_no`, unique per center. The ledger's
   insert trigger gives every new `payment` the next number in the same transaction, so `record_payment`,
   corrections and Door Mode all get one, and a rolled-back insert takes no number. Existing payments keep none
   (the ledger cannot be updated).
2. **`door_check_in(p_id, p_center, p_class, p_date, p_student, p_enrollment, p_amount_piastres, p_method, p_reference)`**,
   security invoker (RLS decides). One transaction: opens the session if needed, marks the student present (a makeup
   when `p_enrollment` is the student's own enrollment in another class), and when an amount is given records the
   payment with a receipt number, in the person's shift, tagged with `ledger_entries.door_session_id`.
   - `p_id` is the idempotency key: a retry, or an offline queue replayed twice, returns the first result.
   - **Two devices, same student, same moment**: a transaction-level advisory lock on (session, student) serializes
     them. The second finds the attendance row and the first device's door payment, and returns them with
     `already_by` (name, amount, receipt), so there is one attendance row and one payment.
   - A second payment in the same session needs an explicit `p_additional` (the card's "Collect more"), so a race can
     never produce it.
   - Returns: attendance, payment entry, receipt number, the student's new balance.
3. **`door_undo(p_id, p_check_in)`**: the 10-second Undo. Reverses the payment (a reversal entry with the reason
   "Undo at the door", never a delete) and removes the attendance mark this check-in created, while the session is
   still a draft. Idempotent by key.
4. **`door_snapshot(p_center, p_date)`**, security invoker: one call returns today's sessions (class, branch, teacher,
   start, length), active enrollments, every student (id, code, name, phone, parent phone, grade, status), balances
   and prepaid sessions left. It feeds search, the result cards and the offline cache. About 200 KB for 2,000 students.
5. **`close_my_shift(p_shift, p_counts, p_note)`**: counts by note (`{"200": 3, "100": 7, …}`); computes counted and
   expected cash; **refuses a difference without a note**; stores the counts on `shifts.cash_counts`.
6. **`center_owner_contact(p_center)`**: the owner's name and mobile number for any active member (front desk cannot
   read memberships), for the WhatsApp shift summary.
7. **`quick_enroll(p_student_id, p_enrollment_id, p_center, p_branch, p_name, p_phone, p_parent_phone, p_grade, p_class, p_charge_registration)`**,
   owner, accountant, front desk; client-generated ids make a retry safe. One transaction: student (with its code),
   enrollment, opening charge (monthly: this month's fee and term: installment 1, by the existing triggers;
   package: the first package is sold; per session: nothing, charged when the session is approved), and the
   registration fee when the center has one and it is ticked. Returns the student code.

## Pure functions (tests first; money and attendance stay in TypeScript)

- `src/lib/door/search.ts`: `foldArabic` (أ/إ/آ → ا, ة → ه, ى → ي, no diacritics or tatweel; Arabic-Indic digits) and
  `searchStudents(index, query)`: a scanned code (`S-1234`, `1234`, Arabic digits), the last 3–4 digits of the student's
  or parent's phone, or name fragments in any order. Ranked; built once per roster. Test: 2,000 students answer in
  well under 200 ms.
- `src/lib/money-engine.ts`: `doorStatus(rule, balance, packageLeft, enrolledHere, ownEnrollmentElsewhere)` →
  - **paid** (green): nothing owed after today's charge;
  - **due today** (amber): only today's amount, which is pre-filled;
  - **overdue** (red): owed from before, with how many sessions or months and how much; suggested = all of it;
  - **not in this group**: "attend as make-up", billed against the student's own class;
  - **unknown**: quick enroll.

  Today's charge per model: per session = the rate; package = 0 with sessions left, else the per-session price;
  monthly and term = 0 (already invoiced). Engine and SQL agree on the inputs (`student_balances`, `package_balances`).
- `src/lib/schedule.ts`: `sessionsNow(schedules, now, branch)`: sessions from 30 minutes before start to the end;
  overlaps become the switcher; with none, the next one today.
- `src/lib/door/cash.ts`: denominations to piastres and the difference.

## Screen: `/door` (the front desk's home; owners and accountants can open it too)

- **Top**: the session (switcher when several overlap) and one line `present / expected · collected`. On phones no
  stats tiles: the search box and the result card take the screen.
- **Search box**, focused at all times (it refocuses after every action and after the keyboard closes). A USB
  scanner types the code and Enter. The camera button scans the QR code (the browser's `BarcodeDetector`, else
  `jsqr`). Results appear as you type; one tap selects.
- **Result card** in the status colour, with large buttons:
  - Present (green);
  - Collect the suggested amount, or "Another amount";
  - Cash, InstaPay or wallet, with an optional reference (collapsed).

  One tap writes check-in and payment together through `door_check_in`. The receipt number shows on the card, with a
  WhatsApp receipt to the parent (click-to-chat).
- **After each action**: focus back to search, a 10-second **Undo**, the counter updates.
- **Quick enroll** (from "unknown"): name, student phone, parent phone, grade, class. On save the card shows the
  new code. "Share card" makes a QR card image (`qrcode`), shared with the phone's share sheet or downloaded. The
  WhatsApp welcome to the parent opens prefilled; wa.me cannot attach images, which is why the card is shared
  separately.
- **Shift close**: counts for 200 / 100 / 50 / 20 / 10 / 5, expected vs counted, a note required for any difference,
  then a prefilled WhatsApp summary to the owner.
- **Offline**:
  - Today's snapshot is cached per center and day (`localStorage`), so search and cards work without network.
  - Check-ins and payments go into the save queue as `door` jobs with client-generated ids, marked "not synced yet".
    They are sent again on reconnect; the key makes a replay harmless.
  - Cards subtract queued payments from the cached balances.
  - A receipt number appears once the payment syncs.
  - If another device collected from the same student meanwhile, the queued payment is not recorded twice: it is
    shown as "already collected by …", with one tap to record it as an additional payment.
  - Quick enroll needs the network (the code comes from the database).
- **Demo**: `/demo` gets Door Mode on its in-browser data (no offline).

## Dependencies

`qrcode` (QR card) and `jsqr` (camera fallback where `BarcodeDetector` is missing, e.g. iPhone Safari). Both MIT,
small, no network.

## Tests

- **Unit**: search (Arabic variants, Arabic digits, phone suffixes, codes), `doorStatus` for every model, `sessionsNow`,
  cash counts, a 2,000-student search benchmark.
- **PGlite and pgTAP** (`08_step6_door.test.sql`):
  - check-in and payment in one transaction; retries return the same result; two keys for the same student and
    session give one attendance and one payment;
  - Undo writes a reversal; receipt numbers are sequential and unique;
  - front desk limits (today only, own shift); shift close refuses a difference without a note;
  - quick enroll creates everything once.
- **Live suite (test project)**:
  - two clients call `door_check_in` for the same student at once → one attendance row, one payment;
  - one offline queue replayed twice → no duplicates;
  - receipt numbers in the center have no repeats.
- **Browser**: a test center with 2,000 generated students (on the test project only) for the 200 ms search check.
  Stopwatch walkthrough in Arabic at 375 px: a paid student (target under 5 s), a cash payment (under 12 s), quick
  enroll (under 60 s).

## Release

`docs/RELEASE.md`. First a read-only check that no real center has ledger entries on production; if one does, stop:
a full backup is required. Then show the pending migration and wait for your go.
