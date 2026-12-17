/**
 * Markezly money engine: every money and attendance calculation, as pure functions over ledger entries.
 *
 * Real centers: the database is the source of truth (the views in migration 20261128130000 and the posting
 * functions in 20261128120000); these functions only preview a change before it is saved, and are tested against
 * the same cases as the SQL. The Demo Center and /demo run entirely on them, in the browser.
 *
 * Sections: ledger and period metrics · billing rules and attendance posting · teacher pay · reconciliation.
 * All amounts are integer piastres (src/lib/money.ts).
 */
import type { ClassItem, Teacher } from "./data";

/* ======================================================================================================
 * Ledger
 * ==================================================================================================== */
/**
 * Definitions (all amounts in integer piastres; filtered by period + the entry's branch). They are the database's
 * (views in migration 20261128130000, finance_summaries in 20261129100000), and src/test/engine-sql-parity.test.ts
 * proves both give the same figures for the demo ledger:
 * - Effective date: every entry counts on its own business date, and a reversal subtracts the original's effect
 *   on the reversal's own date. A closed period never changes after the fact.
 * - Billed revenue (gross): invoices dated in the period, net of invoice reversals dated in it.
 * - Discounts, gross collections (payments), refunds: the same rule for their own type.
 * - Net billed = billed − discounts. Net collections = gross collections − refunds.
 * - Reversed: reversals dated in the period (amount and count). Already netted out of the figures above.
 * - Student balance (as of a date): invoices − discounts − payments + refunds, each net of its reversals, dated
 *   on or before that date. Positive = owes (outstanding receivable). Negative = prepaid credit.
 * - Outstanding receivables: sum of positive balances as of period end. Prepaid: sum of negative ones, shown positive.
 */
export const METHODS = ["Cash", "InstaPay", "Fawry", "Bank transfer", "Wallet"] as const;
export type Method = (typeof METHODS)[number];
/** PackageUse consumes one prepaid session; it has no money effect (amount 0). */
export type EntryType = "Charge" | "Payment" | "Refund" | "Discount" | "Reversal" | "PackageUse";

export interface LedgerEntry {
  id: string;
  type: EntryType;
  studentId: string;
  classId?: string | undefined;
  branch: string;
  /** Business date, YYYY-MM-DD. */
  date: string;
  /** Integer piastres, always positive; the type decides the direction. */
  amount: number;
  method?: Method | undefined;
  reference?: string | undefined;
  note?: string | undefined;
  enteredBy: string;
  /** ISO timestamp of when it was entered. */
  enteredAt: string;
  /** Reversal → the entry it cancels. */
  reversesId?: string | undefined;
  /** On a Reversal: the type of the entry it cancels (its effect is the opposite of that entry's). */
  reversesType?: EntryType | undefined;
  /** Replacement payment → the entry it corrects. */
  replacesId?: string | undefined;
  reason?: string | undefined;
  /** Attendance session this entry was posted from. */
  sessionId?: string | undefined;
  /** On a Charge: number of prepaid sessions bought. */
  packageSessions?: number | undefined;
  /** On a Charge: a session charged at the package's per-session price (package used up). */
  packageOverage?: boolean | undefined;
}

export interface Filter {
  from: string;
  to: string;
  branch: string | "all";
}
export type DisplayStatus = "Completed" | "Reversed";

export const reversedIds = (entries: LedgerEntry[]) =>
  new Set(entries.filter((e) => e.type === "Reversal" && e.reversesId).map((e) => e.reversesId!));

export function displayStatus(e: LedgerEntry, reversed: Set<string>): DisplayStatus {
  return reversed.has(e.id) ? "Reversed" : "Completed";
}

type Originals = Map<string, LedgerEntry>;
/**
 * The money kind an entry affects, its sign and its method. A reversal affects its original's kind with sign −1
 * and keeps the original's method (as the database copies it onto the reversal).
 */
export function effectOf(e: LedgerEntry, originals: Originals) {
  if (e.type !== "Reversal") return { kind: e.type, sign: 1 as const, method: e.method };
  const o = e.reversesId ? originals.get(e.reversesId) : undefined;
  return {
    kind: e.reversesType ?? o?.type ?? ("PackageUse" as EntryType),
    sign: -1 as const,
    method: e.method ?? o?.method,
  };
}
const typesById = (entries: LedgerEntry[]): Originals => new Map(entries.map((e) => [e.id, e]));
/** Effect on the student's balance: + owes more, − owes less. */
const BALANCE_SIGN: Partial<Record<EntryType, 1 | -1>> = {
  Charge: 1,
  Refund: 1,
  Payment: -1,
  Discount: -1,
};

const inBranch = (e: LedgerEntry, branch: Filter["branch"]) =>
  branch === "all" || e.branch === branch;
const inRange = (e: LedgerEntry, f: Filter) =>
  e.date >= f.from && e.date <= f.to && inBranch(e, f.branch);

/** Signed amount of every entry in the window whose effect is `kind`, e.g. payments net of their reversals. */
function signedSum(
  entries: LedgerEntry[],
  types: Originals,
  f: Filter,
  kind: EntryType,
  extra: (e: LedgerEntry, effect: ReturnType<typeof effectOf>) => boolean = () => true,
) {
  let total = 0;
  for (const e of entries) {
    if (!inRange(e, f)) continue;
    const x = effectOf(e, types);
    if (x.kind === kind && extra(e, x)) total += x.sign * e.amount;
  }
  return total;
}

export function balancesAsOf(
  entries: LedgerEntry[],
  asOf: string,
  branch: Filter["branch"] = "all",
) {
  const types = typesById(entries);
  const map = new Map<string, number>();
  for (const e of entries) {
    if (e.date > asOf || !inBranch(e, branch)) continue;
    const x = effectOf(e, types);
    const s = BALANCE_SIGN[x.kind];
    if (!s) continue;
    map.set(e.studentId, (map.get(e.studentId) ?? 0) + s * x.sign * e.amount);
  }
  return map;
}

export interface Metrics {
  billed: number;
  discounts: number;
  netBilled: number;
  grossCollections: number;
  refunds: number;
  netCollections: number;
  reversed: number;
  reversedCount: number;
  outstanding: number;
  prepaid: number;
  studentsOwing: number;
  /** Payments by method, net of their reversals; count = payment entries dated in the period. */
  byMethod: { method: Method; amount: number; count: number }[];
  refundsByMethod: { method: Method; amount: number }[];
}

export function computeMetrics(entries: LedgerEntry[], f: Filter): Metrics {
  const types = typesById(entries);
  const of = (kind: EntryType, extra?: Parameters<typeof signedSum>[4]) =>
    signedSum(entries, types, f, kind, extra);
  const billed = of("Charge");
  const discounts = of("Discount");
  const grossCollections = of("Payment");
  const refunds = of("Refund");
  const reversals = entries.filter(
    (e) => e.type === "Reversal" && inRange(e, f) && effectOf(e, types).kind !== "PackageUse",
  );
  const balances = balancesAsOf(entries, f.to, f.branch);
  let outstanding = 0,
    prepaid = 0,
    studentsOwing = 0;
  for (const b of balances.values()) {
    if (b > 0) {
      outstanding += b;
      studentsOwing++;
    } else prepaid -= b;
  }
  return {
    billed,
    discounts,
    netBilled: billed - discounts,
    grossCollections,
    refunds,
    netCollections: grossCollections - refunds,
    reversed: reversals.reduce((s, e) => s + e.amount, 0),
    reversedCount: reversals.length,
    outstanding,
    prepaid,
    studentsOwing,
    byMethod: METHODS.map((m) => ({
      method: m,
      amount: of("Payment", (_e, x) => x.method === m),
      count: entries.filter((e) => e.type === "Payment" && e.method === m && inRange(e, f)).length,
    })),
    refundsByMethod: METHODS.map((m) => ({
      method: m,
      amount: of("Refund", (_e, x) => x.method === m),
    })),
  };
}

/** Gross collections attributed to a set of classes (used for % teacher payouts), net of reversals. */
export function collectionsForClasses(entries: LedgerEntry[], f: Filter, classIds: Set<string>) {
  return signedSum(entries, typesById(entries), f, "Payment", (e) =>
    Boolean(e.classId && classIds.has(e.classId)),
  );
}

export function billedByClass(entries: LedgerEntry[], f: Filter) {
  const types = typesById(entries);
  const map = new Map<string, number>();
  for (const e of entries) {
    if (!e.classId || !inRange(e, f)) continue;
    const x = effectOf(e, types);
    if (x.kind !== "Charge") continue;
    map.set(e.classId, (map.get(e.classId) ?? 0) + x.sign * e.amount);
  }
  return map;
}

/* ---------- periods ---------- */
export const monthEnd = (ym: string) => {
  const [y, m] = ym.split("-").map(Number) as [number, number];
  return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`;
};
export const prevMonth = (ym: string) => {
  const [y, m] = ym.split("-").map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
};

/** Period window; a current month runs to `today` (month to date). */
export function periodFilter(ym: string, branch: Filter["branch"], today: string): Filter {
  const end = monthEnd(ym);
  return { from: `${ym}-01`, to: end < today ? end : today, branch };
}

/** Comparison window: same number of days in the previous month. */
export function comparisonFilter(current: Filter): Filter {
  const ym = current.from.slice(0, 7);
  const pm = prevMonth(ym);
  const day = current.to.slice(8, 10);
  const pEnd = monthEnd(pm);
  const to = `${pm}-${day}` < pEnd ? `${pm}-${day}` : pEnd;
  return { from: `${pm}-01`, to, branch: current.branch };
}

/* ---------- writes (append-only) ---------- */
export function nextId(entries: LedgerEntry[], prefix: "TX-" | "INV-") {
  const max = entries.reduce(
    (m, e) => (e.id.startsWith(prefix) ? Math.max(m, Number(e.id.slice(prefix.length)) || 0) : m),
    0,
  );
  return `${prefix}${max + 1}`;
}
export const nextTxnId = (entries: LedgerEntry[]) => nextId(entries, "TX-");

export type NewPayment = Omit<LedgerEntry, "id" | "type" | "enteredAt"> & { type?: "Payment" };

export function appendPayment(
  entries: LedgerEntry[],
  p: NewPayment,
  now = new Date().toISOString(),
) {
  if (!(p.amount > 0)) throw new Error("Amount must be greater than zero");
  const entry: LedgerEntry = { ...p, type: "Payment", id: nextTxnId(entries), enteredAt: now };
  return { entries: [...entries, entry], entry };
}

export type NewExtraCharge = {
  studentId: string;
  classId?: string | undefined;
  branch: string;
  date: string;
  /** Unit price in piastres. */
  price: number;
  quantity: number;
  name: string;
  enteredBy: string;
};

/** Charges an extra (booklet, exam fee, registration fee): one Charge of price × quantity. Mirrors charge_extra(). */
export function chargeExtra(
  entries: LedgerEntry[],
  x: NewExtraCharge,
  now = new Date().toISOString(),
) {
  if (!Number.isInteger(x.quantity) || x.quantity < 1 || x.quantity > 20)
    throw new Error("Quantity must be between 1 and 20");
  if (!(x.price > 0)) throw new Error("Amount must be greater than zero");
  const created: LedgerEntry = {
    id: nextId(entries, "INV-"),
    type: "Charge",
    studentId: x.studentId,
    classId: x.classId,
    branch: x.branch,
    date: x.date,
    amount: x.price * x.quantity,
    note: x.quantity > 1 ? `${x.name} × ${x.quantity}` : x.name,
    enteredBy: x.enteredBy,
    enteredAt: now,
  };
  return { entries: [...entries, created], created };
}

/**
 * Correct an entry without editing it: append a Reversal (with reason) and optionally a replacement with the
 * corrected amount, both dated `opts.date` (today). Mirrors correct_entry() in SQL.
 */
export function correctEntry(
  entries: LedgerEntry[],
  id: string,
  opts: { reason: string; by: string; date: string; correctedAmount?: number },
  now = new Date().toISOString(),
) {
  const original = entries.find((e) => e.id === id);
  if (!original) throw new Error("Transaction not found");
  if (original.type === "Charge" || original.type === "Reversal" || original.type === "PackageUse")
    throw new Error("This entry cannot be corrected here");
  if (reversedIds(entries).has(id)) throw new Error("Already reversed");
  if (!opts.reason.trim()) throw new Error("A reason is required");
  let next = [...entries];
  const reversal: LedgerEntry = {
    id: nextTxnId(next),
    type: "Reversal",
    studentId: original.studentId,
    classId: original.classId,
    branch: original.branch,
    date: opts.date,
    amount: original.amount,
    method: original.method,
    enteredBy: opts.by,
    enteredAt: now,
    reversesId: id,
    reversesType: original.type,
    reason: opts.reason.trim(),
  };
  next.push(reversal);
  let replacement: LedgerEntry | undefined;
  if (opts.correctedAmount && opts.correctedAmount > 0) {
    replacement = {
      ...original,
      id: nextTxnId(next),
      // Dated today like the reversal (as correct_entry in SQL), so the original's period does not change.
      date: opts.date,
      amount: opts.correctedAmount,
      enteredBy: opts.by,
      enteredAt: now,
      replacesId: id,
      reason: opts.reason.trim(),
      note: `Corrects ${id}${original.note ? ` · ${original.note}` : ""}`,
    };
    next = [...next, replacement];
  }
  return { entries: next, reversal, replacement };
}

/* ======================================================================================================
 * Billing rules and attendance → ledger posting
 * ==================================================================================================== */
/**
 * Billing rules and attendance → ledger posting.
 *
 * How each attendance status bills, per rule:
 * | Rule          | Present            | Absent                              | Excused   | Unmarked  |
 * |---------------|--------------------|-------------------------------------|-----------|-----------|
 * | Monthly fee   | no session charge  | no session charge                   | none      | none      |
 * | Per session   | charge the rate    | charge only if "charge no-shows"    | none      | none      |
 * | Package       | use 1 session      | use 1 only if "count no-shows"      | none      | none      |
 * Package with 0 sessions left: a billable status is charged at the package's per-session price
 * (packageSessionPiastres), so every run of n such sessions adds up exactly to the package price.
 * All amounts are integer piastres (src/lib/money.ts).
 * Unmarked never creates a charge, before or after finalization.
 */

export type BillingRule =
  | { kind: "monthly"; fee: number }
  | { kind: "per_session"; rate: number; chargeNoShow: boolean }
  | { kind: "package"; sessions: number; price: number; countNoShow: boolean }
  /** A term fee paid in `installments` monthly parts from the enrollment's start; attendance bills nothing. */
  | { kind: "term"; price: number; installments: number };

export type AttendanceStatus = "Present" | "Absent" | "Excused";
export type Mark = AttendanceStatus | undefined;

export type OutcomeCode =
  | "unmarked"
  | "monthly"
  | "term"
  | "excused"
  | "absent_free"
  | "charge"
  | "no_show_charge"
  | "package_use"
  | "package_exhausted";
export type Outcome =
  | { kind: "none"; code: OutcomeCode }
  | { kind: "charge"; code: OutcomeCode; amount: number }
  | { kind: "package_use"; code: OutcomeCode };

/**
 * The k-th (0-based) session charged at a package's per-session price: floor(price / n) piastres, and every n-th
 * takes the remainder, so n of them add up exactly to the package price. Mirrors package_session_piastres() in SQL.
 */
export function packageSessionPiastres(price: number, sessions: number, index: number) {
  const base = Math.floor(price / sessions);
  return index % sessions === sessions - 1 ? price - base * (sessions - 1) : base;
}

export function sessionOutcome(
  rule: BillingRule,
  status: Mark,
  packageRemaining: number,
  /** Sessions already charged at the package's per-session price (live), for the remainder rule. */
  overageCount = 0,
): Outcome {
  if (!status) return { kind: "none", code: "unmarked" };
  if (rule.kind === "monthly") return { kind: "none", code: "monthly" };
  if (rule.kind === "term") return { kind: "none", code: "term" };
  if (status === "Excused") return { kind: "none", code: "excused" };
  if (rule.kind === "per_session") {
    if (status === "Present") return { kind: "charge", code: "charge", amount: rule.rate };
    return rule.chargeNoShow
      ? { kind: "charge", code: "no_show_charge", amount: rule.rate }
      : { kind: "none", code: "absent_free" };
  }
  const billable = status === "Present" || rule.countNoShow;
  if (!billable) return { kind: "none", code: "absent_free" };
  if (packageRemaining > 0) return { kind: "package_use", code: "package_use" };
  return {
    kind: "charge",
    code: "package_exhausted",
    amount: packageSessionPiastres(rule.price, rule.sessions, overageCount),
  };
}

/* ---------- term fees in installments (SQL: term_installment_piastres, post_due_installments) ---------- */

/** "YYYY-MM-DD" plus n months, clamped to the last day of the target month (as PostgreSQL's date + interval). */
export function addMonths(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const idx = y * 12 + (m - 1) + n;
  const ty = Math.floor(idx / 12);
  const tm = (idx % 12) + 1;
  const last = new Date(Date.UTC(ty, tm, 0)).getUTCDate();
  return `${ty}-${String(tm).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

/**
 * Installment k (1-based) of a term fee: floor(price / n) piastres, and the last takes the remainder, so the n
 * installments add up exactly to the price. Mirrors term_installment_piastres() in SQL.
 */
export function termInstallmentPiastres(price: number, installments: number, k: number) {
  const base = Math.floor(price / installments);
  return k === installments ? price - base * (installments - 1) : base;
}

export type Installment = { no: number; due: string; amount: number };

/** Every installment of a term rule for an enrollment starting on `startedOn`: k is due k − 1 months later. */
export function termSchedule(rule: BillingRule, startedOn: string): Installment[] {
  if (rule.kind !== "term") return [];
  return Array.from({ length: rule.installments }, (_, i) => ({
    no: i + 1,
    due: addMonths(startedOn, i),
    amount: termInstallmentPiastres(rule.price, rule.installments, i + 1),
  }));
}

/** Installments due on or before `today` that are not posted yet (`posted`: their numbers). */
export function dueInstallments(
  rule: BillingRule,
  startedOn: string,
  today: string,
  posted: number[],
): Installment[] {
  const done = new Set(posted);
  return termSchedule(rule, startedOn).filter((x) => x.due <= today && !done.has(x.no));
}

/* ---------- Door Mode: what the student owes at the door (src/routes/_console.door.tsx) ---------- */

export type DoorStatusKind = "paid" | "due" | "overdue" | "makeup" | "not_enrolled";
export interface DoorStatusInput {
  /** The rule the session bills by: the class's (or the student's own enrollment's, for a make-up). */
  rule: BillingRule | null;
  /** Current balance in piastres: positive owes, negative is prepaid credit. */
  balance: number;
  /** Prepaid sessions left in this class (packages). */
  packageLeft: number;
  /** Enrolled in the session's class (false: a make-up against their own class, or not enrolled anywhere). */
  enrolledHere: boolean;
}
export interface DoorStatus {
  kind: DoorStatusKind;
  /** What attending today adds (per session: the rate; a used-up package: the per-session price). */
  today: number;
  /** Owed from before today. */
  owedBefore: number;
  /** Prepaid credit, shown beside the suggestion. */
  credit: number;
  /** The amount the card pre-fills. */
  suggested: number;
  /** Overdue: how many sessions, months or installments the arrears cover. */
  periods?: number | undefined;
}

/** The amount one billing period is worth for a rule (used to tell "due" from "overdue"). */
function periodAmount(rule: BillingRule) {
  switch (rule.kind) {
    case "per_session":
      return rule.rate;
    case "monthly":
      return rule.fee;
    case "package":
      return rule.price;
    case "term":
      return termInstallmentPiastres(rule.price, rule.installments, 1);
  }
}

/**
 * The card at the door. Per session never shows paid: the session is charged when it is approved, so until then the
 * card suggests the session price (plus any arrears), and prepaid credit is shown beside it, not netted.
 * Monthly and term fees are already invoiced, so attending adds nothing today; a package adds the per-session price
 * only when it is used up.
 */
export function doorStatus(i: DoorStatusInput): DoorStatus {
  if (!i.rule) return { kind: "not_enrolled", today: 0, owedBefore: 0, credit: 0, suggested: 0 };
  const rule = i.rule;
  const owedBefore = Math.max(i.balance, 0);
  const credit = Math.max(-i.balance, 0);
  const today =
    rule.kind === "per_session"
      ? rule.rate
      : rule.kind === "package" && i.packageLeft <= 0
        ? packageSessionPiastres(rule.price, rule.sessions, 0)
        : 0;
  const period = periodAmount(rule);
  const periods = (amount: number) => (period > 0 ? Math.ceil(amount / period) : undefined);
  let out: DoorStatus;
  if (rule.kind === "per_session") {
    out =
      owedBefore > 0
        ? {
            kind: "overdue",
            today,
            owedBefore,
            credit,
            suggested: owedBefore + today,
            periods: periods(owedBefore),
          }
        : { kind: "due", today, owedBefore, credit, suggested: today };
  } else {
    const net = i.balance + today;
    if (net <= 0) out = { kind: "paid", today, owedBefore, credit, suggested: 0 };
    else if (owedBefore <= period) out = { kind: "due", today, owedBefore, credit, suggested: net };
    else
      out = {
        kind: "overdue",
        today,
        owedBefore,
        credit,
        suggested: net,
        periods: periods(owedBefore),
      };
  }
  return i.enrolledHere || out.kind === "paid" ? out : { ...out, kind: "makeup" };
}

export const sessionIdFor = (classId: string, date: string) => `SES-${classId}-${date}`;

const live = (entries: LedgerEntry[]) => {
  const rev = reversedIds(entries);
  return (e: LedgerEntry) => !rev.has(e.id);
};

export function packageRemaining(entries: LedgerEntry[], studentId: string, classId: string) {
  const ok = live(entries);
  let left = 0;
  for (const e of entries) {
    if (e.studentId !== studentId || e.classId !== classId || !ok(e)) continue;
    if (e.type === "Charge" && e.packageSessions) left += e.packageSessions;
    if (e.type === "PackageUse") left -= 1;
  }
  return left;
}

/** Live sessions charged at the package's per-session price for a student in a class. */
export function packageOverageCount(entries: LedgerEntry[], studentId: string, classId: string) {
  const ok = live(entries);
  return entries.filter(
    (e) => e.studentId === studentId && e.classId === classId && e.packageOverage && ok(e),
  ).length;
}

/** The live (non-reversed) ledger entry linked to a student in a session, if any. */
export function linkedEntry(entries: LedgerEntry[], sessionId: string, studentId: string) {
  const ok = live(entries);
  return entries.find(
    (e) =>
      e.sessionId === sessionId &&
      e.studentId === studentId &&
      (e.type === "Charge" || e.type === "PackageUse") &&
      ok(e),
  );
}

export interface SessionInput {
  sessionId: string;
  classId: string;
  date: string;
  branch: string;
  marks: Record<string, Mark>;
  enrollments: { studentId: string; rule: BillingRule }[];
  by: string;
  now: string;
}

function entryFor(
  entries: LedgerEntry[],
  o: Outcome,
  s: Omit<SessionInput, "marks" | "enrollments">,
  studentId: string,
  date: string,
  extra: Partial<LedgerEntry> = {},
): LedgerEntry | null {
  const base = {
    studentId,
    classId: s.classId,
    branch: s.branch,
    date,
    enteredBy: s.by,
    enteredAt: s.now,
    sessionId: s.sessionId,
    ...extra,
  };
  if (o.kind === "charge")
    return {
      ...base,
      id: nextId(entries, "INV-"),
      type: "Charge",
      amount: o.amount,
      ...(o.code === "package_exhausted" ? { packageOverage: true } : {}),
      note:
        extra.note ??
        (o.code === "package_exhausted"
          ? `Session ${s.date} · package used up, unit price`
          : `Session ${s.date}`),
    };
  if (o.kind === "package_use")
    return {
      ...base,
      id: nextId(entries, "TX-"),
      type: "PackageUse",
      amount: 0,
      note: extra.note ?? `Session ${s.date} · 1 package session`,
    };
  return null;
}

/**
 * Post a finalized session: one linked entry per billable student. Idempotent per
 * student (an existing live linked entry is never duplicated).
 */
export function finalizeSession(entries: LedgerEntry[], s: SessionInput) {
  let next = [...entries];
  const created: LedgerEntry[] = [];
  for (const { studentId, rule } of s.enrollments) {
    if (linkedEntry(next, s.sessionId, studentId)) continue;
    const o = sessionOutcome(
      rule,
      s.marks[studentId],
      rule.kind === "package" ? packageRemaining(next, studentId, s.classId) : 0,
      packageOverageCount(next, studentId, s.classId),
    );
    const e = entryFor(next, o, s, studentId, s.date);
    if (e) {
      next = [...next, e];
      created.push(e);
    }
  }
  return { entries: next, created };
}

export interface AmendInput {
  sessionId: string;
  classId: string;
  date: string;
  branch: string;
  studentId: string;
  rule: BillingRule;
  from: Mark;
  to: Mark;
  reason: string;
  by: string;
  now: string;
  today: string;
}

/**
 * Change a mark after finalization. Never edits posted entries: reverses the linked
 * entry (with reason) and posts a new one only when the billing effect changes.
 */
export function amendAttendance(entries: LedgerEntry[], a: AmendInput) {
  if (!a.reason.trim()) throw new Error("A reason is required");
  if (a.from === a.to) throw new Error("Status is unchanged");
  const existing = linkedEntry(entries, a.sessionId, a.studentId);
  const remainingIfReversed =
    a.rule.kind === "package"
      ? packageRemaining(entries, a.studentId, a.classId) +
        (existing?.type === "PackageUse" ? 1 : 0)
      : 0;
  const o = sessionOutcome(
    a.rule,
    a.to,
    remainingIfReversed,
    packageOverageCount(entries, a.studentId, a.classId) - (existing?.packageOverage ? 1 : 0),
  );
  const same = existing
    ? (o.kind === "charge" && existing.type === "Charge" && existing.amount === o.amount) ||
      (o.kind === "package_use" && existing.type === "PackageUse")
    : o.kind === "none";
  if (same) return { entries, reversal: undefined, created: undefined };
  let next = [...entries];
  let reversal: LedgerEntry | undefined;
  if (existing) {
    reversal = {
      id: nextId(next, "TX-"),
      type: "Reversal",
      studentId: a.studentId,
      classId: a.classId,
      branch: a.branch,
      date: a.today,
      amount: existing.amount,
      reversesType: existing.type,
      enteredBy: a.by,
      enteredAt: a.now,
      reversesId: existing.id,
      sessionId: a.sessionId,
      reason: `${a.reason.trim()} (attendance ${a.from ?? "unmarked"} → ${a.to ?? "unmarked"})`,
    };
    next = [...next, reversal];
  }
  const created =
    entryFor(next, o, a, a.studentId, a.today, {
      reason: a.reason.trim(),
      note: `Adjustment · session ${a.date} · ${a.from ?? "unmarked"} → ${a.to ?? "unmarked"}`,
    }) ?? undefined;
  if (created) next = [...next, created];
  return { entries: next, reversal, created };
}

/* ======================================================================================================
 * Teacher pay
 * ==================================================================================================== */
export type CompensationModel =
  | { type: "monthly"; amount: number }
  | { type: "per_session"; amount: number }
  | { type: "per_student"; amount: number }
  | { type: "percentage"; percent: number }
  /** The teacher keeps the collections of their classes; the center keeps `amount` per session taught. */
  | { type: "room_rent"; amount: number };

export interface PayoutInputs {
  sessions: number;
  attendingStudentSessions: number;
  collectedTuition: number;
}

/** Teacher payable for a period in integer piastres (amounts in piastres), rounded once, to the piastre. */
export function teacherPayout(model: CompensationModel, i: PayoutInputs): number {
  switch (model.type) {
    case "monthly":
      return Math.round(model.amount);
    case "per_session":
      return Math.round(model.amount * i.sessions);
    case "per_student":
      return Math.round(model.amount * i.attendingStudentSessions);
    case "percentage":
      return Math.round((model.percent / 100) * i.collectedTuition);
    case "room_rent":
      // Not clamped: a negative payable is rent the teacher owes the center.
      return Math.round(i.collectedTuition - model.amount * i.sessions);
  }
}

/** Positive = student owes; negative = prepaid credit. */
export function studentBalance(
  charges: number,
  payments: number,
  discounts = 0,
  refunds = 0,
): number {
  return charges - discounts - payments + refunds;
}

export function attendanceRate(present: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((present / total) * 1000) / 10;
}

export function pctChange(current: number, previous: number): number {
  if (previous === 0) return 0;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

/** A sample teacher's payable: activity counts from the teacher record, collections from the ledger. */
export const payableOf = (t: Teacher, collected: number) =>
  teacherPayout(t.model, {
    sessions: t.sessions,
    attendingStudentSessions: t.attending,
    collectedTuition: collected,
  });

/**
 * Accrued teacher payables for a window (percentage models use ledger collections for their classes).
 * Only the Demo Center has a teacher catalog; its session and attendance counts are sample figures, so these
 * payables are illustrative there. Customer centers have no teachers yet and therefore no payables.
 */
export function teacherPayables(
  entries: LedgerEntry[],
  f: Filter,
  teachers: Teacher[],
  classes: ClassItem[],
) {
  return teachers
    .filter((t) => f.branch === "all" || t.branch === f.branch)
    .reduce(
      (s, t) =>
        s +
        payableOf(
          t,
          collectionsForClasses(
            entries,
            f,
            new Set(classes.filter((c) => c.teacherId === t.id).map((c) => c.id)),
          ),
        ),
      0,
    );
}

/** Students with an invoice dated in the window (billed_students in finance_summaries). */
export function billedStudents(entries: LedgerEntry[], f: Filter) {
  const ids = new Set<string>();
  for (const e of entries) if (e.type === "Charge" && inRange(e, f)) ids.add(e.studentId);
  return ids.size;
}

/* ======================================================================================================
 * Reconciliation
 * ==================================================================================================== */

/** The overview's reconciliation: collections by method add up to gross collections, to the piastre. */
export const collectionsReconcile = (m: Pick<Metrics, "byMethod" | "grossCollections">) =>
  m.byMethod.reduce((s, x) => s + x.amount, 0) === m.grossCollections;
