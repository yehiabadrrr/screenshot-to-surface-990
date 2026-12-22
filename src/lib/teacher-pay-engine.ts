/**
 * Teacher pay (step 7): statements, approval locks, adjustments, advances, payouts and the owner's monthly report,
 * as pure functions over an in-memory model. It is the database's rule set (migrations 20261219120000 and
 * 20261222193000) written again: real centers show only what the SQL returns; this engine runs the Demo Center and previews, and the shared
 * cases in src/test/fixtures/teacher-pay-cases.ts prove both give the same figures to the piastre.
 *
 * Rules
 * - A month is a Cairo calendar month, written as its first day (YYYY-MM-01), like the database's `month` column.
 * - sessions held: approved sessions the teacher taught (substitutes included); present students: present marks in
 *   them, make-ups included.
 * - collections: per class, payments − refunds dated in the month, net of reversals dated in it; shared between the
 *   teachers who taught its approved sessions that month by sessions taught, each share rounded to the piastre;
 *   with no approved session that month, all of it to the teacher of the class's nearest approved session (the
 *   earlier one when two are as near), so moving a class never moves past months' money; a class that never had an
 *   approved session: its teacher.
 * - The rule in force for a month is the latest version effective on or before its last day.
 * - base payable: percentage round(percent × collections / 100) · per session amount × sessions · per present
 *   student amount × present · fixed monthly amount (not for whole months the teacher was away) · room rent
 *   collections − amount × sessions (may be negative).
 * - Rounding is half away from zero, exactly (integers only), as PostgreSQL rounds numeric.
 * - An approved month is frozen. Later changes to closed months are carried into the next statement as late changes;
 *   advances are deducted by the next statement.
 */

export type PayKind =
  "percentage" | "per_session" | "per_present_student" | "fixed_monthly" | "room_rent";
export const PAY_KINDS: readonly PayKind[] = [
  "percentage",
  "per_session",
  "per_present_student",
  "fixed_monthly",
  "room_rent",
];

export interface PayRuleVersion {
  teacherId: string;
  version: number;
  /** Effective from (YYYY-MM-DD). */
  from: string;
  kind: PayKind;
  amount: number | null;
  percent: number | null;
}
export interface PayTeacher {
  id: string;
  name: string;
  branchId: string | null;
  active: boolean;
  leftOn: string | null;
  /** Earlier times away, ended by a return. */
  away: { left: string; returned: string }[];
}
export interface PayClass {
  id: string;
  code: string;
  name: string;
  teacherId: string | null;
  branchId: string;
}
export interface PaySession {
  id: string;
  classId: string;
  teacherId: string;
  date: string;
  status: "draft" | "approved";
  present: number;
  absent: number;
  /** Present marks that are make-ups (students of another class). Included in `present`. */
  makeups: number;
}
export type PayEntryType =
  | "invoice"
  | "payment"
  | "refund"
  | "discount"
  | "reversal"
  | "package_use"
  | "teacher_payout"
  | "teacher_adjustment";
export interface PayEntry {
  id: string;
  type: PayEntryType;
  date: string;
  amount: number;
  branchId: string;
  studentId?: string | null;
  classId?: string | null;
  teacherId?: string | null;
  reverses?: string | null;
  method?: string | null;
  reason?: string | null;
  payoutMonth?: string | null;
  payoutKind?: "payout" | "advance" | null;
  adjustmentKind?: "bonus" | "deduction" | null;
}
export interface PayFigures {
  sessionsHeld: number;
  presentStudents: number;
  collections: number;
  payKind: PayKind | null;
  payAmount: number | null;
  payPercent: number | null;
  base: number;
  late: number;
  bonuses: number;
  deductions: number;
  due: number;
  advanceDeducted: number;
}
/** One line of "Changes to earlier months": now − approved − carried is what the statement settles for the month. */
export interface PayLateLine {
  month: string;
  /** The base approved for the month (0 when it was never approved on its own). */
  approved: number;
  /** What later statements already carried of its changes. */
  carried: number;
  now: number;
}
export interface PayStatement extends PayFigures {
  id: string;
  teacherId: string;
  month: string;
  branchId: string | null;
  approvedAt: string;
  approvedByName: string;
  /** The changes to earlier months it settled, as approved. */
  lateLines: PayLateLine[];
}
export interface PayBranch {
  id: string;
  name: string;
}
export interface PayState {
  /** Today's Cairo business date (YYYY-MM-DD). */
  today: string;
  branches: PayBranch[];
  teachers: PayTeacher[];
  rules: PayRuleVersion[];
  classes: PayClass[];
  sessions: PaySession[];
  entries: PayEntry[];
  statements: PayStatement[];
}
export interface PayMonthRow extends PayFigures {
  teacherId: string;
  month: string;
  status: "open" | "approved";
  payouts: number;
  paid: number;
  remaining: number;
  approvedAt: string | null;
  approvedByName: string | null;
}

/** A refused write, with the database's SQLSTATE. */
export class PayError extends Error {
  constructor(
    readonly code: "22023" | "40001" | "42501" | "55000",
    message: string,
  ) {
    super(message);
    this.name = "PayError";
  }
}

/* ------------------------------------------------------------------------------------------------------
 * Dates and rounding
 * ---------------------------------------------------------------------------------------------------- */
export const monthOf = (date: string) => `${date.slice(0, 7)}-01`;
export function addMonth(month: string, n = 1): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const idx = y * 12 + (m - 1) + n;
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}-01`;
}
export function lastDayOf(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${month.slice(0, 7)}-${String(days).padStart(2, "0")}`;
}
const inMonth = (date: string, month: string) => date.slice(0, 7) === month.slice(0, 7);

/** n / d rounded half away from zero (d > 0), exactly, for integers. */
export function roundDiv(n: number, d: number): number {
  const q = Math.floor((2 * Math.abs(n) + d) / (2 * d));
  return n < 0 ? -q : q;
}
/** round(percent × amount / 100), percent with up to two decimals. */
export const percentOf = (percent: number, amount: number) =>
  roundDiv(Math.round(percent * 100) * amount, 10000);

/* ------------------------------------------------------------------------------------------------------
 * The live computation
 * ---------------------------------------------------------------------------------------------------- */
const signed = (e: PayEntry) => (e.type === "reversal" ? -e.amount : e.amount);
function originalOf(state: PayState, e: PayEntry): PayEntry {
  if (e.type !== "reversal" || !e.reverses) return e;
  return state.entries.find((o) => o.id === e.reverses) ?? e;
}
/** The entry's effect type and fields (a reversal is about its original). */
const effect = (state: PayState, e: PayEntry) => {
  const o = originalOf(state, e);
  return { o, type: o.type, value: signed(e) };
};

export function ruleInForce(state: PayState, teacherId: string, month: string) {
  const end = lastDayOf(month);
  return (
    state.rules
      .filter((r) => r.teacherId === teacherId && r.from <= end)
      .sort((a, b) => (a.from === b.from ? b.version - a.version : a.from < b.from ? 1 : -1))[0] ??
    null
  );
}

/** Whether a teacher was away for the whole month: after the month they left in, before the month they came back in. */
export function teacherAway(teacher: PayTeacher | undefined, month: string): boolean {
  if (!teacher) return false;
  return (
    (teacher.leftOn !== null && month > monthOf(teacher.leftOn)) ||
    teacher.away.some((a) => month > monthOf(a.left) && month < monthOf(a.returned))
  );
}

const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;
/**
 * Who a class's collections belong to in a month without an approved session: the teacher of its nearest approved
 * session, counted from the month's first day back and from its last day on (the earlier one when both are as near);
 * a class that never had one: its teacher.
 */
export function classMonthTeacher(state: PayState, classId: string, month: string): string | null {
  const end = lastDayOf(month);
  let before: PaySession | null = null;
  let after: PaySession | null = null;
  for (const s of state.sessions) {
    if (s.classId !== classId || s.status !== "approved") continue;
    if (s.date < month && (!before || s.date > before.date)) before = s;
    if (s.date > end && (!after || s.date < after.date)) after = s;
  }
  if (before && after)
    return dayNumber(month) - dayNumber(before.date) <= dayNumber(after.date) - dayNumber(end)
      ? before.teacherId
      : after.teacherId;
  return (
    (before ?? after)?.teacherId ?? state.classes.find((c) => c.id === classId)?.teacherId ?? null
  );
}

export interface ClassShare {
  classId: string;
  classCode: string;
  className: string;
  payments: number;
  refunds: number;
  net: number;
  sessionsMine: number;
  sessionsTotal: number;
  share: number;
}
export interface LivePay {
  sessionsHeld: number;
  presentStudents: number;
  collections: number;
  rule: PayRuleVersion | null;
  base: number;
  classes: ClassShare[];
  sessions: PaySession[];
}

export function payLive(state: PayState, teacherId: string, month: string): LivePay {
  const teacher = state.teachers.find((t) => t.id === teacherId);
  const sessions = state.sessions.filter(
    (s) => s.teacherId === teacherId && s.status === "approved" && inMonth(s.date, month),
  );
  const presentStudents = sessions.reduce((a, s) => a + s.present, 0);

  const money = new Map<string, { payments: number; refunds: number }>();
  for (const e of state.entries) {
    if (!e.classId || !inMonth(e.date, month)) continue;
    const { type, value } = effect(state, e);
    if (type !== "payment" && type !== "refund") continue;
    const m = money.get(e.classId) ?? { payments: 0, refunds: 0 };
    if (type === "payment") m.payments += value;
    else m.refunds += value;
    money.set(e.classId, m);
  }
  const classes: ClassShare[] = [];
  for (const [classId, m] of money) {
    const cls = state.classes.find((c) => c.id === classId);
    if (!cls) continue;
    const taught = state.sessions.filter(
      (s) => s.classId === classId && s.status === "approved" && inMonth(s.date, month),
    );
    const mine = taught.filter((s) => s.teacherId === teacherId).length;
    const net = m.payments - m.refunds;
    if (taught.length === 0 ? classMonthTeacher(state, classId, month) !== teacherId : mine === 0)
      continue;
    classes.push({
      classId,
      classCode: cls.code,
      className: cls.name,
      payments: m.payments,
      refunds: m.refunds,
      net,
      sessionsMine: mine,
      sessionsTotal: taught.length,
      share: taught.length === 0 ? net : roundDiv(net * mine, taught.length),
    });
  }
  classes.sort((a, b) => (a.classCode < b.classCode ? -1 : a.classCode > b.classCode ? 1 : 0));
  const collections = classes.reduce((a, c) => a + c.share, 0);

  const rule = ruleInForce(state, teacherId, month);
  let base = 0;
  if (rule) {
    const amount = rule.amount ?? 0;
    switch (rule.kind) {
      case "percentage":
        base = percentOf(rule.percent ?? 0, collections);
        break;
      case "per_session":
        base = amount * sessions.length;
        break;
      case "per_present_student":
        base = amount * presentStudents;
        break;
      case "fixed_monthly":
        base = teacherAway(teacher, month) ? 0 : amount;
        break;
      case "room_rent":
        base = collections - amount * sessions.length;
        break;
    }
  }
  return {
    sessionsHeld: sessions.length,
    presentStudents,
    collections,
    rule,
    base,
    classes,
    sessions: [...sessions].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)),
  };
}

/** Months with something to pay or settle, up to the current month, oldest first. */
export function activityMonths(state: PayState, teacherId: string): string[] {
  const teacher = state.teachers.find((t) => t.id === teacherId);
  const current = monthOf(state.today);
  const out = new Set<string>();
  for (const s of state.sessions)
    if (s.teacherId === teacherId && s.status === "approved") out.add(monthOf(s.date));
  // Class-months with collections in which the teacher gets a share.
  const classMonths = new Set<string>();
  for (const e of state.entries) {
    if (!e.classId) continue;
    const { type } = effect(state, e);
    if (type === "payment" || type === "refund") classMonths.add(`${e.classId}|${monthOf(e.date)}`);
  }
  for (const key of classMonths) {
    const [classId, month] = key.split("|") as [string, string];
    const taught = state.sessions.filter(
      (s) => s.classId === classId && s.status === "approved" && inMonth(s.date, month),
    );
    if (
      taught.length === 0
        ? classMonthTeacher(state, classId, month) === teacherId
        : taught.some((s) => s.teacherId === teacherId)
    )
      out.add(month);
  }
  for (const e of state.entries) {
    if (e.teacherId !== teacherId) continue;
    if ((e.type === "teacher_adjustment" || e.type === "teacher_payout") && e.payoutMonth)
      out.add(e.payoutMonth);
    if (e.type === "teacher_payout" && e.payoutKind === "advance") out.add(monthOf(e.date));
  }
  const fixed = state.rules
    .filter((r) => r.teacherId === teacherId && r.kind === "fixed_monthly")
    .map((r) => r.from)
    .sort()[0];
  if (fixed)
    for (let m = monthOf(fixed); m <= current; m = addMonth(m))
      if (!teacherAway(teacher, m) && ruleInForce(state, teacherId, m)?.kind === "fixed_monthly")
        out.add(m);
  for (const s of state.statements) if (s.teacherId === teacherId) out.add(s.month);
  return [...out].filter((m) => m <= current).sort();
}

export function lastApproved(state: PayState, teacherId: string): string | null {
  const months = state.statements.filter((s) => s.teacherId === teacherId).map((s) => s.month);
  return months.length ? months.sort().at(-1)! : null;
}

/** Advances (net of reversals) not yet deducted by an approved statement; negative gives back. */
export function advancePool(state: PayState, teacherId: string): number {
  let pool = 0;
  for (const e of state.entries) {
    const { o, value } = effect(state, e);
    if (o.teacherId === teacherId && o.type === "teacher_payout" && o.payoutKind === "advance")
      pool += value;
  }
  for (const s of state.statements) if (s.teacherId === teacherId) pool -= s.advanceDeducted;
  return pool;
}

export function adjustmentsOf(state: PayState, teacherId: string, month: string) {
  let bonuses = 0;
  let deductions = 0;
  for (const e of state.entries) {
    const { o, value } = effect(state, e);
    if (o.teacherId !== teacherId || o.type !== "teacher_adjustment" || o.payoutMonth !== month)
      continue;
    if (o.adjustmentKind === "bonus") bonuses += value;
    else deductions += value;
  }
  return { bonuses, deductions };
}

export function monthPayouts(state: PayState, teacherId: string, month: string): number {
  let total = 0;
  for (const e of state.entries) {
    const { o, value } = effect(state, e);
    if (
      o.teacherId === teacherId &&
      o.type === "teacher_payout" &&
      (o.payoutKind ?? "payout") === "payout" &&
      o.payoutMonth === month
    )
      total += value;
  }
  return total;
}

/** The month the next statement belongs to, its late changes and the advance pool. */
export function carryOf(state: PayState, teacherId: string, forMonth?: string) {
  const last = lastApproved(state, teacherId);
  const months = activityMonths(state, teacherId);
  const approved = new Set(
    state.statements.filter((s) => s.teacherId === teacherId).map((s) => s.month),
  );
  let month: string | null =
    forMonth ?? months.find((m) => (last === null || m > last) && !approved.has(m)) ?? null;
  let live = 0;
  for (const m of months)
    if (month === null || m < month) live += payLive(state, teacherId, m).base;
  const taken = state.statements
    .filter((s) => s.teacherId === teacherId)
    .reduce((a, s) => a + s.base + s.late, 0);
  const late = live - taken;
  const pool = advancePool(state, teacherId);
  if (month === null && last !== null && (late !== 0 || pool !== 0)) month = addMonth(last);
  return { month, late, pool };
}

/**
 * The earlier months whose changes a statement for `month` settles. What a month was last settled at is its `now` in
 * the latest statement that listed it, else its approved base; it is listed while it gives something else now. The
 * lines' now − approved − carried add up to the statement's late changes.
 */
export function lateLinesOf(state: PayState, teacherId: string, month: string): PayLateLine[] {
  const mine = state.statements
    .filter((s) => s.teacherId === teacherId)
    .sort((a, b) => a.month.localeCompare(b.month));
  const settled = new Map<string, number>();
  for (const s of mine) for (const l of s.lateLines) settled.set(l.month, l.now);
  // A month listed before may have nothing left to pay now, and so no activity.
  const months = new Set([...activityMonths(state, teacherId), ...settled.keys()]);
  return [...months]
    .filter((m) => m < month)
    .sort()
    .flatMap((m) => {
      const approved = mine.find((s) => s.month === m)?.base ?? 0;
      const last = settled.get(m) ?? approved;
      const now = payLive(state, teacherId, m).base;
      return now === last ? [] : [{ month: m, approved, carried: last - approved, now }];
    });
}

export const advanceDeduction = (pool: number, due: number) =>
  pool < 0 ? pool : Math.min(pool, Math.max(due, 0));

/** One row per month: approved months (frozen) and open months after the latest approval. */
export function payMonths(state: PayState, teacherId: string): PayMonthRow[] {
  const last = lastApproved(state, teacherId);
  const carry = carryOf(state, teacherId);
  const months = new Set(
    activityMonths(state, teacherId).filter(
      (m) =>
        last === null ||
        m > last ||
        state.statements.some((s) => s.teacherId === teacherId && s.month === m),
    ),
  );
  if (carry.month) months.add(carry.month);
  return [...months].sort().map((month) => {
    const payouts = monthPayouts(state, teacherId, month);
    const st = state.statements.find((s) => s.teacherId === teacherId && s.month === month);
    let figures: PayFigures;
    if (st) {
      figures = st;
    } else {
      const live = payLive(state, teacherId, month);
      const adj = adjustmentsOf(state, teacherId, month);
      const late = month === carry.month ? carry.late : 0;
      const due = live.base + late + adj.bonuses - adj.deductions;
      figures = {
        sessionsHeld: live.sessionsHeld,
        presentStudents: live.presentStudents,
        collections: live.collections,
        payKind: live.rule?.kind ?? null,
        payAmount: live.rule?.amount ?? null,
        payPercent: live.rule?.percent ?? null,
        base: live.base,
        late,
        bonuses: adj.bonuses,
        deductions: adj.deductions,
        due,
        advanceDeducted: month === carry.month ? advanceDeduction(carry.pool, due) : 0,
      };
    }
    const paid = figures.advanceDeducted + payouts;
    return {
      sessionsHeld: figures.sessionsHeld,
      presentStudents: figures.presentStudents,
      collections: figures.collections,
      payKind: figures.payKind,
      payAmount: figures.payAmount,
      payPercent: figures.payPercent,
      base: figures.base,
      late: figures.late,
      bonuses: figures.bonuses,
      deductions: figures.deductions,
      due: figures.due,
      advanceDeducted: figures.advanceDeducted,
      teacherId,
      month,
      status: st ? "approved" : "open",
      payouts,
      paid,
      remaining: figures.due - paid,
      approvedAt: st?.approvedAt ?? null,
      approvedByName: st?.approvedByName ?? null,
    };
  });
}

/* ------------------------------------------------------------------------------------------------------
 * Writes: checks and their effect on the model (the database's guards)
 * ---------------------------------------------------------------------------------------------------- */
/** Approves a month: returns the frozen statement, or throws the refusal the database gives. */
export function approveStatement(
  state: PayState,
  input: {
    id: string;
    teacherId: string;
    month: string;
    expectedDue: number;
    byName?: string;
    at?: string;
  },
): PayStatement {
  const { teacherId } = input;
  const month = monthOf(input.month);
  const teacher = state.teachers.find((t) => t.id === teacherId);
  if (!teacher) throw new PayError("42501", "Teacher not found");
  if (state.statements.some((s) => s.teacherId === teacherId && s.month === month))
    throw new PayError("55000", "This month is already approved");
  if (lastDayOf(month) >= state.today) throw new PayError("22023", "This month has not ended yet");
  const last = lastApproved(state, teacherId);
  if (last !== null && month <= last)
    throw new PayError("55000", `Pay up to ${last.slice(0, 7)} is already approved`);
  const earlier = activityMonths(state, teacherId).find(
    (m) => m < month && (last === null || m > last),
  );
  if (earlier) throw new PayError("55000", `Approve ${earlier.slice(0, 7)} first`);
  const live = payLive(state, teacherId, month);
  const carry = carryOf(state, teacherId, month);
  const adj = adjustmentsOf(state, teacherId, month);
  const due = live.base + carry.late + adj.bonuses - adj.deductions;
  if (input.expectedDue !== due)
    throw new PayError("40001", "The statement changed since it was opened; review it again");
  return {
    id: input.id,
    teacherId,
    month,
    branchId: teacher.branchId,
    sessionsHeld: live.sessionsHeld,
    presentStudents: live.presentStudents,
    collections: live.collections,
    payKind: live.rule?.kind ?? null,
    payAmount: live.rule?.amount ?? null,
    payPercent: live.rule?.percent ?? null,
    base: live.base,
    late: carry.late,
    bonuses: adj.bonuses,
    deductions: adj.deductions,
    due,
    advanceDeducted: advanceDeduction(carry.pool, due),
    approvedAt: input.at ?? new Date().toISOString(),
    approvedByName: input.byName ?? "",
    lateLines: lateLinesOf(state, teacherId, month),
  };
}

/** A bonus or deduction for a month: refused for a closed or future month. */
export function checkAdjustment(
  state: PayState,
  a: { teacherId: string; month: string; kind: string; amount: number; reason: string },
) {
  if (a.kind !== "bonus" && a.kind !== "deduction")
    throw new PayError("22023", "Unknown adjustment");
  if (!Number.isInteger(a.amount) || a.amount <= 0)
    throw new PayError("22023", "Amount must be greater than zero");
  if (!a.reason.trim()) throw new PayError("22023", "A reason is required");
  const last = lastApproved(state, a.teacherId);
  const month = monthOf(a.month);
  if (last !== null && month <= last)
    throw new PayError(
      "55000",
      `Pay up to ${last.slice(0, 7)} is approved; record this for a later month`,
    );
  if (month > monthOf(state.today))
    throw new PayError("22023", "An adjustment cannot be for a future month");
}

/** A payout settles an approved month and never exceeds what remains; an advance needs a reason. */
export function checkPayout(
  state: PayState,
  p: {
    teacherId: string;
    kind: string;
    amount: number;
    date: string;
    month?: string | null;
    reason?: string | null;
  },
) {
  if (p.kind !== "payout" && p.kind !== "advance")
    throw new PayError("22023", "Unknown payout kind");
  if (!Number.isInteger(p.amount) || p.amount <= 0)
    throw new PayError("22023", "Amount must be greater than zero");
  if (p.kind === "payout" && !p.month)
    throw new PayError("22023", "Choose the month this payout settles");
  if (p.kind === "advance" && !(p.reason ?? "").trim())
    throw new PayError("22023", "A reason is required");
  if (p.date > state.today) throw new PayError("22023", "An entry cannot be dated in the future");
  if (p.kind === "payout") {
    const month = monthOf(p.month!);
    const st = state.statements.find((s) => s.teacherId === p.teacherId && s.month === month);
    if (!st)
      throw new PayError(
        "55000",
        "Approve this month's statement first; before approval, record an advance",
      );
    const remaining = st.due - st.advanceDeducted - monthPayouts(state, p.teacherId, month);
    if (p.amount > remaining)
      throw new PayError("22023", "This is more than what remains for this month");
  }
}

/** Reversing an adjustment of an approved month is refused; anything else follows the ledger's own rules. */
export function checkReversal(state: PayState, entryId: string) {
  const o = state.entries.find((e) => e.id === entryId);
  if (!o) throw new PayError("42501", "The entry to reverse was not found");
  if (state.entries.some((e) => e.reverses === entryId))
    throw new PayError("22023", "This entry is already reversed");
  if (o.type === "teacher_adjustment" && o.teacherId && o.payoutMonth) {
    const last = lastApproved(state, o.teacherId);
    if (last !== null && o.payoutMonth <= last)
      throw new PayError(
        "55000",
        "This adjustment belongs to an approved month; record the opposite adjustment in the open month",
      );
  }
}

/** A new pay-rule version: never inside a closed month, and (after the first) never before this month. */
export function checkRuleVersion(state: PayState, r: { teacherId: string; from: string }) {
  const last = lastApproved(state, r.teacherId);
  if (last !== null && r.from <= lastDayOf(last))
    throw new PayError(
      "55000",
      `Pay up to ${last.slice(0, 7)} is approved; the new rule can start from ${addMonth(last)}`,
    );
  const first = !state.rules.some((x) => x.teacherId === r.teacherId);
  if (!first && r.from < monthOf(state.today))
    throw new PayError("22023", "A new pay rule cannot start before this month");
}
export const nextRuleVersion = (state: PayState, teacherId: string) =>
  state.rules.filter((r) => r.teacherId === teacherId).reduce((a, r) => Math.max(a, r.version), 0) +
  1;

/* ------------------------------------------------------------------------------------------------------
 * Owner's monthly report
 * ---------------------------------------------------------------------------------------------------- */
export interface OwnerReportRow {
  rowKind: "branch" | "none" | "total";
  branchId: string | null;
  branchName: string | null;
  billed: number;
  discounts: number;
  collected: number;
  unassigned: number;
  outstanding: number;
  prepaid: number;
  owingStudents: number;
  teacherDues: number;
  payouts: number;
  net: number;
}

export function ownerMonthlyReport(state: PayState, month: string): OwnerReportRow[] {
  const m = monthOf(month);
  const end = lastDayOf(m);
  const branchOfTeacher = new Map(state.teachers.map((t) => [t.id, t.branchId]));
  const dues: { branchId: string | null; due: number }[] = [];
  for (const t of state.teachers)
    for (const r of payMonths(state, t.id))
      if (r.month === m) dues.push({ branchId: t.branchId, due: r.due });
  const pays: { branchId: string | null; amount: number }[] = [];
  for (const e of state.entries) {
    const { o, value } = effect(state, e);
    if (o.type === "teacher_payout" && inMonth(e.date, m) && o.teacherId)
      pays.push({ branchId: branchOfTeacher.get(o.teacherId) ?? null, amount: value });
  }
  const row = (kind: OwnerReportRow["rowKind"], b: PayBranch | null): OwnerReportRow => {
    const inScope = (branchId: string | null) =>
      kind === "total" || (kind === "none" ? branchId === null : branchId === b?.id);
    let billed = 0;
    let discounts = 0;
    let collected = 0;
    let unassigned = 0;
    const balances = new Map<string, number>();
    if (kind !== "none")
      for (const e of state.entries) {
        if (e.date > end || !inScope(e.branchId)) continue;
        const { type, value } = effect(state, e);
        const thisMonth = e.date >= m;
        if (thisMonth && type === "invoice") billed += value;
        if (thisMonth && type === "discount") discounts += value;
        if (thisMonth && (type === "payment" || type === "refund")) {
          const v = type === "payment" ? value : -value;
          collected += v;
          if (!e.classId && e.studentId) unassigned += v;
        }
        if (e.studentId) {
          const sign =
            type === "invoice" || type === "refund"
              ? 1
              : type === "payment" || type === "discount"
                ? -1
                : 0;
          balances.set(e.studentId, (balances.get(e.studentId) ?? 0) + sign * value);
        }
      }
    let outstanding = 0;
    let prepaid = 0;
    let owingStudents = 0;
    for (const bal of balances.values()) {
      if (bal > 0) {
        outstanding += bal;
        owingStudents += 1;
      } else prepaid -= bal;
    }
    const teacherDues = dues.filter((d) => inScope(d.branchId)).reduce((a, d) => a + d.due, 0);
    const payouts = pays.filter((p) => inScope(p.branchId)).reduce((a, p) => a + p.amount, 0);
    return {
      rowKind: kind,
      branchId: b?.id ?? null,
      branchName: b?.name ?? null,
      billed,
      discounts,
      collected,
      unassigned,
      outstanding,
      prepaid,
      owingStudents,
      teacherDues,
      payouts,
      net: collected - teacherDues,
    };
  };
  const rows = state.branches.map((b) => row("branch", b));
  const none = row("none", null);
  if (dues.some((d) => d.branchId === null) || none.payouts !== 0) rows.push(none);
  rows.push(row("total", null));
  return rows;
}
