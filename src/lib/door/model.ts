/**
 * Door Mode's model of the day, built from one door_snapshot (migration 20261218090000) and updated in place by
 * each check-in, so the card and the counter never wait on the network. Pure functions; no React, no Supabase.
 */
import { doorStatus, type BillingRule, type DoorStatus } from "@/lib/money-engine";
import { ruleFromColumns } from "@/lib/catalog/model";
import type { RuleColumns } from "@/lib/supabase/types";
import type { TodaySession } from "@/lib/schedule";
import { buildIndex, type DoorStudent, type SearchIndex } from "./search";

/* ---------- snapshot as the database returns it ---------- */
type SnapRule = Omit<RuleColumns, "rule_kind"> & { rule_kind: RuleColumns["rule_kind"] };
export type SnapClass = SnapRule & {
  id: string;
  class_code: string;
  name: string;
  branch_id: string;
  branch_name?: string;
  teacher_id?: string | null;
  start_time?: string;
  duration_minutes?: number;
};
export type SnapEnrollment = SnapRule & { id: string; student_id: string; class_id: string };
export type SnapStudent = {
  id: string;
  code: string;
  name: string;
  phone: string;
  parent_phone: string | null;
  grade: string;
  status: string;
  branch_id: string;
};
export type DoorPayment = {
  id: string;
  entry_code: string;
  receipt_no: number | null;
  amount_piastres: number;
  method: string;
  reference: string | null;
  by: string;
  at: string;
  possible_duplicate_of: string | null;
};
export type DoorSnapshot = {
  date: string;
  taken_at: string;
  classes: SnapClass[];
  sessions: { id: string; class_id: string; status: "draft" | "approved" }[];
  all_classes: SnapClass[];
  enrollments: SnapEnrollment[];
  students: SnapStudent[];
  balances: Record<string, number>;
  packages: { student_id: string; class_id: string; remaining: number }[];
  attendance: {
    session_id: string;
    student_id: string;
    status: string;
    checkin_id: string | null;
  }[];
  door_payments: { session_id: string; student_id: string; payment: DoorPayment }[];
};
export type DoorCheckInResult = {
  session_id: string;
  attendance_id: string | null;
  created: boolean | null;
  payment: DoorPayment | null;
  already: DoorPayment | null;
  replayed: boolean;
};
export type ShiftSummary = {
  shift_id: string;
  opened_at: string;
  closed_at: string | null;
  expected_cash_piastres: number;
  by_method: Record<string, number>;
  payments: number;
};

/* ---------- the model ---------- */
export type DoorClass = {
  id: string;
  code: string;
  name: string;
  branchId: string;
  rule: BillingRule;
};
export type DoorSession = TodaySession & { classId: string };
export interface DoorModel {
  date: string;
  takenAt: string;
  students: (DoorStudent & { grade: string; status: string; branchId: string })[];
  studentById: Map<string, DoorModel["students"][number]>;
  index: SearchIndex;
  classes: Map<string, DoorClass>;
  sessions: DoorSession[];
  /** student → active enrollments (own rule override or null). */
  enrollments: Map<string, { id: string; classId: string; rule: BillingRule | null }[]>;
  /** class → students actively enrolled. */
  roster: Map<string, Set<string>>;
  balances: Map<string, number>;
  packages: Map<string, number>;
  /** `${classId}|${studentId}` → attendance status today. */
  marks: Map<string, string>;
  /** `${classId}|${studentId}` → door payments collected today (not reversed). */
  paid: Map<string, DoorPayment[]>;
}

const k = (classId: string, studentId: string) => `${classId}|${studentId}`;

export function buildDoorModel(s: DoorSnapshot): DoorModel {
  const classes = new Map<string, DoorClass>();
  for (const c of s.all_classes)
    classes.set(c.id, {
      id: c.id,
      code: c.class_code,
      name: c.name,
      branchId: c.branch_id,
      rule: ruleFromColumns(c as RuleColumns) ?? { kind: "monthly", fee: 0 },
    });
  const students = s.students.map((x) => ({
    id: x.id,
    code: x.code,
    name: x.name,
    phone: x.phone,
    parentPhone: x.parent_phone,
    grade: x.grade,
    status: x.status,
    branchId: x.branch_id,
  }));
  const enrollments = new Map<
    string,
    { id: string; classId: string; rule: BillingRule | null }[]
  >();
  const roster = new Map<string, Set<string>>();
  for (const e of s.enrollments) {
    const list = enrollments.get(e.student_id) ?? [];
    list.push({ id: e.id, classId: e.class_id, rule: ruleFromColumns(e as RuleColumns) });
    enrollments.set(e.student_id, list);
    const set = roster.get(e.class_id) ?? new Set<string>();
    set.add(e.student_id);
    roster.set(e.class_id, set);
  }
  const sessionClass = new Map(s.sessions.map((x) => [x.id, x.class_id]));
  const marks = new Map<string, string>();
  for (const a of s.attendance) {
    const c = sessionClass.get(a.session_id);
    if (c) marks.set(k(c, a.student_id), a.status);
  }
  const paid = new Map<string, DoorPayment[]>();
  for (const p of s.door_payments) {
    const c = sessionClass.get(p.session_id);
    if (!c) continue;
    paid.set(k(c, p.student_id), [...(paid.get(k(c, p.student_id)) ?? []), p.payment]);
  }
  return {
    date: s.date,
    takenAt: s.taken_at,
    students,
    studentById: new Map(students.map((x) => [x.id, x])),
    index: buildIndex(students),
    classes,
    sessions: s.classes.map((c) => ({
      id: c.id,
      classId: c.id,
      classCode: c.class_code,
      branch: c.branch_name ?? "",
      start: (c.start_time ?? "00:00").slice(0, 5),
      minutes: c.duration_minutes ?? 90,
    })),
    enrollments,
    roster,
    balances: new Map(Object.entries(s.balances).map(([id, b]) => [id, Number(b)])),
    packages: new Map(s.packages.map((p) => [k(p.class_id, p.student_id), Number(p.remaining)])),
    marks,
    paid,
  };
}

export type DoorCard = {
  studentId: string;
  status: DoorStatus;
  /** Make-up: the student's own enrollment the session bills against. */
  makeupEnrollmentId: string | null;
  makeupClassId: string | null;
  present: boolean;
  collected: DoorPayment[];
  /** The billing model the card bills against (the own class for a make-up). */
  ruleKind: BillingRule["kind"] | null;
  /**
   * What "Collect more" suggests after a payment today. The balance already counts today's door payments; a
   * per-session class charges today's session only when it is approved, so it adds the rate.
   */
  collectMore: number;
};

/** What the card shows for a student in a session's class. */
export function cardFor(m: DoorModel, classId: string, studentId: string): DoorCard {
  const own = m.enrollments.get(studentId) ?? [];
  const here = own.find((e) => e.classId === classId);
  const other = here ? undefined : own[0];
  const enrollment = here ?? other;
  const cls = enrollment ? m.classes.get(enrollment.classId) : undefined;
  const rule = enrollment ? (enrollment.rule ?? cls?.rule ?? null) : null;
  const balance = m.balances.get(studentId) ?? 0;
  const status = doorStatus({
    rule,
    balance,
    packageLeft: enrollment ? (m.packages.get(k(enrollment.classId, studentId)) ?? 0) : 0,
    enrolledHere: Boolean(here),
  });
  return {
    studentId,
    status,
    ruleKind: rule?.kind ?? null,
    collectMore: rule?.kind === "per_session" ? Math.max(0, balance + rule.rate) : status.suggested,
    makeupEnrollmentId: here ? null : (other?.id ?? null),
    makeupClassId: here ? null : (other?.classId ?? null),
    present: m.marks.get(k(classId, studentId)) === "present",
    collected: m.paid.get(k(classId, studentId)) ?? [],
  };
}

/** present / expected / collected (piastres) for a session's class. */
export function counterFor(m: DoorModel, classId: string) {
  let present = 0;
  let collected = 0;
  for (const [key, status] of m.marks)
    if (key.startsWith(`${classId}|`) && status === "present") present++;
  for (const [key, list] of m.paid)
    if (key.startsWith(`${classId}|`)) for (const p of list) collected += Number(p.amount_piastres);
  return { present, expected: m.roster.get(classId)?.size ?? 0, collected };
}

/**
 * Applies a check-in to the model at once (before or after it reaches the server): the student is present, the
 * payment is in this session's list and the balance drops by it. Returns a new model; the old one is untouched.
 */
export function applyCheckIn(
  m: DoorModel,
  classId: string,
  studentId: string,
  payment: DoorPayment | null,
): DoorModel {
  const marks = new Map(m.marks);
  marks.set(k(classId, studentId), "present");
  if (!payment) return { ...m, marks };
  const paid = new Map(m.paid);
  const list = paid.get(k(classId, studentId)) ?? [];
  // The same payment applied twice (shown at once, then confirmed by the server) moves the balance once.
  const known = list.some((p) => p.id === payment.id);
  paid.set(k(classId, studentId), [...list.filter((p) => p.id !== payment.id), payment]);
  const balances = new Map(m.balances);
  if (!known)
    balances.set(studentId, (balances.get(studentId) ?? 0) - Number(payment.amount_piastres));
  return { ...m, marks, paid, balances };
}

/** Undo at once: removes the check-in's payment (and the mark when this check-in made it). */
export function applyUndo(
  m: DoorModel,
  classId: string,
  studentId: string,
  paymentId: string | null,
  removeMark: boolean,
): DoorModel {
  const marks = new Map(m.marks);
  if (removeMark) marks.delete(k(classId, studentId));
  if (!paymentId) return { ...m, marks };
  const paid = new Map(m.paid);
  const list = paid.get(k(classId, studentId)) ?? [];
  const gone = list.find((p) => p.id === paymentId);
  paid.set(
    k(classId, studentId),
    list.filter((p) => p.id !== paymentId),
  );
  const balances = new Map(m.balances);
  if (gone) balances.set(studentId, (balances.get(studentId) ?? 0) + Number(gone.amount_piastres));
  return { ...m, marks, paid, balances };
}
