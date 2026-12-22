/**
 * Builds a case of teacher-pay-cases.ts into the engine's in-memory model and plays its phases, as the database
 * loader in teacher-pay-sql.ts does (same order: sessions, late approvals, amendments, entries, actions).
 */
import {
  PayError,
  approveStatement,
  checkAdjustment,
  checkPayout,
  checkReversal,
  checkRuleVersion,
  monthOf,
  nextRuleVersion,
  type PayEntry,
  type PayState,
} from "@/lib/teacher-pay-engine";
import { resolveDate, type CaseAction, type CasePhase, type PayCase } from "./teacher-pay-cases";

export const caseBranches = (c: PayCase) => c.branches ?? ["Main"];

/** Students of a case: key → branch and classes (own students first, in order). */
export function caseStudents(c: PayCase) {
  const first = caseBranches(c)[0]!;
  const out = new Map<string, { branch: string; classes: string[] }>();
  for (const k of c.classes)
    for (let n = 1; n <= k.students; n++)
      out.set(`${k.key}-${n}`, { branch: k.branch ?? first, classes: [k.key] });
  for (const x of c.extraStudents ?? [])
    out.set(x.key, { branch: x.branch ?? first, classes: x.classes });
  return out;
}

export function initialState(c: PayCase, today: string): PayState {
  const branches = caseBranches(c);
  return {
    today,
    branches: branches.map((b) => ({ id: b, name: b })),
    teachers: c.teachers.map((t) => ({
      id: t.key,
      name: t.key,
      branchId: t.branch === undefined ? branches[0]! : t.branch,
      active: !t.leftOn,
      leftOn: t.leftOn ?? null,
      away: t.away ?? [],
    })),
    rules: c.teachers.flatMap((t) =>
      t.rules.map((r, i) => ({
        teacherId: t.key,
        version: i + 1,
        from: r.from,
        kind: r.kind,
        amount: r.amount ?? null,
        percent: r.percent ?? null,
      })),
    ),
    classes: c.classes.map((k) => ({
      id: k.key,
      code: k.key,
      name: k.key,
      teacherId: k.teacher,
      branchId: k.branch ?? branches[0]!,
    })),
    sessions: [],
    entries: [],
    statements: [],
  };
}

export type ActionOutcome = { ok: true } | { ok: false; code: string; message: string };

/** Plays one phase on the model; returns each action's outcome, in order. */
export function playPhase(
  c: PayCase,
  state: PayState,
  phase: CasePhase,
  phaseIndex: number,
): ActionOutcome[] {
  const students = caseStudents(c);
  for (const s of phase.sessions ?? []) {
    const cls = state.classes.find((k) => k.id === s.class)!;
    state.sessions.push({
      id: s.key,
      classId: s.class,
      teacherId: s.teacher ?? cls.teacherId!,
      date: s.date,
      status: s.draft ? "draft" : "approved",
      present: s.present + (s.makeups?.length ?? 0),
      absent: s.absent ?? 0,
      makeups: s.makeups?.length ?? 0,
    });
  }
  for (const key of phase.approveSessions ?? [])
    state.sessions.find((s) => s.id === key)!.status = "approved";
  for (const a of phase.amend ?? []) {
    const s = state.sessions.find((x) => x.id === a.session)!;
    s.present += a.presentDelta;
    s.absent -= a.presentDelta;
  }
  (phase.entries ?? []).forEach((e, n) => {
    const id = entryKey(e, phaseIndex, n);
    if (e.type === "reversal") {
      const o = state.entries.find((x) => x.id === e.of)!;
      state.entries.push({
        ...o,
        id,
        type: "reversal",
        date: e.date,
        reverses: o.id,
        payoutMonth: null,
        payoutKind: null,
        adjustmentKind: null,
      });
    } else {
      const cls = e.class ? state.classes.find((k) => k.id === e.class) : undefined;
      state.entries.push({
        id,
        type: e.type,
        date: e.date,
        amount: e.amount,
        studentId: e.student,
        classId: e.class ?? null,
        branchId: cls ? cls.branchId : students.get(e.student)!.branch,
        method: e.type === "payment" || e.type === "refund" ? (e.method ?? "cash") : null,
      });
    }
  });
  return (phase.actions ?? []).map((a, n) => {
    try {
      act(state, a, actionKey(a, phaseIndex, n));
      return { ok: true } as const;
    } catch (err) {
      if (err instanceof PayError)
        return { ok: false, code: err.code, message: err.message } as const;
      throw err;
    }
  });
}

/** The id of what an action writes (an entry, a statement): its key, else its place in the case. */
export const actionKey = (a: CaseAction, phaseIndex: number, n: number) =>
  ("key" in a && a.key) || `@${phaseIndex}.${n}`;
/** The id of a phase's entry: its key, else its place in the case. */
export const entryKey = (e: { key?: string }, phaseIndex: number, n: number) =>
  e.key ?? `#${phaseIndex}.${n}`;

function act(state: PayState, a: CaseAction, id: string) {
  const branchOf = (teacherId: string) =>
    state.teachers.find((t) => t.id === teacherId)?.branchId ?? state.branches[0]!.id;
  switch (a.do) {
    case "approve":
      state.statements.push(
        approveStatement(state, {
          id,
          teacherId: a.teacher,
          month: resolveDate(a.month, state.today),
          expectedDue: a.due,
        }),
      );
      return;
    case "bonus":
    case "deduction": {
      const month = monthOf(resolveDate(a.month, state.today));
      checkAdjustment(state, {
        teacherId: a.teacher,
        month,
        kind: a.do,
        amount: a.amount,
        reason: "Test",
      });
      state.entries.push({
        id,
        type: "teacher_adjustment",
        date: state.today,
        amount: a.amount,
        teacherId: a.teacher,
        branchId: branchOf(a.teacher),
        payoutMonth: month,
        adjustmentKind: a.do,
        reason: "Test",
      });
      return;
    }
    case "advance":
    case "payout": {
      const month = a.do === "payout" ? monthOf(resolveDate(a.month, state.today)) : null;
      checkPayout(state, {
        teacherId: a.teacher,
        kind: a.do,
        amount: a.amount,
        date: a.date,
        month,
        reason: a.do === "advance" ? "Advance on pay" : null,
      });
      state.entries.push({
        id,
        type: "teacher_payout",
        date: a.date,
        amount: a.amount,
        teacherId: a.teacher,
        branchId: branchOf(a.teacher),
        method: a.do === "payout" ? (a.method ?? "cash") : "cash",
        payoutMonth: month,
        payoutKind: a.do,
      });
      return;
    }
    case "reverse": {
      checkReversal(state, a.of);
      const o = state.entries.find((e) => e.id === a.of)!;
      const reversal: PayEntry = {
        ...o,
        id,
        type: "reversal",
        date: state.today,
        reverses: o.id,
        payoutMonth: null,
        payoutKind: null,
        adjustmentKind: null,
      };
      state.entries.push(reversal);
      return;
    }
    case "rule": {
      const from = resolveDate(a.from, state.today);
      checkRuleVersion(state, { teacherId: a.teacher, from });
      state.rules.push({
        teacherId: a.teacher,
        version: nextRuleVersion(state, a.teacher),
        from,
        kind: a.kind,
        amount: a.amount ?? null,
        percent: a.percent ?? null,
      });
      return;
    }
    case "classTeacher":
      state.classes.find((k) => k.id === a.class)!.teacherId = a.teacher;
      return;
  }
}
