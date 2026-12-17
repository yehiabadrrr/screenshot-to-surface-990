/**
 * Every money and attendance query, in one place. Shared by the server functions (src/lib/api/money.ts) and the
 * live RLS suite (src/test/rls-live.test.ts), so the suite proves the exact queries the app sends. `db` acts as
 * the signed-in user: RLS decides what each role sees and may write. Writes go through the database functions
 * of migration 20261129100000, each with the caller's idempotency key.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  LEDGER_LINE_COLUMNS,
  type AmendmentRow,
  type AttendanceRow,
  type DbEntryType,
  type DbMethod,
  type DbStatus,
  type FinanceSummaryRow,
  type LedgerLineRow,
  type SessionRow,
  type TeacherPayableRow,
} from "./rows";

// The generated-style Database type in src/lib/supabase/types.ts does not list these views and functions yet.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any, "public", any>;
type DbError = { message?: string; code?: string; details?: string } | null;

/** Turns a database error into the message the person sees (English key; the UI translates). */
export function moneyError(message: string, cause: DbError): Error {
  if (cause) console.error(message, cause.code, cause.message);
  const known: Record<string, string> = {
    "This entry is already reversed": "This entry is already reversed.",
    "This session is already approved": "This session is already approved.",
    "Switch in with your PIN first": "Switch in with your PIN first.",
    "A reason is required": "A reason is required.",
    "Amount must be greater than zero": "Enter an amount greater than zero.",
    "Attendance charges change with the attendance, not here":
      "Attendance charges change with the attendance, not here.",
    "This session is approved; change attendance with a reason":
      "This session is approved; change attendance with a reason.",
    "This request key was already used for another entry":
      "This form was already saved with different details. Close it and try again.",
    "The status is unchanged": "The status is unchanged.",
  };
  const hit = cause?.message && known[cause.message];
  if (hit) return new Error(hit);
  if (cause?.code === "42501") return new Error("You don't have permission to do that.");
  return new Error(message);
}
const check = <T>(r: { data: T; error: DbError }, message: string): T => {
  if (r.error) throw moneyError(message, r.error);
  return r.data;
};

/* ------------------------------------------------------------------ reads */

export type LinesQuery = {
  centerId: string;
  from?: string | undefined;
  to?: string | undefined;
  branchId?: string | undefined;
  studentId?: string | undefined;
  sessionIds?: string[] | undefined;
  types?: DbEntryType[] | undefined;
  method?: DbMethod | undefined;
  /** Only entries that were reversed, or only those that were not. */
  reversed?: boolean | undefined;
  page: number;
  pageSize: number;
};

/** Student ledger lines, newest first, paged. `total` counts every matching line. */
export async function listLines(db: Db, q: LinesQuery) {
  let query = db
    .from("ledger_lines")
    .select(LEDGER_LINE_COLUMNS, { count: "exact" })
    .eq("center_id", q.centerId)
    .not("student_id", "is", null);
  if (q.from) query = query.gte("business_date", q.from);
  if (q.to) query = query.lte("business_date", q.to);
  if (q.branchId) query = query.eq("branch_id", q.branchId);
  if (q.studentId) query = query.eq("student_id", q.studentId);
  if (q.sessionIds) {
    if (!q.sessionIds.length) return { rows: [] as LedgerLineRow[], total: 0 };
    query = query.in("session_id", q.sessionIds);
  }
  if (q.types?.length) query = query.in("type", q.types);
  if (q.method) query = query.eq("method", q.method);
  if (q.reversed !== undefined) query = query.eq("is_reversed", q.reversed);
  const from = q.page * q.pageSize;
  const r = await query
    .order("business_date", { ascending: false })
    .order("created_at", { ascending: false })
    .order("entry_code", { ascending: false })
    .range(from, from + q.pageSize - 1);
  const rows = check(r, "Could not load the ledger.") as LedgerLineRow[] | null;
  return { rows: rows ?? [], total: r.count ?? 0 };
}

/** Codes of entries that have been reversed, among the given entry uuids. */
export async function reversedAmong(db: Db, centerId: string, ids: string[]) {
  if (!ids.length) return [] as string[];
  const r = await db
    .from("ledger_entries")
    .select("reverses_entry_id")
    .eq("center_id", centerId)
    .in("reverses_entry_id", ids);
  return ((check(r, "Could not load the ledger.") ?? []) as { reverses_entry_id: string }[]).map(
    (x) => x.reverses_entry_id,
  );
}

/** Current balances of the given students (uuid → piastres; students without entries are absent). */
export async function balancesOf(db: Db, centerId: string, studentIds: string[]) {
  if (!studentIds.length) return [] as { student_id: string; balance_piastres: number }[];
  const r = await db
    .from("student_balances")
    .select("student_id, balance_piastres")
    .eq("center_id", centerId)
    .in("student_id", studentIds);
  return (check(r, "Could not load balances.") ?? []) as {
    student_id: string;
    balance_piastres: number;
  }[];
}

/** Students who owe money as of a date (optionally one branch), largest first, paged. */
export async function owingAsOf(
  db: Db,
  q: { centerId: string; asOf: string; branchId?: string | undefined; limit: number },
) {
  const r = await db
    .rpc(
      "student_balances_as_of",
      { p_center: q.centerId, p_as_of: q.asOf, p_branch: q.branchId ?? null },
      { count: "exact" },
    )
    .gt("balance_piastres", 0)
    .order("balance_piastres", { ascending: false })
    .range(0, q.limit - 1);
  const rows = (check(r, "Could not load balances.") ?? []) as {
    student_id: string;
    balance_piastres: number;
  }[];
  return { rows, total: r.count ?? rows.length };
}

export async function financeSummaries(
  db: Db,
  q: { centerId: string; windows: { from: string; to: string }[]; branchId?: string | undefined },
) {
  const r = await db.rpc("finance_summaries", {
    p_center: q.centerId,
    p_windows: q.windows,
    p_branch: q.branchId ?? null,
  });
  return (check(r, "Could not load the figures.") ?? []) as FinanceSummaryRow[];
}

export async function teacherPayables(db: Db, centerId: string, months: string[]) {
  if (!months.length) return [] as TeacherPayableRow[];
  const r = await db
    .from("teacher_payables_monthly")
    .select(
      "teacher_id, month, sessions_held, present_students, collections_piastres, pay_kind, payable_piastres, paid_piastres, outstanding_piastres",
    )
    .eq("center_id", centerId)
    .in("month", months);
  return (check(r, "Could not load teacher payables.") ?? []) as TeacherPayableRow[];
}

export async function packageBalances(db: Db, centerId: string, studentIds?: string[]) {
  let query = db
    .from("package_balances")
    .select("student_id, class_id, remaining")
    .eq("center_id", centerId);
  if (studentIds) {
    if (!studentIds.length)
      return [] as { student_id: string; class_id: string; remaining: number }[];
    query = query.in("student_id", studentIds);
  }
  const r = await query;
  return (check(r, "Could not load packages.") ?? []) as {
    student_id: string;
    class_id: string;
    remaining: number;
  }[];
}

export async function attendanceRates(db: Db, centerId: string, studentIds: string[]) {
  if (!studentIds.length) return [] as { student_id: string; present: number; marked: number }[];
  const r = await db
    .from("student_attendance_rates")
    .select("student_id, present, marked")
    .eq("center_id", centerId)
    .in("student_id", studentIds);
  return (check(r, "Could not load attendance.") ?? []) as {
    student_id: string;
    present: number;
    marked: number;
  }[];
}

const SESSION_COLUMNS =
  "id, class_id, session_date, teacher_id, status, approved_at, approved_by_name";

/**
 * Sessions in a date range with their marks, amendments and posted entries. With `studentId`: one student's
 * history, i.e. the sessions they were marked in plus the sessions of `classIds` (their classes), and only their
 * marks.
 */
export async function sessionsBetween(
  db: Db,
  q: {
    centerId: string;
    from: string;
    to: string;
    studentId?: string | undefined;
    classIds?: string[] | undefined;
    withPostings?: boolean | undefined;
  },
) {
  let sq = db
    .from("sessions")
    .select(SESSION_COLUMNS)
    .eq("center_id", q.centerId)
    .gte("session_date", q.from)
    .lte("session_date", q.to);
  if (q.studentId) {
    const marked = await db
      .from("attendance")
      .select("session_id")
      .eq("center_id", q.centerId)
      .eq("student_id", q.studentId);
    const ids = (
      (check(marked, "Could not load attendance.") ?? []) as { session_id: string }[]
    ).map((x) => x.session_id);
    const classes = q.classIds ?? [];
    if (!ids.length && !classes.length)
      return {
        sessions: [] as SessionRow[],
        attendance: [] as AttendanceRow[],
        amendments: [] as AmendmentRow[],
        postings: [] as LedgerLineRow[],
      };
    const parts = [
      ids.length ? `id.in.(${ids.join(",")})` : "",
      classes.length ? `class_id.in.(${classes.join(",")})` : "",
    ].filter(Boolean);
    sq = sq.or(parts.join(","));
  }
  const s = await sq.order("session_date", { ascending: true });
  const sessions = (check(s, "Could not load attendance.") ?? []) as SessionRow[];
  const ids = sessions.map((x) => x.id);
  if (!ids.length)
    return {
      sessions,
      attendance: [] as AttendanceRow[],
      amendments: [] as AmendmentRow[],
      postings: [] as LedgerLineRow[],
    };
  let a = db
    .from("attendance")
    .select("session_id, student_id, enrollment_id, status, marked_at")
    .in("session_id", ids);
  if (q.studentId) a = a.eq("student_id", q.studentId);
  const m = db
    .from("attendance_amendments")
    .select(
      "session_id, student_id, from_status, to_status, reason, reversal_id, created_entry_id, amended_by_name, amended_at",
    )
    .in("session_id", ids)
    .order("amended_at", { ascending: true });
  const [att, am, posts] = await Promise.all([
    a,
    m,
    q.withPostings
      ? listLines(db, { centerId: q.centerId, sessionIds: ids, page: 0, pageSize: 1000 })
      : Promise.resolve({ rows: [] as LedgerLineRow[], total: 0 }),
  ]);
  return {
    sessions,
    attendance: (check(att, "Could not load attendance.") ?? []) as AttendanceRow[],
    amendments: (check(am, "Could not load attendance.") ?? []) as AmendmentRow[],
    postings: posts.rows,
  };
}

/* ----------------------------------------------------------------- writes */

export type PaymentWrite = {
  key: string;
  centerId: string;
  studentId: string;
  amountPiastres: number;
  method: DbMethod;
  classId?: string | undefined;
  reference?: string | undefined;
  note?: string | undefined;
};
export async function recordPayment(db: Db, p: PaymentWrite) {
  const r = await db.rpc("record_payment", {
    p_id: p.key,
    p_center: p.centerId,
    p_student: p.studentId,
    p_amount_piastres: p.amountPiastres,
    p_method: p.method,
    p_class: p.classId ?? null,
    p_reference: p.reference ?? null,
    p_note: p.note ?? null,
  });
  return check(r, "Could not save the payment.") as { id: string; entry_code: string };
}

export type CorrectionWrite = {
  reversalKey: string;
  replacementKey: string;
  entryId: string;
  reason: string;
  amountPiastres?: number | undefined;
};
export async function correctEntry(db: Db, c: CorrectionWrite) {
  const r = await db.rpc("correct_entry", {
    p_reversal_id: c.reversalKey,
    p_replacement_id: c.replacementKey,
    p_entry: c.entryId,
    p_reason: c.reason,
    p_amount_piastres: c.amountPiastres ?? null,
  });
  return (check(r, "Could not save the correction.") ?? []) as { id: string; entry_code: string }[];
}

export type ExtraChargeWrite = {
  key: string;
  centerId: string;
  studentId: string;
  extraId: string;
  quantity: number;
};
export async function chargeExtra(db: Db, x: ExtraChargeWrite) {
  const r = await db.rpc("charge_extra", {
    p_id: x.key,
    p_center: x.centerId,
    p_student: x.studentId,
    p_extra: x.extraId,
    p_quantity: x.quantity,
  });
  return check(r, "Could not save the charge.") as { id: string; entry_code: string };
}

export async function sellPackage(db: Db, s: { key: string; enrollmentId: string }) {
  const r = await db.rpc("sell_package", { p_enrollment: s.enrollmentId, p_id: s.key });
  return check(r, "Could not sell the package.") as string;
}

export async function markAttendance(
  db: Db,
  m: {
    centerId: string;
    classId: string;
    date: string;
    marks: Record<string, DbStatus | null>;
    onlyUnmarked?: boolean | undefined;
  },
) {
  const r = await db.rpc("mark_attendance", {
    p_center: m.centerId,
    p_class: m.classId,
    p_date: m.date,
    p_marks: m.marks,
    p_only_unmarked: m.onlyUnmarked ?? false,
  });
  return check(r, "Could not save attendance.") as string;
}

export async function approveSession(db: Db, a: { key: string; sessionId: string }) {
  const r = await db.rpc("approve_session", { p_session: a.sessionId, p_request: a.key });
  return check(r, "Could not finalize the session.") as number;
}

export async function amendAttendance(
  db: Db,
  a: { key: string; sessionId: string; studentId: string; status: DbStatus; reason: string },
) {
  const r = await db.rpc("amend_attendance", {
    p_session: a.sessionId,
    p_student: a.studentId,
    p_status: a.status,
    p_reason: a.reason,
    p_enrollment: null,
    p_request: a.key,
  });
  return check(r, "Could not save the change.") as string;
}
