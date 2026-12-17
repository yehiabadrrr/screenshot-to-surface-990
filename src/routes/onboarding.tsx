import { createFileRoute, Navigate, redirect, useNavigate } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Building2, LogOut } from "lucide-react";
import { AuthLayout, Field, FormError } from "@/components/app/auth-layout";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n";
import { useAuth, currentSession } from "@/lib/auth";
import { createCenter, getMyCenters } from "@/lib/api/centers";
import { createCenterInput } from "@/lib/students/schema";
import { errorMessage } from "@/lib/students/queries";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { pageHead } from "@/lib/head";

/** First step for a signed-in user who does not belong to any center yet. */
export const Route = createFileRoute("/onboarding")({
  ssr: false,
  beforeLoad: async () => {
    if (!isSupabaseConfigured || !(await currentSession())) throw redirect({ to: "/login" });
  },
  head: pageHead("Set up your center", "Create your Markezly center."),
  component: Onboarding,
});

function Onboarding() {
  const { t } = useI18n();
  const { user, status, signOut } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [branch, setBranch] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<string | null>(null);
  const centers = useQuery({
    queryKey: ["centers", user?.id],
    queryFn: () => getMyCenters(),
    enabled: status === "signedIn",
  });

  if (status === "signedOut") return <Navigate to="/login" />;
  // A center created here goes on to the setup wizard; someone who already has a center goes to the console.
  if (created) return <Navigate to="/setup" search={{ center: created }} replace />;
  if (centers.data?.length && !busy) return <Navigate to="/overview" />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    const parsed = createCenterInput.safeParse({ name, branches: [branch.trim()].filter(Boolean) });
    if (!parsed.success) {
      const next: Record<string, string> = {};
      for (const issue of parsed.error.issues)
        next[issue.path[0] === "name" ? "name" : "branches"] ??= t(issue.message);
      setErrors(next);
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      const id = await createCenter({ data: parsed.data });
      try {
        localStorage.setItem("markazly-center", id);
      } catch {
        /* the console falls back to the first center */
      }
      await qc.invalidateQueries({ queryKey: ["centers"] });
      // Next: how the center already works (the setup wizard), then the console.
      setCreated(id);
    } catch (err) {
      setError(t(errorMessage(err, "Could not create the center.")));
      setBusy(false);
    }
  };

  return (
    <AuthLayout
      title={t("Set up your center")}
      subtitle={t("You will be its owner. You can add more branches later.")}
      footer={
        <button
          type="button"
          onClick={() => void signOut().then(() => navigate({ to: "/login" }))}
          className="inline-flex items-center gap-1.5 font-medium text-brand hover:underline"
        >
          <LogOut className="size-3.5 rtl:-scale-x-100" />
          {t("Sign out")}
        </button>
      }
    >
      <form className="space-y-4" onSubmit={submit} noValidate>
        <Field
          id="ob-center"
          label={t("Center name")}
          value={name}
          onChange={(e) => setName(e.target.value)}
          error={errors["name"]}
        />
        <Field
          id="ob-branch"
          label={t("First branch")}
          value={branch}
          onChange={(e) => setBranch(e.target.value)}
          error={errors["branches"]}
          hint={t("For example: Nasr City")}
        />
        <FormError message={error} />
        <Button type="submit" className="h-10 w-full" disabled={busy || centers.isPending}>
          <Building2 />
          {busy ? t("Creating…") : t("Create center")}
        </Button>
      </form>
    </AuthLayout>
  );
}
