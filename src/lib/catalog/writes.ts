import type { SupabaseClient } from "@supabase/supabase-js";
import type { z } from "zod";
import { PAY_RULE_KIND, classColumnsFromRule } from "@/lib/catalog/model";
import type { saveClassInput, saveTeacherInput } from "@/lib/catalog/schema";
import { cairoToday } from "@/lib/business-date";
import type { Database, TeacherPayRuleRow } from "@/lib/supabase/types";

/**
 * Teacher and class writes, shared by the server functions in src/lib/api/catalog.ts and the live RLS suite
 * (src/test/rls-live.test.ts), so the suite proves the exact queries the app sends. `db` acts as the signed-in
 * user; RLS decides what is allowed.
 */

type DbError = { message?: string; code?: string } | null;
export const fail = (message: string, cause?: DbError): never => {
  if (cause) console.error(message, cause.code, cause.message);
  if (cause?.code === "42501") throw new Error("You don't have permission to do that.");
  if (cause?.code === "23505") throw new Error("This student is already enrolled in that class.");
  throw new Error(message);
};

type Db = SupabaseClient<Database>;

export async function writeTeacher(
  db: Db,
  data: z.output<typeof saveTeacherInput>,
): Promise<string> {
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
    if (!rows?.length) fail("This teacher was not found, or you don't have permission to edit it.");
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
}

export async function writeClass(db: Db, data: z.output<typeof saveClassInput>): Promise<string> {
  const values = {
    branch_id: data.branchId,
    teacher_id: data.teacherId,
    name: data.name,
    subject: data.subject,
    grade: data.grade,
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
}
