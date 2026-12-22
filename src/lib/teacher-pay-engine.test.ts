/**
 * The teacher pay engine on the shared cases (src/test/fixtures/teacher-pay-cases.ts). The database runs the same
 * cases in supabase/tests/09_step7_teacher_pay_cases.test.sql: both must give these figures to the piastre.
 */
import { describe, expect, it } from "vitest";
import { cairoToday } from "./business-date";
import {
  lateLinesOf,
  ownerMonthlyReport,
  payMonths,
  percentOf,
  roundDiv,
  type OwnerReportRow,
  type PayMonthRow,
} from "./teacher-pay-engine";
import cases, {
  resolveDate,
  type CaseExpect,
  type CaseReportRow,
} from "@/test/fixtures/teacher-pay-cases";
import { initialState, playPhase } from "@/test/fixtures/teacher-pay-model";

const FIELD: Record<
  Exclude<keyof CaseExpect, "teacher" | "month" | "missing" | "lateLines">,
  keyof PayMonthRow
> = {
  status: "status",
  sessionsHeld: "sessionsHeld",
  presentStudents: "presentStudents",
  collections: "collections",
  base: "base",
  late: "late",
  bonuses: "bonuses",
  deductions: "deductions",
  due: "due",
  advanceDeducted: "advanceDeducted",
  payouts: "payouts",
  paid: "paid",
  remaining: "remaining",
};
const REPORT_FIELD: Record<
  Exclude<keyof CaseReportRow, "branch" | "missing">,
  keyof OwnerReportRow
> = {
  billed: "billed",
  discounts: "discounts",
  collected: "collected",
  unassigned: "unassigned",
  outstanding: "outstanding",
  prepaid: "prepaid",
  owing: "owingStudents",
  dues: "teacherDues",
  payouts: "payouts",
  net: "net",
};

describe("rounding", () => {
  it("rounds half away from zero, exactly", () => {
    expect(roundDiv(5, 2)).toBe(3);
    expect(roundDiv(-5, 2)).toBe(-3);
    expect(roundDiv(4, 3)).toBe(1);
    expect(roundDiv(-4, 3)).toBe(-1);
    expect(roundDiv(200002, 3)).toBe(66667);
    expect(percentOf(35, 270750)).toBe(94763);
    expect(percentOf(50, -22221)).toBe(-11111);
    expect(percentOf(33.33, 100)).toBe(33);
    expect(percentOf(12.5, 1)).toBe(0);
    expect(percentOf(12.5, 4)).toBe(1);
  });
});

describe("teacher pay cases (engine)", () => {
  const today = cairoToday();
  cases.forEach((c, ci) => {
    describe(`${ci + 1}. ${c.name}`, () => {
      const state = initialState(c, today);
      c.phases.forEach((phase, pi) => {
        it(phase.label, () => {
          const outcomes = playPhase(c, state, phase, pi);
          (phase.actions ?? []).forEach((a, n) => {
            const o = outcomes[n]!;
            const what = `${a.do} ${"teacher" in a ? a.teacher : ""} ${"month" in a ? a.month : ""}`;
            if (a.refused) expect(o.ok ? "accepted" : o.code, `${what} is refused`).toBe(a.refused);
            else
              expect(o.ok ? "accepted" : `${o.code} ${o.message}`, `${what} is accepted`).toBe(
                "accepted",
              );
          });
          for (const e of phase.expect ?? []) {
            const month = resolveDate(e.month, today);
            const row = payMonths(state, e.teacher).find((r) => r.month === month);
            if (e.missing) {
              expect(row, `${e.teacher} ${month} has no row`).toBeUndefined();
              continue;
            }
            expect(row, `${e.teacher} ${month} has a row`).toBeDefined();
            const want: Record<string, unknown> = {};
            const have: Record<string, unknown> = {};
            for (const [k, f] of Object.entries(FIELD))
              if (e[k as keyof typeof FIELD] !== undefined) {
                want[k] = e[k as keyof typeof FIELD];
                have[k] = row![f];
              }
            expect(have, `${e.teacher} ${month}`).toEqual(want);
            // The changes a statement lists add up to its late changes, whether or not the case spells them out.
            const st = state.statements.find((s) => s.teacherId === e.teacher && s.month === month);
            const lines = st
              ? st.lateLines
              : row!.late !== 0 || e.lateLines
                ? lateLinesOf(state, e.teacher, month)
                : [];
            if (e.lateLines) expect(lines, `${e.teacher} ${month} changes`).toEqual(e.lateLines);
            expect(
              lines.reduce((a, l) => a + l.now - l.approved - l.carried, 0),
              `${e.teacher} ${month} changes add up`,
            ).toBe(row!.late);
          }
          if (phase.report) {
            const rows = ownerMonthlyReport(state, phase.report.month);
            for (const r of phase.report.rows) {
              const row = rows.find((x) =>
                r.branch === "total" || r.branch === "none"
                  ? x.rowKind === r.branch
                  : x.branchName === r.branch,
              );
              if (r.missing) {
                expect(row, `report row ${r.branch}`).toBeUndefined();
                continue;
              }
              const want: Record<string, unknown> = {};
              const have: Record<string, unknown> = {};
              for (const [k, f] of Object.entries(REPORT_FIELD))
                if (r[k as keyof typeof REPORT_FIELD] !== undefined) {
                  want[k] = r[k as keyof typeof REPORT_FIELD];
                  have[k] = row?.[f];
                }
              expect(have, `report row ${r.branch}`).toEqual(want);
            }
          }
        });
      });
    });
  });
});
