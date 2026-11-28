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
  PAY_RULE_KIND,
  classColumnsFromRule,
  columnsFromRule,
  withCurrentPay,
  type CatalogRows,
} from "@/lib/catalog/model";
import { cairoToday } from "@/lib/business-date";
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

type DbError = { message?: string; code?: string } | null;
const fail = (message: string, cause?: DbError): never => {
  if (cause) console.error(message, cause.code, cause.message);
  if (cause?.code === "42501") throw new Error("You don't have permission to do that.");
  if (cause?.code === "23505") throw new Error("This student is already enrolled in that class.");
  throw new Error(message);
};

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
    return {
      teachers: withCurrentPay(
        (t.data ?? []) as TeacherTableRow[],
        (p.data ?? []) as TeacherPayRuleRow[],
        cairoToday(),
      ),
      classes: (c.data ?? []) as ClassRow[],
      schedules: (s.data ?? []) as ScheduleRow[],
      enrollments: (e.data ?? []) as EnrollmentRow[],
    };
  });

export const saveTeacher = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => saveTeacherInput.parse(d))
  .handler(async ({ data, context }): Promise<string> => {
    const db = context.supabase;
    const values = {
      branch_id: data.branchId,
      name: data.name,
      subject: data.subject,
      phone: data.phone || null,
      active: data.active,
    };
    let teacherId = data.teacherId;
    if (teacherId) {
      const { data: rows, error } = await db
        .from("teachers")
        .update(values)
        .eq("center_id", data.centerId)
        .eq("id", teacherId)
        .select("id");
      if (error) fail("Could not save the teacher.", error);
      if (!rows?.length)
        fail("This teacher was not found, or you don't have permission to edit it.");
    } else {
      const { data: row, error } = await db
        .from("teachers")
        .insert({ center_id: data.centerId, ...values })
        .select("id")
        .single();
      if (error || !row) fail("Could not save the teacher.", error);
      teacherId = row!.id;
    }
    // Pay rules keep their history: a change starts a new rule today (or replaces today's).
    const pay = {
      kind: PAY_RULE_KIND[data.model.type],
      amount_piastres: data.model.type === "percentage" ? null : data.model.amount,
      percent: data.model.type === "percentage" ? data.model.percent : null,
    };
    const today = cairoToday();
    const { data: rules, error: rulesErr } = await db
      .from("teacher_pay_rules")
      .select("*")
      .eq("teacher_id", teacherId!)
      .lte("effective_from", today)
      .order("effective_from", { ascending: false })
      .limit(1);
    if (rulesErr) fail("The teacher was saved, but the pay rule could not be read.", rulesErr);
    const current = (rules ?? [])[0] as TeacherPayRuleRow | undefined;
    const same =
      current &&
      current.kind === pay.kind &&
      Number(current.amount_piastres ?? -1) === Number(pay.amount_piastres ?? -1) &&
      Number(current.percent ?? -1) === Number(pay.percent ?? -1);
    if (!same) {
      const { error: payErr } =
        current?.effective_from === today
          ? await db.from("teacher_pay_rules").update(pay).eq("id", current.id)
          : await db.from("teacher_pay_rules").insert({
              center_id: data.centerId,
              teacher_id: teacherId!,
              effective_from: today,
              ...pay,
            });
      if (payErr) fail("The teacher was saved, but the pay rule could not be saved.", payErr);
    }
    return teacherId!;
  });

export const saveClass = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => saveClassInput.parse(d))
  .handler(async ({ data, context }): Promise<string> => {
    const db = context.supabase;
    const values = {
      branch_id: data.branchId,
      teacher_id: data.teacherId,
      name: data.name,
      kind: data.kind,
      capacity: data.capacity,
      active: data.active,
      ...classColumnsFromRule(data.rule),
    };
    let classId = data.classId;
    if (classId) {
      const { data: rows, error } = await db
        .from("classes")
        .update(values)
        .eq("center_id", data.centerId)
        .eq("id", classId)
        .select("id");
      if (error) fail("Could not save the class.", error);
      if (!rows?.length) fail("This class was not found, or you don't have permission to edit it.");
    } else {
      const { data: row, error } = await db
        .from("classes")
        .insert({ center_id: data.centerId, ...values })
        .select("id")
        .single();
      if (error || !row) fail("Could not save the class.", error);
      classId = row!.id;
    }
    const { error: schedErr } = await db.rpc("replace_class_schedule", {
      p_class: classId,
      p_slots: data.schedule,
    });
    if (schedErr) fail("The class was saved, but its schedule could not be saved.", schedErr);
    return classId!;
  });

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
