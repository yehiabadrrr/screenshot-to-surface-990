import { describe, expect, it } from "vitest";
import {
  applyCheckIn,
  applyUndo,
  buildDoorModel,
  cardFor,
  counterFor,
  type DoorPayment,
  type DoorSnapshot,
} from "./model";
import { searchStudents } from "./search";

const rule = (over: Record<string, unknown>) => ({
  rule_kind: null,
  fee_piastres: null,
  session_rate_piastres: null,
  charge_no_show: null,
  package_sessions: null,
  package_price_piastres: null,
  count_no_show: null,
  term_price_piastres: null,
  term_installments: null,
  ...over,
});
const P = "c-physics";
const M = "c-math";
const snap: DoorSnapshot = {
  date: "2026-12-17",
  taken_at: "2026-12-17T13:40:00Z",
  classes: [
    {
      id: P,
      class_code: "C-101",
      name: "فيزيا",
      branch_id: "b1",
      branch_name: "Main",
      start_time: "16:00:00",
      duration_minutes: 90,
      ...rule({ rule_kind: "per_session", session_rate_piastres: 10000, charge_no_show: false }),
    },
  ],
  sessions: [{ id: "sess-p", class_id: P, status: "draft" }],
  all_classes: [
    {
      id: P,
      class_code: "C-101",
      name: "فيزيا",
      branch_id: "b1",
      ...rule({ rule_kind: "per_session", session_rate_piastres: 10000, charge_no_show: false }),
    },
    {
      id: M,
      class_code: "C-102",
      name: "رياضة",
      branch_id: "b1",
      ...rule({ rule_kind: "monthly", fee_piastres: 40000 }),
    },
  ],
  enrollments: [
    { id: "e1", student_id: "s1", class_id: P, ...rule({}) },
    { id: "e2", student_id: "s2", class_id: P, ...rule({}) },
    { id: "e3", student_id: "s3", class_id: M, ...rule({}) },
  ],
  students: [
    {
      id: "s1",
      code: "S-1001",
      name: "أحمد علي",
      phone: "01012345678",
      parent_phone: "01198761111",
      grade: "3",
      status: "Active",
      branch_id: "b1",
    },
    {
      id: "s2",
      code: "S-1002",
      name: "هدى حسن",
      phone: "01022223333",
      parent_phone: null,
      grade: "3",
      status: "Active",
      branch_id: "b1",
    },
    {
      id: "s3",
      code: "S-1003",
      name: "مريم سامي",
      phone: "01044445555",
      parent_phone: null,
      grade: "3",
      status: "Active",
      branch_id: "b1",
    },
    {
      id: "s4",
      code: "S-1004",
      name: "يوسف عادل",
      phone: "01066667777",
      parent_phone: null,
      grade: "3",
      status: "Active",
      branch_id: "b1",
    },
  ],
  balances: { s1: 0, s2: 20000, s3: 40000 },
  packages: [],
  attendance: [{ session_id: "sess-p", student_id: "s2", status: "present", checkin_id: null }],
  door_payments: [],
};
const pay = (id: string, amount: number): DoorPayment => ({
  id,
  entry_code: "TX-1",
  receipt_no: 1,
  amount_piastres: amount,
  method: "cash",
  reference: null,
  by: "Desk",
  at: "",
  possible_duplicate_of: null,
});

describe("door model", () => {
  const m = buildDoorModel(snap);
  it("builds today's sessions, the search index and the roster", () => {
    expect(m.sessions).toEqual([
      { id: P, classId: P, classCode: "C-101", branch: "Main", start: "16:00", minutes: 90 },
    ]);
    expect(searchStudents(m.index, "1111").map((s) => s.id)).toEqual(["s1"]);
    expect(m.roster.get(P)?.size).toBe(2);
  });
  it("cards: per session due, overdue with arrears, make-up, not enrolled", () => {
    expect(cardFor(m, P, "s1").status).toMatchObject({ kind: "due", suggested: 10000 });
    expect(cardFor(m, P, "s2")).toMatchObject({
      present: true,
      status: { kind: "overdue", suggested: 30000 },
    });
    expect(cardFor(m, P, "s3")).toMatchObject({
      makeupEnrollmentId: "e3",
      makeupClassId: M,
      status: { kind: "makeup", suggested: 40000 },
    });
    expect(cardFor(m, P, "s4").status.kind).toBe("not_enrolled");
  });
  it("counts present / expected / collected for the session", () => {
    expect(counterFor(m, P)).toEqual({ present: 1, expected: 2, collected: 0 });
  });
  it("a check-in shows at once, and the server's confirmation of the same payment does not count twice", () => {
    const a = applyCheckIn(m, P, "s1", pay("k1", 10000));
    const b = applyCheckIn(a, P, "s1", { ...pay("k1", 10000), receipt_no: 7 });
    expect(counterFor(b, P)).toEqual({ present: 2, expected: 2, collected: 10000 });
    expect(b.balances.get("s1")).toBe(-10000);
    expect(cardFor(b, P, "s1").collected[0]?.receipt_no).toBe(7);
    // Per session: never "paid" before approval, but "Collect more" knows today's session is covered.
    expect(cardFor(b, P, "s1")).toMatchObject({ status: { kind: "due" }, collectMore: 0 });
    const half = applyCheckIn(m, P, "s1", pay("k2", 5000));
    expect(cardFor(half, P, "s1").collectMore).toBe(5000);
    expect(m.marks.has(`${P}|s1`)).toBe(false); // the old model is untouched
  });
  it("undo removes the payment and the mark this check-in made", () => {
    const a = applyCheckIn(m, P, "s1", pay("k1", 10000));
    const u = applyUndo(a, P, "s1", "k1", true);
    expect(counterFor(u, P)).toEqual({ present: 1, expected: 2, collected: 0 });
    expect(u.balances.get("s1")).toBe(0);
  });
});
