/**
 * The money engine against the demo ledger (src/lib/ledger-seed.ts, 300 students, June → 17 November 2026).
 * Every expected value is a figure the console showed before step 4. These tests must keep passing when the
 * console's real centers move to Supabase; a deliberate rule change updates the numbers here, in the same commit.
 * Step 4 (no pending status; reversals count on their own date) removed the 9 pending transfers and left every
 * other amount unchanged, since all demo reversals fall in the same month as their payment. Payment counts by method
 * now count every payment recorded in the period, reversed ones included (as finance_summaries does): +5.
 * All amounts are integer piastres.
 */
import { describe, expect, it } from "vitest";
import { seedLedger } from "./ledger-seed";
import { classes, students, teachers } from "./data";
import {
  balancesAsOf,
  billedByClass,
  billedStudents,
  collectionsForClasses,
  collectionsReconcile,
  comparisonFilter,
  computeMetrics,
  packageRemaining,
  payableOf,
  sessionOutcome,
  teacherPayables,
  teacherPayout,
  type BillingRule,
  type Filter,
} from "./money-engine";

const month = (from: string, to: string, branch: Filter["branch"] = "all"): Filter => ({
  from,
  to,
  branch,
});
const OCT = month("2026-10-01", "2026-10-31");
const NOV = month("2026-11-01", "2026-11-17"); // the seed ends on 17 November
const byMethod = (f: Filter) =>
  computeMetrics(seedLedger, f).byMethod.map((x) => [x.method, x.amount, x.count]);

describe("demo ledger", () => {
  it("has the same entries, without the 9 pending transfers it used to have", () => {
    expect(seedLedger).toHaveLength(5332);
  });
});

describe("period metrics", () => {
  it("October 2026", () => {
    expect(computeMetrics(seedLedger, OCT)).toMatchObject({
      billed: 42433000,
      discounts: 140000,
      netBilled: 42293000,
      grossCollections: 39489000,
      refunds: 25000,
      netCollections: 39464000,
      reversed: 308000,
      reversedCount: 3,
      outstanding: 5735000,
      prepaid: 3730000,
      studentsOwing: 59,
    });
    expect(byMethod(OCT)).toEqual([
      ["Cash", 20152000, 211],
      ["InstaPay", 9727500, 100],
      ["Fawry", 5329500, 44],
      ["Bank transfer", 2960500, 35],
      ["Wallet", 1319500, 12],
    ]);
    expect(computeMetrics(seedLedger, OCT).refundsByMethod.map((x) => x.amount)).toEqual([
      25000, 0, 0, 0, 0,
    ]);
  });

  it("November 2026 to date", () => {
    expect(computeMetrics(seedLedger, NOV)).toMatchObject({
      billed: 36472000,
      discounts: 140000,
      netBilled: 36332000,
      grossCollections: 32010000,
      refunds: 170000,
      netCollections: 31840000,
      reversed: 218000,
      reversedCount: 2,
      outstanding: 10173000,
      prepaid: 3676000,
      studentsOwing: 106,
    });
    expect(byMethod(NOV)).toEqual([
      ["Cash", 18484000, 166],
      ["InstaPay", 7126000, 69],
      ["Fawry", 2415000, 27],
      ["Bank transfer", 2774000, 23],
      ["Wallet", 1211000, 11],
    ]);
    expect(computeMetrics(seedLedger, NOV).refundsByMethod.map((x) => x.amount)).toEqual([
      150000, 20000, 0, 0, 0,
    ]);
  });

  it("per branch, November to date", () => {
    const pick = (b: string) => {
      const m = computeMetrics(seedLedger, { ...NOV, branch: b });
      return [
        m.billed,
        m.grossCollections,
        m.refunds,
        m.reversed,
        m.outstanding,
        m.prepaid,
        m.studentsOwing,
      ];
    };
    expect(pick("Nasr City")).toEqual([12125000, 10540000, 110000, 180000, 3549500, 849000, 42]);
    expect(pick("Heliopolis")).toEqual([5718500, 4419000, 0, 38000, 2702000, 618500, 32]);
    expect(pick("Maadi")).toEqual([18628500, 17051000, 60000, 0, 3921500, 2208500, 45]);
  });

  it("comparison window: the same days of the previous month", () => {
    const cmp = comparisonFilter(NOV);
    expect(cmp).toEqual(month("2026-10-01", "2026-10-17"));
    expect(computeMetrics(seedLedger, cmp)).toMatchObject({
      billed: 39746500,
      grossCollections: 34868000,
      refunds: 25000,
      netCollections: 34843000,
      reversed: 290000,
      reversedCount: 2,
      outstanding: 7633500,
      prepaid: 3694000,
      studentsOwing: 100,
    });
  });

  it("six-month series (billed, gross, net, outstanding, billed students, payables)", () => {
    const ends: Record<string, string> = {
      "2026-06": "2026-06-30",
      "2026-07": "2026-07-31",
      "2026-08": "2026-08-31",
      "2026-09": "2026-09-30",
      "2026-10": "2026-10-31",
      "2026-11": "2026-11-17",
    };
    const rows = Object.entries(ends).map(([m, end]) => {
      const f = month(`${m}-01`, end);
      const x = computeMetrics(seedLedger, f);
      return [
        m,
        x.billed,
        x.grossCollections,
        x.netCollections,
        x.outstanding,
        billedStudents(seedLedger, f),
        teacherPayables(seedLedger, f, teachers, classes),
      ];
    });
    expect(rows).toEqual([
      ["2026-06", 26194000, 27735000, 27735000, 503000, 194, 9056450],
      ["2026-07", 29445000, 29301000, 29281000, 1205000, 217, 9082850],
      ["2026-08", 33188000, 32606000, 32566000, 2135000, 241, 9209900],
      ["2026-09", 37473000, 36870000, 36870000, 3052000, 270, 9337450],
      ["2026-10", 42433000, 39489000, 39464000, 5735000, 291, 9306150],
      ["2026-11", 36472000, 32010000, 31840000, 10173000, 275, 8757650],
    ]);
  });
});

describe("overview reconciliation", () => {
  it("collections by method add up to gross collections every month", () => {
    for (const f of [OCT, NOV, comparisonFilter(NOV), month("2026-06-01", "2026-06-30")])
      expect(collectionsReconcile(computeMetrics(seedLedger, f))).toBe(true);
  });
  it("flags a breakdown that does not add up", () => {
    const m = computeMetrics(seedLedger, NOV);
    expect(collectionsReconcile({ ...m, grossCollections: m.grossCollections + 1 })).toBe(false);
  });
});

describe("student balances", () => {
  const bal = balancesAsOf(seedLedger, "2026-11-17");
  it("as of 17 November: count, total, largest", () => {
    expect(bal.size).toBe(292);
    expect([...bal.values()].reduce((a, b) => a + b, 0)).toBe(6497000);
    expect([...bal].sort((a, b) => b[1] - a[1]).slice(0, 3)).toEqual([
      ["S-1220", 920000],
      ["S-1131", 853000],
      ["S-1038", 384000],
    ]);
  });
  it("single students", () => {
    expect(bal.get("S-1001")).toBe(0);
    expect(bal.get("S-1007")).toBe(98000);
    expect(bal.get("S-1009")).toBe(0);
  });
  it("by class: billed in November", () => {
    const b = billedByClass(seedLedger, NOV);
    expect([b.get("C-207"), b.get("C-203"), b.get("C-208"), b.get("C-210")]).toEqual([
      1015000, 1170000, 5880000, 2550000,
    ]);
  });
});

describe("package usage", () => {
  it("prepaid sessions left", () => {
    expect(packageRemaining(seedLedger, "S-1004", "C-218")).toBe(5);
    expect(packageRemaining(seedLedger, "S-1014", "C-218")).toBe(10);
    expect(packageRemaining(seedLedger, "S-1024", "C-214")).toBe(5);
    expect(packageRemaining(seedLedger, "S-1025", "C-214")).toBe(4);
  });
});

describe("what each attendance status charges", () => {
  const monthly: BillingRule = { kind: "monthly", fee: 50000 };
  const perSession: BillingRule = { kind: "per_session", rate: 12000, chargeNoShow: false };
  const perSessionNoShow: BillingRule = { kind: "per_session", rate: 12000, chargeNoShow: true };
  const pkg: BillingRule = { kind: "package", sessions: 8, price: 100000, countNoShow: false };
  const pkgNoShow: BillingRule = { kind: "package", sessions: 8, price: 100000, countNoShow: true };
  const row = (rule: BillingRule, remaining: number) =>
    (["Present", "Absent", "Excused", undefined] as const).map((m) => {
      const o = sessionOutcome(rule, m, remaining, 0);
      return o.kind === "charge" ? o.amount : o.kind;
    });
  it("matches the table in the architecture notes", () => {
    expect(row(monthly, 0)).toEqual(["none", "none", "none", "none"]);
    expect(row(perSession, 0)).toEqual([12000, "none", "none", "none"]);
    expect(row(perSessionNoShow, 0)).toEqual([12000, 12000, "none", "none"]);
    expect(row(pkg, 3)).toEqual(["package_use", "none", "none", "none"]);
    expect(row(pkgNoShow, 3)).toEqual(["package_use", "package_use", "none", "none"]);
    // Package used up: the per-session price, 100000 / 8 = 12500.
    expect(row(pkgNoShow, 0)).toEqual([12500, 12500, "none", "none"]);
  });
});

describe("teacher pay", () => {
  const t = (id: string) => teachers.find((x) => x.id === id)!;
  const collected = (id: string) =>
    collectionsForClasses(
      seedLedger,
      NOV,
      new Set(classes.filter((c) => c.teacherId === id).map((c) => c.id)),
    );
  it("collections for a teacher's classes, November to date", () => {
    expect(["T-101", "T-102", "T-103", "T-104"].map(collected)).toEqual([
      1408000, 1619000, 782000, 928000,
    ]);
  });
  it("each pay model", () => {
    expect(payableOf(t("T-101"), collected("T-101"))).toBe(563200); // 40 % of collections
    expect(payableOf(t("T-102"), collected("T-102"))).toBe(566650); // 35 %
    expect(payableOf(t("T-103"), collected("T-103"))).toBe(864000); // 45 EGP × 192 attendances
    expect(payableOf(t("T-104"), collected("T-104"))).toBe(845000); // 650 EGP × 13 sessions
    expect(
      teacherPayout(
        { type: "monthly", amount: 900000 },
        { sessions: 0, attendingStudentSessions: 0, collectedTuition: 0 },
      ),
    ).toBe(900000);
  });
});

it("the demo roster is unchanged", () => {
  expect(students).toHaveLength(300);
});
