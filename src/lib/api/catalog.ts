import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/lib/supabase/auth-middleware";
import { centerScope } from "@/lib/students/schema";
import {
  classRuleInput,
  endEnrollmentInput,
  enrollmentInput,
  saveClassInput,
  saveTeacherInput,
} from "@/lib/catalog/schema";
import {
  classColumnsFromRule,
  columnsFromRule,
  withCurrentPay,
  type CatalogRows,
} from "@/lib/catalog/model";
import { cairoToday } from "@/lib/business-date";
import { fail, writeClass, writeTeacher } from "@/lib/catalog/writes";
import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  ClassRow,
  Database,
  EnrollmentRow,
  ScheduleRow,
  TeacherPayRuleRow,
  TeacherTableRow,
} from "@/lib/supabase/types";

/**
 * Catalog data access (teachers, classes, schedules, enrollments). Runs as the signed-in user, so RLS decides
 * what is visible and writable; center ids from the client are only filters.
 */

/** The rule shown for a class whose price the reader may not see (assistants): monthly, nothing per session. */
const PRICE_HIDDEN = {
  rule_kind: "monthly",
  fee_piastres: 0,
  session_rate_piastres: null,
  charge_no_show: false,
  package_sessions: null,
  package_price_piastres: null,
  count_no_show: false,
  term_price_piastres: null,
  term_installments: null,
} as const;

export const getCatalog = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => centerScope.parse(d))
  .handler(async ({ data, context }): Promise<CatalogRows> => {
    const db = context.supabase;
    const [t, p, c, s, e] = await Promise.all([
      db.from("teachers").select("*").eq("center_id", data.centerId).order("name"),
      db.from("teacher_pay_rules").select("*").eq("center_id", data.centerId),
      db.from("classes").select("*").eq("center_id", data.centerId).order("class_code"),
      db.from("class_schedules").select("*").eq("center_id", data.centerId),
      db.from("enrollments").select("*").eq("center_id", data.centerId).eq("status", "active"),
    ]);
    const err = t.error ?? p.error ?? c.error ?? s.error ?? e.error;
    if (err) fail("Could not load classes and teachers.", err);
    let classes = (c.data ?? []) as ClassRow[];
    let enrollments = (e.data ?? []) as EnrollmentRow[];
    if (!classes.length) {
      // Assistants may not read classes or enrollments (they carry prices): RLS gives them the price-free
      // views instead. Their classes get a placeholder rule with no money; screens with prices stay closed
      // to them (src/lib/access.ts).
      const [d, r] = await Promise.all([
        db
          .from("class_directory" as "classes")
          .select("*")
          .eq("center_id", data.centerId),
        db
          .from("class_roster" as "enrollments")
          .select("*")
          .eq("center_id", data.centerId)
          .eq("status", "active"),
      ]);
      if (d.error || r.error) fail("Could not load classes and teachers.", d.error ?? r.error);
      classes = ((d.data ?? []) as Partial<ClassRow>[]).map((row) => ({
        ...(row as ClassRow),
        ...PRICE_HIDDEN,
        created_at: "",
        updated_at: "",
      }));
      enrollments = ((r.data ?? []) as Partial<EnrollmentRow>[]).map((row) => ({
        ...(row as EnrollmentRow),
        rule_kind: null,
        fee_piastres: null,
        session_rate_piastres: null,
        charge_no_show: null,
        package_sessions: null,
        package_price_piastres: null,
        count_no_show: null,
        term_price_piastres: null,
        term_installments: null,
        created_at: "",
        updated_at: "",
      }));
    }
    return {
      teachers: withCurrentPay(
        (t.data ?? []) as TeacherTableRow[],
        (p.data ?? []) as TeacherPayRuleRow[],
        cairoToday(),
      ),
      classes,
      schedules: (s.data ?? []) as ScheduleRow[],
      enrollments,
    };
  });

export const saveTeacher = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => saveTeacherInput.parse(d))
  .handler(({ data, context }): Promise<string> => writeTeacher(context.supabase, data));

export const saveClass = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => saveClassInput.parse(d))
  .handler(({ data, context }): Promise<string> => writeClass(context.supabase, data));

export const setClassRule = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => classRuleInput.parse(d))
  .handler(async ({ data, context }): Promise<void> => {
    const { data: rows, error } = await context.supabase
      .from("classes")
      .update(classColumnsFromRule(data.rule))
      .eq("center_id", data.centerId)
      .eq("class_code", data.classCode)
      .select("id");
    if (error) fail("Could not save the billing rule.", error);
    if (!rows?.length) fail("This class was not found, or you don't have permission to edit it.");
  });

/** Resolves student and class codes to ids inside the center (RLS-scoped). */
async function ids(
  db: SupabaseClient<Database>,
  centerId: string,
  studentCode: string,
  classCode: string,
) {
  const [s, c] = await Promise.all([
    db
      .from("students")
      .select("id")
      .eq("center_id", centerId)
      .eq("student_code", studentCode)
      .maybeSingle(),
    db
      .from("classes")
      .select("id")
      .eq("center_id", centerId)
      .eq("class_code", classCode)
      .maybeSingle(),
  ]);
  if (s.error || c.error) fail("Could not load the enrollment.", s.error ?? c.error);
  if (!s.data || !c.data) return fail("This student or class was not found in your center.");
  return { studentId: s.data.id as string, classId: c.data.id as string };
}

export const enroll = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => enrollmentInput.parse(d))
  .handler(async ({ data, context }): Promise<void> => {
    const { studentId, classId } = await ids(
      context.supabase,
      data.centerId,
      data.studentCode,
      data.classCode,
    );
    const { error } = await context.supabase.from("enrollments").insert({
      center_id: data.centerId,
      student_id: studentId,
      class_id: classId,
      started_on: cairoToday(),
      ...columnsFromRule(data.rule),
    });
    if (error) fail("Could not enroll the student.", error);
  });

export const setEnrollmentRule = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => enrollmentInput.parse(d))
  .handler(async ({ data, context }): Promise<void> => {
    const { studentId, classId } = await ids(
      context.supabase,
      data.centerId,
      data.studentCode,
      data.classCode,
    );
    const { data: rows, error } = await context.supabase
      .from("enrollments")
      .update(columnsFromRule(data.rule))
      .eq("center_id", data.centerId)
      .eq("student_id", studentId)
      .eq("class_id", classId)
      .eq("status", "active")
      .select("id");
    if (error) fail("Could not save the billing rule.", error);
    if (!rows?.length)
      fail("This enrollment was not found, or you don't have permission to edit it.");
  });

export const endEnrollment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => endEnrollmentInput.parse(d))
  .handler(async ({ data, context }): Promise<void> => {
    const { studentId, classId } = await ids(
      context.supabase,
      data.centerId,
      data.studentCode,
      data.classCode,
    );
    const { data: rows, error } = await context.supabase
      .from("enrollments")
      .update({ status: "ended", ended_on: cairoToday() })
      .eq("center_id", data.centerId)
      .eq("student_id", studentId)
      .eq("class_id", classId)
      .eq("status", "active")
      .select("id");
    if (error) fail("Could not end the enrollment.", error);
    if (!rows?.length)
      fail("This enrollment was not found, or you don't have permission to change it.");
  });
