import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/lib/supabase/auth-middleware";
import type { CenterProgress, CenterUpdateRow, ExtraRow } from "@/lib/supabase/types";

/**
 * Step 5 setup: the center profile and presets, branches, members (role change, deactivate, reactivate),
 * extras, first-day progress and the term-fee catch-up. Every call runs as the signed-in user, so RLS and the
 * database functions of migration 20261130090000 decide what is allowed; ids from the client are only filters.
 */

const uuid = z.string().uuid();
const center = { centerId: uuid };
type DbError = { message?: string; code?: string } | null;
const fail = (fallback: string, error?: DbError): never => {
  if (error) console.error(fallback, error.code, error.message);
  if (error?.code === "42501")
    throw new Error(error.message || "You don't have permission to do that.");
  if (error?.code === "23505" && /branches/.test(error.message ?? ""))
    throw new Error("A branch with this name already exists.");
  throw new Error(error?.message || fallback);
};

/** A logo as the browser produces it: a small embedded image (see resizeLogo in src/lib/setup/logo.ts). */
export const LOGO_PATTERN = /^data:image\/(webp|png|jpeg);base64,[A-Za-z0-9+/=]+$/;

export const centerProfileInput = z.object({
  ...center,
  name: z.string().trim().min(2, "Enter the center name.").max(120).optional(),
  logoData: z.string().max(60_000).regex(LOGO_PATTERN).nullable().optional(),
  defaultLang: z.enum(["ar", "en"]).optional(),
  presetBilling: z.enum(["per_session", "monthly", "package", "term"]).nullable().optional(),
  presetPay: z
    .enum(["percentage", "per_present_student", "per_session", "room_rent"])
    .nullable()
    .optional(),
  setupDone: z.boolean().optional(),
});
export type CenterProfileInput = z.input<typeof centerProfileInput>;

export const updateCenter = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => centerProfileInput.parse(d))
  .handler(async ({ data, context }) => {
    const values: CenterUpdateRow = {};
    if (data.name !== undefined) values.name = data.name;
    if (data.logoData !== undefined) values.logo_data = data.logoData;
    if (data.defaultLang !== undefined) values.default_lang = data.defaultLang;
    if (data.presetBilling !== undefined) values.preset_billing = data.presetBilling;
    if (data.presetPay !== undefined) values.preset_pay = data.presetPay;
    if (data.setupDone) values.setup_done_at = new Date().toISOString();
    const { data: rows, error } = await context.supabase
      .from("centers")
      .update(values)
      .eq("id", data.centerId)
      .select("id");
    if (error) fail("Could not save the center.", error);
    if (!rows?.length) fail("Only the owner can change the center.");
    return true;
  });

const branchName = z.string().trim().min(1, "Enter the branch name.").max(80);

export const addBranch = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ ...center, name: branchName }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: row, error } = await context.supabase
      .from("branches")
      .insert({ center_id: data.centerId, name: data.name })
      .select("id")
      .single();
    if (error || !row) return fail("Could not add the branch.", error);
    return row.id;
  });

export const renameBranch = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ ...center, branchId: uuid, name: branchName }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: rows, error } = await context.supabase
      .from("branches")
      .update({ name: data.name })
      .eq("center_id", data.centerId)
      .eq("id", data.branchId)
      .select("id");
    if (error) fail("Could not rename the branch.", error);
    if (!rows?.length) fail("Only the owner can change branches.");
    return true;
  });

export const setMemberRole = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z
      .object({
        ...center,
        userId: uuid,
        role: z.enum(["accountant", "front_desk", "teacher", "assistant"]),
        teacherId: uuid.nullable(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.rpc("set_member_role", {
      p_center: data.centerId,
      p_user: data.userId,
      p_role: data.role,
      p_teacher: data.teacherId,
    });
    if (error) fail("Could not change the role.", error);
    return true;
  });

// Top-level exports only: a server function built inside a helper runs in the browser (see src/lib/api/money.ts).
const memberInput = z.object({ ...center, userId: uuid });
export const deactivateMember = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => memberInput.parse(d))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.rpc("deactivate_member", {
      p_center: data.centerId,
      p_user: data.userId,
    });
    if (error) fail("Could not update this person.", error);
    return true;
  });

export const reactivateMember = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => memberInput.parse(d))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.rpc("reactivate_member", {
      p_center: data.centerId,
      p_user: data.userId,
    });
    if (error) fail("Could not update this person.", error);
    return true;
  });

export const listExtras = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object(center).parse(d))
  .handler(async ({ data, context }): Promise<ExtraRow[]> => {
    const { data: rows, error } = await context.supabase
      .from("extras")
      .select("*")
      .eq("center_id", data.centerId)
      .order("created_at");
    if (error) return fail("Could not load extras.", error);
    return rows ?? [];
  });

export const saveExtraInput = z.object({
  ...center,
  extraId: uuid.optional(),
  kind: z.enum(["booklet", "exam_fee", "registration_fee", "other"]),
  name: z.string().trim().min(2, "Enter a name.").max(80),
  pricePiastres: z.number().int().positive("Enter a price greater than zero.").max(100_000_000),
  classId: uuid.nullable(),
  active: z.boolean(),
});
export type SaveExtraInput = z.input<typeof saveExtraInput>;

export const saveExtra = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => saveExtraInput.parse(d))
  .handler(async ({ data, context }) => {
    const values = {
      kind: data.kind,
      name: data.name,
      price_piastres: data.pricePiastres,
      class_id: data.classId,
      active: data.active,
    };
    if (data.extraId) {
      const { data: rows, error } = await context.supabase
        .from("extras")
        .update(values)
        .eq("center_id", data.centerId)
        .eq("id", data.extraId)
        .select("id");
      if (error) fail("Could not save the item.", error);
      if (!rows?.length) fail("This item was not found, or you don't have permission to edit it.");
      return data.extraId;
    }
    const { data: row, error } = await context.supabase
      .from("extras")
      .insert({ center_id: data.centerId, ...values })
      .select("id")
      .single();
    if (error || !row) return fail("Could not save the item.", error);
    return row.id;
  });

export const getProgress = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object(center).parse(d))
  .handler(async ({ data, context }): Promise<CenterProgress | null> => {
    const { data: rows, error } = await context.supabase.rpc("center_progress", {
      p_center: data.centerId,
    });
    if (error) return fail("Could not load your progress.", error);
    return rows?.[0] ?? null;
  });

/** Posts term-fee installments that fell due (idempotent); the console calls it once a day. */
export const postDueInstallments = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object(center).parse(d))
  .handler(async ({ data, context }) => {
    const { data: n, error } = await context.supabase.rpc("post_due_installments", {
      p_center: data.centerId,
    });
    if (error) return fail("Could not post due installments.", error);
    return n ?? 0;
  });
