/**
 * Teacher pay cases shared by the engine and the database (step 7). Each case is a small center, built in phases;
 * after each phase the expected figures must hold.
 *
 * - src/lib/teacher-pay-engine.test.ts runs them on src/lib/teacher-pay-engine.ts.
 * - src/test/teacher-pay-pgtap.test.ts writes them as supabase/tests/09_step7_teacher_pay_cases.test.sql, which runs
 *   on PGlite in `npm test` and on real pgTAP in CI (`supabase test db`).
 *
 * Every figure below is calculated by hand (the working is in the comments) and is in piastres.
 * Dates are business dates. '@month' is the first day of the current Cairo month when the test runs.
 *
 * Students: a class with `students: n` has students `<class>-1` … `<class>-n`, enrolled in it; extra students are
 * enrolled in the classes listed. A session's `present: n` marks the class's first n students present, then
 * `absent` more absent; `makeups` are students of other classes marked present as make-ups.
 */
import type { PayKind } from "@/lib/teacher-pay-engine";

export type Code = "22023" | "40001" | "42501" | "55000";
export interface CaseRule {
  from: string;
  kind: PayKind;
  amount?: number;
  percent?: number;
}
export interface CaseTeacher {
  key: string;
  branch?: string | null;
  rules: CaseRule[];
  leftOn?: string;
  /** Earlier times away, ended by a return. */
  away?: { left: string; returned: string }[];
}
export interface CaseClass {
  key: string;
  teacher: string;
  branch?: string;
  students: number;
}
export interface CaseSession {
  key: string;
  class: string;
  date: string;
  teacher?: string;
  present: number;
  absent?: number;
  makeups?: string[];
  draft?: boolean;
}
export type CaseEntry =
  | {
      key?: string;
      type: "invoice" | "payment" | "refund" | "discount";
      student: string;
      class?: string | null;
      amount: number;
      date: string;
      method?: "cash" | "instapay" | "wallet" | "fawry" | "bank";
    }
  | { key?: string; type: "reversal"; of: string; date: string };
export type CaseAction = { refused?: Code } & (
  | { do: "approve"; teacher: string; month: string; due: number }
  | { do: "bonus" | "deduction"; teacher: string; month: string; amount: number; key?: string }
  | { do: "advance"; teacher: string; amount: number; date: string; key?: string }
  | {
      do: "payout";
      teacher: string;
      month: string;
      amount: number;
      date: string;
      method?: "cash" | "instapay" | "wallet" | "fawry" | "bank";
      key?: string;
    }
  | { do: "reverse"; of: string; key?: string }
  | { do: "rule"; teacher: string; from: string; kind: PayKind; amount?: number; percent?: number }
  | { do: "classTeacher"; class: string; teacher: string }
);
export interface CaseExpect {
  teacher: string;
  month: string;
  missing?: true;
  status?: "open" | "approved";
  sessionsHeld?: number;
  presentStudents?: number;
  collections?: number;
  base?: number;
  late?: number;
  bonuses?: number;
  deductions?: number;
  due?: number;
  advanceDeducted?: number;
  payouts?: number;
  paid?: number;
  remaining?: number;
  /**
   * "Changes to earlier months" on the month's statement: the base approved for the month, what later statements
   * already carried of its changes, and its base now. The statement's late changes are the sum of now − approved −
   * carried.
   */
  lateLines?: CaseLateLine[];
}
export interface CaseLateLine {
  month: string;
  approved: number;
  carried: number;
  now: number;
}
export interface CaseReportRow {
  /** A branch name, "none" (teachers without a branch) or "total". */
  branch: string;
  missing?: true;
  billed?: number;
  discounts?: number;
  collected?: number;
  unassigned?: number;
  outstanding?: number;
  prepaid?: number;
  owing?: number;
  dues?: number;
  payouts?: number;
  net?: number;
}
export interface CasePhase {
  label: string;
  sessions?: CaseSession[];
  approveSessions?: string[];
  /** Attendance changed after approval: present students made absent (negative) or absent ones present. */
  amend?: { session: string; presentDelta: number }[];
  entries?: CaseEntry[];
  actions?: CaseAction[];
  expect?: CaseExpect[];
  report?: { month: string; rows: CaseReportRow[] };
}
export interface PayCase {
  name: string;
  branches?: string[];
  teachers: CaseTeacher[];
  classes: CaseClass[];
  extraStudents?: { key: string; branch?: string; classes: string[] }[];
  phases: CasePhase[];
}

/** The expected fields, in the database's column names. */
export const EXPECT_COLUMNS = {
  status: "status",
  sessionsHeld: "sessions_held",
  presentStudents: "present_students",
  collections: "collections_piastres",
  base: "base_payable_piastres",
  late: "late_changes_piastres",
  bonuses: "bonuses_piastres",
  deductions: "deductions_piastres",
  due: "due_piastres",
  advanceDeducted: "advance_deducted_piastres",
  payouts: "payouts_piastres",
  paid: "paid_piastres",
  remaining: "remaining_piastres",
} as const satisfies Record<
  Exclude<keyof CaseExpect, "teacher" | "month" | "missing" | "lateLines">,
  string
>;
export const REPORT_COLUMNS = {
  billed: "billed_piastres",
  discounts: "discounts_piastres",
  collected: "collected_piastres",
  unassigned: "unassigned_piastres",
  outstanding: "outstanding_piastres",
  prepaid: "prepaid_piastres",
  owing: "owing_students",
  dues: "teacher_dues_piastres",
  payouts: "payouts_piastres",
  net: "net_piastres",
} as const satisfies Record<Exclude<keyof CaseReportRow, "branch" | "missing">, string>;

const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

/* ======================================================================================================
 * The hand-calculated month: November 2026, two branches, five teachers, one of each pay rule.
 * ==================================================================================================== */
const handMonth: PayCase = {
  name: "hand-calculated month (November 2026)",
  branches: ["Main", "Nasr City"],
  teachers: [
    { key: "A", branch: "Main", rules: [{ from: "2026-01-01", kind: "percentage", percent: 35 }] },
    {
      key: "B",
      branch: "Main",
      rules: [{ from: "2026-01-01", kind: "per_present_student", amount: 2500 }],
    },
    {
      key: "C",
      branch: "Nasr City",
      rules: [{ from: "2026-01-01", kind: "per_session", amount: 60000 }],
    },
    {
      key: "D",
      branch: "Nasr City",
      rules: [{ from: "2026-11-01", kind: "fixed_monthly", amount: 300000 }],
    },
    {
      key: "E",
      branch: "Nasr City",
      rules: [{ from: "2026-01-01", kind: "room_rent", amount: 15000 }],
    },
  ],
  classes: [
    { key: "C101", teacher: "A", branch: "Main", students: 11 },
    { key: "C102", teacher: "B", branch: "Main", students: 12 },
    { key: "C103", teacher: "C", branch: "Nasr City", students: 6 },
    { key: "C104", teacher: "E", branch: "Nasr City", students: 13 },
  ],
  // X is in two classes, so a payment without a class cannot be linked to one: an "unassigned collection".
  extraStudents: [{ key: "X", branch: "Main", classes: ["C101", "C102"] }],
  phases: [
    {
      label: "October and November as recorded",
      sessions: [
        { key: "101-03", class: "C101", date: "2026-11-03", present: 10 },
        { key: "101-10", class: "C101", date: "2026-11-10", present: 9 },
        // C substitutes for A: C is paid for it, A is not.
        { key: "101-17", class: "C101", date: "2026-11-17", teacher: "C", present: 8 },
        { key: "101-24", class: "C101", date: "2026-11-24", present: 10 },
        { key: "102-04", class: "C102", date: "2026-11-04", present: 12 },
        { key: "102-11", class: "C102", date: "2026-11-11", present: 11 },
        // C101-11 makes up a C101 session in C102: B is paid for the make-up student.
        { key: "102-18", class: "C102", date: "2026-11-18", present: 12, makeups: ["C101-11"] },
        { key: "102-25", class: "C102", date: "2026-11-25", present: 10 },
        // Not approved by month end: not in November's statement.
        { key: "102-30", class: "C102", date: "2026-11-30", present: 9, draft: true },
        ...["05", "12", "19"].map((d) => ({
          key: `103-${d}`,
          class: "C103",
          date: `2026-11-${d}`,
          present: 6,
        })),
        ...["06", "13", "20", "27"].map((d) => ({
          key: `104-${d}`,
          class: "C104",
          date: `2026-11-${d}`,
          present: 12,
        })),
      ],
      entries: [
        // Billed: Main 12 × 400 + C102 2,700 = 7,500 EGP; Nasr City packages 6 × 400 + C104 13 × 300 = 6,300 EGP.
        ...[...range(11).map((n) => `C101-${n}`), "X"].map((student) => ({
          type: "invoice" as const,
          student,
          class: "C101",
          amount: 40000,
          date: "2026-11-01",
        })),
        ...range(13).map((n) => ({
          type: "invoice" as const,
          student: `C104-${n}`,
          class: "C104",
          amount: 30000,
          date: "2026-11-01",
        })),
        ...range(12).map((n) => ({
          type: "invoice" as const,
          student: `C102-${n}`,
          class: "C102",
          amount: n <= 10 ? 24000 : n === 11 ? 18000 : 12000,
          date: "2026-11-30",
        })),
        ...range(6).map((n) => ({
          type: "invoice" as const,
          student: `C103-${n}`,
          class: "C103",
          amount: 40000,
          date: "2026-11-02",
        })),
        { type: "discount", student: "C101-10", class: "C101", amount: 10000, date: "2026-11-02" },
        // C101 collections in November: 8 × 400 + 250 + 160 + 200 + 400 − 400 (October payment reversed) − 200 refund
        // = 3,610 EGP. Shared by sessions: A taught 3 of 4 → 2,707.50 EGP; C 1 of 4 → 902.50 EGP.
        {
          key: "oct-101-1",
          type: "payment",
          student: "C101-1",
          class: "C101",
          amount: 40000,
          date: "2026-10-28",
        },
        { type: "reversal", of: "oct-101-1", date: "2026-11-09" },
        ...(
          [
            ["C101-1", "03"],
            ["C101-2", "03"],
            ["C101-3", "04"],
            ["C101-4", "05"],
            ["C101-5", "06"],
            ["C101-6", "09"],
            ["C101-7", "10"],
          ] as const
        ).map(([student, d]) => ({
          type: "payment" as const,
          student,
          class: "C101",
          amount: 40000,
          date: `2026-11-${d}`,
        })),
        {
          key: "pay-101-8",
          type: "payment",
          student: "C101-8",
          class: "C101",
          amount: 40000,
          date: "2026-11-24",
          method: "instapay",
        },
        { type: "payment", student: "C101-9", class: "C101", amount: 25000, date: "2026-11-10" },
        {
          type: "payment",
          student: "C101-9",
          class: "C101",
          amount: 16000,
          date: "2026-11-17",
          method: "wallet",
        },
        { type: "payment", student: "C101-10", class: "C101", amount: 20000, date: "2026-11-12" },
        // Paid at the door on the day of the make-up: counts for the student's own class.
        { type: "payment", student: "C101-11", class: "C101", amount: 40000, date: "2026-11-18" },
        { type: "refund", student: "C101-9", class: "C101", amount: 20000, date: "2026-11-20" },
        { type: "payment", student: "X", class: null, amount: 50000, date: "2026-11-10" },
        ...range(10).map((n) => ({
          type: "payment" as const,
          student: `C102-${n}`,
          class: "C102",
          amount: 24000,
          date: "2026-11-25",
        })),
        { type: "payment", student: "C103-1", class: "C103", amount: 40000, date: "2026-11-02" },
        {
          type: "payment",
          student: "C103-2",
          class: "C103",
          amount: 40000,
          date: "2026-11-02",
          method: "fawry",
        },
        { type: "payment", student: "C103-3", class: "C103", amount: 20000, date: "2026-11-12" },
        // C104: 11 × 300 + (300 reversed) + 150 = 3,450 EGP.
        ...range(11).map((n) => ({
          type: "payment" as const,
          student: `C104-${n}`,
          class: "C104",
          amount: 30000,
          date: "2026-11-06",
        })),
        {
          key: "pay-104-12",
          type: "payment",
          student: "C104-12",
          class: "C104",
          amount: 30000,
          date: "2026-11-13",
        },
        { type: "reversal", of: "pay-104-12", date: "2026-11-14" },
        {
          type: "payment",
          student: "C104-13",
          class: "C104",
          amount: 15000,
          date: "2026-11-20",
          method: "bank",
        },
      ],
      actions: [
        { do: "advance", teacher: "C", amount: 50000, date: "2026-11-15", key: "adv-c" },
        { do: "bonus", teacher: "A", month: "2026-11-01", amount: 20000, key: "bonus-a" },
        { do: "deduction", teacher: "B", month: "2026-11-01", amount: 10000 },
      ],
      expect: [
        // A, October: C101 had no session in October, so its teacher gets all of it: 35% × 400 = 140 EGP.
        {
          teacher: "A",
          month: "2026-10-01",
          status: "open",
          sessionsHeld: 0,
          collections: 40000,
          base: 14000,
          due: 14000,
        },
        // A, November: 35% × 2,707.50 = 947.625 → 947.63 EGP; + 200 bonus = 1,147.63 EGP.
        {
          teacher: "A",
          month: "2026-11-01",
          status: "open",
          sessionsHeld: 3,
          presentStudents: 29,
          collections: 270750,
          base: 94763,
          late: 0,
          bonuses: 20000,
          due: 114763,
          advanceDeducted: 0,
        },
        // B: 12 + 11 + 13 + 10 = 46 present × 25 = 1,150 EGP − 100 deduction.
        {
          teacher: "B",
          month: "2026-11-01",
          status: "open",
          sessionsHeld: 4,
          presentStudents: 46,
          base: 115000,
          deductions: 10000,
          due: 105000,
        },
        // C: 3 own sessions + 1 substitute = 4 × 600 = 2,400 EGP; the 500 EGP advance is deducted.
        {
          teacher: "C",
          month: "2026-11-01",
          status: "open",
          sessionsHeld: 4,
          presentStudents: 26,
          collections: 190250,
          base: 240000,
          due: 240000,
          advanceDeducted: 50000,
          paid: 50000,
          remaining: 190000,
        },
        {
          teacher: "D",
          month: "2026-11-01",
          status: "open",
          sessionsHeld: 0,
          base: 300000,
          due: 300000,
        },
        // E: 3,450 − 150 rent × 4 sessions = 2,850 EGP.
        {
          teacher: "E",
          month: "2026-11-01",
          status: "open",
          sessionsHeld: 4,
          presentStudents: 48,
          collections: 345000,
          base: 285000,
          due: 285000,
        },
      ],
    },
    {
      label: "November approved and partly paid",
      actions: [
        { do: "approve", teacher: "A", month: "2026-10-01", due: 14000 },
        { do: "approve", teacher: "A", month: "2026-11-01", due: 114763 },
        { do: "approve", teacher: "B", month: "2026-11-01", due: 105000 },
        { do: "approve", teacher: "C", month: "2026-11-01", due: 240000 },
        { do: "approve", teacher: "D", month: "2026-11-01", due: 300000 },
        { do: "approve", teacher: "E", month: "2026-11-01", due: 285000 },
        {
          do: "payout",
          teacher: "A",
          month: "2026-11-01",
          amount: 114763,
          date: "2026-12-02",
          method: "instapay",
        },
        { do: "payout", teacher: "D", month: "2026-11-01", amount: 150000, date: "2026-12-02" },
      ],
      // Due 10,447.63 EGP; paid 3,147.63 (A 1,147.63 + C's advance 500 + D 1,500); remaining 7,300 EGP.
      expect: [
        {
          teacher: "A",
          month: "2026-10-01",
          status: "approved",
          due: 14000,
          paid: 0,
          remaining: 14000,
        },
        {
          teacher: "A",
          month: "2026-11-01",
          status: "approved",
          base: 94763,
          due: 114763,
          payouts: 114763,
          paid: 114763,
          remaining: 0,
        },
        {
          teacher: "B",
          month: "2026-11-01",
          status: "approved",
          due: 105000,
          paid: 0,
          remaining: 105000,
        },
        {
          teacher: "C",
          month: "2026-11-01",
          status: "approved",
          due: 240000,
          advanceDeducted: 50000,
          payouts: 0,
          paid: 50000,
          remaining: 190000,
        },
        {
          teacher: "D",
          month: "2026-11-01",
          status: "approved",
          due: 300000,
          payouts: 150000,
          paid: 150000,
          remaining: 150000,
        },
        {
          teacher: "E",
          month: "2026-11-01",
          status: "approved",
          due: 285000,
          paid: 0,
          remaining: 285000,
        },
      ],
      // Outstanding at 30 November. Main: C101-9 190 + C101-10 100 + C102-11 180 + C102-12 120 = 590 EGP (4 owe);
      // X prepaid 100. Nasr City: C103-3 200 + C103-4..6 1,200 + C104-12 300 + C104-13 150 = 1,850 EGP (6 owe).
      // Dues by the teacher's branch: Main A + B = 2,197.63; Nasr City C + D + E = 8,250. Payouts dated in
      // November: C's advance (Nasr City). Net = collected − dues.
      report: {
        month: "2026-11-01",
        rows: [
          {
            branch: "Main",
            billed: 750000,
            discounts: 10000,
            collected: 651000,
            unassigned: 50000,
            outstanding: 59000,
            prepaid: 10000,
            owing: 4,
            dues: 219763,
            payouts: 0,
            net: 431237,
          },
          {
            branch: "Nasr City",
            billed: 630000,
            discounts: 0,
            collected: 445000,
            unassigned: 0,
            outstanding: 185000,
            prepaid: 0,
            owing: 6,
            dues: 825000,
            payouts: 50000,
            net: -380000,
          },
          { branch: "none", missing: true },
          {
            branch: "total",
            billed: 1380000,
            discounts: 10000,
            collected: 1096000,
            unassigned: 50000,
            outstanding: 244000,
            prepaid: 10000,
            owing: 10,
            dues: 1044763,
            payouts: 50000,
            net: 51237,
          },
        ],
      },
    },
    {
      label: "after approval: a December reversal and a late session",
      // C101-8's November payment is reversed on 2 December: it counts in December, November stays as approved.
      entries: [{ type: "reversal", of: "pay-101-8", date: "2026-12-02" }],
      // The 30 November session is approved late: B's 9 more present students reach the next statement.
      approveSessions: ["102-30"],
      expect: [
        {
          teacher: "A",
          month: "2026-11-01",
          status: "approved",
          base: 94763,
          due: 114763,
          remaining: 0,
        },
        // C101 had no December session: the −400 EGP goes to its teacher. 35% × −400 = −140 EGP.
        {
          teacher: "A",
          month: "2026-12-01",
          status: "open",
          collections: -40000,
          base: -14000,
          late: 0,
          due: -14000,
        },
        { teacher: "B", month: "2026-11-01", status: "approved", presentStudents: 46, due: 105000 },
        // November now gives 55 × 25 = 1,375 EGP; 1,150 was approved: 225 EGP late.
        {
          teacher: "B",
          month: "2026-12-01",
          status: "open",
          sessionsHeld: 0,
          base: 0,
          late: 22500,
          due: 22500,
        },
      ],
    },
    {
      label: "closed months refuse changes",
      actions: [
        { do: "bonus", teacher: "B", month: "2026-11-01", amount: 5000, refused: "55000" },
        { do: "reverse", of: "bonus-a", refused: "55000" },
        {
          do: "rule",
          teacher: "B",
          from: "2026-11-15",
          kind: "per_present_student",
          amount: 3000,
          refused: "55000",
        },
        { do: "rule", teacher: "B", from: "@month", kind: "per_present_student", amount: 3000 },
        {
          do: "payout",
          teacher: "E",
          month: "2026-11-01",
          amount: 300000,
          date: "2026-12-02",
          refused: "22023",
        },
        {
          do: "payout",
          teacher: "B",
          month: "2026-12-01",
          amount: 1000,
          date: "2026-12-02",
          refused: "55000",
        },
        { do: "approve", teacher: "A", month: "@month", due: 0, refused: "22023" },
      ],
      expect: [
        { teacher: "A", month: "2026-11-01", status: "approved", bonuses: 20000, due: 114763 },
        { teacher: "B", month: "2026-11-01", status: "approved", base: 115000, due: 105000 },
        { teacher: "E", month: "2026-11-01", status: "approved", remaining: 285000 },
      ],
    },
  ],
};

/* ======================================================================================================
 * One rule at a time
 * ==================================================================================================== */
const cases: PayCase[] = [
  handMonth,
  {
    name: "percentage with partial payments, reversals and a refund",
    teachers: [{ key: "T", rules: [{ from: "2026-01-01", kind: "percentage", percent: 40 }] }],
    classes: [{ key: "K", teacher: "T", students: 3 }],
    phases: [
      {
        label: "October and November",
        entries: [
          { type: "payment", student: "K-1", class: "K", amount: 30000, date: "2026-10-05" },
          {
            key: "p2",
            type: "payment",
            student: "K-2",
            class: "K",
            amount: 15000,
            date: "2026-10-06",
          },
          { type: "reversal", of: "p2", date: "2026-10-07" },
          {
            key: "p3",
            type: "payment",
            student: "K-3",
            class: "K",
            amount: 45000,
            date: "2026-10-08",
          },
          { type: "reversal", of: "p3", date: "2026-11-03" },
          { type: "payment", student: "K-3", class: "K", amount: 45000, date: "2026-11-03" },
          { type: "refund", student: "K-1", class: "K", amount: 5000, date: "2026-11-10" },
        ],
        // October 300 + 150 − 150 + 450 = 750 EGP → 300 EGP. November −450 + 450 − 50 = −50 EGP → −20 EGP.
        expect: [
          {
            teacher: "T",
            month: "2026-10-01",
            status: "open",
            collections: 75000,
            base: 30000,
            due: 30000,
          },
          {
            teacher: "T",
            month: "2026-11-01",
            status: "open",
            collections: -5000,
            base: -2000,
            due: -2000,
          },
        ],
      },
      {
        label: "October approved",
        actions: [{ do: "approve", teacher: "T", month: "2026-10-01", due: 30000 }],
        expect: [
          { teacher: "T", month: "2026-10-01", status: "approved", base: 30000, remaining: 30000 },
          {
            teacher: "T",
            month: "2026-11-01",
            status: "open",
            late: 0,
            due: -2000,
            remaining: -2000,
          },
        ],
      },
    ],
  },
  {
    name: "per present student with make-ups",
    teachers: [
      { key: "T", rules: [{ from: "2026-01-01", kind: "per_present_student", amount: 2000 }] },
      { key: "U", rules: [{ from: "2026-01-01", kind: "per_session", amount: 10000 }] },
    ],
    classes: [
      { key: "K1", teacher: "T", students: 5 },
      { key: "K2", teacher: "U", students: 2 },
    ],
    phases: [
      {
        label: "November",
        sessions: [
          {
            key: "k1-03",
            class: "K1",
            date: "2026-11-03",
            present: 4,
            absent: 1,
            makeups: ["K2-1"],
          },
          { key: "k1-10", class: "K1", date: "2026-11-10", present: 5 },
          { key: "k2-04", class: "K2", date: "2026-11-04", present: 2, makeups: ["K1-1"] },
        ],
        // T: (4 + 1 make-up) + 5 = 10 present × 20 = 200 EGP. U: one session, 3 present (one a make-up).
        expect: [
          { teacher: "T", month: "2026-11-01", sessionsHeld: 2, presentStudents: 10, base: 20000 },
          { teacher: "U", month: "2026-11-01", sessionsHeld: 1, presentStudents: 3, base: 10000 },
        ],
      },
    ],
  },
  {
    name: "per session with a substitute",
    teachers: [
      { key: "T1", rules: [{ from: "2026-01-01", kind: "per_session", amount: 50000 }] },
      { key: "T2", rules: [{ from: "2026-01-01", kind: "percentage", percent: 50 }] },
    ],
    classes: [
      { key: "K1", teacher: "T1", students: 3 },
      { key: "K2", teacher: "T2", students: 2 },
    ],
    phases: [
      {
        label: "November",
        sessions: [
          { key: "k1-02", class: "K1", date: "2026-11-02", present: 3 },
          { key: "k1-09", class: "K1", date: "2026-11-09", present: 3 },
          { key: "k1-16", class: "K1", date: "2026-11-16", teacher: "T2", present: 3 },
          { key: "k1-23", class: "K1", date: "2026-11-23", present: 3 },
        ],
        entries: [
          ...range(3).map((n) => ({
            type: "payment" as const,
            student: `K1-${n}`,
            class: "K1",
            amount: 40000,
            date: "2026-11-02",
          })),
          ...range(2).map((n) => ({
            type: "payment" as const,
            student: `K2-${n}`,
            class: "K2",
            amount: 30000,
            date: "2026-11-03",
          })),
        ],
        // T1: 3 sessions × 500 = 1,500 EGP. T2: ¼ of K1's 1,200 = 300 + all of K2's 600 = 900 → 50% = 450 EGP.
        expect: [
          { teacher: "T1", month: "2026-11-01", sessionsHeld: 3, collections: 90000, base: 150000 },
          { teacher: "T2", month: "2026-11-01", sessionsHeld: 1, collections: 90000, base: 45000 },
        ],
      },
      {
        label: "K1 moves to T2 afterwards",
        actions: [{ do: "classTeacher", class: "K1", teacher: "T2" }],
        expect: [
          { teacher: "T1", month: "2026-11-01", sessionsHeld: 3, collections: 90000, base: 150000 },
          { teacher: "T2", month: "2026-11-01", sessionsHeld: 1, collections: 90000, base: 45000 },
        ],
      },
    ],
  },
  {
    name: "fixed monthly, raised, then the teacher leaves",
    teachers: [
      {
        key: "T",
        rules: [
          { from: "2026-08-01", kind: "fixed_monthly", amount: 300000 },
          { from: "2026-10-01", kind: "fixed_monthly", amount: 350000 },
        ],
        leftOn: "2026-10-15",
      },
    ],
    classes: [],
    phases: [
      {
        label: "August to the month the teacher left",
        expect: [
          { teacher: "T", month: "2026-08-01", status: "open", base: 300000, due: 300000 },
          { teacher: "T", month: "2026-09-01", status: "open", base: 300000, due: 300000 },
          { teacher: "T", month: "2026-10-01", status: "open", base: 350000, due: 350000 },
          { teacher: "T", month: "2026-11-01", missing: true },
        ],
      },
      {
        label: "approved in order",
        actions: [
          { do: "approve", teacher: "T", month: "2026-09-01", due: 300000, refused: "55000" },
          { do: "approve", teacher: "T", month: "2026-08-01", due: 300000 },
          { do: "approve", teacher: "T", month: "2026-09-01", due: 300000 },
          { do: "approve", teacher: "T", month: "2026-10-01", due: 350000 },
        ],
        expect: [
          { teacher: "T", month: "2026-10-01", status: "approved", due: 350000, remaining: 350000 },
          { teacher: "T", month: "2026-11-01", missing: true },
        ],
      },
    ],
  },
  {
    name: "room rent below zero",
    teachers: [{ key: "T", rules: [{ from: "2026-01-01", kind: "room_rent", amount: 20000 }] }],
    classes: [{ key: "K", teacher: "T", students: 2 }],
    phases: [
      {
        label: "November",
        sessions: ["02", "09", "16", "23"].map((d) => ({
          key: `k-${d}`,
          class: "K",
          date: `2026-11-${d}`,
          present: 2,
        })),
        entries: [
          { type: "payment", student: "K-1", class: "K", amount: 30000, date: "2026-11-02" },
          { type: "payment", student: "K-2", class: "K", amount: 20000, date: "2026-11-03" },
        ],
        // 500 EGP collected − 200 × 4 rent = −300 EGP: the teacher owes the center.
        expect: [
          { teacher: "T", month: "2026-11-01", collections: 50000, base: -30000, due: -30000 },
        ],
      },
      {
        label: "approved; nothing to pay out",
        actions: [
          { do: "approve", teacher: "T", month: "2026-11-01", due: -30000 },
          {
            do: "payout",
            teacher: "T",
            month: "2026-11-01",
            amount: 1,
            date: "2026-12-01",
            refused: "22023",
          },
        ],
        expect: [
          {
            teacher: "T",
            month: "2026-11-01",
            status: "approved",
            due: -30000,
            advanceDeducted: 0,
            remaining: -30000,
          },
        ],
      },
    ],
  },
  {
    name: "rounding to the piastre",
    teachers: [
      { key: "T", rules: [{ from: "2026-01-01", kind: "percentage", percent: 50 }] },
      { key: "U", rules: [{ from: "2026-01-01", kind: "per_session", amount: 1000 }] },
    ],
    classes: [
      { key: "K1", teacher: "T", students: 1 },
      { key: "K2", teacher: "T", students: 3 },
    ],
    phases: [
      {
        label: "September to November",
        sessions: [
          { key: "k2-07", class: "K2", date: "2026-09-07", present: 3 },
          { key: "k2-14", class: "K2", date: "2026-09-14", present: 3 },
          { key: "k2-21", class: "K2", date: "2026-09-21", teacher: "U", present: 3 },
        ],
        entries: [
          { type: "payment", student: "K2-1", class: "K2", amount: 33334, date: "2026-09-08" },
          { type: "payment", student: "K2-2", class: "K2", amount: 33334, date: "2026-09-08" },
          { type: "payment", student: "K2-3", class: "K2", amount: 33333, date: "2026-09-08" },
          { type: "payment", student: "K1-1", class: "K1", amount: 22221, date: "2026-10-05" },
          { type: "refund", student: "K1-1", class: "K1", amount: 22221, date: "2026-11-05" },
        ],
        // September: 1,000.01 EGP shared ⅔ / ⅓: T 666.6733 → 666.67, U 333.3367 → 333.34; T 50% → 333.335 → 333.34.
        // October 222.21 → 111.105 → 111.11. November −222.21 → −111.105 → −111.11 (half away from zero).
        expect: [
          { teacher: "T", month: "2026-09-01", collections: 66667, base: 33334 },
          { teacher: "U", month: "2026-09-01", sessionsHeld: 1, collections: 33334, base: 1000 },
          { teacher: "T", month: "2026-10-01", collections: 22221, base: 11111 },
          { teacher: "T", month: "2026-11-01", collections: -22221, base: -11111 },
        ],
      },
    ],
  },
  {
    name: "approval locks a month; late changes go to the next statement",
    teachers: [
      { key: "T", rules: [{ from: "2026-01-01", kind: "per_session", amount: 10000 }] },
      { key: "T2", rules: [{ from: "2026-01-01", kind: "per_present_student", amount: 1000 }] },
      { key: "T3", rules: [{ from: "2026-01-01", kind: "per_session", amount: 5000 }] },
    ],
    classes: [
      { key: "K", teacher: "T", students: 2 },
      { key: "K2", teacher: "T2", students: 5 },
      { key: "K3", teacher: "T3", students: 1 },
    ],
    phases: [
      {
        label: "October",
        sessions: [
          { key: "k-05", class: "K", date: "2026-10-05", present: 2 },
          { key: "k-12", class: "K", date: "2026-10-12", present: 2 },
          { key: "k-19", class: "K", date: "2026-10-19", present: 2, draft: true },
          { key: "k2-06", class: "K2", date: "2026-10-06", present: 5 },
          { key: "k3-s", class: "K3", date: "2026-09-08", present: 1 },
          { key: "k3-o", class: "K3", date: "2026-10-08", present: 1 },
        ],
        actions: [{ do: "bonus", teacher: "T", month: "2026-10-01", amount: 3000, key: "bonus-t" }],
        expect: [
          {
            teacher: "T",
            month: "2026-10-01",
            status: "open",
            sessionsHeld: 2,
            base: 20000,
            bonuses: 3000,
            due: 23000,
          },
          { teacher: "T2", month: "2026-10-01", status: "open", presentStudents: 5, due: 5000 },
          { teacher: "T3", month: "2026-09-01", status: "open", due: 5000 },
          { teacher: "T3", month: "2026-10-01", status: "open", due: 5000 },
        ],
      },
      {
        label: "October approved, in order and at the figure shown",
        actions: [
          { do: "approve", teacher: "T", month: "2026-10-01", due: 23000 },
          { do: "approve", teacher: "T2", month: "2026-10-01", due: 5000 },
          { do: "approve", teacher: "T3", month: "2026-10-01", due: 5000, refused: "55000" },
          { do: "approve", teacher: "T3", month: "2026-09-01", due: 4999, refused: "40001" },
          { do: "approve", teacher: "T3", month: "2026-09-01", due: 5000 },
          { do: "approve", teacher: "T3", month: "2026-10-01", due: 5000 },
        ],
        expect: [
          {
            teacher: "T",
            month: "2026-10-01",
            status: "approved",
            base: 20000,
            bonuses: 3000,
            due: 23000,
          },
          { teacher: "T3", month: "2026-09-01", status: "approved", due: 5000 },
          { teacher: "T3", month: "2026-10-01", status: "approved", due: 5000 },
        ],
      },
      {
        label: "late changes to October",
        approveSessions: ["k-19"],
        sessions: [{ key: "k-n02", class: "K", date: "2026-11-02", present: 2 }],
        amend: [{ session: "k2-06", presentDelta: -2 }],
        actions: [
          { do: "bonus", teacher: "T", month: "2026-10-01", amount: 1000, refused: "55000" },
          { do: "reverse", of: "bonus-t", refused: "55000" },
          {
            do: "rule",
            teacher: "T",
            from: "2026-10-15",
            kind: "per_session",
            amount: 12000,
            refused: "55000",
          },
          { do: "approve", teacher: "T", month: "2026-10-01", due: 23000, refused: "55000" },
        ],
        // October stays as approved. The late session (100 EGP) and the two students marked absent (−20 EGP) reach
        // the next statement.
        expect: [
          { teacher: "T", month: "2026-10-01", status: "approved", sessionsHeld: 2, due: 23000 },
          {
            teacher: "T",
            month: "2026-11-01",
            status: "open",
            sessionsHeld: 1,
            base: 10000,
            late: 10000,
            due: 20000,
            lateLines: [{ month: "2026-10-01", approved: 20000, carried: 0, now: 30000 }],
          },
          { teacher: "T2", month: "2026-10-01", status: "approved", presentStudents: 5, due: 5000 },
          {
            teacher: "T2",
            month: "2026-11-01",
            status: "open",
            base: 0,
            late: -2000,
            due: -2000,
            lateLines: [{ month: "2026-10-01", approved: 5000, carried: 0, now: 3000 }],
          },
        ],
      },
      {
        label: "November approved with its late changes",
        actions: [
          { do: "approve", teacher: "T", month: "2026-11-01", due: 20000 },
          { do: "deduction", teacher: "T", month: "2026-11-01", amount: 500, refused: "55000" },
        ],
        expect: [
          {
            teacher: "T",
            month: "2026-11-01",
            status: "approved",
            base: 10000,
            late: 10000,
            due: 20000,
            lateLines: [{ month: "2026-10-01", approved: 20000, carried: 0, now: 30000 }],
          },
          { teacher: "T", month: "2026-12-01", missing: true },
        ],
      },
      {
        label: "one more October session after November is approved",
        sessions: [{ key: "k-26", class: "K", date: "2026-10-26", present: 2 }],
        expect: [
          {
            teacher: "T",
            month: "2026-12-01",
            status: "open",
            base: 0,
            late: 10000,
            due: 10000,
            // 100 EGP of October's changes went into November; only the new session is left.
            lateLines: [{ month: "2026-10-01", approved: 20000, carried: 10000, now: 40000 }],
          },
        ],
      },
    ],
  },
  {
    name: "advances are deducted by the next statements",
    teachers: [{ key: "T", rules: [{ from: "2026-01-01", kind: "per_session", amount: 10000 }] }],
    classes: [{ key: "K", teacher: "T", students: 1 }],
    phases: [
      {
        label: "an advance before October's only session",
        sessions: [
          { key: "k-o", class: "K", date: "2026-10-05", present: 1 },
          { key: "k-n1", class: "K", date: "2026-11-02", present: 1 },
          { key: "k-n2", class: "K", date: "2026-11-09", present: 1 },
        ],
        actions: [{ do: "advance", teacher: "T", amount: 15000, date: "2026-10-01", key: "adv" }],
        expect: [
          {
            teacher: "T",
            month: "2026-10-01",
            status: "open",
            due: 10000,
            advanceDeducted: 10000,
            paid: 10000,
            remaining: 0,
          },
          {
            teacher: "T",
            month: "2026-11-01",
            status: "open",
            due: 20000,
            advanceDeducted: 0,
            remaining: 20000,
          },
        ],
      },
      {
        label: "October approved: the rest of the advance moves to November",
        actions: [{ do: "approve", teacher: "T", month: "2026-10-01", due: 10000 }],
        expect: [
          {
            teacher: "T",
            month: "2026-10-01",
            status: "approved",
            advanceDeducted: 10000,
            remaining: 0,
          },
          {
            teacher: "T",
            month: "2026-11-01",
            status: "open",
            due: 20000,
            advanceDeducted: 5000,
            remaining: 15000,
          },
        ],
      },
      {
        label: "November approved and paid in full",
        actions: [
          { do: "approve", teacher: "T", month: "2026-11-01", due: 20000 },
          {
            do: "payout",
            teacher: "T",
            month: "2026-11-01",
            amount: 15000,
            date: "2026-12-01",
            key: "pay-nov",
          },
          {
            do: "payout",
            teacher: "T",
            month: "2026-11-01",
            amount: 1,
            date: "2026-12-01",
            refused: "22023",
          },
        ],
        expect: [
          {
            teacher: "T",
            month: "2026-11-01",
            status: "approved",
            advanceDeducted: 5000,
            payouts: 15000,
            paid: 20000,
            remaining: 0,
          },
          { teacher: "T", month: "2026-12-01", missing: true },
        ],
      },
      {
        label: "the advance and the payout are reversed",
        actions: [
          { do: "reverse", of: "adv" },
          { do: "reverse", of: "pay-nov" },
        ],
        // The 150 EGP advance was already deducted: the next statement gives it back.
        expect: [
          {
            teacher: "T",
            month: "2026-11-01",
            status: "approved",
            advanceDeducted: 5000,
            payouts: 0,
            paid: 5000,
            remaining: 15000,
          },
          {
            teacher: "T",
            month: "2026-12-01",
            status: "open",
            due: 0,
            advanceDeducted: -15000,
            paid: -15000,
            remaining: 15000,
          },
        ],
      },
    ],
  },
  {
    name: "pay rules are versions; past months keep their rule",
    teachers: [
      {
        key: "T",
        rules: [
          { from: "2026-01-01", kind: "per_session", amount: 10000 },
          { from: "2026-10-15", kind: "per_session", amount: 12000 },
        ],
      },
    ],
    classes: [{ key: "K", teacher: "T", students: 1 }],
    phases: [
      {
        label: "September and October",
        sessions: [
          { key: "k-s", class: "K", date: "2026-09-07", present: 1 },
          { key: "k-o1", class: "K", date: "2026-10-05", present: 1 },
          { key: "k-o2", class: "K", date: "2026-10-20", present: 1 },
        ],
        // The rule in force on a month's last day applies to the whole month.
        expect: [
          { teacher: "T", month: "2026-09-01", base: 10000 },
          { teacher: "T", month: "2026-10-01", base: 24000 },
        ],
      },
      {
        label: "new versions start this month at the earliest",
        actions: [
          {
            do: "rule",
            teacher: "T",
            from: "2026-11-01",
            kind: "per_session",
            amount: 15000,
            refused: "22023",
          },
          { do: "rule", teacher: "T", from: "@month", kind: "per_session", amount: 15000 },
          { do: "rule", teacher: "T", from: "@month", kind: "per_session", amount: 16000 },
        ],
        expect: [
          { teacher: "T", month: "2026-09-01", base: 10000 },
          { teacher: "T", month: "2026-10-01", base: 24000 },
        ],
      },
    ],
  },
  {
    name: "a change to an earlier month is listed once",
    teachers: [
      { key: "T", rules: [{ from: "2026-01-01", kind: "per_present_student", amount: 1000 }] },
    ],
    classes: [{ key: "K", teacher: "T", students: 5 }],
    phases: [
      {
        label: "August approved, then a student marked absent",
        sessions: ["08", "09", "10", "11"].map((m) => ({
          key: `k-${m}`,
          class: "K",
          date: `2026-${m}-05`,
          present: 4,
          absent: 1,
        })),
        actions: [{ do: "approve", teacher: "T", month: "2026-08-01", due: 4000 }],
        expect: [{ teacher: "T", month: "2026-09-01", base: 4000, late: 0, lateLines: [] }],
      },
      {
        label: "September carries it",
        amend: [{ session: "k-08", presentDelta: -1 }],
        actions: [{ do: "approve", teacher: "T", month: "2026-09-01", due: 3000 }],
        expect: [
          {
            teacher: "T",
            month: "2026-09-01",
            status: "approved",
            base: 4000,
            late: -1000,
            due: 3000,
            lateLines: [{ month: "2026-08-01", approved: 4000, carried: 0, now: 3000 }],
          },
          {
            teacher: "T",
            month: "2026-10-01",
            status: "open",
            base: 4000,
            late: 0,
            due: 4000,
            lateLines: [],
          },
        ],
      },
      {
        label: "October is approved with nothing to list",
        actions: [{ do: "approve", teacher: "T", month: "2026-10-01", due: 4000 }],
        expect: [
          { teacher: "T", month: "2026-10-01", status: "approved", late: 0, lateLines: [] },
          { teacher: "T", month: "2026-11-01", status: "open", late: 0, lateLines: [] },
        ],
      },
      {
        label: "the absent student is marked present",
        amend: [{ session: "k-08", presentDelta: 1 }],
        // August is back at the approved 40 EGP, but September took 10 EGP off: November gives it back.
        expect: [
          {
            teacher: "T",
            month: "2026-11-01",
            status: "open",
            base: 4000,
            late: 1000,
            due: 5000,
            lateLines: [{ month: "2026-08-01", approved: 4000, carried: -1000, now: 4000 }],
          },
        ],
      },
    ],
  },
  {
    name: "collections in a month without sessions follow the nearest approved session",
    teachers: [
      { key: "A", rules: [{ from: "2026-01-01", kind: "percentage", percent: 50 }] },
      { key: "B", rules: [{ from: "2026-01-01", kind: "percentage", percent: 40 }] },
    ],
    classes: [
      { key: "K", teacher: "A", students: 2 },
      { key: "N", teacher: "A", students: 1 },
    ],
    phases: [
      {
        label: "October paid without a session; A taught on 28 September",
        sessions: [{ key: "k-s28", class: "K", date: "2026-09-28", present: 2 }],
        entries: [
          { type: "payment", student: "K-1", class: "K", amount: 40000, date: "2026-10-05" },
          { type: "payment", student: "K-2", class: "K", amount: 20000, date: "2026-10-12" },
        ],
        // 600 EGP × 50% = 300 EGP.
        expect: [
          { teacher: "A", month: "2026-09-01", sessionsHeld: 1, collections: 0, base: 0 },
          { teacher: "A", month: "2026-10-01", sessionsHeld: 0, collections: 60000, base: 30000 },
          { teacher: "B", month: "2026-10-01", missing: true },
        ],
      },
      {
        label: "the class moves to B: October stays with A",
        actions: [
          { do: "classTeacher", class: "K", teacher: "B" },
          { do: "approve", teacher: "A", month: "2026-09-01", due: 0 },
          { do: "approve", teacher: "A", month: "2026-10-01", due: 30000 },
        ],
        expect: [
          { teacher: "A", month: "2026-10-01", status: "approved", due: 30000 },
          { teacher: "A", month: "2026-11-01", missing: true },
          { teacher: "B", month: "2026-10-01", missing: true },
        ],
      },
      {
        // 28 September is 3 days before October, 3 November 3 days after it: the earlier session keeps it.
        label: "B's first session, as near as A's last",
        sessions: [{ key: "k-n03", class: "K", date: "2026-11-03", present: 2 }],
        expect: [
          { teacher: "A", month: "2026-11-01", missing: true },
          { teacher: "B", month: "2026-10-01", missing: true },
          { teacher: "B", month: "2026-11-01", sessionsHeld: 1, collections: 0, base: 0 },
        ],
      },
      {
        // A nearer session: October's 600 EGP is B's (40% = 240 EGP) and A gives the 300 EGP back. Never both.
        label: "a nearer session of B's is approved",
        sessions: [{ key: "k-n01", class: "K", date: "2026-11-01", present: 2 }],
        expect: [
          {
            teacher: "A",
            month: "2026-11-01",
            status: "open",
            base: 0,
            late: -30000,
            due: -30000,
            lateLines: [{ month: "2026-10-01", approved: 30000, carried: 0, now: 0 }],
          },
          { teacher: "B", month: "2026-10-01", status: "open", collections: 60000, base: 24000 },
        ],
      },
      {
        label: "a class that never had a session: its teacher",
        entries: [
          { type: "payment", student: "N-1", class: "N", amount: 10000, date: "2026-11-05" },
        ],
        expect: [
          { teacher: "A", month: "2026-11-01", collections: 10000, base: 5000, due: -25000 },
          { teacher: "B", month: "2026-11-01", collections: 0, base: 0 },
        ],
      },
    ],
  },
  {
    name: "fixed monthly, away and back: nothing for the months away",
    teachers: [
      {
        key: "T",
        rules: [{ from: "2026-05-01", kind: "fixed_monthly", amount: 300000 }],
        away: [{ left: "2026-06-10", returned: "2026-09-05" }],
        leftOn: "2026-10-20",
      },
    ],
    classes: [],
    phases: [
      {
        label: "the months of leaving and returning are paid, the ones between are not",
        expect: [
          { teacher: "T", month: "2026-05-01", base: 300000 },
          { teacher: "T", month: "2026-06-01", base: 300000 },
          { teacher: "T", month: "2026-07-01", missing: true },
          { teacher: "T", month: "2026-08-01", missing: true },
          { teacher: "T", month: "2026-09-01", base: 300000 },
          { teacher: "T", month: "2026-10-01", base: 300000 },
          { teacher: "T", month: "2026-11-01", missing: true },
        ],
      },
      {
        label: "approved in order, without the months away",
        actions: [
          { do: "approve", teacher: "T", month: "2026-05-01", due: 300000 },
          { do: "approve", teacher: "T", month: "2026-06-01", due: 300000 },
          { do: "approve", teacher: "T", month: "2026-09-01", due: 300000 },
        ],
        expect: [
          { teacher: "T", month: "2026-09-01", status: "approved", late: 0, due: 300000 },
          { teacher: "T", month: "2026-10-01", status: "open", late: 0, due: 300000 },
        ],
      },
    ],
  },
];

export default cases;
export { cases as TEACHER_PAY_CASES };

/** A date token resolved against today's business date. */
export const resolveDate = (value: string, today: string) =>
  value === "@month" ? `${today.slice(0, 7)}-01` : value;
