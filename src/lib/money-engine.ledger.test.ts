import { describe, expect, it } from "vitest";
import {
  appendPayment,
  comparisonFilter,
  computeMetrics,
  correctEntry,
  periodFilter,
  type LedgerEntry,
} from "./money-engine";
import { formatMoney } from "./format";

const base = {
  branch: "Maadi",
  enteredBy: "Test",
  enteredAt: "2026-11-01T00:00:00Z",
};
const fixture: LedgerEntry[] = [
  { ...base, id: "INV-1", type: "Charge", studentId: "A", date: "2026-11-01", amount: 1000 },
  { ...base, id: "INV-2", type: "Charge", studentId: "B", date: "2026-11-01", amount: 500 },
  { ...base, id: "TX-1", type: "Discount", studentId: "A", date: "2026-11-01", amount: 100 },
  {
    ...base,
    id: "TX-2",
    type: "Payment",
    studentId: "A",
    date: "2026-11-03",
    amount: 600,
    method: "Cash",
  },
  {
    ...base,
    id: "TX-3",
    type: "Payment",
    studentId: "B",
    date: "2026-11-04",
    amount: 800,
    method: "InstaPay",
  },
  {
    ...base,
    id: "TX-5",
    type: "Payment",
    studentId: "A",
    date: "2026-11-06",
    amount: 200,
    method: "Bank transfer",
  },
  {
    ...base,
    id: "TX-6",
    type: "Reversal",
    studentId: "A",
    date: "2026-11-07",
    amount: 200,
    reversesId: "TX-5",
    reason: "Bounced",
  },
  {
    ...base,
    id: "TX-7",
    type: "Refund",
    studentId: "B",
    date: "2026-11-08",
    amount: 50,
    method: "Cash",
  },
  {
    ...base,
    id: "TX-8",
    type: "Payment",
    studentId: "A",
    date: "2026-11-09",
    amount: 999,
    method: "Cash",
    branch: "Heliopolis",
  },
];
const nov = { from: "2026-11-01", to: "2026-11-30", branch: "Maadi" };

describe("collections", () => {
  it("adds piastres exactly and rounds only for display", () => {
    const entries: LedgerEntry[] = [
      {
        ...base,
        id: "TX-101",
        type: "Payment",
        studentId: "A",
        date: "2026-11-03",
        amount: 100000,
        method: "Cash",
      },
      {
        ...base,
        id: "TX-102",
        type: "Payment",
        studentId: "A",
        date: "2026-11-03",
        amount: 25025,
        method: "InstaPay",
      },
      {
        ...base,
        id: "TX-103",
        type: "Refund",
        studentId: "A",
        date: "2026-11-03",
        amount: 2050,
        method: "Cash",
      },
    ];
    const metrics = computeMetrics(entries, nov);
    expect(metrics.byMethod.reduce((sum, item) => sum + item.amount, 0)).toBe(125025);
    expect(metrics.grossCollections).toBe(125025);
    expect(metrics.netCollections).toBe(122975);
    expect(formatMoney(metrics.grossCollections)).toBe("EGP 1,250.25");
    expect(formatMoney(metrics.netCollections, "ar")).toBe("1,229.75 ج.م");
  });
  const m = computeMetrics(fixture, nov);
  it("nets a reversed payment out of gross collections", () => {
    expect(m.grossCollections).toBe(1400);
    expect(m.reversed).toBe(200);
    expect(m.reversedCount).toBe(1);
  });
  it("counts a reversal on its own date, so the original's month never changes", () => {
    const entries: LedgerEntry[] = [
      {
        ...base,
        id: "TX-1",
        type: "Payment",
        studentId: "A",
        date: "2026-10-30",
        amount: 500,
        method: "Cash",
      },
      {
        ...base,
        id: "TX-2",
        type: "Reversal",
        studentId: "A",
        date: "2026-11-02",
        amount: 500,
        method: "Cash",
        reversesId: "TX-1",
        reason: "Bounced",
      },
    ];
    const oct = { from: "2026-10-01", to: "2026-10-31", branch: "Maadi" };
    expect(computeMetrics(entries, oct).grossCollections).toBe(500);
    expect(computeMetrics(entries, oct).byMethod[0]).toEqual({
      method: "Cash",
      amount: 500,
      count: 1,
    });
    expect(computeMetrics(entries, nov).grossCollections).toBe(-500);
    expect(computeMetrics(entries, nov).byMethod[0]).toEqual({
      method: "Cash",
      amount: -500,
      count: 0,
    });
    expect(computeMetrics(entries, oct).prepaid).toBe(500);
    expect(computeMetrics(entries, nov).prepaid).toBe(0);
  });
  it("net collections = gross − refunds", () => {
    expect(m.refunds).toBe(50);
    expect(m.netCollections).toBe(1350);
  });
  it("payment-method breakdown adds up to gross collections", () => {
    expect(m.byMethod.reduce((s, x) => s + x.amount, 0)).toBe(m.grossCollections);
  });
  it("branch filter excludes other branches", () => {
    expect(computeMetrics(fixture, { ...nov, branch: "Heliopolis" }).grossCollections).toBe(999);
  });
});

describe("billing and balances", () => {
  const m = computeMetrics(fixture, nov);
  it("net billed = billed − discounts", () => {
    expect(m.billed).toBe(1500);
    expect(m.netBilled).toBe(1400);
  });
  it("splits balances into outstanding and prepaid", () => {
    // A: 1000 − 100 − 600 = 300 owed. B: 500 − 800 + 50 = −250 credit.
    expect(m.outstanding).toBe(300);
    expect(m.prepaid).toBe(250);
  });
});

describe("corrections", () => {
  it("reverses instead of overwriting, and keeps the original", () => {
    const { entries, reversal, replacement } = correctEntry(fixture, "TX-2", {
      reason: "Wrong amount",
      by: "Owner",
      date: "2026-11-10",
      correctedAmount: 650,
    });
    expect(entries.find((e) => e.id === "TX-2")!.amount).toBe(600);
    expect(reversal.reversesId).toBe("TX-2");
    expect(replacement!.replacesId).toBe("TX-2");
    expect(replacement!.date).toBe("2026-11-10");
    expect(computeMetrics(entries, nov).grossCollections).toBe(1450);
  });
  it("requires a reason", () => {
    expect(() =>
      correctEntry(fixture, "TX-2", { reason: " ", by: "Owner", date: "2026-11-10" }),
    ).toThrow();
  });
  it("cannot reverse the same entry twice", () => {
    expect(() =>
      correctEntry(fixture, "TX-5", { reason: "Again", by: "Owner", date: "2026-11-10" }),
    ).toThrow();
  });
});

describe("new payments", () => {
  it("get the next transaction ID and record who entered them", () => {
    const { entry } = appendPayment(fixture, {
      studentId: "B",
      branch: "Maadi",
      date: "2026-11-10",
      amount: 100,
      method: "Cash",
      enteredBy: "Reem",
    });
    expect(entry.id).toBe("TX-9");
    expect(entry.enteredBy).toBe("Reem");
  });
  it("reject zero amounts", () => {
    expect(() =>
      appendPayment(fixture, {
        studentId: "B",
        branch: "Maadi",
        date: "2026-11-10",
        amount: 0,
        enteredBy: "Reem",
      }),
    ).toThrow();
  });
});

describe("periods", () => {
  it("current month runs to today and compares to the same days last month", () => {
    const f = periodFilter("2026-11", "all", "2026-11-18");
    expect(f).toEqual({ from: "2026-11-01", to: "2026-11-18", branch: "all" });
    expect(comparisonFilter(f)).toEqual({ from: "2026-10-01", to: "2026-10-18", branch: "all" });
  });
});
