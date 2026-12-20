/**
 * Database rows for money and attendance (migration 20261129100000) and their mapping to the engine's shapes
 * (src/lib/money-engine.ts), so screens show database figures exactly as they showed in-browser ones.
 * Ids in the UI are codes: entries TX-n / INV-n, students S-n, classes C-n; branches by name.
 */
import {
  METHODS,
  type EntryType,
  type LedgerEntry,
  type Method,
  type Metrics,
} from "@/lib/money-engine";
import type { Mark } from "@/lib/money-engine";

export type DbEntryType =
  "invoice" | "payment" | "reversal" | "refund" | "discount" | "package_use" | "teacher_payout";
export type DbMethod = "cash" | "instapay" | "wallet" | "fawry" | "bank";
export type DbStatus = "present" | "absent" | "excused";

export const DB_METHOD: Record<Method, DbMethod> = {
  Cash: "cash",
  InstaPay: "instapay",
  Fawry: "fawry",
  "Bank transfer": "bank",
  Wallet: "wallet",
};
const APP_METHOD = Object.fromEntries(
  Object.entries(DB_METHOD).map(([k, v]) => [v, k as Method]),
) as Record<DbMethod, Method>;
export const appMethod = (m: string | null | undefined): Method | undefined =>
  m ? APP_METHOD[m as DbMethod] : undefined;

const APP_TYPE: Record<Exclude<DbEntryType, "teacher_payout">, EntryType> = {
  invoice: "Charge",
  payment: "Payment",
  reversal: "Reversal",
  refund: "Refund",
  discount: "Discount",
  package_use: "PackageUse",
};
export type DbStudentEntryType = Exclude<DbEntryType, "teacher_payout">;
export const DB_TYPE = Object.fromEntries(
  Object.entries(APP_TYPE).map(([k, v]) => [v, k]),
) as Record<EntryType, DbStudentEntryType>;

export const DB_STATUS: Record<NonNullable<Mark>, DbStatus> = {
  Present: "present",
  Absent: "absent",
  Excused: "excused",
};
export const appMark = (s: string | null | undefined): Mark =>
  s === "present" ? "Present" : s === "absent" ? "Absent" : s === "excused" ? "Excused" : undefined;

/** public.ledger_lines */
export type LedgerLineRow = {
  id: string;
  center_id: string;
  entry_code: string;
  type: DbEntryType;
  reverses_code: string | null;
  reverses_type: DbEntryType | null;
  student_id: string | null;
  student_code: string | null;
  class_id: string | null;
  class_code: string | null;
  branch_id: string;
  branch_name: string | null;
  session_id: string | null;
  business_date: string;
  amount_piastres: number | string;
  method: DbMethod | null;
  reference: string | null;
  note: string | null;
  reason: string | null;
  package_sessions: number | null;
  package_overage: boolean;
  session_posting: boolean;
  shift_id: string | null;
  created_by_name: string;
  created_at: string;
  is_reversed: boolean;
};
export const LEDGER_LINE_COLUMNS =
  "id, center_id, entry_code, type, reverses_code, reverses_type, student_id, student_code, class_id, class_code, branch_id, branch_name, session_id, business_date, amount_piastres, method, reference, note, reason, package_sessions, package_overage, session_posting, shift_id, created_by_name, created_at, is_reversed";

/** A ledger entry read from the database, in the engine's shape, plus its uuid. */
export type StoredEntry = LedgerEntry & {
  uuid: string;
  sessionUuid?: string | undefined;
  isReversed?: boolean | undefined;
};

/** Student money only (teacher payouts are not student entries). `sessionKey` names the session in the UI. */
export function toEntry(
  r: LedgerLineRow,
  sessionKey?: (sessionUuid: string) => string | undefined,
): StoredEntry | null {
  if (r.type === "teacher_payout" || r.reverses_type === "teacher_payout" || !r.student_code)
    return null;
  const opt = <T>(v: T | null | undefined) => (v == null ? undefined : v);
  return {
    uuid: r.id,
    id: r.entry_code,
    type: APP_TYPE[r.type],
    studentId: r.student_code,
    classId: opt(r.class_code),
    branch: r.branch_name ?? "",
    date: r.business_date,
    amount: Number(r.amount_piastres),
    method: appMethod(r.method),
    reference: opt(r.reference),
    note: opt(r.note),
    reason: opt(r.reason),
    reversesId: opt(r.reverses_code),
    reversesType: r.reverses_type
      ? APP_TYPE[r.reverses_type as Exclude<DbEntryType, "teacher_payout">]
      : undefined,
    sessionId: r.session_id ? (sessionKey?.(r.session_id) ?? r.session_id) : undefined,
    sessionUuid: opt(r.session_id),
    packageSessions: opt(r.package_sessions),
    packageOverage: r.package_overage || undefined,
    enteredBy: r.created_by_name,
    enteredAt: r.created_at,
    isReversed: r.is_reversed,
  };
}

/** public.finance_summaries(...) */
export type FinanceSummaryRow = {
  window_index: number;
  from_date: string;
  to_date: string;
  billed_piastres: number | string;
  discounts_piastres: number | string;
  payments_piastres: number | string;
  refunds_piastres: number | string;
  reversed_piastres: number | string;
  reversed_count: number;
  outstanding_piastres: number | string;
  prepaid_piastres: number | string;
  students_owing: number;
  billed_students: number;
  payments_by_method: Record<string, { piastres: number; count: number }>;
  refunds_by_method: Record<string, { piastres: number; count: number }>;
};

export type PeriodFigures = Metrics & { billedStudents: number };

export function toFigures(r: FinanceSummaryRow): PeriodFigures {
  const n = (v: number | string) => Number(v);
  const billed = n(r.billed_piastres);
  const discounts = n(r.discounts_piastres);
  const gross = n(r.payments_piastres);
  const refunds = n(r.refunds_piastres);
  return {
    billed,
    discounts,
    netBilled: billed - discounts,
    grossCollections: gross,
    refunds,
    netCollections: gross - refunds,
    reversed: n(r.reversed_piastres),
    reversedCount: r.reversed_count,
    outstanding: n(r.outstanding_piastres),
    prepaid: n(r.prepaid_piastres),
    studentsOwing: r.students_owing,
    billedStudents: r.billed_students,
    byMethod: METHODS.map((m) => {
      const x = r.payments_by_method?.[DB_METHOD[m]];
      return { method: m, amount: x ? n(x.piastres) : 0, count: x ? n(x.count) : 0 };
    }),
    refundsByMethod: METHODS.map((m) => {
      const x = r.refunds_by_method?.[DB_METHOD[m]];
      return { method: m, amount: x ? n(x.piastres) : 0 };
    }),
  };
}

/** public.teacher_payables_monthly */
/** A row of teacher_payables_monthly (= teacher_pay_months, migration 20261219120000). */
export type TeacherPayableRow = {
  teacher_id: string;
  month: string;
  status: "open" | "approved";
  sessions_held: number;
  present_students: number;
  collections_piastres: number | string;
  pay_kind: string | null;
  /** The month's own pay under the rule (before late changes and adjustments). */
  payable_piastres: number | string;
  /** Calculated: payable + late changes + bonuses − deductions. */
  due_piastres: number | string;
  /** Advance deducted + payouts settling the month. */
  paid_piastres: number | string;
  remaining_piastres: number | string;
  outstanding_piastres: number | string;
};

export type SessionRow = {
  id: string;
  class_id: string;
  session_date: string;
  teacher_id: string | null;
  status: "draft" | "approved";
  approved_at: string | null;
  approved_by_name: string | null;
};
export type AttendanceRow = {
  session_id: string;
  student_id: string;
  enrollment_id: string;
  status: DbStatus;
  marked_at: string;
};
export type AmendmentRow = {
  session_id: string;
  student_id: string;
  from_status: DbStatus | null;
  to_status: DbStatus;
  reason: string;
  /** The reversal and the new entry the amendment posted, if billing changed. */
  reversal_id: string | null;
  created_entry_id: string | null;
  amended_by_name: string | null;
  amended_at: string;
};
