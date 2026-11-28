import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Hourglass, LogIn, LogOut } from "lucide-react";
import { AuthLayout, FormError } from "@/components/app/auth-layout";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n";
import { useAuth } from "@/lib/auth";
import { acceptInvitation, getInvitationPreview } from "@/lib/api/staff";
import { errorMessage } from "@/lib/students/queries";
import { roleLabel } from "@/lib/center-context";
import { pageHead } from "@/lib/head";

/**
 * Where an invitation link (sent by WhatsApp) lands. The person signs in with their own number first; then
 * they see the center and role and accept. Assistants invited by a teacher wait for the owner's approval.
 */
export const Route = createFileRoute("/invite/$token")({
  ssr: false,
  head: pageHead("Invitation", "Join your center on Markazly."),
  component: InvitePage,
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function InvitePage() {
  const { token } = Route.useParams();
  const { t } = useI18n();
  const { status, user, isDevice, signOut } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const here = `/invite/${token}`;
  const valid = UUID.test(token);
  const preview = useQuery({
    queryKey: ["invitation", token, user?.id],
    queryFn: () => getInvitationPreview({ data: { token } }),
    enabled: valid && status === "signedIn" && !isDevice,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  if (!valid)
    return (
      <AuthLayout title={t("This invitation link is not valid")}>
        <Link to="/login" className="font-medium text-brand hover:underline">
          {t("Sign in")}
        </Link>
      </AuthLayout>
    );

  if (status !== "signedIn" || isDevice)
    return (
      <AuthLayout
        title={t("You're invited to Markazly")}
        subtitle={t("Sign in with your mobile number to see the invitation and join your center.")}
      >
        {isDevice ? (
          <p className="text-sm text-muted-foreground">
            {t("This is a shared front-desk device. Open the link on your own phone.")}
          </p>
        ) : (
          <Button asChild className="h-11 w-full">
            <Link to="/login" search={{ redirect: here }}>
              <LogIn />
              {t("Sign in to continue")}
            </Link>
          </Button>
        )}
      </AuthLayout>
    );

  const accept = async () => {
    setBusy(true);
    setError("");
    try {
      const res = await acceptInvitation({ data: { token } });
      try {
        localStorage.setItem("markazly-center", res.center_id);
      } catch {
        /* optional */
      }
      await qc.invalidateQueries({ queryKey: ["centers"] });
      if (res.status === "pending_approval") setPending(true);
      else void navigate({ to: "/overview", replace: true });
    } catch (err) {
      setError(t(errorMessage(err, "Could not accept the invitation.")));
    } finally {
      setBusy(false);
    }
  };

  const p = preview.data;
  const state = pending ? "pending_approval" : p?.state;
  const signOutLink = (
    <button
      type="button"
      onClick={() =>
        void signOut().then(() => navigate({ to: "/login", search: { redirect: here } }))
      }
      className="inline-flex items-center gap-1.5 font-medium text-brand hover:underline"
    >
      <LogOut className="size-3.5 rtl:-scale-x-100" />
      {t("Use another number")}
    </button>
  );

  if (preview.isPending)
    return <AuthLayout title={t("Opening the invitation…")}>{null}</AuthLayout>;
  if (preview.isError)
    return (
      <AuthLayout title={t("Could not open the invitation.")} footer={signOutLink}>
        <FormError message={t(errorMessage(preview.error, "Could not open the invitation."))} />
      </AuthLayout>
    );

  if (state === "pending_approval")
    return (
      <AuthLayout
        title={t("Waiting for the owner's approval")}
        subtitle={t("{center} will approve you soon. You'll get access as soon as they do.", {
          center: p?.center_name ?? "",
        })}
      >
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Hourglass className="size-4" />
          {t("You can close this page and come back later.")}
        </div>
      </AuthLayout>
    );

  if (state !== "open")
    return (
      <AuthLayout
        title={t(
          state === "joined"
            ? "You're already in this center"
            : state === "expired"
              ? "This invitation has expired"
              : "This invitation can't be used anymore",
        )}
        subtitle={state === "joined" ? undefined : t("Ask the center for a new link.")}
        footer={signOutLink}
      >
        {state === "joined" && (
          <Button asChild className="h-11 w-full">
            <Link to="/overview">{t("Open Markazly")}</Link>
          </Button>
        )}
      </AuthLayout>
    );

  return (
    <AuthLayout
      title={t("Join {center}", { center: p?.center_name ?? "" })}
      subtitle={
        p?.role === "assistant" && p.teacher_name
          ? t("As assistant to {teacher}", { teacher: p.teacher_name })
          : t("As {role}", { role: t(roleLabel[p?.role ?? "front_desk"]) })
      }
      footer={signOutLink}
    >
      <div className="space-y-4">
        {p?.needs_approval && (
          <p className="text-sm text-muted-foreground">
            {t("The owner approves assistants before they get access.")}
          </p>
        )}
        <FormError message={error} />
        <Button className="h-11 w-full" disabled={busy} onClick={() => void accept()}>
          <Check />
          {busy ? t("Joining…") : t("Accept and join")}
        </Button>
      </div>
    </AuthLayout>
  );
}
