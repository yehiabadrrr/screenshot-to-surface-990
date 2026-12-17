import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/lib/supabase/auth-middleware";
import type {
  ActivePersonRow,
  DeviceStaffRow,
  InvitationListRow,
  InvitationPreview,
  StaffListRow,
  SwitchResult,
} from "@/lib/supabase/types";

/**
 * Staff, invitations, PINs and shared front-desk devices. Every call runs as the signed-in user (or device)
 * through the database functions in migration 20261128200000, so the rules live in one place: the database.
 */

const uuid = z.string().uuid();
const center = z.object({ centerId: uuid });
const fail = (error: { message?: string } | null, fallback: string): never => {
  throw new Error(error?.message || fallback);
};

export const createInvitation = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z
      .object({
        centerId: uuid,
        role: z.enum(["accountant", "front_desk", "assistant", "teacher"]),
        phone: z
          .string()
          .regex(/^01[0125][0-9]{8}$/)
          .nullable(),
        name: z.string().trim().min(1).max(120),
        teacherId: uuid.nullable(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: rows, error } = await context.supabase.rpc("create_invitation", {
      p_center: data.centerId,
      p_role: data.role,
      p_phone: data.phone,
      p_name: data.name,
      p_teacher: data.teacherId,
    });
    const row = rows?.[0];
    if (error || !row) return fail(error, "Could not create the invitation.");
    return row;
  });

export const getInvitationPreview = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ token: uuid }).parse(d))
  .handler(async ({ data, context }): Promise<InvitationPreview> => {
    const { data: preview, error } = await context.supabase.rpc("invitation_preview", {
      p_token: data.token,
    });
    if (error || !preview) return fail(error, "Could not open the invitation.");
    return preview;
  });

export const acceptInvitation = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ token: uuid }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: res, error } = await context.supabase.rpc("accept_invitation", {
      p_token: data.token,
    });
    if (error || !res) return fail(error, "Could not accept the invitation.");
    return res;
  });

export const listInvitations = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => center.parse(d))
  .handler(async ({ data, context }): Promise<InvitationListRow[]> => {
    const { data: rows, error } = await context.supabase.rpc("list_invitations", {
      p_center: data.centerId,
    });
    if (error) return fail(error, "Could not load invitations.");
    return rows ?? [];
  });

export const listStaff = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => center.parse(d))
  .handler(async ({ data, context }): Promise<StaffListRow[]> => {
    const { data: rows, error } = await context.supabase.rpc("center_staff", {
      p_center: data.centerId,
    });
    if (error) return fail(error, "Could not load staff.");
    return rows ?? [];
  });

// Each server function is its own top-level export: TanStack Start only turns `export const x = createServerFn()`
// into a server endpoint. One built inside a helper function runs in the browser, without the signed-in client.
const invitationInput = z.object({ invitationId: uuid });
export const approveInvitation = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => invitationInput.parse(d))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.rpc("approve_invitation", {
      p_invitation: data.invitationId,
    });
    if (error) fail(error, "Could not update the invitation.");
    return true;
  });

export const rejectInvitation = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => invitationInput.parse(d))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.rpc("reject_invitation", {
      p_invitation: data.invitationId,
    });
    if (error) fail(error, "Could not update the invitation.");
    return true;
  });

export const revokeInvitation = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => invitationInput.parse(d))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.rpc("revoke_invitation", {
      p_invitation: data.invitationId,
    });
    if (error) fail(error, "Could not update the invitation.");
    return true;
  });

export const setMyPin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z.object({ centerId: uuid, pin: z.string().regex(/^\d{4}$/) }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.rpc("set_my_pin", {
      p_center: data.centerId,
      p_pin: data.pin,
    });
    if (error) fail(error, "Could not save the PIN.");
    return true;
  });

export const hasMyPin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => center.parse(d))
  .handler(async ({ data, context }) => {
    const { data: has, error } = await context.supabase.rpc("has_my_pin", {
      p_center: data.centerId,
    });
    if (error) return fail(error, "Could not check your PIN.");
    return Boolean(has);
  });

export const createDevicePairing = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z.object({ centerId: uuid, label: z.string().trim().min(1).max(60) }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: code, error } = await context.supabase.rpc("create_device_pairing", {
      p_center: data.centerId,
      p_label: data.label,
    });
    if (error || !code) return fail(error, "Could not set up the device.");
    return code;
  });

export const claimDevice = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => z.object({ code: z.string().trim().min(6).max(12) }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: centerId, error } = await context.supabase.rpc("claim_device", {
      p_code: data.code,
    });
    if (error || !centerId) return fail(error, "Could not set up the device.");
    return centerId;
  });

export const getDeviceStaff = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) => center.parse(d))
  .handler(async ({ data, context }): Promise<DeviceStaffRow[]> => {
    const { data: rows, error } = await context.supabase.rpc("device_staff", {
      p_center: data.centerId,
    });
    if (error) return fail(error, "Could not load staff.");
    return rows ?? [];
  });

export const switchStaff = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: unknown) =>
    z.object({ centerId: uuid, userId: uuid, pin: z.string().regex(/^\d{4}$/) }).parse(d),
  )
  .handler(async ({ data, context }): Promise<SwitchResult> => {
    const { data: res, error } = await context.supabase.rpc("switch_staff", {
      p_center: data.centerId,
      p_user: data.userId,
      p_pin: data.pin,
    });
    if (error || !res) return fail(error, "Could not switch.");
    return res;
  });

export const lockDevice = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { error } = await context.supabase.rpc("lock_device", {});
    if (error) fail(error, "Could not lock the device.");
    return true;
  });

export const getActivePerson = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<ActivePersonRow | null> => {
    const { data: rows, error } = await context.supabase.rpc("device_active_person", {});
    if (error) return fail(error, "Could not check who is signed in.");
    return rows?.[0] ?? null;
  });
