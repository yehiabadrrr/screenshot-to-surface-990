import { describe, expect, it } from "vitest";
import type { BillingRule } from "@/lib/money-engine";
import {
  buildCatalog,
  classColumnsFromRule,
  columnsFromRule,
  displayTime,
  ruleFromColumns,
  withCurrentPay,
} from "./model";
import type {
  ClassRow,
  EnrollmentRow,
  ScheduleRow,
  TeacherPayRuleRow,
  TeacherRow,
} from "@/lib/supabase/types";

const stamp = "2026-11-27T10:00:00Z";
const teacher: TeacherRow = {
  id: "t1",
  center_id: "c",
  branch_id: "b1",
  user_id: null,
  name: "Mona",
  subject: "Chemistry",
  phone: null,
  pay_model: "percentage",
  pay_amount: null,
  pay_percent: 40,
  active: true,
  left_on: null,
  created_at: stamp,
  updated_at: stamp,
};
const cls = (id: string, code: string, extra: Partial<ClassRow> = {}): ClassRow => ({
  id,
  center_id: "c",
  branch_id: "b1",
  teacher_id: "t1",
  class_code: code,
  name: `Class ${code}`,
  subject: "",
  grade: "",
  kind: "Tutoring",
  capacity: 30,
  rule_kind: "monthly",
  fee_piastres: 45000,
  session_rate_piastres: null,
  charge_no_show: false,
  package_sessions: null,
  package_price_piastres: null,
  count_no_show: false,
  term_price_piastres: null,
  term_installments: null,
  active: true,
  created_at: stamp,
  updated_at: stamp,
  ...extra,
});
const enr = (
  student: string,
  classId: string,
  extra: Partial<EnrollmentRow> = {},
): EnrollmentRow => ({
  id: `${student}-${classId}`,
  center_id: "c",
  student_id: student,
  class_id: classId,
  status: "active",
  started_on: "2026-11-27",
  ended_on: null,
  rule_kind: null,
  fee_piastres: null,
  session_rate_piastres: null,
  charge_no_show: null,
  package_sessions: null,
  package_price_piastres: null,
  count_no_show: null,
  term_price_piastres: null,
  term_installments: null,
  created_at: stamp,
  updated_at: stamp,
  ...extra,
});

describe("catalog model", () => {
  it("round-trips every billing rule through database columns", () => {
    const rules: BillingRule[] = [
      { kind: "monthly", fee: 45000 },
      { kind: "per_session", rate: 8000, chargeNoShow: true },
      { kind: "package", sessions: 8, price: 120000, countNoShow: false },
    ];
    for (const r of rules) {
      expect(ruleFromColumns(columnsFromRule(r))).toEqual(r);
      expect(ruleFromColumns(classColumnsFromRule(r))).toEqual(r);
    }
    expect(ruleFromColumns(columnsFromRule(null))).toBeNull();
    // A bigint can arrive as a string; it is read as a number of piastres.
    expect(
      ruleFromColumns({
        ...columnsFromRule(null),
        rule_kind: "monthly",
        fee_piastres: "45050" as unknown as number,
      }),
    ).toEqual({ kind: "monthly", fee: 45050 });
  });
  it("builds classes, schedules, per-student overrides and active enrollments by code", () => {
    const schedules: ScheduleRow[] = [
      {
        id: "s1",
        center_id: "c",
        class_id: "k1",
        weekday: 2,
        start_time: "16:30:00",
        duration_minutes: 90,
      },
      {
        id: "s2",
        center_id: "c",
        class_id: "k1",
        weekday: 6,
        start_time: "16:30:00",
        duration_minutes: 90,
      },
    ];
    const cat = buildCatalog(
      {
        teachers: [teacher],
        classes: [cls("k1", "C-101"), cls("k2", "C-102", { active: false })],
        schedules,
        enrollments: [
          enr("st1", "k1", {
            rule_kind: "per_session",
            session_rate_piastres: 7000,
            charge_no_show: true,
          }),
          enr("st2", "k1"),
          enr("st2", "k2"),
          enr("st3", "k1", { status: "ended", ended_on: "2026-11-20" }),
        ],
      },
      [{ id: "b1", name: "Maadi" }],
      [
        { id: "st1", student_code: "S-1001" },
        { id: "st2", student_code: "S-1002" },
        { id: "st3", student_code: "S-1003" },
      ],
    );
    expect(cat.classes.map((c) => c.id)).toEqual(["C-101"]); // inactive class hidden
    expect(cat.classes[0]).toMatchObject({
      branch: "Maadi",
      days: "Sat · Tue",
      time: "4:30 PM",
      enrolled: 2,
      teacherId: "t1",
    });
    expect(cat.classRules["C-101"]).toEqual({ kind: "monthly", fee: 45000 });
    expect(cat.enrollmentRules).toEqual({
      "S-1001|C-101": { kind: "per_session", rate: 7000, chargeNoShow: true },
    });
    expect(cat.classCodesByStudent.get("st2")).toEqual(["C-101"]); // enrollment in an inactive class is not shown
    expect(cat.classCodesByStudent.has("st3")).toBe(false); // ended
    expect(cat.teachers[0]).toMatchObject({
      id: "t1",
      branch: "Maadi",
      model: { type: "percentage", percent: 40 },
      sessions: 0,
    });
  });
  it("formats schedule times for display", () => {
    expect(displayTime("09:05:00")).toBe("9:05 AM");
    expect(displayTime("00:00:00")).toBe("12:00 AM");
    expect(displayTime("21:00:00")).toBe("9:00 PM");
  });
});

describe("withCurrentPay", () => {
  const rule = (
    kind: TeacherPayRuleRow["kind"],
    from: string,
    amount: number | null,
    percent: number | null,
  ) =>
    ({
      id: from,
      center_id: "c",
      teacher_id: "t1",
      kind,
      amount_piastres: amount,
      percent,
      effective_from: from,
      version: 1,
      created_at: stamp,
    }) satisfies TeacherPayRuleRow;
  const { pay_model: _m, pay_amount: _a, pay_percent: _p, ...row } = teacher;

  it("uses the latest rule effective on or before today", () => {
    const rules = [
      rule("percentage", "2026-01-01", null, 40),
      rule("per_present_student", "2026-11-01", 2500, null),
      rule("fixed_monthly", "2026-12-01", 900000, null),
    ];
    expect(withCurrentPay([row], rules, "2026-11-28")[0]).toMatchObject({
      pay_model: "per_student",
      pay_amount: 2500,
    });
    expect(withCurrentPay([row], rules, "2026-12-01")[0]).toMatchObject({
      pay_model: "monthly",
      pay_amount: 900000,
    });
  });
  it("of two versions on the same day, the later one is in force", () => {
    const rules = [
      { ...rule("per_session", "2026-12-01", 10000, null), version: 1 },
      { ...rule("per_session", "2026-12-01", 12000, null), id: "v2", version: 2 },
    ];
    expect(withCurrentPay([row], rules, "2026-12-20")[0]).toMatchObject({ pay_amount: 12000 });
    expect(withCurrentPay([row], [...rules].reverse(), "2026-12-20")[0]).toMatchObject({
      pay_amount: 12000,
    });
  });
  it("a teacher without a rule gets 0% (no invented payout)", () => {
    expect(withCurrentPay([row], [], "2026-11-28")[0]).toMatchObject({
      pay_model: "percentage",
      pay_percent: 0,
    });
  });
});
