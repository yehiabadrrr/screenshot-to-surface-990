import { describe, expect, it } from "vitest";
import type { BillingRule } from "@/lib/billing";
import {
  buildCatalog,
  classColumnsFromRule,
  columnsFromRule,
  displayTime,
  ruleFromColumns,
} from "./model";
import type { ClassRow, EnrollmentRow, ScheduleRow, TeacherRow } from "@/lib/supabase/types";

const stamp = "2026-11-27T10:00:00Z";
const teacher: TeacherRow = {
  id: "t1",
  center_id: "c",
  branch_id: "b1",
  name: "Mona",
  subject: "Chemistry",
  phone: null,
  pay_model: "percentage",
  pay_amount: null,
  pay_percent: 40,
  active: true,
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
  kind: "Tutoring",
  capacity: 30,
  rule_kind: "monthly",
  fee: 450,
  session_rate: null,
  charge_no_show: false,
  package_sessions: null,
  package_price: null,
  count_no_show: false,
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
  fee: null,
  session_rate: null,
  charge_no_show: null,
  package_sessions: null,
  package_price: null,
  count_no_show: null,
  created_at: stamp,
  updated_at: stamp,
  ...extra,
});

describe("catalog model", () => {
  it("round-trips every billing rule through database columns", () => {
    const rules: BillingRule[] = [
      { kind: "monthly", fee: 450 },
      { kind: "per_session", rate: 80, chargeNoShow: true },
      { kind: "package", sessions: 8, price: 1200, countNoShow: false },
    ];
    for (const r of rules) {
      expect(ruleFromColumns(columnsFromRule(r))).toEqual(r);
      expect(ruleFromColumns(classColumnsFromRule(r))).toEqual(r);
    }
    expect(ruleFromColumns(columnsFromRule(null))).toBeNull();
    // Postgres numeric can arrive as a string; it is read as a number.
    expect(
      ruleFromColumns({
        ...columnsFromRule(null),
        rule_kind: "monthly",
        fee: "450.50" as unknown as number,
      }),
    ).toEqual({ kind: "monthly", fee: 450.5 });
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
          enr("st1", "k1", { rule_kind: "per_session", session_rate: 70, charge_no_show: true }),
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
    expect(cat.classRules["C-101"]).toEqual({ kind: "monthly", fee: 450 });
    expect(cat.enrollmentRules).toEqual({
      "S-1001|C-101": { kind: "per_session", rate: 70, chargeNoShow: true },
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
