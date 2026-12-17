import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { LedgerCode } from "@/components/app/ui";
import { useCenter } from "@/lib/center-context";
import { useDemoMode } from "@/lib/demo-mode";
import { useI18n } from "@/lib/i18n";
import { formatMoney } from "@/lib/format";
import { errorMessage } from "@/lib/students/queries";
import { listPossibleDuplicates, reviewDuplicate } from "@/lib/api/door";

/**
 * Payments collected offline at the door while another device collected from the same student (owner's change 1).
 * Both are kept; the owner refunds one with the usual correction on the student's page, or marks it reviewed.
 * Owners and accountants only (RLS on duplicate_reviews); shows nothing when there is nothing to review.
 */
export function PossibleDuplicates() {
  const { t, lang } = useI18n();
  const { center, role } = useCenter();
  const demo = useDemoMode() || center.is_demo;
  const allowed = !demo && (role === "owner" || role === "accountant");
  const qc = useQueryClient();
  const [all, setAll] = useState(false);
  const list = useQuery({
    queryKey: ["possible-duplicates", center.id],
    queryFn: () => listPossibleDuplicates({ data: { centerId: center.id } }),
    enabled: allowed,
    staleTime: 60_000,
  });
  const review = useMutation({
    mutationFn: (entryId: string) =>
      reviewDuplicate({ data: { centerId: center.id, entryId, note: null } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["possible-duplicates", center.id] }),
    onError: (e) => toast.error(t(errorMessage(e, "Could not save the review."))),
  });
  if (!allowed || !list.data?.length) return null;
  return (
    <section
      aria-labelledby="dup-title"
      className="mb-5 rounded-xl border border-warning bg-warning-soft p-4"
    >
      <h2 id="dup-title" className="flex items-center gap-2 text-ui font-semibold">
        <TriangleAlert className="size-4 text-warning" />
        {t("Possible duplicate payments")} <span className="num">({list.data.length})</span>
      </h2>
      <p className="mt-1 text-meta text-muted-foreground">
        {t(
          "Collected offline while another device collected from the same student. Refund one with a correction, or mark it reviewed.",
        )}
      </p>
      <ul className="mt-3 flex flex-col gap-2">
        {(all ? list.data : list.data.slice(0, 3)).map((d) => (
          <li
            key={d.id}
            className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg bg-card px-3 py-2"
          >
            <span className="min-w-0 flex-1 text-ui">
              <LedgerCode code={d.student_code} /> ·{" "}
              <span className="num font-semibold">{formatMoney(d.amount_piastres, lang)}</span>
              {d.receipt_no ? ` · ${t("Receipt #{n}", { n: d.receipt_no })}` : ""} ·{" "}
              {d.created_by_name} · <bdi dir="ltr">{d.business_date}</bdi>
            </span>
            <Button asChild variant="outline" size="sm" className="h-9">
              <Link to="/students/$id" params={{ id: d.student_code }}>
                {t("Open student")}
              </Link>
            </Button>
            <Button
              size="sm"
              className="h-9"
              disabled={review.isPending}
              onClick={() => review.mutate(d.id)}
            >
              {t("Mark reviewed")}
            </Button>
          </li>
        ))}
      </ul>
      {!all && list.data.length > 3 && (
        <Button variant="ghost" size="sm" className="mt-2 h-9" onClick={() => setAll(true)}>
          {t("Show all ({n})", { n: list.data.length })}
        </Button>
      )}
    </section>
  );
}
