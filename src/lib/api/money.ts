import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/lib/supabase/auth-middleware";
import * as q from "@/lib/money/db";
import { toStatement, toTeacherWeek } from "@/lib/money/pay-rows";

/**
 * Money and attendance data access for real centers. Every function runs as the signed-in user through
 * requireSupabaseAuth, so RLS decides what is visible and writable; ids from the client are only filters.
 * The queries themselves live in src/lib/money/db.ts.
 */

const uuid = z.string().uuid();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const center = { centerId: uuid };
const method = z.enum(["cash", "instapay", "wallet", "fawry", "bank"]);
const status = z.enum(["present", "absent", "excused"]);
const entryType = z.enum(["invoice", "payment", "reversal", "refund", "discount", "package_use"]);
const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v ? v : undefined));

/**
 * Server functions return plain JSON. Written out one by one at the top level: TanStack Start compiles only
 * `createServerFn(...).handler(...)` calls it can see there into server endpoints (a wrapper function would run the
 * handler in the browser, without the auth middleware).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as any;

const listLedgerLinesInput = z.object({
  ...center,
  from: day.optional(),
  to: day.optional(),
  branchId: uuid.optional(),
  studentId: uuid.optional(),
  types: z.array(entryType).max(6).optional(),
  method: method.optional(),
  reversed: z.boolean().optional(),
  page: z.number().int().min(0).max(100000),
  pageSize: z.number().int().min(1).max(1000),
});
export const listLedgerLines = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => listLedgerLinesInput.parse(d))
  .handler(async ({ data: d, context }) => json(await q.listLines(context.supabase, d)));

const getReversedAmongInput = z.object({ ...center, ids: z.array(uuid).max(1000) });
export const getReversedAmong = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => getReversedAmongInput.parse(d))
  .handler(async ({ data: d, context }) =>
    json(await q.reversedAmong(context.supabase, d.centerId, d.ids)),
  );

const getBalancesInput = z.object({ ...center, studentIds: z.array(uuid).max(500) });
export const getBalances = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => getBalancesInput.parse(d))
  .handler(async ({ data: d, context }) =>
    json(await q.balancesOf(context.supabase, d.centerId, d.studentIds)),
  );

const getOwingInput = z.object({
  ...center,
  asOf: day,
  branchId: uuid.optional(),
  limit: z.number().int().min(1).max(500),
});
export const getOwing = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => getOwingInput.parse(d))
  .handler(async ({ data: d, context }) => json(await q.owingAsOf(context.supabase, d)));

const getFinanceSummariesInput = z.object({
  ...center,
  windows: z
    .array(z.object({ from: day, to: day }))
    .min(1)
    .max(24),
  branchId: uuid.optional(),
});
export const getFinanceSummaries = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => getFinanceSummariesInput.parse(d))
  .handler(async ({ data: d, context }) => json(await q.financeSummaries(context.supabase, d)));

const getTeacherPayablesInput = z.object({ ...center, months: z.array(day).max(24) });
export const getTeacherPayables = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => getTeacherPayablesInput.parse(d))
  .handler(async ({ data: d, context }) =>
    json(await q.teacherPayables(context.supabase, d.centerId, d.months)),
  );

const getPackageBalancesInput = z.object({
  ...center,
  studentIds: z.array(uuid).max(500).optional(),
});
export const getPackageBalances = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => getPackageBalancesInput.parse(d))
  .handler(async ({ data: d, context }) =>
    json(await q.packageBalances(context.supabase, d.centerId, d.studentIds)),
  );

const getAttendanceRatesInput = z.object({ ...center, studentIds: z.array(uuid).max(500) });
export const getAttendanceRates = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => getAttendanceRatesInput.parse(d))
  .handler(async ({ data: d, context }) =>
    json(await q.attendanceRates(context.supabase, d.centerId, d.studentIds)),
  );

const getSessionsInput = z.object({
  ...center,
  from: day,
  to: day,
  studentId: uuid.optional(),
  classIds: z.array(uuid).max(50).optional(),
  withPostings: z.boolean().optional(),
});
export const getSessions = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => getSessionsInput.parse(d))
  .handler(async ({ data: d, context }) => json(await q.sessionsBetween(context.supabase, d)));

/* writes: every one carries the idempotency key of its form submission */

const recordPaymentInput = z.object({
  key: uuid,
  ...center,
  studentId: uuid,
  amountPiastres: z.number().int().positive().max(100_000_000_00),
  method,
  classId: uuid.optional(),
  reference: text(60),
  note: text(300),
});
export const recordPayment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => recordPaymentInput.parse(d))
  .handler(async ({ data: d, context }) => json(await q.recordPayment(context.supabase, d)));

const correctEntryInput = z.object({
  reversalKey: uuid,
  replacementKey: uuid,
  entryId: uuid,
  reason: z.string().trim().min(1).max(300),
  amountPiastres: z.number().int().positive().max(100_000_000_00).optional(),
});
export const correctEntry = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => correctEntryInput.parse(d))
  .handler(async ({ data: d, context }) => json(await q.correctEntry(context.supabase, d)));

const chargeExtraInput = z.object({
  key: uuid,
  ...center,
  studentId: uuid,
  extraId: uuid,
  quantity: z.number().int().min(1).max(20),
});
export const chargeExtra = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => chargeExtraInput.parse(d))
  .handler(async ({ data: d, context }) => json(await q.chargeExtra(context.supabase, d)));

const sellPackageInput = z.object({ key: uuid, enrollmentId: uuid });
export const sellPackage = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => sellPackageInput.parse(d))
  .handler(async ({ data: d, context }) => json(await q.sellPackage(context.supabase, d)));

const markAttendanceInput = z.object({
  ...center,
  classId: uuid,
  date: day,
  marks: z.record(uuid, status.nullable()),
  onlyUnmarked: z.boolean().optional(),
});
export const markAttendance = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => markAttendanceInput.parse(d))
  .handler(async ({ data: d, context }) => json(await q.markAttendance(context.supabase, d)));

const approveSessionInput = z.object({ key: uuid, sessionId: uuid });
export const approveSession = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => approveSessionInput.parse(d))
  .handler(async ({ data: d, context }) => json(await q.approveSession(context.supabase, d)));

const amendAttendanceInput = z.object({
  key: uuid,
  sessionId: uuid,
  studentId: uuid,
  status,
  reason: z.string().trim().min(1).max(300),
});
export const amendAttendance = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => amendAttendanceInput.parse(d))
  .handler(async ({ data: d, context }) => json(await q.amendAttendance(context.supabase, d)));

/* teacher pay (step 7): the database computes every figure; these only fetch and write */

const month = z.string().regex(/^\d{4}-\d{2}-01$/);

const getPayMonthsInput = z.object({ ...center, teacherId: uuid.optional() });
export const getPayMonths = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => getPayMonthsInput.parse(d))
  .handler(async ({ data: d, context }) =>
    json(await q.payMonths(context.supabase, d.centerId, d.teacherId)),
  );

const getTeacherStatementInput = z.object({ teacherId: uuid, month });
export const getTeacherStatement = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => getTeacherStatementInput.parse(d))
  .handler(async ({ data: d, context }) =>
    json(toStatement(await q.teacherStatement(context.supabase, d.teacherId, d.month))),
  );

const getOwnerReportInput = z.object({ ...center, month });
export const getOwnerReport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => getOwnerReportInput.parse(d))
  .handler(async ({ data: d, context }) =>
    json(await q.ownerReport(context.supabase, d.centerId, d.month)),
  );

const getTeacherWeekInput = z.object({ ...center, from: day });
export const getTeacherWeek = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => getTeacherWeekInput.parse(d))
  .handler(async ({ data: d, context }) =>
    json(toTeacherWeek(await q.teacherWeek(context.supabase, d.centerId, d.from))),
  );

const getTeacherMoneyInput = z.object({ ...center, from: day, to: day, branchId: uuid.optional() });
export const getTeacherMoney = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => getTeacherMoneyInput.parse(d))
  .handler(async ({ data: d, context }) => json(await q.teacherMoneyLines(context.supabase, d)));

const money = z.number().int().positive().max(100_000_000_00);

const approveStatementInput = z.object({
  key: uuid,
  teacherId: uuid,
  month,
  expectedDuePiastres: z.number().int().min(-100_000_000_00).max(100_000_000_00),
});
export const approveStatement = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => approveStatementInput.parse(d))
  .handler(async ({ data: d, context }) =>
    json(toStatement(await q.approveStatement(context.supabase, d))),
  );

const recordTeacherPayoutInput = z.object({
  key: uuid,
  ...center,
  teacherId: uuid,
  kind: z.enum(["payout", "advance"]),
  amountPiastres: money,
  method,
  date: day,
  month: month.optional(),
  reference: text(60),
  note: text(300),
  reason: text(300),
});
export const recordTeacherPayout = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => recordTeacherPayoutInput.parse(d))
  .handler(async ({ data: d, context }) => json(await q.recordTeacherPayout(context.supabase, d)));

const recordTeacherAdjustmentInput = z.object({
  key: uuid,
  ...center,
  teacherId: uuid,
  month,
  kind: z.enum(["bonus", "deduction"]),
  amountPiastres: money,
  reason: z.string().trim().min(1).max(300),
});
export const recordTeacherAdjustment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => recordTeacherAdjustmentInput.parse(d))
  .handler(async ({ data: d, context }) =>
    json(await q.recordTeacherAdjustment(context.supabase, d)),
  );

const reverseEntryInput = z.object({
  key: uuid,
  entryId: uuid,
  reason: z.string().trim().min(1).max(300),
});
export const reverseEntry = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => reverseEntryInput.parse(d))
  .handler(async ({ data: d, context }) => json(await q.reverseEntry(context.supabase, d)));
