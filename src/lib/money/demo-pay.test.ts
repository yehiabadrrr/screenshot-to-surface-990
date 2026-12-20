import { describe, expect, it } from "vitest";
import { branches, classes, teachers } from "@/lib/data";
import { seedLedger, seedSessions } from "@/lib/ledger-seed";
import { lastApproved, payLive, payMonths } from "@/lib/teacher-pay-engine";
import {
  applyDemoPay,
  demoPayState,
  demoStatement,
  seedDemoPay,
  type DemoPayData,
} from "./demo-pay";

const TODAY = "2026-12-20";
const fresh = (): DemoPayData => ({
  entries: [],
  statements: [],
  lines: {},
  createdSeq: {},
  by: {},
  seq: 0,
  seeded: false,
});
const build = (data: DemoPayData) => {
  const st = demoPayState({
    today: TODAY,
    branches: [...branches],
    teachers,
    classes,
    sessions: seedSessions,
    entries: seedLedger,
    data,
  });
  seedDemoPay(st, data);
  return st;
};

describe("the demo's teacher pay", () => {
  it("opens with every month before last month approved and paid, and last month awaiting approval", () => {
    const data = fresh();
    const st = build(data);
    expect(data.statements.length).toBeGreaterThan(0);
    for (const t of st.teachers) {
      const rows = payMonths(st, t.id);
      const last = lastApproved(st, t.id);
      if (last) expect(last < "2026-11-01").toBe(true);
      for (const r of rows.filter((x) => x.status === "approved")) expect(r.remaining).toBe(0);
      const nov = rows.find((r) => r.month === "2026-11-01");
      if (nov) expect(nov.status).toBe("open");
    }
  });

  it("seeds each approved month at its live figures, as an approval would freeze them", () => {
    const data = fresh();
    const st = build(data);
    for (const s of data.statements) {
      const live = payLive(st, s.teacherId, s.month);
      expect([s.base, s.late, s.due, s.sessionsHeld]).toEqual([
        live.base,
        0,
        live.base,
        live.sessionsHeld,
      ]);
    }
    for (const t of st.teachers) {
      const nov = payMonths(st, t.id).find((r) => r.month === "2026-11-01");
      if (nov) expect(nov.late).toBe(0);
    }
  });

  it("rebuilding from the same data gives the same figures (nothing is applied twice)", () => {
    const data = fresh();
    const a = build(data);
    const b = build(data);
    const t = teachers[0]!.id;
    expect(payMonths(b, t)).toEqual(payMonths(a, t));
  });

  it("approves a month, pays it, and refuses paying more than remains", () => {
    const data = fresh();
    let st = build(data);
    const t = st.teachers.find((x) => payMonths(st, x.id).some((r) => r.month === "2026-11-01"))!;
    const nov = payMonths(st, t.id).find((r) => r.month === "2026-11-01")!;
    const preview = demoStatement(st, data, t.id, "2026-11-01", "Demo", null);
    expect(preview.status).toBe("open");
    expect(preview.figures.due).toBe(nov.due);

    applyDemoPay(st, data, {
      kind: "approve",
      teacherId: t.id,
      month: "2026-11-01",
      expectedDue: nov.due,
      by: "Owner",
    });
    data.seq += 1;
    st = build(data);
    const approved = demoStatement(st, data, t.id, "2026-11-01", "Demo", null);
    expect(approved.status).toBe("approved");
    expect(approved.sessions).toEqual(preview.sessions);

    const remaining = approved.figures.remaining;
    expect(() =>
      applyDemoPay(st, data, {
        kind: "payout",
        teacherId: t.id,
        payoutKind: "payout",
        amount: remaining + 1,
        method: "cash",
        date: TODAY,
        month: "2026-11-01",
        by: "Owner",
      }),
    ).toThrow("This is more than what remains for this month.");
    expect(() =>
      applyDemoPay(st, data, {
        kind: "adjustment",
        teacherId: t.id,
        adjustmentKind: "bonus",
        month: "2026-11-01",
        amount: 1000,
        reason: "Late bonus",
        by: "Owner",
      }),
    ).toThrow("This month is approved; record it in the open month.");
  });

  it("an advance reduces the next statement", () => {
    const data = fresh();
    let st = build(data);
    const t = st.teachers[0]!.id;
    const before = payMonths(st, t).find((r) => r.month === "2026-11-01")!;
    applyDemoPay(st, data, {
      kind: "payout",
      teacherId: t,
      payoutKind: "advance",
      amount: 10000,
      method: "cash",
      date: TODAY,
      reason: "School fees",
      by: "Owner",
    });
    data.seq += 1;
    st = build(data);
    const after = payMonths(st, t).find((r) => r.month === "2026-11-01")!;
    expect(after.due).toBe(before.due);
    expect(after.advanceDeducted).toBe(Math.min(10000, Math.max(before.due, 0)));
    expect(demoStatement(st, data, t, "2026-11-01", "Demo", null).advances).toHaveLength(1);
  });
});
