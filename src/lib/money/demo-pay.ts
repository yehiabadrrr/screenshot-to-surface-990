/**
 * Teacher pay for the Demo Center and /demo: the in-browser ledger and sample sessions as the engine's model
 * (src/lib/teacher-pay-engine.ts), plus the demo's own approvals, payouts and adjustments, kept in memory until the
 * page is reloaded (like the rest of the demo).
 *
 * The sample has no recorded sessions before the visitor marks any, so each class gets sample sessions on its
 * schedule from September up to yesterday, with its sample attendance; sessions the visitor records replace them.
 */
import { useSyncExternalStore } from "react";
import { staff, type ClassItem, type Teacher } from "@/lib/data";
import type { LedgerEntry } from "@/lib/money-engine";
import type { SessionRecord } from "@/lib/ledger-seed";
import { classWeekdays, weekdayOf } from "@/lib/schedule";
import {
  activityMonths,
  addMonth,
  approveStatement,
  carryOf,
  checkAdjustment,
  checkPayout,
  checkReversal,
  lastApproved,
  lastDayOf,
  monthOf,
  payLive,
  payMonths,
  PayError,
  type PayEntry,
  type PayKind,
  type PaySession,
  type PayState,
  type PayStatement,
  type LivePay,
} from "@/lib/teacher-pay-engine";
import { friendlyPayError, type StatementEntry, type StatementView } from "./pay-rows";

const SAMPLE_FROM = "2026-09-01";

export const DEMO_PAY_KIND: Record<Teacher["model"]["type"], PayKind> = {
  monthly: "fixed_monthly",
  per_session: "per_session",
  per_student: "per_present_student",
  percentage: "percentage",
  room_rent: "room_rent",
};

/* ------------------------------------------------------------- the demo's own pay writes */

export interface DemoPayData {
  entries: PayEntry[];
  statements: PayStatement[];
  /** Each statement's lines as they were when it was approved (an approved statement never changes). */
  lines: Record<string, StatementLines>;
  /** Creation order of the demo's pay entries and approvals (the database's created_at / approved_at). */
  createdSeq: Record<string, number>;
  /** Who recorded each entry. */
  by: Record<string, string>;
  seq: number;
  /** The sample history (earlier months approved and paid) has been added. */
  seeded: boolean;
}
const stores = new Map<string, DemoPayData>();
const listeners = new Set<() => void>();
let version = 0;
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const dataFor = (centerId: string) => {
  let d = stores.get(centerId);
  if (!d) {
    d = { entries: [], statements: [], lines: {}, createdSeq: {}, by: {}, seq: 0, seeded: false };
    stores.set(centerId, d);
  }
  return d;
};

/** The demo's pay writes; re-renders when they change. */
export function useDemoPayData(centerId: string): DemoPayData {
  useSyncExternalStore(
    subscribe,
    () => version,
    () => version,
  );
  return dataFor(centerId);
}
export function writeDemoPay(centerId: string, change: (d: DemoPayData) => void) {
  const d = dataFor(centerId);
  change(d);
  d.seq += 1;
  version += 1;
  for (const l of listeners) l();
}

/* ------------------------------------------------------------------ the model */

const addDays = (date: string, n: number) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

function entryOf(e: LedgerEntry): PayEntry {
  const type =
    e.type === "Charge"
      ? "invoice"
      : e.type === "PackageUse"
        ? "package_use"
        : (e.type.toLowerCase() as PayEntry["type"]);
  return {
    id: e.id,
    type,
    date: e.date,
    amount: e.amount,
    branchId: e.branch,
    studentId: e.studentId,
    classId: e.classId ?? null,
    reverses: e.reversesId ?? null,
    method: e.method ?? null,
    reason: e.reason ?? null,
  };
}

/** Recorded sessions, then sample ones on each class's schedule where nothing is recorded. */
function sessionsOf(classes: ClassItem[], recorded: SessionRecord[], today: string): PaySession[] {
  const out: PaySession[] = [];
  const taken = new Set<string>();
  const teacherOf = new Map(classes.map((c) => [c.id, c.teacherId]));
  for (const r of recorded) {
    const marks = Object.values(r.marks);
    const teacherId = teacherOf.get(r.classId);
    if (!teacherId) continue;
    taken.add(`${r.classId}|${r.date}`);
    out.push({
      id: r.sessionId,
      classId: r.classId,
      teacherId,
      date: r.date,
      status: r.finalized ? "approved" : "draft",
      present: marks.filter((m) => m === "Present").length,
      absent: marks.filter((m) => m === "Absent").length,
      makeups: 0,
    });
  }
  for (const c of classes) {
    const days = new Set(classWeekdays(c.days));
    const present = Math.round((c.enrolled * c.attendance) / 100);
    for (let d = SAMPLE_FROM; d < today; d = addDays(d, 1)) {
      if (!days.has(weekdayOf(d)) || taken.has(`${c.id}|${d}`)) continue;
      out.push({
        id: `SAMPLE-${c.id}-${d}`,
        classId: c.id,
        teacherId: c.teacherId,
        date: d,
        status: "approved",
        present,
        absent: Math.max(0, c.enrolled - present),
        makeups: 0,
      });
    }
  }
  return out;
}

export function demoPayState(input: {
  today: string;
  branches: string[];
  teachers: Teacher[];
  classes: ClassItem[];
  sessions: Record<string, SessionRecord>;
  entries: LedgerEntry[];
  data: DemoPayData;
}): PayState {
  const { today, teachers, classes, data } = input;
  return {
    today,
    branches: input.branches.map((b) => ({ id: b, name: b })),
    teachers: teachers.map((t) => ({
      id: t.id,
      name: t.name,
      branchId: t.branch || null,
      active: true,
      leftOn: null,
    })),
    rules: teachers.map((t) => ({
      teacherId: t.id,
      version: 1,
      from: "2026-01-01",
      kind: DEMO_PAY_KIND[t.model.type],
      amount: t.model.type === "percentage" ? null : t.model.amount,
      percent: t.model.type === "percentage" ? t.model.percent : null,
    })),
    classes: classes.map((c) => ({
      id: c.id,
      code: c.id,
      name: c.name,
      teacherId: c.teacherId,
      branchId: c.branch,
    })),
    sessions: sessionsOf(classes, Object.values(input.sessions), today),
    entries: [...input.entries.map(entryOf), ...data.entries],
    statements: [...data.statements],
  };
}

/* ------------------------------------------------------------- the statement */

type StatementLines = Pick<
  StatementView,
  "sessions" | "classes" | "adjustments" | "advances" | "advancePool" | "late"
>;

const isReversed = (state: PayState, id: string) => state.entries.some((e) => e.reverses === id);
const entryView = (state: PayState, data: DemoPayData, e: PayEntry): StatementEntry => ({
  id: e.id,
  entryCode: e.id,
  amount: e.amount,
  date: e.date,
  by: data.by[e.id] ?? null,
  reversed: isReversed(state, e.id),
  kind: e.adjustmentKind ?? null,
  method: e.method ?? null,
  reference: null,
  reason: e.reason ?? null,
  type: e.type,
});

/** A month's session and class lines from its live pay. */
function linesFromLive(
  state: PayState,
  live: LivePay,
): Pick<StatementView, "sessions" | "classes"> {
  const cls = new Map(state.classes.map((c) => [c.id, c]));
  const branch = new Map(state.branches.map((b) => [b.id, b.name]));
  const teacherName = new Map(state.teachers.map((t) => [t.id, t.name]));
  return {
    sessions: [...live.sessions]
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((x) => {
        const c = cls.get(x.classId);
        return {
          sessionId: x.id,
          date: x.date,
          classCode: c?.code ?? x.classId,
          className: c?.name ?? "",
          branchName: c ? (branch.get(c.branchId) ?? null) : null,
          present: x.present,
          absent: x.absent,
          excused: 0,
          makeups: x.makeups,
          substitute: !!c && c.teacherId !== x.teacherId,
          classTeacherName: c?.teacherId ? (teacherName.get(c.teacherId) ?? null) : null,
        };
      }),
    classes: live.classes.map((c) => ({
      classCode: c.classCode,
      className: c.className,
      payments: c.payments,
      refunds: c.refunds,
      net: c.net,
      sessionsMine: c.sessionsMine,
      sessionsTotal: c.sessionsTotal,
      share: c.share,
    })),
  };
}

function linesOf(
  state: PayState,
  data: DemoPayData,
  teacherId: string,
  month: string,
): StatementLines {
  const live = payLive(state, teacherId, month);
  const carry = carryOf(state, teacherId);
  const isCarry = month === carry.month;
  const lastSeq = Math.max(
    -1,
    ...state.statements
      .filter((x) => x.teacherId === teacherId)
      .map((x) => data.createdSeq[x.id] ?? -1),
  );
  const original = (e: PayEntry) =>
    e.type === "reversal" ? state.entries.find((o) => o.id === e.reverses) : e;
  return {
    ...linesFromLive(state, live),
    adjustments: state.entries
      .filter(
        (e) =>
          e.type === "teacher_adjustment" && e.teacherId === teacherId && e.payoutMonth === month,
      )
      .map((e) => entryView(state, data, e)),
    advances: isCarry
      ? state.entries
          .filter((e) => {
            const o = original(e);
            return (
              o?.teacherId === teacherId &&
              o.type === "teacher_payout" &&
              o.payoutKind === "advance" &&
              (data.createdSeq[e.id] ?? -1) > lastSeq
            );
          })
          .map((e) => entryView(state, data, e))
      : [],
    advancePool: isCarry ? carry.pool : 0,
    late: isCarry
      ? activityMonths(state, teacherId)
          .filter((m) => m < month)
          .flatMap((m) => {
            const st = state.statements.find((x) => x.teacherId === teacherId && x.month === m);
            const now = payLive(state, teacherId, m).base;
            if (now === (st?.base ?? 0)) return [];
            return [
              {
                month: m,
                approved: st?.base ?? 0,
                now,
                alreadyCarried: state.statements
                  .filter((x) => x.teacherId === teacherId && x.month > m)
                  .reduce((a, x) => a + x.late, 0),
                lateSessions: [],
                amendments: 0,
              },
            ];
          })
      : [],
  };
}

/** The statement document for the demo, shaped like public.teacher_statement's. */
export function demoStatement(
  state: PayState,
  data: DemoPayData,
  teacherId: string,
  month: string,
  centerName: string,
  phone: string | null,
): StatementView {
  const t = state.teachers.find((x) => x.id === teacherId);
  if (!t) throw new Error("Statement not found");
  const m = monthOf(month);
  const rows = payMonths(state, teacherId);
  const row = rows.find((r) => r.month === m);
  const st = state.statements.find((x) => x.teacherId === teacherId && x.month === m);
  const last = lastApproved(state, teacherId);
  const lines = st ? data.lines[st.id]! : linesOf(state, data, teacherId, m);
  const paidOut = state.entries.reduce((a, e) => {
    const o = e.type === "reversal" ? state.entries.find((x) => x.id === e.reverses) : e;
    if (o?.type !== "teacher_payout" || o.teacherId !== teacherId) return a;
    return a + (e.type === "reversal" ? -e.amount : e.amount);
  }, 0);
  return {
    teacher: {
      id: t.id,
      name: t.name,
      phone,
      branchId: t.branchId,
      active: t.active,
      leftOn: t.leftOn,
    },
    centerName,
    month: m,
    status: row?.status ?? (last !== null && m <= last ? "closed" : "open"),
    ended: lastDayOf(m) < state.today,
    figures: {
      sessionsHeld: row?.sessionsHeld ?? 0,
      presentStudents: row?.presentStudents ?? 0,
      collections: row?.collections ?? 0,
      payKind: row?.payKind ?? null,
      payAmount: row?.payAmount ?? null,
      payPercent: row?.payPercent ?? null,
      base: row?.base ?? 0,
      late: row?.late ?? 0,
      bonuses: row?.bonuses ?? 0,
      deductions: row?.deductions ?? 0,
      due: row?.due ?? 0,
      advanceDeducted: row?.advanceDeducted ?? 0,
      payouts: row?.payouts ?? 0,
      paid: row?.paid ?? 0,
      remaining: row?.remaining ?? 0,
    },
    ...lines,
    payouts: state.entries
      .filter(
        (e) =>
          e.type === "teacher_payout" &&
          e.teacherId === teacherId &&
          (e.payoutKind ?? "payout") === "payout" &&
          e.payoutMonth === m,
      )
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((e) => entryView(state, data, e)),
    drafts: state.sessions
      .filter((x) => x.teacherId === teacherId && x.status === "draft" && monthOf(x.date) === m)
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((x) => {
        const c = state.classes.find((k) => k.id === x.classId);
        return {
          sessionId: x.id,
          date: x.date,
          classCode: c?.code ?? x.classId,
          className: c?.name ?? "",
        };
      }),
    approvedAt: st?.approvedAt ?? null,
    approvedByName: st?.approvedByName ?? null,
    balance: rows.reduce((a, r) => a + r.due, 0) - paidOut,
  };
}

/* ------------------------------------------------------------- the demo's writes */

const teacherBranch = (state: PayState, teacherId: string) =>
  state.teachers.find((t) => t.id === teacherId)?.branchId ?? state.branches[0]?.id ?? "";
const nextId = (d: DemoPayData, prefix: string) =>
  `${prefix}-${String(d.seq + 1).padStart(4, "0")}`;
/** The engine's refusal as a person reads it. */
const refuse = (e: unknown): never => {
  if (e instanceof PayError) throw new Error(friendlyPayError(e.message));
  throw e;
};

export type DemoPayWrite =
  | {
      kind: "approve";
      teacherId: string;
      month: string;
      expectedDue: number;
      by: string;
      at?: string;
    }
  | {
      kind: "payout";
      teacherId: string;
      payoutKind: "payout" | "advance";
      amount: number;
      method: string;
      date: string;
      month?: string | undefined;
      reason?: string | undefined;
      by: string;
    }
  | {
      kind: "adjustment";
      teacherId: string;
      adjustmentKind: "bonus" | "deduction";
      month: string;
      amount: number;
      reason: string;
      by: string;
    }
  | { kind: "reverse"; entryId: string; reason: string; by: string };

/** Applies one demo pay write to `d` (checked by the engine, as the database would). Returns the new id. */
export function applyDemoPay(state: PayState, d: DemoPayData, w: DemoPayWrite): string {
  try {
    if (w.kind === "approve") {
      const id = nextId(d, "ST");
      const lines = linesOf(state, d, w.teacherId, monthOf(w.month));
      const st = approveStatement(state, {
        id,
        teacherId: w.teacherId,
        month: w.month,
        expectedDue: w.expectedDue,
        byName: w.by,
        at: w.at ?? new Date().toISOString(),
      });
      d.statements.push(st);
      d.lines[id] = lines;
      d.createdSeq[id] = d.seq;
      state.statements.push(st);
      return id;
    }
    if (w.kind === "payout") {
      checkPayout(state, {
        teacherId: w.teacherId,
        kind: w.payoutKind,
        amount: w.amount,
        date: w.date,
        month: w.month ?? null,
        reason: w.reason ?? null,
      });
      const e: PayEntry = {
        id: nextId(d, "TP"),
        type: "teacher_payout",
        date: w.date,
        amount: w.amount,
        branchId: teacherBranch(state, w.teacherId),
        teacherId: w.teacherId,
        method: w.method,
        reason: w.reason ?? null,
        payoutMonth: w.payoutKind === "payout" ? monthOf(w.month!) : null,
        payoutKind: w.payoutKind,
      };
      return push(state, d, e, w.by);
    }
    if (w.kind === "adjustment") {
      checkAdjustment(state, {
        teacherId: w.teacherId,
        month: w.month,
        kind: w.adjustmentKind,
        amount: w.amount,
        reason: w.reason,
      });
      return push(
        state,
        d,
        {
          id: nextId(d, "TA"),
          type: "teacher_adjustment",
          date: state.today,
          amount: w.amount,
          branchId: teacherBranch(state, w.teacherId),
          teacherId: w.teacherId,
          reason: w.reason.trim(),
          payoutMonth: monthOf(w.month),
          adjustmentKind: w.adjustmentKind,
        },
        w.by,
      );
    }
    if (!w.reason.trim()) throw new PayError("22023", "A reason is required");
    checkReversal(state, w.entryId);
    const o = state.entries.find((e) => e.id === w.entryId)!;
    return push(
      state,
      d,
      {
        id: nextId(d, "RV"),
        type: "reversal",
        date: state.today,
        amount: o.amount,
        branchId: o.branchId,
        teacherId: o.teacherId ?? null,
        reverses: o.id,
        method: o.method ?? null,
        reason: w.reason.trim(),
      },
      w.by,
    );
  } catch (e) {
    return refuse(e);
  }
}
function push(state: PayState, d: DemoPayData, e: PayEntry, by: string) {
  d.entries.push(e);
  d.createdSeq[e.id] = d.seq;
  d.by[e.id] = by;
  state.entries.push(e);
  return e.id;
}

/**
 * The demo's sample history: every month before last month approved on the 3rd of the next month and paid in cash
 * on the 5th, so the demo opens with last month awaiting approval. Runs once per demo center, before the visitor
 * writes anything: with no adjustments, no advances and every earlier month approved at its live figures, a month's
 * statement is exactly its live figures (no late changes), which is what approveStatement would freeze
 * (src/lib/money/demo-pay.test.ts checks this), without recomputing every earlier month for each approval.
 */
export function seedDemoPay(state: PayState, d: DemoPayData) {
  if (d.seeded) return;
  d.seeded = true;
  const cut = addMonth(monthOf(state.today), -1);
  for (const t of state.teachers)
    for (const m of activityMonths(state, t.id)) {
      if (m >= cut) break;
      const live = payLive(state, t.id, m);
      const next = addMonth(m);
      const id = nextId(d, "ST");
      const st: PayStatement = {
        id,
        teacherId: t.id,
        month: m,
        branchId: t.branchId,
        sessionsHeld: live.sessionsHeld,
        presentStudents: live.presentStudents,
        collections: live.collections,
        payKind: live.rule?.kind ?? null,
        payAmount: live.rule?.amount ?? null,
        payPercent: live.rule?.percent ?? null,
        base: live.base,
        late: 0,
        bonuses: 0,
        deductions: 0,
        due: live.base,
        advanceDeducted: 0,
        approvedAt: `${next.slice(0, 8)}03T08:00:00Z`,
        approvedByName: staff.owner,
      };
      const lines = {
        ...linesFromLive(state, live),
        adjustments: [],
        advances: [],
        advancePool: 0,
        late: [],
      };
      d.statements.push(st);
      state.statements.push(st);
      d.lines[id] = lines;
      d.createdSeq[id] = d.seq;
      d.seq += 1;
      if (live.base > 0) {
        push(
          state,
          d,
          {
            id: nextId(d, "TP"),
            type: "teacher_payout",
            date: `${next.slice(0, 8)}05`,
            amount: live.base,
            branchId: teacherBranch(state, t.id),
            teacherId: t.id,
            method: "cash",
            payoutMonth: m,
            payoutKind: "payout",
          },
          staff.accountant,
        );
        d.seq += 1;
      }
    }
}
