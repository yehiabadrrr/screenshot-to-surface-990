/**
 * The one way screens read and write money and attendance. Every hook has the same result shape in both modes:
 *
 *  - real centers: Supabase through the server functions in src/lib/api/money.ts (RLS applies), cached with
 *    React Query, paged or aggregated in the database; unsaved writes from the save queue are laid on top, so a
 *    change shows at once and is marked "saving" or "not saved yet";
 *  - the Demo Center and /demo: the in-browser money engine over the ledger store (src/lib/ledger-store.tsx).
 *
 * Screens never call Supabase or the server functions directly.
 */
import { useEffect, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  balancesAsOf,
  billedStudents,
  computeMetrics,
  displayStatus,
  packageRemaining,
  reversedIds,
  sessionIdFor,
  type EntryType,
  type Filter,
  type LedgerEntry,
  type Mark,
  type Method,
} from "@/lib/money-engine";
import { useLedger, todayIso } from "@/lib/ledger-store";
import type { AuditItem, SessionRecord } from "@/lib/ledger-seed";
import { useCenter } from "@/lib/center-context";
import { getBrowserSupabase } from "@/lib/supabase/client";
import * as api from "@/lib/api/money";
import {
  appMark,
  DB_METHOD,
  DB_TYPE,
  toEntry,
  toFigures,
  type DbStudentEntryType,
  type LedgerLineRow,
  type PeriodFigures,
  type StoredEntry,
} from "./rows";
import { newKey, useSaveQueue, type Job, type JobInput, type PayJobInput } from "./save-queue";
import type { ExtraItem } from "@/lib/extras";
import {
  addMonth,
  monthOf,
  ownerMonthlyReport,
  payMonths,
  type OwnerReportRow,
  type PayMonthRow,
} from "@/lib/teacher-pay-engine";
import {
  applyDemoPay,
  demoPayState,
  demoStatement,
  seedDemoPay,
  useDemoPayData,
  writeDemoPay,
  type DemoPayWrite,
} from "./demo-pay";
import {
  toPayMonth,
  toReportRow,
  toTeacherMoneyRow,
  type StatementView,
  type TeacherMoneyRow,
  type TeacherWeekView,
} from "./pay-rows";
import { classWeekdays, weekdayOf } from "@/lib/schedule";

export type SaveState = "saving" | "failed";
/** An entry as a screen shows it: stored, or still in the save queue. */
export type ViewEntry = LedgerEntry & {
  uuid?: string | undefined;
  isReversed?: boolean | undefined;
  saveState?: SaveState | undefined;
  saveKey?: string | undefined;
  saveError?: string | undefined;
};
export type SessionView = SessionRecord & {
  uuid?: string | undefined;
  teacherId?: string | undefined;
  saveState?: SaveState | undefined;
};

export interface Result<T> {
  data: T | undefined;
  isPending: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => void;
}
const done = <T>(data: T): Result<T> => ({
  data,
  isPending: false,
  isError: false,
  error: null,
  refetch: () => {},
});
const fromQuery = <T>(q: {
  data: T | undefined;
  isPending: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => unknown;
}): Result<T> => ({
  data: q.data,
  isPending: q.isPending,
  isError: q.isError,
  error: q.error,
  refetch: () => void q.refetch(),
});

/* ------------------------------------------------------------------ scope */

/** Mode, ids and the lookups between UI codes and database uuids. */
export function useMoneyScope() {
  const L = useLedger();
  const { center, branches } = useCenter();
  return useMemo(() => {
    const local = L.demo;
    const rows = L.catalogData?.rows;
    const studentUuid = new Map<string, string>();
    const studentCode = new Map<string, string>();
    for (const s of L.students) {
      const u = (s as { uuid?: string }).uuid;
      if (u) {
        studentUuid.set(s.id, u);
        studentCode.set(u, s.id);
      }
    }
    const classCode = new Map((rows?.classes ?? []).map((c) => [c.id, c.class_code]));
    const branchByName = new Map(branches.map((b) => [b.name, b.id]));
    return {
      L,
      local,
      centerId: center.id,
      today: todayIso(),
      studentUuid: (code: string) => studentUuid.get(code),
      studentCode: (uuid: string) => studentCode.get(uuid),
      classUuid: (code: string) => L.catalogData?.classByCode.get(code)?.id,
      classCode: (uuid: string) => classCode.get(uuid),
      enrollmentUuid: (student: string, cls: string) => {
        const su = studentUuid.get(student);
        const cu = L.catalogData?.classByCode.get(cls)?.id;
        return rows?.enrollments.find(
          (e) => e.student_id === su && e.class_id === cu && e.status === "active",
        )?.id;
      },
      branchId: (name: string) => (name === "all" ? undefined : branchByName.get(name)),
    };
  }, [L, center.id, branches]);
}
type Scope = ReturnType<typeof useMoneyScope>;
const keyOf = (s: Scope, ...rest: unknown[]) => ["money", s.centerId, ...rest] as const;

/* ---------------------------------------------------------------- overlay */

/** Unsaved queue jobs as ledger entries (payments, package sales, corrections), newest last. */
function queuedEntries(jobs: Job[], today: string): ViewEntry[] {
  const out: ViewEntry[] = [];
  for (const j of jobs) {
    const base = {
      saveState: j.state,
      saveKey: j.key,
      saveError: j.error,
      enteredBy: j.by,
      enteredAt: j.at,
    };
    const i = j.input;
    if (i.kind === "payment")
      out.push({
        ...base,
        id: `NEW-${j.key.slice(0, 6)}`,
        type: "Payment",
        studentId: i.studentCode,
        classId: i.classCode,
        branch: i.branch,
        date: today,
        amount: i.amount,
        method: i.method,
        reference: i.reference,
        note: i.note,
      });
    if (i.kind === "package")
      out.push({
        ...base,
        id: `NEW-${j.key.slice(0, 6)}`,
        type: "Charge",
        studentId: i.studentCode,
        classId: i.classCode,
        branch: i.branch,
        date: today,
        amount: i.price,
        packageSessions: i.sessions,
        note: `Package · ${i.sessions} sessions`,
      });
    if (i.kind === "extra")
      out.push({
        ...base,
        id: `NEW-${j.key.slice(0, 6)}`,
        type: "Charge",
        studentId: i.studentCode,
        classId: i.classCode,
        branch: i.branch,
        date: today,
        amount: i.price * i.quantity,
        note: i.quantity > 1 ? `${i.name} × ${i.quantity}` : i.name,
      });
    if (i.kind === "correction") {
      const o = i.original;
      out.push({
        ...base,
        id: `NEW-${j.key.slice(0, 6)}`,
        type: "Reversal",
        studentId: o.studentId,
        classId: o.classId,
        branch: o.branch,
        date: today,
        amount: o.amount,
        method: o.method,
        reversesId: o.id,
        reversesType: o.type,
        reason: i.reason,
      });
      if (i.amount)
        out.push({
          ...base,
          id: `NEW-${i.replacementKey.slice(0, 6)}`,
          type: o.type,
          studentId: o.studentId,
          classId: o.classId,
          branch: o.branch,
          date: today,
          amount: i.amount,
          method: o.method,
          reference: o.reference,
          replacesId: o.id,
          reason: i.reason,
          note: `Corrects ${o.id}${o.note ? ` · ${o.note}` : ""}`,
        });
    }
  }
  return out;
}
/** Effect of unsaved entries on balances: + owes more. */
function queuedBalanceDelta(entries: ViewEntry[]) {
  const d = new Map<string, number>();
  const sign: Partial<Record<EntryType, number>> = {
    Charge: 1,
    Refund: 1,
    Payment: -1,
    Discount: -1,
  };
  for (const e of entries) {
    const s =
      e.type === "Reversal" ? -(sign[e.reversesType ?? "PackageUse"] ?? 0) : (sign[e.type] ?? 0);
    if (s) d.set(e.studentId, (d.get(e.studentId) ?? 0) + s * e.amount);
  }
  return d;
}

/** How unsaved payments, sales and corrections change each student's balance (code → piastres, + owes more). */
export function useQueuedBalanceDelta() {
  const { jobs } = useSaveQueue();
  const today = todayIso();
  return useMemo(() => queuedBalanceDelta(queuedEntries(jobs, today)), [jobs, today]);
}

const lineEntries = (rows: LedgerLineRow[], key?: (uuid: string) => string | undefined) =>
  rows.map((r) => toEntry(r, key)).filter((e): e is StoredEntry => e !== null);

/* ------------------------------------------------------------------ reads */

/** Every entry of one student (their statement), newest first, unsaved ones included. */
export function useStudentEntries(code: string | undefined): Result<ViewEntry[]> {
  const s = useMoneyScope();
  const { jobs } = useSaveQueue();
  const uuid = code ? s.studentUuid(code) : undefined;
  const q = useQuery({
    queryKey: keyOf(s, "student-entries", uuid),
    enabled: !s.local && !!uuid,
    queryFn: () =>
      api
        .listLedgerLines({
          data: { centerId: s.centerId, studentId: uuid!, page: 0, pageSize: 1000 },
        })
        .then((r) => lineEntries(r.rows)),
  });
  const queued = useMemo(
    () => queuedEntries(jobs, s.today).filter((e) => e.studentId === code),
    [jobs, s.today, code],
  );
  const local = useMemo(
    () => (s.local && code ? s.L.entries.filter((e) => e.studentId === code) : undefined),
    [s.local, s.L.entries, code],
  );
  if (s.local) return done(local ?? []);
  return { ...fromQuery(q), data: q.data ? [...q.data, ...queued] : undefined };
}

/** Current balances (positive = owes) of the given students, unsaved changes included. */
export function useBalances(codes: string[]): Result<Map<string, number>> {
  const s = useMoneyScope();
  const { jobs } = useSaveQueue();
  const uuids = codes.map((c) => s.studentUuid(c)).filter((u): u is string => !!u);
  const q = useQuery({
    queryKey: keyOf(s, "balances", uuids),
    enabled: !s.local && uuids.length > 0,
    queryFn: () =>
      api
        .getBalances({ data: { centerId: s.centerId, studentIds: uuids } })
        .then(
          (rows) =>
            new Map(
              rows.map((r) => [
                s.studentCode(r.student_id) ?? r.student_id,
                Number(r.balance_piastres),
              ]),
            ),
        ),
    staleTime: 15_000,
  });
  const localMap = useMemo(
    () => (s.local ? balancesAsOf(s.L.entries, s.today) : undefined),
    [s.local, s.L.entries, s.today],
  );
  const delta = useMemo(() => queuedBalanceDelta(queuedEntries(jobs, s.today)), [jobs, s.today]);
  const merged = useMemo(() => {
    if (!q.data && uuids.length) return undefined;
    const m = new Map(q.data ?? []);
    for (const [code, d] of delta) if (codes.includes(code)) m.set(code, (m.get(code) ?? 0) + d);
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q.data, delta, codes.join("|")]);
  if (s.local) return done(localMap!);
  return { ...fromQuery(q), isPending: uuids.length > 0 && q.isPending, data: merged };
}

/** Prepaid sessions left, keyed `studentCode|classCode`, for the given students. */
export function usePackageLeft(codes: string[]): Result<Map<string, number>> {
  const s = useMoneyScope();
  const { jobs } = useSaveQueue();
  const uuids = codes.map((c) => s.studentUuid(c)).filter((u): u is string => !!u);
  const q = useQuery({
    queryKey: keyOf(s, "packages", uuids),
    enabled: !s.local && uuids.length > 0,
    queryFn: () =>
      api
        // More students than one request takes: read the center's packages (rows exist only for packages).
        .getPackageBalances({
          data: { centerId: s.centerId, studentIds: uuids.length > 500 ? undefined : uuids },
        })
        .then(
          (rows) =>
            new Map(
              rows.map((r) => [
                `${s.studentCode(r.student_id) ?? r.student_id}|${s.classCode(r.class_id) ?? r.class_id}`,
                Number(r.remaining),
              ]),
            ),
        ),
  });
  const local = useMemo(() => {
    if (!s.local) return undefined;
    const m = new Map<string, number>();
    for (const code of codes)
      for (const cid of s.L.findStudent(code)?.classIds ?? [])
        m.set(`${code}|${cid}`, packageRemaining(s.L.entries, code, cid));
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.local, s.L.entries, codes.join("|")]);
  const merged = useMemo(() => {
    if (!q.data && uuids.length) return undefined;
    const m = new Map(q.data ?? []);
    for (const j of jobs)
      if (j.input.kind === "package") {
        const k = `${j.input.studentCode}|${j.input.classCode}`;
        m.set(k, (m.get(k) ?? 0) + j.input.sessions);
      }
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q.data, jobs]);
  if (s.local) return done(local!);
  return { ...fromQuery(q), isPending: uuids.length > 0 && q.isPending, data: merged };
}

/** Attendance rate (%) per student, from every recorded mark; null when none is recorded. */
export function useAttendanceRates(codes: string[]): Result<Map<string, number | null>> {
  const s = useMoneyScope();
  const uuids = codes.map((c) => s.studentUuid(c)).filter((u): u is string => !!u);
  const q = useQuery({
    queryKey: keyOf(s, "attendance-rates", uuids),
    enabled: !s.local && uuids.length > 0,
    queryFn: () =>
      api
        .getAttendanceRates({ data: { centerId: s.centerId, studentIds: uuids } })
        .then(
          (rows) =>
            new Map(
              rows.map((r) => [
                s.studentCode(r.student_id) ?? r.student_id,
                r.marked ? Math.round((r.present / r.marked) * 100) : null,
              ]),
            ),
        ),
  });
  const local = useMemo(
    () =>
      s.local ? new Map(codes.map((c) => [c, s.L.findStudent(c)?.attendance ?? null])) : undefined,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [s.local, s.L.students, codes.join("|")],
  );
  if (s.local) return done(local!);
  return {
    ...fromQuery(q),
    isPending: uuids.length > 0 && q.isPending,
    data: q.data ?? (uuids.length ? undefined : new Map()),
  };
}

/** Overview and finance figures for each period (all periods share the first one's branch). */
export function usePeriodFigures(filters: Filter[]): Result<PeriodFigures[]> {
  const s = useMoneyScope();
  const windows = filters.map((f) => ({ from: f.from, to: f.to }));
  const branch = filters[0]?.branch ?? "all";
  const branchId = s.branchId(branch);
  const q = useQuery({
    queryKey: keyOf(s, "figures", windows, branchId ?? "all"),
    enabled: !s.local && windows.length > 0 && (branch === "all" || !!branchId),
    queryFn: () =>
      api
        .getFinanceSummaries({ data: { centerId: s.centerId, windows, branchId } })
        .then((rows) => rows.map(toFigures)),
    staleTime: 30_000,
  });
  const local = useMemo(
    () =>
      s.local
        ? filters.map((f) => ({
            ...computeMetrics(s.L.entries, f),
            billedStudents: billedStudents(s.L.entries, f),
          }))
        : undefined,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [s.local, s.L.entries, JSON.stringify(filters)],
  );
  if (s.local) return done(local!);
  return fromQuery(q);
}

/** Teacher dues for a period's month: calculated (due), paid (advance deducted + payouts) and remaining. */
export type PayablesFigures = {
  /** Calculated dues: each teacher's due for the month (the database's teacher_pay_months). */
  total: number;
  paid: number;
  remaining: number;
  /** Due per teacher id. */
  byTeacher: Map<string, number>;
};

/**
 * Teacher dues in each period (the month of the period's start), in total and per teacher id, for the teachers of
 * the period's branch (their home branch). Real centers: teacher_payables_monthly; the demo: the same rules in
 * teacher-pay-engine.ts. Pay follows who taught each approved session.
 */
export function usePayables(filters: Filter[]): Result<PayablesFigures[]> {
  const s = useMoneyScope();
  const demo = useDemoPay(s);
  const months = [...new Set(filters.map((f) => `${f.from.slice(0, 7)}-01`))];
  const q = useQuery({
    queryKey: keyOf(s, "payables", months),
    enabled: !s.local && months.length > 0,
    queryFn: () => api.getTeacherPayables({ data: { centerId: s.centerId, months } }),
    staleTime: 30_000,
  });
  const teachers = s.L.teachers;
  const rows = useMemo(() => {
    if (s.local)
      return demo.state
        ? demo.state.teachers.flatMap((t) =>
            payMonths(demo.state!, t.id)
              .filter((r) => months.includes(r.month))
              .map((r) => ({ teacherId: t.id, month: r.month, due: r.due, paid: r.paid })),
          )
        : undefined;
    return q.data?.map((r) => ({
      teacherId: r.teacher_id,
      month: r.month,
      due: Number(r.due_piastres),
      paid: Number(r.paid_piastres),
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.local, demo.state, q.data, months.join()]);
  const data = useMemo(() => {
    if (!rows) return undefined;
    const branchOf = new Map(teachers.map((t) => [t.id, t.branch]));
    return filters.map((f) => {
      const month = `${f.from.slice(0, 7)}-01`;
      const byTeacher = new Map<string, number>();
      let paid = 0;
      for (const r of rows)
        if (r.month === month && (f.branch === "all" || branchOf.get(r.teacherId) === f.branch)) {
          byTeacher.set(r.teacherId, (byTeacher.get(r.teacherId) ?? 0) + r.due);
          paid += r.paid;
        }
      const total = [...byTeacher.values()].reduce((a, b) => a + b, 0);
      return { total, paid, remaining: total - paid, byTeacher };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, teachers, JSON.stringify(filters)]);
  if (s.local) return done(data!);
  return { ...fromQuery(q), data };
}

export type LedgerPageQuery = {
  filter: Filter;
  /** "all" lists every non-invoice entry (Finance's transactions). */
  type: "all" | EntryType;
  status: "all" | "Completed" | "Reversed";
  method: "all" | Method;
  page: number;
  pageSize: number;
};
const NON_INVOICE: DbStudentEntryType[] = [
  "payment",
  "refund",
  "discount",
  "reversal",
  "package_use",
];

/** One page of the period's transactions (no invoices), newest first; unsaved ones lead the first page. */
export function useLedgerPage(p: LedgerPageQuery): Result<{ rows: ViewEntry[]; total: number }> {
  const s = useMoneyScope();
  const { jobs } = useSaveQueue();
  const branchId = s.branchId(p.filter.branch);
  const args = {
    centerId: s.centerId,
    from: p.filter.from,
    to: p.filter.to,
    branchId,
    types: p.type === "all" ? NON_INVOICE : [DB_TYPE[p.type]],
    method: p.method === "all" ? undefined : DB_METHOD[p.method],
    reversed: p.status === "all" ? undefined : p.status === "Reversed",
    page: p.page,
    pageSize: p.pageSize,
  };
  const q = useQuery({
    queryKey: keyOf(s, "lines", args),
    enabled: !s.local,
    queryFn: () =>
      api
        .listLedgerLines({ data: args })
        .then((r) => ({ rows: lineEntries(r.rows), total: r.total })),
    placeholderData: (prev) => prev,
  });
  const local = useMemo(() => {
    if (!s.local) return undefined;
    const rev = reversedIds(s.L.entries);
    const f = p.filter;
    const rows = s.L.entries
      .filter(
        (e) =>
          e.type !== "Charge" &&
          e.date >= f.from &&
          e.date <= f.to &&
          (f.branch === "all" || e.branch === f.branch) &&
          (p.method === "all" || e.method === p.method) &&
          (p.type === "all" || e.type === p.type) &&
          (p.status === "all" || displayStatus(e, rev) === p.status),
      )
      .sort((a, z) => z.date.localeCompare(a.date) || z.enteredAt.localeCompare(a.enteredAt))
      .map((e): ViewEntry => ({ ...e, isReversed: rev.has(e.id) }));
    return { rows: rows.slice(p.page * p.pageSize, (p.page + 1) * p.pageSize), total: rows.length };
  }, [s.local, s.L.entries, p]);
  const queued = useMemo(
    () =>
      p.page === 0 && p.status !== "Reversed"
        ? queuedEntries(jobs, s.today)
            .filter(
              (e) =>
                e.type !== "Charge" &&
                (p.type === "all" || e.type === p.type) &&
                (p.method === "all" || e.method === p.method) &&
                (p.filter.branch === "all" || e.branch === p.filter.branch) &&
                s.today >= p.filter.from &&
                s.today <= p.filter.to,
            )
            .reverse()
        : [],
    [jobs, s.today, p],
  );
  if (s.local) return done(local!);
  return {
    ...fromQuery(q),
    data: q.data
      ? { rows: [...queued, ...q.data.rows], total: q.data.total + queued.length }
      : undefined,
  };
}

/** Every transaction of a period (for exports), fetched in pages. */
export function useLedgerExport() {
  const s = useMoneyScope();
  return async (filter: Filter): Promise<ViewEntry[]> => {
    if (s.local)
      return s.L.entries
        .filter(
          (e) =>
            e.type !== "Charge" &&
            e.date >= filter.from &&
            e.date <= filter.to &&
            (filter.branch === "all" || e.branch === filter.branch),
        )
        .sort((a, z) => z.date.localeCompare(a.date) || z.enteredAt.localeCompare(a.enteredAt));
    const out: ViewEntry[] = [];
    for (let page = 0; page < 200; page++) {
      const r = await api.listLedgerLines({
        data: {
          centerId: s.centerId,
          from: filter.from,
          to: filter.to,
          branchId: s.branchId(filter.branch),
          types: NON_INVOICE,
          page,
          pageSize: 1000,
        },
      });
      out.push(...lineEntries(r.rows));
      if (out.length >= r.total || !r.rows.length) break;
    }
    return out;
  };
}

/** Students who owe as of a date (optionally one branch), largest first: [code, piastres][] and how many owe. */
export function useOwing(q: {
  asOf: string;
  branch: Filter["branch"];
  limit: number;
}): Result<{ rows: [string, number][]; total: number }> {
  const s = useMoneyScope();
  const branchId = s.branchId(q.branch);
  const r = useQuery({
    queryKey: keyOf(s, "owing", q.asOf, branchId ?? "all", q.limit),
    enabled: !s.local,
    queryFn: () =>
      api
        .getOwing({ data: { centerId: s.centerId, asOf: q.asOf, branchId, limit: q.limit } })
        .then((x) => ({
          rows: x.rows.map((row): [string, number] => [
            s.studentCode(row.student_id) ?? row.student_id,
            Number(row.balance_piastres),
          ]),
          total: x.total,
        })),
    staleTime: 30_000,
  });
  const local = useMemo(() => {
    if (!s.local) return undefined;
    const all = [...balancesAsOf(s.L.entries, q.asOf, q.branch)]
      .filter(([, v]) => v > 0)
      .sort((a, b) => b[1] - a[1]);
    return { rows: all.slice(0, q.limit), total: all.length };
  }, [s.local, s.L.entries, q.asOf, q.branch, q.limit]);
  if (s.local) return done(local!);
  return fromQuery(r);
}

/**
 * Attendance sessions between two dates, keyed like the store (`SES-<class>-<date>`), with marks, approval and
 * amendments; `withPostings` also returns the entries their approval and amendments posted. `studentCode`
 * narrows the marks to one student. Real centers: live (realtime on attendance and sessions, refetch on focus),
 * with unsaved marks, approvals and amendments laid on top.
 */
export function useSessions(q: {
  from: string;
  to: string;
  studentCode?: string | undefined;
  /** With studentCode: also the sessions of these classes (theirs), marked or not. */
  classCodes?: string[] | undefined;
  withPostings?: boolean | undefined;
  live?: boolean | undefined;
}): Result<{ sessions: Record<string, SessionView>; postings: ViewEntry[] }> {
  const s = useMoneyScope();
  const qc = useQueryClient();
  const { jobs } = useSaveQueue();
  const studentId = q.studentCode ? s.studentUuid(q.studentCode) : undefined;
  const classIds = (q.classCodes ?? []).map((c) => s.classUuid(c)).filter((u): u is string => !!u);
  const queryKey = keyOf(
    s,
    "sessions",
    q.from,
    q.to,
    studentId ?? "all",
    classIds,
    !!q.withPostings,
  );
  const r = useQuery({
    queryKey,
    enabled: !s.local && (!q.studentCode || !!studentId),
    queryFn: async () => {
      const x = await api.getSessions({
        data: {
          centerId: s.centerId,
          from: q.from,
          to: q.to,
          studentId,
          classIds: studentId ? classIds : undefined,
          withPostings: q.withPostings,
        },
      });
      const keyByUuid = new Map<string, string>();
      const sessions: Record<string, SessionView> = {};
      for (const row of x.sessions) {
        const cls = s.classCode(row.class_id) ?? row.class_id;
        const key = sessionIdFor(cls, row.session_date);
        keyByUuid.set(row.id, key);
        sessions[key] = {
          sessionId: key,
          uuid: row.id,
          classId: cls,
          date: row.session_date,
          teacherId: row.teacher_id ?? undefined,
          marks: {},
          audit: [],
          ...(row.status === "approved"
            ? { finalized: { by: row.approved_by_name ?? "", at: row.approved_at ?? "" } }
            : {}),
        };
      }
      for (const a of x.attendance) {
        const sv = sessions[keyByUuid.get(a.session_id) ?? ""];
        if (sv) sv.marks[s.studentCode(a.student_id) ?? a.student_id] = appMark(a.status);
      }
      // Entry codes of what amendments posted (postings are loaded with withPostings; else the uuid is kept).
      const codeOf = new Map(x.postings.map((p) => [p.id, p.entry_code]));
      const code = (id: string | null) => (id ? (codeOf.get(id) ?? id) : undefined);
      for (const m of x.amendments) {
        const sv = sessions[keyByUuid.get(m.session_id) ?? ""];
        if (sv)
          sv.audit.push({
            studentId: s.studentCode(m.student_id) ?? m.student_id,
            from: appMark(m.from_status),
            to: appMark(m.to_status),
            by: m.amended_by_name ?? "",
            at: m.amended_at,
            reason: m.reason,
            reversalId: code(m.reversal_id),
            createdId: code(m.created_entry_id),
          } satisfies AuditItem);
      }
      return {
        sessions,
        postings: lineEntries(x.postings, (u) => keyByUuid.get(u)) as ViewEntry[],
      };
    },
    refetchOnWindowFocus: true,
    refetchInterval: q.live ? 20_000 : false,
  });

  // A second device's marks and approvals arrive within a second (RLS applies to every subscriber).
  useEffect(() => {
    if (s.local || !q.live) return;
    let supabase: ReturnType<typeof getBrowserSupabase>;
    try {
      supabase = getBrowserSupabase();
    } catch {
      return;
    }
    const refresh = () => void qc.invalidateQueries({ queryKey: keyOf(s, "sessions") });
    const channel = supabase
      .channel(`attendance:${s.centerId}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "attendance", filter: `center_id=eq.${s.centerId}` },
        refresh,
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "sessions", filter: `center_id=eq.${s.centerId}` },
        refresh,
      )
      .subscribe();
    return () => void supabase.removeChannel(channel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.local, s.centerId, q.live]);

  const local = useMemo(() => {
    if (!s.local) return undefined;
    const sessions: Record<string, SessionView> = {};
    for (const [k, v] of Object.entries(s.L.sessions))
      if (v.date >= q.from && v.date <= q.to) {
        if (
          q.studentCode &&
          !(q.studentCode in v.marks) &&
          !(v.finalized && q.classCodes?.includes(v.classId))
        )
          continue;
        sessions[k] = v;
      }
    return { sessions, postings: q.withPostings ? s.L.entries.filter((e) => e.sessionId) : [] };
  }, [s.local, s.L.sessions, s.L.entries, q.from, q.to, q.studentCode, q.withPostings]);

  const merged = useMemo(() => {
    if (!r.data) return undefined;
    const sessions = { ...r.data.sessions };
    for (const j of jobs) {
      const i = j.input;
      if (i.kind !== "marks" && i.kind !== "approve" && i.kind !== "amend") continue;
      if (i.date < q.from || i.date > q.to) continue;
      const key = sessionIdFor(i.classCode, i.date);
      const cur: SessionView = sessions[key] ?? {
        sessionId: key,
        classId: i.classCode,
        date: i.date,
        marks: {},
        audit: [],
      };
      const next: SessionView = {
        ...cur,
        marks: { ...cur.marks },
        saveState: j.state === "failed" ? "failed" : (cur.saveState ?? "saving"),
      };
      if (i.kind === "marks")
        for (const [code, m] of Object.entries(i.marks)) {
          if (i.onlyUnmarked && next.marks[code]) continue;
          if (q.studentCode && code !== q.studentCode) continue;
          next.marks[code] = m;
        }
      if (i.kind === "approve" && !next.finalized) next.finalized = { by: j.by, at: j.at };
      if (i.kind === "amend") {
        next.marks[i.studentCode] = i.to;
        next.audit = [
          ...next.audit,
          {
            studentId: i.studentCode,
            from: i.from,
            to: i.to,
            by: j.by,
            at: j.at,
            reason: i.reason,
          },
        ];
      }
      sessions[key] = next;
    }
    return { sessions, postings: r.data.postings };
  }, [r.data, jobs, q.from, q.to, q.studentCode]);

  if (s.local) return done(local!);
  return { ...fromQuery(r), data: merged };
}

/* ----------------------------------------------------------------- writes */

export type PaymentInput = {
  studentId: string;
  amount: number;
  method: Method;
  branch: string;
  classId?: string | undefined;
  reference?: string | undefined;
  note?: string | undefined;
  /** Business date; real centers always record today (the database dates the entry). */
  date: string;
};

/**
 * Money and attendance writes. Real centers: queued and shown at once (see save-queue.tsx); the return value is
 * the entry as shown. Demo: applied to the in-browser ledger immediately.
 */
export function useMoneyWrites() {
  const s = useMoneyScope();
  const { enqueue } = useSaveQueue();
  const L = s.L;
  const need = <T>(v: T | undefined, what: string): T => {
    if (v === undefined) throw new Error("Still loading. Try again in a moment.");
    return v;
  };
  return {
    local: s.local,
    /** `key`: one per form submission (opening the dialog), so a double submit records one payment. */
    recordPayment(p: PaymentInput, key?: string): ViewEntry {
      if (!(p.amount > 0)) throw new Error("Enter an amount greater than zero.");
      if (s.local) return L.recordPayment({ ...p });
      const job = enqueue(
        {
          kind: "payment",
          studentCode: p.studentId,
          studentUuid: need(s.studentUuid(p.studentId), "This student"),
          amount: p.amount,
          method: p.method,
          classCode: p.classId,
          classUuid: p.classId ? need(s.classUuid(p.classId), "This class") : undefined,
          branch: p.branch,
          reference: p.reference,
          note: p.note,
        },
        key,
      );
      return queuedEntries([job], s.today)[0]!;
    },
    /** `keys`: the form submission's two idempotency keys (reversal, replacement). */
    correct(
      entry: ViewEntry,
      opts: { reason: string; correctedAmount?: number | undefined },
      keys?: { reversal: string; replacement: string },
    ) {
      if (!opts.reason.trim()) throw new Error("A reason is required");
      if (s.local)
        return L.correct(entry.id, {
          reason: opts.reason,
          ...(opts.correctedAmount ? { correctedAmount: opts.correctedAmount } : {}),
        });
      if (entry.saveState) throw new Error("This entry is not saved yet.");
      const job = enqueue(
        {
          kind: "correction",
          replacementKey: keys?.replacement ?? newKey(),
          original: entry,
          entryUuid: need(entry.uuid, "This entry"),
          reason: opts.reason.trim(),
          amount:
            opts.correctedAmount && opts.correctedAmount > 0 ? opts.correctedAmount : undefined,
        },
        keys?.reversal,
      );
      const [reversal, replacement] = queuedEntries([job], s.today);
      return { reversal: reversal!, ...(replacement ? { replacement } : {}) };
    },
    /** Charges an extra (booklet, exam or registration fee). `key`: one per dialog opening. */
    chargeExtra(
      studentId: string,
      extra: ExtraItem,
      quantity: number,
      key?: string,
      /** A student created a moment ago is not in the loaded roster yet: pass their uuid and branch. */
      known?: { studentUuid: string; branch: string },
    ): ViewEntry {
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 20)
        throw new Error("Quantity must be between 1 and 20");
      const branch =
        (extra.classId ? L.classById(extra.classId)?.branch : undefined) ??
        L.findStudent(studentId)?.branch ??
        known?.branch ??
        "";
      if (s.local) return L.chargeExtra(studentId, { ...extra }, quantity, branch);
      const job = enqueue(
        {
          kind: "extra",
          studentCode: studentId,
          studentUuid: known?.studentUuid ?? need(s.studentUuid(studentId), "This student"),
          extraId: extra.id,
          name: extra.name,
          price: extra.price,
          quantity,
          classCode: extra.classId,
          branch,
        },
        key,
      );
      return queuedEntries([job], s.today)[0]!;
    },
    sellPackage(studentId: string, classId: string): ViewEntry {
      if (s.local) return L.sellPackage(studentId, classId);
      const { rule } = L.ruleFor(studentId, classId);
      if (rule.kind !== "package") throw new Error("This enrollment is not on a package");
      const job = enqueue({
        kind: "package",
        studentCode: studentId,
        classCode: classId,
        enrollmentUuid: need(s.enrollmentUuid(studentId, classId), "This enrollment"),
        sessions: rule.sessions,
        price: rule.price,
        branch: L.classById(classId)?.branch ?? "",
      });
      return queuedEntries([job], s.today)[0]!;
    },
    setMarks(
      classId: string,
      date: string,
      marks: Record<string, Mark>,
      opts?: { onlyUnmarked?: boolean },
    ) {
      if (s.local) return L.setMarks(classId, date, marks);
      const studentUuids: Record<string, string> = {};
      for (const code of Object.keys(marks))
        studentUuids[code] = need(s.studentUuid(code), "This student");
      enqueue({
        kind: "marks",
        classCode: classId,
        classUuid: need(s.classUuid(classId), "This class"),
        date,
        marks,
        studentUuids,
        onlyUnmarked: opts?.onlyUnmarked,
      });
    },
    approve(classId: string, date: string, sessionUuid?: string) {
      if (s.local) return L.finalize(classId, date);
      enqueue({
        kind: "approve",
        classCode: classId,
        classUuid: need(s.classUuid(classId), "This class"),
        date,
        sessionUuid,
      });
      return { created: [] as LedgerEntry[] };
    },
    amend(
      classId: string,
      date: string,
      studentId: string,
      from: Mark,
      to: NonNullable<Mark>,
      reason: string,
      sessionUuid?: string,
    ) {
      if (s.local) return L.amend(classId, date, studentId, to, reason);
      enqueue({
        kind: "amend",
        classCode: classId,
        classUuid: need(s.classUuid(classId), "This class"),
        date,
        sessionUuid: need(sessionUuid, "This session"),
        studentCode: studentId,
        studentUuid: need(s.studentUuid(studentId), "This student"),
        from,
        to,
        reason: reason.trim(),
      });
      return undefined;
    },
  };
}

/* ------------------------------------------------------------ teacher pay (step 7) */
/*
 * Real centers read every figure from the database (teacher_pay_months, teacher_statement, owner_monthly_report);
 * the browser computes nothing. The Demo Center runs the same rules in src/lib/teacher-pay-engine.ts, which the
 * shared cases prove equal to the SQL.
 */

/** The demo's pay model: its ledger and sessions, plus its own approvals, payouts and adjustments. */
function useDemoPay(s: Scope) {
  const data = useDemoPayData(s.centerId);
  const { branches } = useCenter();
  const state = useMemo(() => {
    if (!s.local) return undefined;
    const st = demoPayState({
      today: s.today,
      branches: branches.map((b) => b.name),
      teachers: s.L.teachers,
      classes: s.L.classes,
      sessions: s.L.sessions,
      entries: s.L.entries,
      data,
    });
    seedDemoPay(st, data);
    return st;
    // data.seq changes with every demo pay write
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    s.local,
    s.today,
    branches,
    s.L.teachers,
    s.L.classes,
    s.L.sessions,
    s.L.entries,
    data,
    data.seq,
  ]);
  return { state, data };
}

/** Every teacher's months (or one teacher's): approved months frozen, open months live. Teachers get their own. */
export function usePayMonths(teacherId?: string): Result<PayMonthRow[]> {
  const s = useMoneyScope();
  const demo = useDemoPay(s);
  const q = useQuery({
    queryKey: keyOf(s, "pay-months", teacherId ?? "all"),
    enabled: !s.local,
    queryFn: () =>
      api
        .getPayMonths({ data: { centerId: s.centerId, teacherId } })
        .then((rows) => rows.map(toPayMonth)),
    staleTime: 30_000,
  });
  const local = useMemo(
    () =>
      demo.state
        ? demo.state.teachers
            .filter((t) => !teacherId || t.id === teacherId)
            .flatMap((t) => payMonths(demo.state!, t.id))
        : undefined,
    [demo.state, teacherId],
  );
  if (s.local) return done(local!);
  return fromQuery(q);
}

/** One teacher's statement for a month (calendar month, first day). */
export function useTeacherStatement(
  teacherId: string | undefined,
  month: string,
): Result<StatementView> & { refreshing: boolean } {
  const s = useMoneyScope();
  const demo = useDemoPay(s);
  const { center } = useCenter();
  const q = useQuery({
    queryKey: keyOf(s, "statement", teacherId, month),
    enabled: !s.local && !!teacherId,
    queryFn: () => api.getTeacherStatement({ data: { teacherId: teacherId!, month } }),
    staleTime: 30_000,
  });
  const local = useMemo(() => {
    if (!demo.state || !teacherId) return undefined;
    try {
      return demoStatement(
        demo.state,
        demo.data,
        teacherId,
        month,
        center.name,
        s.L.teacherById(teacherId)?.phone || null,
      );
    } catch {
      return undefined;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [demo.state, demo.data, teacherId, month, center.name]);
  if (s.local)
    return local
      ? { ...done(local), refreshing: false }
      : {
          ...done(undefined),
          isError: true,
          error: new Error("Statement not found"),
          refreshing: false,
        };
  return { ...fromQuery(q), refreshing: q.isFetching };
}

/** The owner's monthly report: one row per branch, a row for teachers without a branch (if any), and the total. */
export function useOwnerReport(month: string): Result<OwnerReportRow[]> {
  const s = useMoneyScope();
  const demo = useDemoPay(s);
  const q = useQuery({
    queryKey: keyOf(s, "owner-report", month),
    enabled: !s.local,
    queryFn: () =>
      api
        .getOwnerReport({ data: { centerId: s.centerId, month } })
        .then((rows) => rows.map(toReportRow)),
    staleTime: 30_000,
  });
  const local = useMemo(
    () => (demo.state ? ownerMonthlyReport(demo.state, month) : undefined),
    [demo.state, month],
  );
  if (s.local) return done(local!);
  return fromQuery(q);
}

const addDaysIso = (date: string, n: number) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
/** "4:30 PM" → "16:30" (the demo's sample class times). */
const clock = (t: string) => {
  const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i.exec(t.trim());
  if (!m) return t;
  let h = Number(m[1]) % 12;
  if (m[3]?.toUpperCase() === "PM") h += 12;
  if (!m[3]) h = Number(m[1]);
  return `${String(h).padStart(2, "0")}:${m[2]}`;
};

/**
 * "My week": the signed-in teacher's weekly slots and their sessions in the 7 days from `from`. In the demo there is
 * no signed-in teacher: `demoTeacherId` picks whose week to show.
 */
export function useTeacherWeek(from: string, demoTeacherId?: string): Result<TeacherWeekView> {
  const s = useMoneyScope();
  const demo = useDemoPay(s);
  const q = useQuery({
    queryKey: keyOf(s, "teacher-week", from),
    enabled: !s.local,
    queryFn: () => api.getTeacherWeek({ data: { centerId: s.centerId, from } }),
    staleTime: 30_000,
  });
  const local = useMemo((): TeacherWeekView | undefined => {
    if (!demo.state) return undefined;
    const t = demo.state.teachers.find((x) => x.id === demoTeacherId) ?? demo.state.teachers[0];
    if (!t) return { teacher: null, slots: [], sessions: [] };
    const to = addDaysIso(from, 6);
    const own = s.L.classes.filter((c) => c.teacherId === t.id);
    const cls = new Map(demo.state.classes.map((c) => [c.id, c]));
    return {
      teacher: { id: t.id, name: t.name },
      slots: own
        .flatMap((c) =>
          classWeekdays(c.days).map((weekday) => ({
            classId: c.id,
            classCode: c.id,
            className: c.name,
            branchName: c.branch || null,
            weekday,
            start: clock(c.time),
            durationMinutes: 90,
          })),
        )
        .sort((a, b) => a.weekday - b.weekday || a.start.localeCompare(b.start)),
      sessions: demo.state.sessions
        .filter((x) => x.teacherId === t.id && x.date >= from && x.date <= to)
        .sort((a, b) => a.date.localeCompare(b.date))
        .map((x) => ({
          sessionId: x.id,
          date: x.date,
          classCode: cls.get(x.classId)?.code ?? x.classId,
          className: cls.get(x.classId)?.name ?? "",
          status: x.status,
          present: x.present,
          substitute: cls.get(x.classId)?.teacherId !== x.teacherId,
        })),
    };
  }, [demo.state, from, demoTeacherId, s.L.classes]);
  if (s.local) return done(local!);
  return fromQuery(q);
}

/** Teacher payouts, advances and adjustments recorded in a period (Finance), newest first. */
export function useTeacherMoney(filter: Filter): Result<TeacherMoneyRow[]> {
  const s = useMoneyScope();
  const demo = useDemoPay(s);
  const branchId = s.branchId(filter.branch);
  const q = useQuery({
    queryKey: keyOf(s, "teacher-money", filter.from, filter.to, branchId ?? "all"),
    enabled: !s.local && (filter.branch === "all" || !!branchId),
    queryFn: () =>
      api
        .getTeacherMoney({
          data: { centerId: s.centerId, from: filter.from, to: filter.to, branchId },
        })
        .then((rows) => rows.map(toTeacherMoneyRow)),
    staleTime: 30_000,
  });
  const local = useMemo(() => {
    const st = demo.state;
    if (!st) return undefined;
    const name = new Map(st.teachers.map((t) => [t.id, t.name]));
    const byId = new Map(st.entries.map((e) => [e.id, e]));
    const reversed = new Set(st.entries.map((e) => e.reverses).filter(Boolean));
    return st.entries
      .filter((e) => {
        const o = e.type === "reversal" ? byId.get(e.reverses ?? "") : e;
        return (
          (o?.type === "teacher_payout" || o?.type === "teacher_adjustment") &&
          e.date >= filter.from &&
          e.date <= filter.to &&
          (filter.branch === "all" || e.branchId === filter.branch)
        );
      })
      .map((e): TeacherMoneyRow => {
        const o = e.type === "reversal" ? byId.get(e.reverses ?? "")! : e;
        return {
          id: e.id,
          entryCode: e.id,
          kind: o.adjustmentKind ?? o.payoutKind ?? "payout",
          isReversal: e.type === "reversal",
          reversesCode: e.type === "reversal" ? o.id : null,
          teacherId: o.teacherId ?? "",
          teacherName: name.get(o.teacherId ?? "") ?? "",
          branchName: e.branchId,
          date: e.date,
          amount: e.amount,
          method: e.method ?? null,
          reference: null,
          reason: e.reason ?? null,
          month: o.payoutMonth ?? null,
          by: demo.data.by[e.id] ?? null,
          reversed: reversed.has(e.id),
        };
      })
      .reverse();
  }, [demo.state, demo.data, filter.from, filter.to, filter.branch]);
  if (s.local) return done(local!);
  return fromQuery(q);
}

const isPayJob = (i: JobInput): i is PayJobInput =>
  i.kind === "teacherPayout" ||
  i.kind === "teacherAdjustment" ||
  i.kind === "approveStatement" ||
  i.kind === "reverseTeacherEntry";

/** Pay writes still in the save queue (or failed), for the statement's "saving" rows. */
export function usePayJobs(teacherId: string | undefined) {
  const { jobs, retry, discard } = useSaveQueue();
  return {
    jobs: jobs.filter(
      (j): j is Job & { input: PayJobInput } =>
        isPayJob(j.input) && j.input.teacherUuid === teacherId,
    ),
    retry,
    discard,
  };
}

/**
 * Whether approving and paying wait: a pay write of this teacher is still saving, or the statement on screen is being
 * read again after one. Until then the figures are the old ones, and a second tap would send a second approval or
 * payout that the database refuses. A failed write does not hold: it stays listed with Retry and Discard.
 */
export function usePayHold(teacherId: string | undefined, refreshing: boolean) {
  const { jobs } = usePayJobs(teacherId);
  return refreshing || jobs.some((j) => j.state === "saving");
}

/**
 * Teacher pay writes. Real centers: one idempotency key per form submission, through the save queue (shown at once,
 * saved in the background). Demo: checked by the engine and applied at once.
 */
export function usePayWrites() {
  const s = useMoneyScope();
  const { enqueue } = useSaveQueue();
  const demo = useDemoPay(s);
  const by = s.L.currentUser.name;
  const demoWrite = (w: DemoPayWrite) => {
    const st = demo.state;
    if (!st) throw new Error("Still loading. Try again in a moment.");
    let id = "";
    writeDemoPay(s.centerId, (d) => {
      id = applyDemoPay({ ...st, entries: [...st.entries], statements: [...st.statements] }, d, w);
    });
    return id;
  };
  const positive = (amount: number) => {
    if (!Number.isInteger(amount) || amount <= 0)
      throw new Error("Enter an amount greater than zero.");
  };
  return {
    local: s.local,
    /** Approves (and locks) a month. `expectedDue`: the due amount the preview showed. */
    approve(
      t: { teacherId: string; teacherName: string },
      month: string,
      expectedDue: number,
      key?: string,
    ) {
      if (s.local)
        return void demoWrite({
          kind: "approve",
          teacherId: t.teacherId,
          month,
          expectedDue,
          by,
        });
      enqueue(
        {
          kind: "approveStatement",
          teacherUuid: t.teacherId,
          teacherName: t.teacherName,
          month,
          expectedDue,
        },
        key,
      );
    },
    /** A payout settling an approved month, or an advance (with a reason) before approval. */
    payout(
      p: {
        teacherId: string;
        teacherName: string;
        kind: "payout" | "advance";
        amount: number;
        method: Method;
        date: string;
        month?: string | undefined;
        reference?: string | undefined;
        reason?: string | undefined;
      },
      key?: string,
    ) {
      positive(p.amount);
      if (p.date > s.today) throw new Error("An entry cannot be dated in the future.");
      if (p.kind === "advance" && !p.reason?.trim()) throw new Error("A reason is required.");
      if (s.local)
        return void demoWrite({
          kind: "payout",
          teacherId: p.teacherId,
          payoutKind: p.kind,
          amount: p.amount,
          method: DB_METHOD[p.method],
          date: p.date,
          month: p.month,
          reason: p.reason?.trim(),
          by,
        });
      enqueue(
        {
          kind: "teacherPayout",
          teacherUuid: p.teacherId,
          teacherName: p.teacherName,
          payoutKind: p.kind,
          amount: p.amount,
          method: p.method,
          date: p.date,
          month: p.kind === "payout" ? p.month : undefined,
          reference: p.reference?.trim() || undefined,
          reason: p.reason?.trim() || undefined,
        },
        key,
      );
    },
    /** A bonus or deduction in an open month, with a reason. */
    adjust(
      a: {
        teacherId: string;
        teacherName: string;
        kind: "bonus" | "deduction";
        month: string;
        amount: number;
        reason: string;
      },
      key?: string,
    ) {
      positive(a.amount);
      if (!a.reason.trim()) throw new Error("A reason is required.");
      if (s.local)
        return void demoWrite({
          kind: "adjustment",
          teacherId: a.teacherId,
          adjustmentKind: a.kind,
          month: a.month,
          amount: a.amount,
          reason: a.reason.trim(),
          by,
        });
      enqueue(
        {
          kind: "teacherAdjustment",
          teacherUuid: a.teacherId,
          teacherName: a.teacherName,
          adjustmentKind: a.kind,
          month: a.month,
          amount: a.amount,
          reason: a.reason.trim(),
        },
        key,
      );
    },
    /** Reverses a payout, advance or adjustment: a reversal dated today, with a reason. */
    reverse(
      e: {
        teacherId: string;
        teacherName: string;
        entryId: string;
        entryCode: string;
        amount: number;
      },
      reason: string,
      key?: string,
    ) {
      if (!reason.trim()) throw new Error("A reason is required.");
      if (s.local) return void demoWrite({ kind: "reverse", entryId: e.entryId, reason, by });
      enqueue(
        {
          kind: "reverseTeacherEntry",
          teacherUuid: e.teacherId,
          teacherName: e.teacherName,
          entryUuid: e.entryId,
          entryCode: e.entryCode,
          amount: e.amount,
          reason: reason.trim(),
        },
        key,
      );
    },
  };
}

/** Calendar months for the pay screens: `count` months ending with this Cairo month, newest first. */
export function payMonthChoices(today: string, count = 12) {
  const out: string[] = [];
  for (let m = monthOf(today), i = 0; i < count; i++, m = addMonth(m, -1)) out.push(m);
  return out;
}
export { monthOf, addMonth, weekdayOf };
