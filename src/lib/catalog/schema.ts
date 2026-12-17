import { z } from "zod";
import { EGYPT_MOBILE } from "@/lib/students/schema";

/** Integer piastres (src/lib/money.ts); same rules as the database CHECK constraints (migration 20261128100000). */
const money = z.number().int().min(0).max(1_000_000_000);
const positiveMoney = z.number().int().gt(0).max(1_000_000_000);

export const billingRuleInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("monthly"), fee: money }),
  z.object({ kind: z.literal("per_session"), rate: positiveMoney, chargeNoShow: z.boolean() }),
  z.object({
    kind: z.literal("package"),
    sessions: z.number().int().min(1).max(200),
    price: positiveMoney,
    countNoShow: z.boolean(),
  }),
  z.object({
    kind: z.literal("term"),
    price: positiveMoney,
    installments: z.number().int().min(1).max(12),
  }),
]);

const uuid = z.string().uuid();
const classCode = z.string().regex(/^C-\d+$/);
const studentCode = z.string().regex(/^S-\d+$/);

export const scheduleSlotInput = z.object({
  weekday: z.number().int().min(0).max(6),
  /** "HH:MM", 24-hour. */
  start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  durationMinutes: z.number().int().min(15).max(600).default(90),
});

export const saveClassInput = z.object({
  centerId: uuid,
  /** Absent: create. */
  classId: uuid.optional(),
  branchId: uuid,
  teacherId: uuid.nullable(),
  name: z.string().trim().min(2, "Enter the class name.").max(120),
  subject: z.string().trim().max(80).default(""),
  grade: z.string().trim().max(40).default(""),
  kind: z.enum(["Tutoring", "Language course"]),
  capacity: z.number().int().min(1).max(1000),
  rule: billingRuleInput,
  schedule: z.array(scheduleSlotInput).max(14),
  active: z.boolean().default(true),
});
export type SaveClassInput = z.input<typeof saveClassInput>;

export const saveTeacherInput = z.object({
  centerId: uuid,
  teacherId: uuid.optional(),
  branchId: uuid.nullable(),
  name: z.string().trim().min(2, "Enter the teacher's name.").max(120),
  subject: z.string().trim().max(80),
  phone: z.union([
    z.literal(""),
    z.string().regex(EGYPT_MOBILE, "Enter an 11-digit Egyptian mobile number."),
  ]),
  model: z.discriminatedUnion("type", [
    z.object({ type: z.literal("percentage"), percent: z.number().min(0).max(100) }),
    z.object({
      type: z.enum(["monthly", "per_session", "per_student", "room_rent"]),
      amount: money,
    }),
  ]),
  active: z.boolean().default(true),
});
export type SaveTeacherInput = z.input<typeof saveTeacherInput>;

export const classRuleInput = z.object({ centerId: uuid, classCode, rule: billingRuleInput });
export type ClassRuleInput = z.input<typeof classRuleInput>;

export const enrollmentInput = z.object({
  centerId: uuid,
  studentCode,
  classCode,
  /** Null: the class rule applies. */
  rule: billingRuleInput.nullable(),
});
export type EnrollmentInput = z.input<typeof enrollmentInput>;

export const endEnrollmentInput = z.object({ centerId: uuid, studentCode, classCode });
export type EndEnrollmentInput = z.input<typeof endEnrollmentInput>;
