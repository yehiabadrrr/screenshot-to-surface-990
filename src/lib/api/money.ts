import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/lib/supabase/auth-middleware";
import * as q from "@/lib/money/db";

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

type Json = string | number | boolean | null | Json[] | { [k: string]: Json };
/** One server function: validated input, the signed-in user's client, a JSON result typed as `R` for callers. */
const fn = <S extends z.ZodTypeAny, R>(
  schema: S,
  run: (db: Parameters<typeof q.listLines>[0], d: z.output<S>) => Promise<R>,
) =>
  createServerFn({ method: "POST" })
    .middleware([requireSupabaseAuth])
    .validator((d: unknown) => schema.parse(d) as z.output<S>)
    .handler(
      async ({ data, context }) =>
        JSON.parse(JSON.stringify(await run(context.supabase, data))) as Json,
    ) as unknown as (opts: { data: z.input<S> }) => Promise<R>;

export const listLedgerLines = fn(
  z.object({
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
  }),
  (db, d) => q.listLines(db, d),
);

export const getReversedAmong = fn(z.object({ ...center, ids: z.array(uuid).max(1000) }), (db, d) =>
  q.reversedAmong(db, d.centerId, d.ids),
);

export const getBalances = fn(
  z.object({ ...center, studentIds: z.array(uuid).max(500) }),
  (db, d) => q.balancesOf(db, d.centerId, d.studentIds),
);

export const getOwing = fn(
  z.object({
    ...center,
    asOf: day,
    branchId: uuid.optional(),
    limit: z.number().int().min(1).max(500),
  }),
  (db, d) => q.owingAsOf(db, d),
);

export const getFinanceSummaries = fn(
  z.object({
    ...center,
    windows: z
      .array(z.object({ from: day, to: day }))
      .min(1)
      .max(24),
    branchId: uuid.optional(),
  }),
  (db, d) => q.financeSummaries(db, d),
);

export const getTeacherPayables = fn(
  z.object({ ...center, months: z.array(day).max(24) }),
  (db, d) => q.teacherPayables(db, d.centerId, d.months),
);

export const getPackageBalances = fn(
  z.object({ ...center, studentIds: z.array(uuid).max(500).optional() }),
  (db, d) => q.packageBalances(db, d.centerId, d.studentIds),
);

export const getAttendanceRates = fn(
  z.object({ ...center, studentIds: z.array(uuid).max(500) }),
  (db, d) => q.attendanceRates(db, d.centerId, d.studentIds),
);

export const getSessions = fn(
  z.object({
    ...center,
    from: day,
    to: day,
    studentId: uuid.optional(),
    classIds: z.array(uuid).max(50).optional(),
    withPostings: z.boolean().optional(),
  }),
  (db, d) => q.sessionsBetween(db, d),
);

/* writes: every one carries the idempotency key of its form submission */

export const recordPayment = fn(
  z.object({
    key: uuid,
    ...center,
    studentId: uuid,
    amountPiastres: z.number().int().positive().max(100_000_000_00),
    method,
    classId: uuid.optional(),
    reference: text(60),
    note: text(300),
  }),
  (db, d) => q.recordPayment(db, d),
);

export const correctEntry = fn(
  z.object({
    reversalKey: uuid,
    replacementKey: uuid,
    entryId: uuid,
    reason: z.string().trim().min(1).max(300),
    amountPiastres: z.number().int().positive().max(100_000_000_00).optional(),
  }),
  (db, d) => q.correctEntry(db, d),
);

export const sellPackage = fn(z.object({ key: uuid, enrollmentId: uuid }), (db, d) =>
  q.sellPackage(db, d),
);

export const markAttendance = fn(
  z.object({
    ...center,
    classId: uuid,
    date: day,
    marks: z.record(uuid, status.nullable()),
    onlyUnmarked: z.boolean().optional(),
  }),
  (db, d) => q.markAttendance(db, d),
);

export const approveSession = fn(z.object({ key: uuid, sessionId: uuid }), (db, d) =>
  q.approveSession(db, d),
);

export const amendAttendance = fn(
  z.object({
    key: uuid,
    sessionId: uuid,
    studentId: uuid,
    status,
    reason: z.string().trim().min(1).max(300),
  }),
  (db, d) => q.amendAttendance(db, d),
);
