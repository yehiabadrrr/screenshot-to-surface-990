/**
 * Builds supabase/seed.sql: the full Demo Center ("Nile Academy (Demo)") from the current demo data —
 * teachers and pay rules, classes, weekly schedules, enrollments with per-student overrides, and the demo
 * ledger. The center, branches and students already come from migration 20261125120100.
 *
 * seed.sql runs only on local and CI databases (`supabase db start` / `db reset`), never in production.
 * Test-only module: the app never imports it.
 */
import { classes, students, teachers, seedEnrollmentRules, enrollmentKey } from "@/lib/data";
import { seedLedger, SEED_END } from "@/lib/ledger-seed";
import type { LedgerEntry, Method } from "@/lib/ledger";
import type { BillingRule } from "@/lib/billing";
import type { CompensationModel } from "@/lib/finance";
import { WEEKDAYS } from "@/lib/billing";
import { DEMO_BRANCH_IDS, DEMO_CENTER_ID } from "@/lib/demo-seed";

const lit = (v: string | number | boolean | null | undefined) =>
  v == null || v === ""
    ? "null"
    : typeof v === "number" || typeof v === "boolean"
      ? String(v)
      : `'${v.replace(/'/g, "''")}'`;
/** Like lit, but keeps an empty string (for NOT NULL text columns). */
const str = (v: string) => `'${v.replace(/'/g, "''")}'`;
const branchId = (name: string) => DEMO_BRANCH_IDS[name as keyof typeof DEMO_BRANCH_IDS];
const pad = (n: number | string, w: number) => String(n).padStart(w, "0");

/** Deterministic ids: d3e00000-0000-4000-800<kind>-<12 digits>. */
export const demoId = (kind: number, n: number | string) =>
  `d3e00000-0000-4000-800${kind}-${pad(n, 12)}`;
const teacherId = (code: string) => demoId(1, code.slice(2));
const classId = (code: string) => demoId(2, code.slice(2));
const enrollmentId = (student: string, cls: string) =>
  demoId(3, `${student.slice(2)}${cls.slice(2)}`);
const entryId = (code: string) =>
  demoId(4, `${code.startsWith("INV-") ? 1 : 2}${pad(code.replace(/^\D+/, ""), 11)}`);

const METHOD: Record<Method, string> = {
  Cash: "cash",
  InstaPay: "instapay",
  Fawry: "fawry",
  "Bank transfer": "bank",
  // The database has no "Other"; the demo's few "Other" payments become wallet payments.
  Other: "wallet",
};
const TYPE: Record<LedgerEntry["type"], string> = {
  Charge: "invoice",
  Payment: "payment",
  Refund: "refund",
  Discount: "discount",
  Reversal: "reversal",
  PackageUse: "package_use",
};
const PAY: Record<CompensationModel["type"], string> = {
  percentage: "percentage",
  per_student: "per_present_student",
  per_session: "per_session",
  monthly: "fixed_monthly",
};

function ruleCols(r: BillingRule) {
  return {
    rule_kind: r.kind,
    fee_piastres: r.kind === "monthly" ? r.fee : null,
    session_rate_piastres: r.kind === "per_session" ? r.rate : null,
    charge_no_show: r.kind === "per_session" ? r.chargeNoShow : null,
    package_sessions: r.kind === "package" ? r.sessions : null,
    package_price_piastres: r.kind === "package" ? r.price : null,
    count_no_show: r.kind === "package" ? r.countNoShow : null,
  };
}

/** "3:00 PM" → "15:00". */
function time24(t: string) {
  const m = /^(\d{1,2}):(\d{2}) (AM|PM)$/.exec(t);
  if (!m) throw new Error(`Unknown time ${t}`);
  const h = (Number(m[1]) % 12) + (m[3] === "PM" ? 12 : 0);
  return `${pad(h, 2)}:${m[2]}`;
}

/** Entries the seed loads: the demo ledger without pending payments (the database records only what was paid). */
export const seededEntries = seedLedger.filter((e) => e.status === "Completed");

function chunks<T>(xs: T[], n: number) {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

export function buildDemoDatabaseSeedSql(): string {
  const C = lit(DEMO_CENTER_ID);
  const out: string[] = [
    '-- Demo Center "Nile Academy (Demo)": teachers, pay rules, classes, schedules, enrollments and the demo ledger.',
    "-- GENERATED from src/lib/data.ts and src/lib/ledger-seed.ts by src/test/demo-db-seed.test.ts",
    "-- (UPDATE_DEMO_SEED=1). Do not edit by hand. Local and CI databases only; never run in production.",
    "-- The center, branches and students come from migration 20261125120100. Re-running is safe.",
    "-- Differences from the in-browser demo: pending payments are left out, and 'Other' payments are 'wallet'.",
    "",
    "select set_config('markazly.skip_auto_invoice', 'on', false);",
    "",
    "insert into public.teachers (id, center_id, branch_id, name, subject, phone) values",
    teachers
      .map(
        (t) =>
          `  (${[lit(teacherId(t.id)), C, lit(branchId(t.branch)), lit(t.name), lit(t.subject), lit(t.phone)].join(", ")})`,
      )
      .join(",\n"),
    "on conflict (id) do nothing;",
    "",
    "insert into public.teacher_pay_rules (center_id, teacher_id, kind, amount_piastres, percent, effective_from) values",
    teachers
      .map((t) => {
        const m = t.model;
        const amount = m.type === "percentage" ? null : m.amount;
        const percent = m.type === "percentage" ? m.percent : null;
        return `  (${[C, lit(teacherId(t.id)), lit(PAY[m.type]), lit(amount), lit(percent), lit("2026-01-01")].join(", ")})`;
      })
      .join(",\n"),
    "on conflict (teacher_id, effective_from) do nothing;",
    "",
    "insert into public.classes (id, center_id, branch_id, teacher_id, class_code, name, subject, grade, kind, capacity,",
    "  rule_kind, fee_piastres, session_rate_piastres, charge_no_show, package_sessions, package_price_piastres,",
    "  count_no_show) values",
    classes
      .map((c) => {
        const r = ruleCols(c.rule);
        const [subject, grade = ""] = c.name.split(" · ");
        return `  (${[
          lit(classId(c.id)),
          C,
          lit(branchId(c.branch)),
          lit(teacherId(c.teacherId)),
          lit(c.id),
          lit(c.name),
          str(subject!),
          str(grade),
          lit(c.kind),
          lit(c.capacity),
          lit(r.rule_kind),
          lit(r.fee_piastres),
          lit(r.session_rate_piastres),
          lit(r.charge_no_show ?? false),
          lit(r.package_sessions),
          lit(r.package_price_piastres),
          lit(r.count_no_show ?? false),
        ].join(", ")})`;
      })
      .join(",\n"),
    "on conflict (id) do nothing;",
    "",
    "insert into public.class_schedules (center_id, class_id, weekday, start_time) values",
    classes
      .flatMap((c) =>
        c.days.split(" · ").map((d) => {
          const wd = WEEKDAYS.indexOf(d as (typeof WEEKDAYS)[number]);
          if (wd < 0) throw new Error(`Unknown weekday ${d}`);
          return `  (${[C, lit(classId(c.id)), wd, lit(time24(c.time))].join(", ")})`;
        }),
      )
      .join(",\n"),
    "on conflict (class_id, weekday, start_time) do nothing;",
    "",
  ];

  // Enrollments: every class of every student; inactive students' enrollments ended at the end of the demo data.
  const enrollmentRows = students.flatMap((s) =>
    s.classIds.map((cls) => {
      const o = seedEnrollmentRules[enrollmentKey(s.id, cls)];
      const r = o ? ruleCols(o) : null;
      const ended = s.status === "Inactive";
      return `(${[
        lit(enrollmentId(s.id, cls)),
        lit(s.id),
        lit(classId(cls)),
        lit(ended ? "ended" : "active"),
        lit(s.joined),
        lit(ended ? SEED_END : null),
        lit(r?.rule_kind),
        `${lit(r?.fee_piastres)}::bigint`,
        `${lit(r?.session_rate_piastres)}::bigint`,
        `${lit(r?.charge_no_show)}::boolean`,
        `${lit(r?.package_sessions)}::integer`,
        `${lit(r?.package_price_piastres)}::bigint`,
        `${lit(r?.count_no_show)}::boolean`,
      ].join(", ")})`;
    }),
  );
  for (const rows of chunks(enrollmentRows, 200))
    out.push(
      "insert into public.enrollments (id, center_id, student_id, class_id, status, started_on, ended_on, rule_kind,",
      "  fee_piastres, session_rate_piastres, charge_no_show, package_sessions, package_price_piastres, count_no_show)",
      `select v.id::uuid, ${C}, s.id, v.class_id::uuid, v.status, v.started_on::date, v.ended_on::date, v.rule_kind, v.fee,`,
      "  v.session_rate, v.charge_no_show, v.package_sessions, v.package_price, v.count_no_show",
      "from (values",
      rows.map((r) => `  ${r}`).join(",\n"),
      ") as v (id, code, class_id, status, started_on, ended_on, rule_kind, fee, session_rate, charge_no_show,",
      "        package_sessions, package_price, count_no_show)",
      `join public.students s on s.center_id = ${C} and s.student_code = v.code`,
      "on conflict (id) do nothing;",
      "",
    );

  // Ledger: originals first, then reversals (a reversal must find its original).
  const monthKey = (e: LedgerEntry) => `${e.studentId}|${e.classId}|${e.date.slice(0, 7)}`;
  const monthly = new Map<string, number>();
  const isMonthlyFee = (e: LedgerEntry) =>
    e.type === "Charge" && !e.sessionId && !e.packageSessions;
  for (const e of seededEntries)
    if (isMonthlyFee(e)) monthly.set(monthKey(e), (monthly.get(monthKey(e)) ?? 0) + 1);
  const ordered = [
    ...seededEntries.filter((e) => e.type !== "Reversal"),
    ...seededEntries.filter((e) => e.type === "Reversal"),
  ];
  const byId = new Map(seededEntries.map((e) => [e.id, e]));
  const entryRows = ordered.map((e) => {
    const billingMonth =
      isMonthlyFee(e) && monthly.get(monthKey(e)) === 1 ? `${e.date.slice(0, 7)}-01` : null;
    // ledger-seed.ts caps reversal days at the 17th, so one demo reversal predates its payment; the database
    // refuses that, so the seed dates such a reversal on the payment's own date.
    const original = e.reversesId ? byId.get(e.reversesId) : undefined;
    const date = original && original.date > e.date ? original.date : e.date;
    return `(${[
      lit(entryId(e.id)),
      lit(e.id),
      lit(TYPE[e.type]),
      lit(e.studentId),
      lit(e.classId ? classId(e.classId) : null),
      lit(branchId(e.branch)),
      lit(date),
      lit(e.amount),
      lit(e.method ? METHOD[e.method] : null),
      lit(e.reference),
      lit(e.note),
      lit(e.reason),
      lit(e.reversesId ? entryId(e.reversesId) : null),
      `${lit(e.packageSessions)}::integer`,
      `${lit(billingMonth)}::date`,
      lit(e.enteredBy),
      lit(e.enteredAt),
    ].join(", ")})`;
  });
  for (const rows of chunks(entryRows, 500))
    out.push(
      "insert into public.ledger_entries (id, center_id, entry_code, type, student_id, class_id, branch_id, business_date,",
      "  amount_piastres, method, reference, note, reason, reverses_entry_id, package_sessions, billing_month, created_by,",
      "  created_by_name, created_at)",
      `select v.id::uuid, ${C}, v.code, v.type, s.id, v.class_id::uuid, v.branch_id::uuid, v.business_date::date,`,
      "  v.amount, v.method, v.reference, v.note, v.reason, v.reverses::uuid, v.package_sessions, v.billing_month, null,",
      "  v.created_by_name, v.created_at::timestamptz",
      "from (values",
      rows.map((r) => `  ${r}`).join(",\n"),
      ") as v (id, code, type, student_code, class_id, branch_id, business_date, amount, method, reference, note, reason,",
      "        reverses, package_sessions, billing_month, created_by_name, created_at)",
      `join public.students s on s.center_id = ${C} and s.student_code = v.student_code`,
      "on conflict (id) do nothing;",
      "",
    );

  out.push("select set_config('markazly.skip_auto_invoice', '', false);", "");
  return out.join("\n");
}
