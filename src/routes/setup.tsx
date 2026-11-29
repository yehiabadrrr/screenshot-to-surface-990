import { createFileRoute, Navigate, redirect, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { ArrowLeft, Check } from "lucide-react";
import { AuthLayout, FormError } from "@/components/app/auth-layout";
import { Choice } from "@/components/app/setup-bits";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n";
import { useAuth, currentSession } from "@/lib/auth";
import { getMyCenters } from "@/lib/api/centers";
import { updateCenter } from "@/lib/api/setup";
import { errorMessage } from "@/lib/students/queries";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { pageHead } from "@/lib/head";
import { BILLING_PRESETS, PAY_PRESETS } from "@/lib/setup/presets";
import type { BillingPreset, PayPreset } from "@/lib/supabase/types";
import { cn } from "@/lib/utils";

/**
 * The setup wizard, right after "Create center": two questions about how the center already works. Each answer is
 * saved as the center's preset (centers.preset_billing / preset_pay) and picks the starting model of every new class
 * and teacher. Both can be changed later in Settings; Skip leaves them empty.
 */
export const Route = createFileRoute("/setup")({
  ssr: false,
  validateSearch: z.object({ center: z.string().uuid().optional() }),
  beforeLoad: async () => {
    if (!isSupabaseConfigured || !(await currentSession())) throw redirect({ to: "/login" });
  },
  head: pageHead("Set up your center", "How your center works: payments and teacher pay."),
  component: SetupWizard,
});

function SetupWizard() {
  const { t, lang } = useI18n();
  const { user, status } = useAuth();
  const { center: wanted } = Route.useSearch();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const centers = useQuery({
    queryKey: ["centers", user?.id],
    queryFn: () => getMyCenters(),
    enabled: status === "signedIn",
  });
  const [step, setStep] = useState<0 | 1>(0);
  const [billing, setBilling] = useState<BillingPreset | null>(null);
  const [pay, setPay] = useState<PayPreset | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  if (status === "signedOut") return <Navigate to="/login" />;
  const mine = (centers.data ?? []).filter((c) => c.role === "owner" && !c.device);
  const target =
    mine.find((c) => c.center.id === wanted) ?? mine.find((c) => !c.center.setup_done_at);
  if (centers.isSuccess && !target) return <Navigate to="/overview" />;

  const finish = async (answers: { presetBilling?: BillingPreset; presetPay?: PayPreset }) => {
    if (!target) return;
    setError("");
    setBusy(true);
    try {
      await updateCenter({ data: { centerId: target.center.id, ...answers, setupDone: true } });
      await qc.invalidateQueries({ queryKey: ["centers"] });
      void navigate({ to: "/overview", replace: true });
    } catch (err) {
      setError(t(errorMessage(err, "Could not save. Check the connection.")));
      setBusy(false);
    }
  };

  const question =
    step === 0
      ? { title: "How do students pay?", options: BILLING_PRESETS, value: billing }
      : { title: "How are teachers paid?", options: PAY_PRESETS, value: pay };

  return (
    <AuthLayout
      title={t(question.title)}
      subtitle={t(
        "Pick what you do most. You can change it later, and each class or teacher can differ.",
      )}
      footer={
        <button
          type="button"
          className="font-medium text-brand hover:underline disabled:opacity-50"
          disabled={busy || !target}
          onClick={() => void finish({})}
        >
          {t("Skip for now")}
        </button>
      }
    >
      <div className="space-y-4">
        <ol className="flex items-center justify-center gap-2" aria-label={t("Steps")}>
          {[0, 1].map((i) => (
            <li
              key={i}
              aria-current={i === step ? "step" : undefined}
              className={cn("h-1.5 w-10 rounded-full", i <= step ? "bg-primary" : "bg-muted")}
            >
              <span className="sr-only">{t("Step {n} of {total}", { n: i + 1, total: 2 })}</span>
            </li>
          ))}
        </ol>
        <div role="radiogroup" aria-label={t(question.title)} className="grid gap-2">
          {question.options.map((o) => (
            <Choice
              key={o.v}
              selected={question.value === o.v}
              onSelect={() =>
                step === 0 ? setBilling(o.v as BillingPreset) : setPay(o.v as PayPreset)
              }
              title={t(o.label)}
              hint={t(o.hint)}
            />
          ))}
        </div>
        <FormError message={error} />
        <div className="flex gap-2">
          {step === 1 && (
            <Button
              type="button"
              variant="outline"
              className="h-11"
              disabled={busy}
              onClick={() => setStep(0)}
            >
              <ArrowLeft className={cn(lang === "ar" && "rotate-180")} />
              {t("Back")}
            </Button>
          )}
          <Button
            type="button"
            className="h-11 flex-1"
            disabled={busy || !question.value || !target}
            onClick={() =>
              step === 0
                ? setStep(1)
                : void finish({
                    ...(billing ? { presetBilling: billing } : {}),
                    ...(pay ? { presetPay: pay } : {}),
                  })
            }
          >
            {step === 1 && <Check />}
            {busy ? t("Saving…") : t(step === 0 ? "Next" : "Done, open my center")}
          </Button>
        </div>
      </div>
    </AuthLayout>
  );
}
