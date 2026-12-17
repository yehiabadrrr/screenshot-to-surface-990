import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  endEnrollment,
  enroll,
  getCatalog,
  saveClass,
  saveTeacher,
  setClassRule,
  setEnrollmentRule,
} from "@/lib/api/catalog";
import type { BillingRule } from "@/lib/money-engine";
import type { CatalogActions } from "@/lib/ledger-store";
import { studentKeys } from "@/lib/students/queries";
import type { SaveClassInput, SaveTeacherInput } from "./schema";

export const catalogKey = (centerId: string) => ["catalog", centerId] as const;

/** The persisted catalog of a customer center. Disabled for the Demo Center, which uses the sample catalog. */
export const useCatalogRows = (centerId: string, enabled: boolean) =>
  useQuery({
    queryKey: catalogKey(centerId),
    queryFn: () => getCatalog({ data: { centerId } }),
    enabled,
    staleTime: 30_000,
  });

function useRefresh(centerId: string) {
  const qc = useQueryClient();
  return () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: catalogKey(centerId) }),
      qc.invalidateQueries({ queryKey: studentKeys.center(centerId) }),
      // Enrolling in a term-fee class posts its first installment.
      qc.invalidateQueries({ queryKey: ["money", centerId] }),
      qc.invalidateQueries({ queryKey: ["progress", centerId] }),
    ]).then(() => undefined);
}

export function useSaveClass(centerId: string) {
  const refresh = useRefresh(centerId);
  return useMutation({
    mutationFn: (input: SaveClassInput) => saveClass({ data: input }),
    onSuccess: refresh,
  });
}

export function useSaveTeacher(centerId: string) {
  const refresh = useRefresh(centerId);
  return useMutation({
    mutationFn: (input: SaveTeacherInput) => saveTeacher({ data: input }),
    onSuccess: refresh,
  });
}

/** Enrollment writes used by the student profile and Add student. */
export function useEnrollmentActions(centerId: string) {
  const refresh = useRefresh(centerId);
  return {
    enroll: async (studentCode: string, classCode: string, rule: BillingRule | null) => {
      await enroll({ data: { centerId, studentCode, classCode, rule } });
      await refresh();
    },
    end: async (studentCode: string, classCode: string) => {
      await endEnrollment({ data: { centerId, studentCode, classCode } });
      await refresh();
    },
  };
}

/** The store's write-through actions for a persisted catalog. */
export function useCatalogActions(centerId: string): CatalogActions {
  const refresh = useRefresh(centerId);
  return {
    setClassRule: async (classCode, rule) => {
      await setClassRule({ data: { centerId, classCode, rule } });
      await refresh();
    },
    setEnrollmentRule: async (studentCode, classCode, rule) => {
      await setEnrollmentRule({ data: { centerId, studentCode, classCode, rule } });
      await refresh();
    },
  };
}
