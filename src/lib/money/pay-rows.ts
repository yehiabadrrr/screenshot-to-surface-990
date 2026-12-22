/**
 * Teacher pay as the database returns it (migration 20261219120000) and as screens show it. Real centers map these
 * rows; the Demo Center builds the same view types from src/lib/teacher-pay-engine.ts (src/lib/money/demo-pay.ts),
 * so a screen never knows which one it shows.
 */
import type { OwnerReportRow, PayKind, PayMonthRow } from "@/lib/teacher-pay-engine";

type Num = number | string;
const n = (v: Num | null | undefined) => (v === null || v === undefined ? 0 : Number(v));
const nOrNull = (v: Num | null | undefined) => (v === null || v === undefined ? null : Number(v));

/** public.teacher_pay_months(center, teacher) */
export type DbPayMonth = {
  center_id: string;
  teacher_id: string;
  month: string;
  status: "open" | "approved";
  sessions_held: number;
  present_students: number;
  collections_piastres: Num;
  pay_kind: PayKind | null;
  pay_amount_piastres: Num | null;
  pay_percent: Num | null;
  base_payable_piastres: Num;
  late_changes_piastres: Num;
  bonuses_piastres: Num;
  deductions_piastres: Num;
  due_piastres: Num;
  advance_deducted_piastres: Num;
  payouts_piastres: Num;
  paid_piastres: Num;
  remaining_piastres: Num;
  approved_at: string | null;
  approved_by_name: string | null;
};
export const toPayMonth = (r: DbPayMonth): PayMonthRow => ({
  teacherId: r.teacher_id,
  month: r.month,
  status: r.status,
  sessionsHeld: n(r.sessions_held),
  presentStudents: n(r.present_students),
  collections: n(r.collections_piastres),
  payKind: r.pay_kind,
  payAmount: nOrNull(r.pay_amount_piastres),
  payPercent: nOrNull(r.pay_percent),
  base: n(r.base_payable_piastres),
  late: n(r.late_changes_piastres),
  bonuses: n(r.bonuses_piastres),
  deductions: n(r.deductions_piastres),
  due: n(r.due_piastres),
  advanceDeducted: n(r.advance_deducted_piastres),
  payouts: n(r.payouts_piastres),
  paid: n(r.paid_piastres),
  remaining: n(r.remaining_piastres),
  approvedAt: r.approved_at,
  approvedByName: r.approved_by_name,
});

/** public.owner_monthly_report(center, month) */
export type DbOwnerReportRow = {
  row_kind: "branch" | "none" | "total";
  branch_id: string | null;
  branch_name: string | null;
  billed_piastres: Num;
  discounts_piastres: Num;
  collected_piastres: Num;
  unassigned_piastres: Num;
  outstanding_piastres: Num;
  prepaid_piastres: Num;
  owing_students: number;
  teacher_dues_piastres: Num;
  payouts_piastres: Num;
  net_piastres: Num;
};
export const toReportRow = (r: DbOwnerReportRow): OwnerReportRow => ({
  rowKind: r.row_kind,
  branchId: r.branch_id,
  branchName: r.branch_name,
  billed: n(r.billed_piastres),
  discounts: n(r.discounts_piastres),
  collected: n(r.collected_piastres),
  unassigned: n(r.unassigned_piastres),
  outstanding: n(r.outstanding_piastres),
  prepaid: n(r.prepaid_piastres),
  owingStudents: n(r.owing_students),
  teacherDues: n(r.teacher_dues_piastres),
  payouts: n(r.payouts_piastres),
  net: n(r.net_piastres),
});

/* ---------------------------------------------------------------- the statement */

export interface StatementSession {
  sessionId: string;
  date: string;
  classCode: string;
  className: string;
  branchName: string | null;
  present: number;
  absent: number;
  excused: number;
  makeups: number;
  /** Taught by this teacher in someone else's class. */
  substitute: boolean;
  classTeacherName: string | null;
}
export interface StatementClass {
  classCode: string;
  className: string;
  payments: number;
  refunds: number;
  net: number;
  sessionsMine: number;
  sessionsTotal: number;
  share: number;
}
export interface StatementEntry {
  id: string;
  entryCode: string;
  amount: number;
  date: string;
  by: string | null;
  reversed: boolean;
  kind?: "bonus" | "deduction" | null;
  method?: string | null;
  reference?: string | null;
  reason?: string | null;
  /** Advances: an advance, or the reversal of one. */
  type?: string | null;
}
export interface StatementLate {
  month: string;
  approved: number;
  now: number;
  alreadyCarried: number;
  lateSessions: { date: string; classCode: string }[];
  amendments: number;
}
export type StatementFigures = Omit<
  PayMonthRow,
  "teacherId" | "month" | "status" | "approvedAt" | "approvedByName"
>;
export interface StatementView {
  teacher: {
    id: string;
    name: string;
    phone: string | null;
    branchId: string | null;
    active: boolean;
    leftOn: string | null;
  };
  centerName: string;
  month: string;
  /** approved: frozen; open: live figures; closed: before the latest approval, folded into the next statement. */
  status: "open" | "approved" | "closed";
  ended: boolean;
  figures: StatementFigures;
  sessions: StatementSession[];
  classes: StatementClass[];
  adjustments: StatementEntry[];
  payouts: StatementEntry[];
  advances: StatementEntry[];
  advancePool: number;
  late: StatementLate[];
  drafts: { sessionId: string; date: string; classCode: string; className: string }[];
  approvedAt: string | null;
  approvedByName: string | null;
  /** Everything due minus everything paid, over all months. */
  balance: number;
}

/* The jsonb that public.teacher_statement returns. */
type J = Record<string, unknown>;
const arr = (v: unknown) => (Array.isArray(v) ? (v as J[]) : []);
const s = (v: unknown) => (v === null || v === undefined ? null : String(v));

export function toStatement(doc: J): StatementView {
  const t = (doc["teacher"] ?? {}) as J;
  const f = (doc["figures"] ?? {}) as J;
  const lines = (doc["lines"] ?? {}) as J;
  const entry = (e: J): StatementEntry => ({
    id: String(e["id"]),
    entryCode: String(e["entry_code"] ?? ""),
    amount: n(e["amount_piastres"] as Num),
    date: String(e["date"]),
    by: s(e["by"]),
    reversed: Boolean(e["reversed"]),
    kind: (e["kind"] as StatementEntry["kind"]) ?? null,
    method: s(e["method"]),
    reference: s(e["reference"]),
    reason: s(e["reason"]),
    type: s(e["type"]),
  });
  return {
    teacher: {
      id: String(t["id"]),
      name: String(t["name"] ?? ""),
      phone: s(t["phone"]),
      branchId: s(t["branch_id"]),
      active: t["active"] !== false,
      leftOn: s(t["left_on"]),
    },
    centerName: String(((doc["center"] ?? {}) as J)["name"] ?? ""),
    month: String(doc["month"]),
    status: doc["status"] as StatementView["status"],
    ended: Boolean(doc["ended"]),
    figures: {
      sessionsHeld: n(f["sessions_held"] as Num),
      presentStudents: n(f["present_students"] as Num),
      collections: n(f["collections_piastres"] as Num),
      payKind: (f["pay_kind"] as PayKind | null) ?? null,
      payAmount: nOrNull(f["pay_amount_piastres"] as Num | null),
      payPercent: nOrNull(f["pay_percent"] as Num | null),
      base: n(f["base_payable_piastres"] as Num),
      late: n(f["late_changes_piastres"] as Num),
      bonuses: n(f["bonuses_piastres"] as Num),
      deductions: n(f["deductions_piastres"] as Num),
      due: n(f["due_piastres"] as Num),
      advanceDeducted: n(f["advance_deducted_piastres"] as Num),
      payouts: n(f["payouts_piastres"] as Num),
      paid: n(f["paid_piastres"] as Num),
      remaining: n(f["remaining_piastres"] as Num),
    },
    sessions: arr(lines["sessions"]).map((x) => ({
      sessionId: String(x["session_id"]),
      date: String(x["date"]),
      classCode: String(x["class_code"] ?? ""),
      className: String(x["class_name"] ?? ""),
      branchName: s(x["branch_name"]),
      present: n(x["present"] as Num),
      absent: n(x["absent"] as Num),
      excused: n(x["excused"] as Num),
      makeups: n(x["makeups"] as Num),
      substitute: Boolean(x["substitute"]),
      classTeacherName: s(x["class_teacher_name"]),
    })),
    classes: arr(lines["classes"]).map((x) => ({
      classCode: String(x["class_code"] ?? ""),
      className: String(x["class_name"] ?? ""),
      payments: n(x["payments_piastres"] as Num),
      refunds: n(x["refunds_piastres"] as Num),
      net: n(x["net_piastres"] as Num),
      sessionsMine: n(x["sessions_mine"] as Num),
      sessionsTotal: n(x["sessions_total"] as Num),
      share: n(x["share_piastres"] as Num),
    })),
    adjustments: arr(lines["adjustments"]).map(entry),
    payouts: arr(doc["payouts"]).map(entry),
    advances: arr(lines["advances"]).map(entry),
    advancePool: n(lines["advance_pool_piastres"] as Num),
    late: arr(lines["late"]).map((x) => ({
      month: String(x["month"]),
      approved: n(x["approved_piastres"] as Num),
      now: n(x["now_piastres"] as Num),
      alreadyCarried: n(x["already_carried_piastres"] as Num),
      lateSessions: arr(x["late_sessions"]).map((y) => ({
        date: String(y["date"]),
        classCode: String(y["class_code"] ?? ""),
      })),
      amendments: n(x["amendments"] as Num),
    })),
    drafts: arr(doc["drafts"]).map((x) => ({
      sessionId: String(x["session_id"]),
      date: String(x["date"]),
      classCode: String(x["class_code"] ?? ""),
      className: String(x["class_name"] ?? ""),
    })),
    approvedAt: s(doc["approved_at"]),
    approvedByName: s(doc["approved_by_name"]),
    balance: n(doc["balance_piastres"] as Num),
  };
}

/* ---------------------------------------------------------------- my week */

export interface TeacherWeekView {
  teacher: { id: string; name: string } | null;
  slots: {
    classId: string;
    classCode: string;
    className: string;
    branchName: string | null;
    weekday: number;
    start: string;
    durationMinutes: number;
  }[];
  sessions: {
    sessionId: string;
    date: string;
    classCode: string;
    className: string;
    status: "draft" | "approved";
    present: number;
    substitute: boolean;
  }[];
}
export function toTeacherWeek(doc: J): TeacherWeekView {
  const t = doc["teacher"] as J | null;
  return {
    teacher: t ? { id: String(t["id"]), name: String(t["name"] ?? "") } : null,
    slots: arr(doc["slots"]).map((x) => ({
      classId: String(x["class_id"]),
      classCode: String(x["class_code"] ?? ""),
      className: String(x["class_name"] ?? ""),
      branchName: s(x["branch_name"]),
      weekday: n(x["weekday"] as Num),
      start: String(x["start"] ?? "").slice(0, 5),
      durationMinutes: n(x["duration_minutes"] as Num),
    })),
    sessions: arr(doc["sessions"]).map((x) => ({
      sessionId: String(x["session_id"]),
      date: String(x["date"]),
      classCode: String(x["class_code"] ?? ""),
      className: String(x["class_name"] ?? ""),
      status: x["status"] === "approved" ? "approved" : "draft",
      present: n(x["present"] as Num),
      substitute: Boolean(x["substitute"]),
    })),
  };
}

/* ---------------------------------------------------------------- Finance: teacher money */

export interface TeacherMoneyRow {
  id: string;
  entryCode: string;
  kind: "payout" | "advance" | "bonus" | "deduction";
  isReversal: boolean;
  reversesCode: string | null;
  teacherId: string;
  teacherName: string;
  branchName: string | null;
  date: string;
  amount: number;
  method: string | null;
  reference: string | null;
  reason: string | null;
  /** The month a payout settles or an adjustment belongs to. */
  month: string | null;
  by: string | null;
  reversed: boolean;
}
/** A row of ledger_lines for a teacher entry (src/lib/money/db.ts teacherMoneyLines). */
export type DbTeacherMoneyLine = {
  id: string;
  entry_code: string;
  type: string;
  reverses_code: string | null;
  reverses_type: string | null;
  teacher_id: string;
  teacher_name: string | null;
  branch_name: string | null;
  business_date: string;
  amount_piastres: Num;
  method: string | null;
  reference: string | null;
  reason: string | null;
  payout_month: string | null;
  payout_kind: "payout" | "advance" | null;
  adjustment_kind: "bonus" | "deduction" | null;
  created_by_name: string | null;
  is_reversed: boolean;
};
export const toTeacherMoneyRow = (r: DbTeacherMoneyLine): TeacherMoneyRow => ({
  id: r.id,
  entryCode: r.entry_code,
  kind: r.adjustment_kind ?? r.payout_kind ?? "payout",
  isReversal: r.type === "reversal",
  reversesCode: r.reverses_code,
  teacherId: r.teacher_id,
  teacherName: r.teacher_name ?? "",
  branchName: r.branch_name,
  date: r.business_date,
  amount: n(r.amount_piastres),
  method: r.method,
  reference: r.reference,
  reason: r.reason,
  month: r.payout_month,
  by: r.created_by_name,
  reversed: r.is_reversed,
});

/** Teacher pay refusals (migration 20261219120000), some with a month in them: one message each. */
export const PAY_ERRORS: [RegExp, string][] = [
  [/^This month has not ended yet$/, "This month has not ended yet."],
  [
    /^This month is already approved$|^Pay up to .* is already approved$/,
    "This month is already approved.",
  ],
  [/^Approve \d{4}-\d{2} first$/, "Approve the earlier month first."],
  [
    /^The statement changed since it was opened/,
    "The statement changed since it was opened. Review it again.",
  ],
  [
    /^Approve this month's statement first/,
    "Approve this month's statement first; before that, record an advance.",
  ],
  [/^This is more than what remains/, "This is more than what remains for this month."],
  [
    /^Pay up to .* is approved; record this for a later month$|^This adjustment belongs to an approved month/,
    "This month is approved; record it in the open month.",
  ],
  [/^An adjustment cannot be for a future month$/, "Choose this month or an earlier open month."],
  [
    /^Pay up to .* is approved; the new rule can start from|^A new pay rule cannot start before this month$/,
    "A new pay rule starts this month at the earliest.",
  ],
  [/^Choose the month this payout settles$/, "Choose the month this payout settles."],
  [
    /^Only the owner or an accountant records teacher pay$/,
    "You don't have permission to do that.",
  ],
  [
    /^This request key was already used for another statement$/,
    "This form was already saved with different details. Close it and try again.",
  ],
  [/^An approved statement cannot change/, "An approved statement cannot change."],
];

/** The message a person sees for a teacher pay refusal (the database's or the demo engine's wording). */
export const friendlyPayError = (message: string) =>
  PAY_ERRORS.find(([re]) => re.test(message))?.[1] ?? message;
