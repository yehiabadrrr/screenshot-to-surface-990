/**
 * Maps the persisted catalog (teachers, classes, schedules, enrollments) to the shapes the existing screens
 * and the billing engine use (Teacher, ClassItem, BillingRule). Class ids in the UI are class codes (C-101),
 * like student ids are student codes; database uuids stay inside the catalog maps.
 */
import type { BillingRule, CompensationModel } from "@/lib/money-engine";
import { WEEKDAYS } from "@/lib/schedule";
import type { ClassItem, Teacher } from "@/lib/data";
import type {
  BranchRow,
  ClassRow,
  EnrollmentRow,
  PayModel,
  PayRuleKind,
  RuleColumns,
  ScheduleRow,
  StudentRow,
  TeacherPayRuleRow,
  TeacherRow,
  TeacherTableRow,
} from "@/lib/supabase/types";

const num = (v: number | string | null | undefined) => (v == null ? 0 : Number(v));

/** Rule columns → BillingRule. Returns null when the columns hold no rule (an enrollment without override). */
export function ruleFromColumns(c: RuleColumns): BillingRule | null {
  switch (c.rule_kind) {
    case "monthly":
      return { kind: "monthly", fee: num(c.fee_piastres) };
    case "per_session":
      return {
        kind: "per_session",
        rate: num(c.session_rate_piastres),
        chargeNoShow: !!c.charge_no_show,
      };
    case "package":
      return {
        kind: "package",
        sessions: num(c.package_sessions),
        price: num(c.package_price_piastres),
        countNoShow: !!c.count_no_show,
      };
    case "term":
      return {
        kind: "term",
        price: num(c.term_price_piastres),
        installments: num(c.term_installments),
      };
    default:
      return null;
  }
}

/** The headline price of a rule: monthly fee, session rate, package price or term price. */
export const rulePrice = (rule: BillingRule) =>
  rule.kind === "monthly" ? rule.fee : rule.kind === "per_session" ? rule.rate : rule.price;

/** "Physics، Chemistry, Math" → ["Physics", "Chemistry", "Math"] (teachers.subject holds several). */
export const splitSubjects = (subject: string) =>
  subject
    .split(/[،,]/)
    .map((s) => s.trim())
    .filter(Boolean);
export const joinSubjects = (subjects: string[]) =>
  [...new Set(subjects.map((s) => s.trim()).filter(Boolean))].join("، ");

/** BillingRule → rule columns (every column set, so switching kinds clears the old values). */
export function columnsFromRule(r: BillingRule | null): RuleColumns {
  const empty: RuleColumns = {
    rule_kind: null,
    fee_piastres: null,
    session_rate_piastres: null,
    charge_no_show: null,
    package_sessions: null,
    package_price_piastres: null,
    count_no_show: null,
    term_price_piastres: null,
    term_installments: null,
  };
  if (!r) return empty;
  if (r.kind === "monthly") return { ...empty, rule_kind: "monthly", fee_piastres: r.fee };
  if (r.kind === "per_session")
    return {
      ...empty,
      rule_kind: "per_session",
      session_rate_piastres: r.rate,
      charge_no_show: r.chargeNoShow,
    };
  if (r.kind === "term")
    return {
      ...empty,
      rule_kind: "term",
      term_price_piastres: r.price,
      term_installments: r.installments,
    };
  return {
    ...empty,
    rule_kind: "package",
    package_sessions: r.sessions,
    package_price_piastres: r.price,
    count_no_show: r.countNoShow,
  };
}

/** A class always has a rule; unused flags are stored as false. */
export function classColumnsFromRule(r: BillingRule) {
  return {
    ...columnsFromRule(r),
    rule_kind: r.kind,
    charge_no_show: r.kind === "per_session" ? r.chargeNoShow : false,
    count_no_show: r.kind === "package" ? r.countNoShow : false,
  };
}

export function modelFromTeacher(t: TeacherRow): CompensationModel {
  return t.pay_model === "percentage"
    ? { type: "percentage", percent: num(t.pay_percent) }
    : { type: t.pay_model, amount: num(t.pay_amount) };
}

/** "16:30:00" → "4:30 PM" (the catalog's display format). */
export function displayTime(t: string) {
  const [h = 0, m = 0] = t.split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/** Saturday-first week order, as Egyptian centers plan it. */
const WEEK_ORDER = [6, 0, 1, 2, 3, 4, 5];

export interface CatalogRows {
  teachers: TeacherRow[];
  classes: ClassRow[];
  schedules: ScheduleRow[];
  enrollments: EnrollmentRow[];
}

export interface PersistedCatalog {
  classes: ClassItem[];
  teachers: Teacher[];
  classRules: Record<string, BillingRule>;
  /** Per-student overrides keyed `studentCode|classCode`. */
  enrollmentRules: Record<string, BillingRule>;
  /** Active enrollments: student uuid → class codes. */
  classCodesByStudent: Map<string, string[]>;
  rows: CatalogRows;
  classByCode: Map<string, ClassRow>;
  schedulesByClass: Map<string, ScheduleRow[]>;
}

export function buildCatalog(
  rows: CatalogRows,
  branches: Pick<BranchRow, "id" | "name">[],
  students: Pick<StudentRow, "id" | "student_code">[],
): PersistedCatalog {
  const branchName = new Map(branches.map((b) => [b.id, b.name]));
  const studentCode = new Map(students.map((s) => [s.id, s.student_code]));
  const schedulesByClass = new Map<string, ScheduleRow[]>();
  for (const s of rows.schedules)
    schedulesByClass.set(s.class_id, [...(schedulesByClass.get(s.class_id) ?? []), s]);
  const active = rows.enrollments.filter((e) => e.status === "active");
  const enrolledCount = new Map<string, number>();
  for (const e of active) enrolledCount.set(e.class_id, (enrolledCount.get(e.class_id) ?? 0) + 1);

  const teachers: Teacher[] = rows.teachers
    .filter((t) => t.active)
    .map((t) => ({
      id: t.id,
      name: t.name,
      subject: t.subject,
      phone: t.phone ?? "",
      branch: (t.branch_id ? branchName.get(t.branch_id) : undefined) ?? "",
      model: modelFromTeacher(t),
      // Activity counts come from persisted attendance once it exists; none are invented here.
      sessions: 0,
      attending: 0,
      attendance: 0,
    }));

  const classByCode = new Map<string, ClassRow>();
  const classCodeById = new Map<string, string>();
  const classes: ClassItem[] = [];
  const classRules: Record<string, BillingRule> = {};
  for (const c of rows.classes) {
    classByCode.set(c.class_code, c);
    classCodeById.set(c.id, c.class_code);
    if (!c.active) continue;
    const rule = ruleFromColumns(c) ?? { kind: "monthly", fee: 0 };
    classRules[c.class_code] = rule;
    const slots = [...(schedulesByClass.get(c.id) ?? [])].sort(
      (a, b) =>
        WEEK_ORDER.indexOf(a.weekday) - WEEK_ORDER.indexOf(b.weekday) ||
        a.start_time.localeCompare(b.start_time),
    );
    const fee = rulePrice(rule);
    classes.push({
      id: c.class_code,
      name: c.name,
      kind: c.kind,
      teacherId: c.teacher_id ?? "",
      branch: branchName.get(c.branch_id) ?? "",
      days: [...new Set(slots.map((s) => WEEKDAYS[s.weekday]!))].join(" · "),
      time: slots[0] ? displayTime(slots[0].start_time) : "",
      capacity: c.capacity,
      enrolled: enrolledCount.get(c.id) ?? 0,
      fee,
      revenue: 0,
      attendance: 0,
      rule,
    });
  }

  const enrollmentRules: Record<string, BillingRule> = {};
  const classCodesByStudent = new Map<string, string[]>();
  for (const e of active) {
    const code = classCodeById.get(e.class_id);
    const sCode = studentCode.get(e.student_id);
    if (!code || !classByCode.get(code)?.active) continue;
    classCodesByStudent.set(e.student_id, [...(classCodesByStudent.get(e.student_id) ?? []), code]);
    const own = ruleFromColumns(e);
    if (own && sCode) enrollmentRules[`${sCode}|${code}`] = own;
  }
  return {
    classes,
    teachers,
    classRules,
    enrollmentRules,
    classCodesByStudent,
    rows,
    classByCode,
    schedulesByClass,
  };
}

/** App pay model → teacher_pay_rules.kind. */
export const PAY_RULE_KIND: Record<PayModel, PayRuleKind> = {
  monthly: "fixed_monthly",
  per_session: "per_session",
  per_student: "per_present_student",
  percentage: "percentage",
  room_rent: "room_rent",
};
const MODEL = Object.fromEntries(Object.entries(PAY_RULE_KIND).map(([m, k]) => [k, m])) as Record<
  PayRuleKind,
  PayModel
>;

/**
 * Each teacher with the pay rule in force today: the latest version effective on or before today (two versions on
 * the same day: the later one), as the database decides it (teacher_pay_live, migration 20261219120000).
 */
export function withCurrentPay(
  teachers: TeacherTableRow[],
  rules: TeacherPayRuleRow[],
  today: string,
): TeacherRow[] {
  return teachers.map((t) => {
    const rule = rules
      .filter((r) => r.teacher_id === t.id && r.effective_from <= today)
      .sort((a, b) => b.effective_from.localeCompare(a.effective_from) || b.version - a.version)[0];
    return {
      ...t,
      pay_model: rule ? MODEL[rule.kind] : "percentage",
      pay_amount: rule?.amount_piastres ?? null,
      pay_percent: rule ? rule.percent : 0,
    };
  });
}
