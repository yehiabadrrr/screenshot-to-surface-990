import { useEffect, useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  addBranch,
  deactivateMember,
  getProgress,
  listExtras,
  postDueInstallments,
  reactivateMember,
  renameBranch,
  saveExtra,
  setMemberRole,
  updateCenter,
  type CenterProfileInput,
  type SaveExtraInput,
} from "@/lib/api/setup";
import { useCenter } from "@/lib/center-context";
import { useDemoMode } from "@/lib/demo-mode";
import { useLedger } from "@/lib/ledger-store";
import { cairoToday } from "@/lib/business-date";
import { extraFromRow, sampleExtras, type ExtraItem } from "@/lib/extras";
import type { StaffRole } from "@/lib/supabase/types";

/** True for the in-browser demo and the Demo Center: nothing here is saved. */
export function useLocalCenter() {
  const { center } = useCenter();
  return useDemoMode() || center.is_demo;
}

/** Center profile, presets and branches (owner). Refreshes the console's center list afterwards. */
export function useCenterActions() {
  const { center } = useCenter();
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ["centers"] });
  const update = useMutation({
    mutationFn: (input: Omit<CenterProfileInput, "centerId">) =>
      updateCenter({ data: { ...input, centerId: center.id } }),
    onSuccess: refresh,
  });
  const add = useMutation({
    mutationFn: (name: string) => addBranch({ data: { centerId: center.id, name } }),
    onSuccess: refresh,
  });
  const rename = useMutation({
    mutationFn: (v: { branchId: string; name: string }) =>
      renameBranch({ data: { centerId: center.id, ...v } }),
    onSuccess: refresh,
  });
  return { update, add, rename };
}

export const staffKey = (centerId: string) => ["staff", centerId] as const;

export function useMemberActions() {
  const { center } = useCenter();
  const qc = useQueryClient();
  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: staffKey(center.id) }),
      qc.invalidateQueries({ queryKey: ["catalog", center.id] }),
    ]);
  return {
    setRole: useMutation({
      mutationFn: (v: { userId: string; role: StaffRole; teacherId: string | null }) =>
        setMemberRole({ data: { centerId: center.id, ...v } }),
      onSuccess: refresh,
    }),
    deactivate: useMutation({
      mutationFn: (userId: string) => deactivateMember({ data: { centerId: center.id, userId } }),
      onSuccess: refresh,
    }),
    reactivate: useMutation({
      mutationFn: (userId: string) => reactivateMember({ data: { centerId: center.id, userId } }),
      onSuccess: refresh,
    }),
  };
}

const extrasKey = (centerId: string) => ["extras", centerId] as const;

/** The center's extras (booklets, exam and registration fees). Demo: the sample list. */
export function useExtras(): { data: ExtraItem[]; isPending: boolean; error: unknown } {
  const { center, role } = useCenter();
  const local = useLocalCenter();
  const { catalogData } = useLedger();
  // Teachers and assistants may not read prices (RLS returns nothing); don't ask.
  const allowed = role === "owner" || role === "accountant" || role === "front_desk";
  const q = useQuery({
    queryKey: extrasKey(center.id),
    queryFn: () => listExtras({ data: { centerId: center.id } }),
    enabled: !local && allowed,
    staleTime: 60_000,
  });
  const data = useMemo(() => {
    if (local) return sampleExtras;
    const codeOf = new Map((catalogData?.rows.classes ?? []).map((c) => [c.id, c.class_code]));
    return (q.data ?? []).map((r) => extraFromRow(r, (id) => codeOf.get(id)));
  }, [local, q.data, catalogData]);
  return { data, isPending: !local && allowed && q.isPending, error: q.error };
}

export function useSaveExtra() {
  const { center } = useCenter();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: Omit<SaveExtraInput, "centerId">) =>
      saveExtra({ data: { ...input, centerId: center.id } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: extrasKey(center.id) }),
  });
}

/** First-day progress for the checklist. Null in the demo (no checklist there). */
export function useProgress() {
  const { center } = useCenter();
  const local = useLocalCenter();
  return useQuery({
    queryKey: ["progress", center.id],
    queryFn: () => getProgress({ data: { centerId: center.id } }),
    enabled: !local,
    staleTime: 30_000,
  });
}

/**
 * Term-fee installments after the first post when they fall due. Nothing runs on a schedule yet, so the console
 * asks the database once a day per browser (owner, accountant, front desk); the call is idempotent.
 */
export function useInstallmentCatchUp() {
  const { center, role } = useCenter();
  const local = useLocalCenter();
  const qc = useQueryClient();
  useEffect(() => {
    if (local || !["owner", "accountant", "front_desk"].includes(role)) return;
    const key = `markazly-installments:${center.id}`;
    const today = cairoToday();
    try {
      if (localStorage.getItem(key) === today) return;
    } catch {
      /* storage unavailable: run it anyway */
    }
    postDueInstallments({ data: { centerId: center.id } })
      .then((n) => {
        try {
          localStorage.setItem(key, today);
        } catch {
          /* ignore */
        }
        if (n > 0) void qc.invalidateQueries({ queryKey: ["money", center.id] });
      })
      // Best effort: a locked front-desk device or a lost connection tries again on the next visit.
      .catch(() => undefined);
  }, [local, role, center.id, qc]);
}
