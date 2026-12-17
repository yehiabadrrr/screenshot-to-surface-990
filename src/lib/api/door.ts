import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/lib/supabase/auth-middleware";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { DoorCheckInResult, DoorSnapshot, ShiftSummary } from "@/lib/door/model";

/**
 * Door Mode data access (migration 20261218090000). Every call runs as the signed-in user (or the person switched
 * in on a front-desk device), so RLS and the database functions decide; ids from the client are only filters.
 * Each server function is its own top-level export (src/lib/api/server-fns.test.ts).
 */

const uuid = z.string().uuid();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
type DbError = { message?: string; code?: string } | null;
const fail = (fallback: string, error: DbError): never => {
  if (error) console.error(fallback, error.code, error.message);
  throw new Error(error?.message || fallback);
};
// The hand-written Database types do not list these functions; call them untyped (as src/lib/money/db.ts does).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any, "public", any>;
const untyped = (c: unknown) => c as Db;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as any;

export const getDoorSnapshot = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ centerId: uuid, date: day }).parse(d))
  .handler(async ({ data, context }): Promise<DoorSnapshot> => {
    const { data: snap, error } = await untyped(context.supabase).rpc("door_snapshot", {
      p_center: data.centerId,
      p_date: data.date,
    });
    if (error || !snap) return fail("Could not load today's sessions.", error);
    return json(snap as DoorSnapshot);
  });

export const doorCheckInInput = z.object({
  key: uuid,
  centerId: uuid,
  classId: uuid,
  date: day,
  studentId: uuid,
  enrollmentId: uuid.nullable(),
  amountPiastres: z.number().int().min(0).max(100_000_000_00),
  method: z.enum(["cash", "instapay", "wallet"]),
  reference: z.string().trim().max(60).nullable(),
  additional: z.boolean(),
  offline: z.boolean(),
});
export type DoorCheckInInput = z.infer<typeof doorCheckInInput>;

export const doorCheckIn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => doorCheckInInput.parse(d))
  .handler(async ({ data: d, context }): Promise<DoorCheckInResult> => {
    const { data, error } = await untyped(context.supabase).rpc("door_check_in", {
      p_id: d.key,
      p_center: d.centerId,
      p_class: d.classId,
      p_date: d.date,
      p_student: d.studentId,
      p_enrollment: d.enrollmentId,
      p_amount_piastres: d.amountPiastres,
      p_method: d.method,
      p_reference: d.reference,
      p_additional: d.additional,
      p_offline: d.offline,
    });
    if (error || !data) return fail("Could not check in.", error);
    return json(data as DoorCheckInResult);
  });

export const doorUndo = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ key: uuid, checkIn: uuid }).parse(d))
  .handler(async ({ data: d, context }) => {
    const { data, error } = await untyped(context.supabase).rpc("door_undo", {
      p_id: d.key,
      p_check_in: d.checkIn,
    });
    if (error) return fail("Could not undo.", error);
    return json(data as { attendance_removed: boolean });
  });

export const quickEnrollInput = z.object({
  studentId: uuid,
  enrollmentId: uuid,
  centerId: uuid,
  branchId: uuid,
  name: z.string().trim().min(3).max(120),
  phone: z.string().regex(/^01[0125]\d{8}$/),
  parentPhone: z
    .string()
    .regex(/^01[0125]\d{8}$/)
    .nullable(),
  grade: z.string().trim().min(1).max(40),
  classId: uuid,
  packageKey: uuid.nullable(),
  registrationKey: uuid.nullable(),
});
export type QuickEnrollInput = z.infer<typeof quickEnrollInput>;

export const quickEnroll = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => quickEnrollInput.parse(d))
  .handler(async ({ data: d, context }) => {
    const { data, error } = await untyped(context.supabase).rpc("quick_enroll", {
      p_student: d.studentId,
      p_enrollment: d.enrollmentId,
      p_center: d.centerId,
      p_branch: d.branchId,
      p_name: d.name,
      p_phone: d.phone,
      p_parent_phone: d.parentPhone,
      p_grade: d.grade,
      p_class: d.classId,
      p_package_key: d.packageKey,
      p_registration_key: d.registrationKey,
    });
    if (error || !data) return fail("Could not add the student.", error);
    return json(data as { student_id: string; student_code: string; replayed: boolean });
  });

export const getMyShift = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ centerId: uuid }).parse(d))
  .handler(async ({ data, context }): Promise<ShiftSummary | null> => {
    const { data: id, error } = await untyped(context.supabase).rpc("my_open_shift", {
      p_center: data.centerId,
    });
    if (error) return fail("Could not load your shift.", error);
    if (!id) return null;
    const { data: sum, error: e2 } = await untyped(context.supabase).rpc("shift_summary", {
      p_shift: id,
    });
    if (e2 || !sum) return fail("Could not load your shift.", e2);
    return json(sum as ShiftSummary);
  });

export const closeMyShift = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z
      .object({
        shiftId: uuid,
        counts: z.record(
          z.enum(["200", "100", "50", "20", "10", "5"]),
          z.number().int().min(0).max(100_000),
        ),
        note: z.string().trim().max(300).nullable(),
      })
      .parse(d),
  )
  .handler(async ({ data: d, context }) => {
    const { data, error } = await untyped(context.supabase).rpc("close_my_shift", {
      p_shift: d.shiftId,
      p_counts: d.counts,
      p_note: d.note,
    });
    if (error || !data) return fail("Could not close the shift.", error);
    return json(
      data as { expected_piastres: number; counted_piastres: number; difference_piastres: number },
    );
  });

export const getOwnerContact = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ centerId: uuid }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: rows, error } = await untyped(context.supabase).rpc("center_owner_contact", {
      p_center: data.centerId,
    });
    if (error) return fail("Could not find the owner.", error);
    const row = (rows as { name: string; phone: string | null }[] | null)?.[0];
    return row ?? null;
  });

/**
 * Payments flagged as possible duplicates that nobody has reviewed yet (owner, accountant), newest first. Reviewed
 * ones are skipped page by page, so an old unreviewed payment is never hidden behind newer reviewed ones.
 */
export const listPossibleDuplicates = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ centerId: uuid }).parse(d))
  .handler(async ({ data, context }) => {
    const db = untyped(context.supabase);
    const PAGE = 200;
    const out: DuplicateLine[] = [];
    for (let page = 0; page < 25 && out.length < 50; page++) {
      const { data: lines, error } = await db
        .from("ledger_lines")
        .select("*")
        .eq("center_id", data.centerId)
        .not("possible_duplicate_of", "is", null)
        .eq("is_reversed", false)
        .order("created_at", { ascending: false })
        .range(page * PAGE, page * PAGE + PAGE - 1);
      if (error) return fail("Could not load possible duplicates.", error);
      const rows = lines as DuplicateLine[];
      if (!rows.length) break;
      const { data: reviews, error: e2 } = await db
        .from("duplicate_reviews")
        .select("entry_id")
        .eq("center_id", data.centerId)
        .in(
          "entry_id",
          rows.map((r) => r.id),
        );
      if (e2) return fail("Could not load possible duplicates.", e2);
      const done = new Set((reviews as { entry_id: string }[]).map((r) => r.entry_id));
      out.push(...rows.filter((r) => !done.has(r.id)));
      if (rows.length < PAGE) break;
    }
    return json(out.slice(0, 50));
  });

export type DuplicateLine = {
  id: string;
  entry_code: string;
  receipt_no: number | null;
  student_id: string;
  student_code: string;
  class_code: string | null;
  amount_piastres: number;
  method: string;
  business_date: string;
  created_by_name: string;
  created_at: string;
  possible_duplicate_of: string;
  is_reversed: boolean;
};

export const reviewDuplicate = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z
      .object({ centerId: uuid, entryId: uuid, note: z.string().trim().max(300).nullable() })
      .parse(d),
  )
  .handler(async ({ data: d, context }) => {
    const { error } = await untyped(context.supabase)
      .from("duplicate_reviews")
      .insert({ center_id: d.centerId, entry_id: d.entryId, note: d.note });
    if (error && error.code !== "23505") fail("Could not save the review.", error);
    return true;
  });
