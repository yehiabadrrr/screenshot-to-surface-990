import { describe, expect, it } from "vitest";
import {
  addMonths,
  chargeExtra,
  dueInstallments,
  sessionOutcome,
  teacherPayout,
  termInstallmentPiastres,
  termSchedule,
  type BillingRule,
  type LedgerEntry,
} from "./money-engine";

const term = (price: number, installments: number): BillingRule => ({
  kind: "term",
  price,
  installments,
});

describe("term fee in installments", () => {
  it("splits the price into n installments that add up exactly; the last takes the remainder", () => {
    for (const [price, n] of [
      [300000, 3],
      [100001, 4],
      [99999, 12],
      [1, 1],
      [7, 3],
    ] as const) {
      const parts = Array.from({ length: n }, (_, i) => termInstallmentPiastres(price, n, i + 1));
      expect(parts.reduce((s, x) => s + x, 0)).toBe(price);
      for (const p of parts.slice(0, -1)) expect(p).toBe(Math.floor(price / n));
    }
    expect(termInstallmentPiastres(100001, 4, 4)).toBe(25001);
  });

  it("installment k is due k − 1 months after the enrollment starts, clamped to the month's last day", () => {
    expect(termSchedule(term(300000, 3), "2026-09-15")).toEqual([
      { no: 1, due: "2026-09-15", amount: 100000 },
      { no: 2, due: "2026-10-15", amount: 100000 },
      { no: 3, due: "2026-11-15", amount: 100000 },
    ]);
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2028-01-31", 1)).toBe("2028-02-29");
    expect(addMonths("2026-11-30", 3)).toBe("2027-02-28");
    expect(addMonths("2026-12-05", 1)).toBe("2027-01-05");
  });

  it("only installments due by today and not yet posted are due", () => {
    const rule = term(300000, 3);
    expect(dueInstallments(rule, "2026-09-15", "2026-10-14", []).map((x) => x.no)).toEqual([1]);
    expect(dueInstallments(rule, "2026-09-15", "2026-10-15", [1]).map((x) => x.no)).toEqual([2]);
    expect(dueInstallments(rule, "2026-09-15", "2027-01-01", [1]).map((x) => x.no)).toEqual([2, 3]);
    expect(dueInstallments(rule, "2026-09-15", "2027-01-01", [1, 2, 3])).toEqual([]);
    expect(dueInstallments({ kind: "monthly", fee: 1 }, "2026-09-15", "2027-01-01", [])).toEqual(
      [],
    );
  });

  it("attendance bills nothing on a term fee", () => {
    for (const mark of ["Present", "Absent", "Excused", undefined] as const)
      expect(sessionOutcome(term(300000, 3), mark, 0).kind).toBe("none");
  });
});

describe("room rent", () => {
  it("pays the teacher their collections minus the rent for every session taught", () => {
    const inputs = { sessions: 8, attendingStudentSessions: 90, collectedTuition: 1_200_000 };
    expect(teacherPayout({ type: "room_rent", amount: 50_000 }, inputs)).toBe(800_000);
  });
  it("is not clamped: more rent than collections means the teacher owes the center", () => {
    expect(
      teacherPayout(
        { type: "room_rent", amount: 50_000 },
        { sessions: 4, attendingStudentSessions: 0, collectedTuition: 150_000 },
      ),
    ).toBe(-50_000);
  });
});

describe("extras", () => {
  const base: LedgerEntry[] = [
    {
      id: "INV-7",
      type: "Charge",
      studentId: "S-1001",
      branch: "Main",
      date: "2026-11-01",
      amount: 100,
      enteredBy: "x",
      enteredAt: "2026-11-01T08:00:00.000Z",
    },
  ];
  it("charges price × quantity today, as a new invoice", () => {
    const { entries, created } = chargeExtra(base, {
      studentId: "S-1001",
      branch: "Main",
      date: "2026-11-20",
      price: 7500,
      quantity: 2,
      name: "Physics booklet",
      enteredBy: "Desk",
    });
    expect(created).toMatchObject({
      id: "INV-8",
      type: "Charge",
      amount: 15000,
      date: "2026-11-20",
      note: "Physics booklet × 2",
    });
    expect(entries).toHaveLength(2);
    expect(base).toHaveLength(1);
  });
  it("refuses a quantity outside 1–20", () => {
    expect(() =>
      chargeExtra(base, {
        studentId: "S-1001",
        branch: "Main",
        date: "2026-11-20",
        price: 7500,
        quantity: 0,
        name: "x",
        enteredBy: "Desk",
      }),
    ).toThrow();
  });
});
