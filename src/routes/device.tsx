import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { MonitorSmartphone } from "lucide-react";
import { AuthLayout, Field, FormError, authErrorText } from "@/components/app/auth-layout";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n";
import { startDeviceSession, useAuth } from "@/lib/auth";
import { claimDevice } from "@/lib/api/staff";
import { errorMessage } from "@/lib/students/queries";
import { pageHead } from "@/lib/head";

/**
 * Sets up a shared front-desk device with the one-time code the owner created in Settings. The device gets
 * its own sign-in (no phone, no email) and front-desk access; staff then switch in with their PIN.
 */
export const Route = createFileRoute("/device")({
  ssr: false,
  validateSearch: (search: Record<string, unknown>): { code?: string } =>
    typeof search["code"] === "string" ? { code: search["code"] } : {},
  head: pageHead("Front-desk device", "Set up a shared front-desk device."),
  component: DeviceSetup,
});

function DeviceSetup() {
  const { t } = useI18n();
  const { isDevice } = useAuth();
  const search = Route.useSearch();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [code, setCode] = useState(search.code ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    const clean = code.replace(/\s/g, "").toUpperCase();
    if (clean.length < 6) {
      setError(t("Enter the code from Settings on the owner's account."));
      return;
    }
    setBusy(true);
    try {
      if (!isDevice) {
        const err = await startDeviceSession();
        if (err) {
          setError(t(authErrorText(err)));
          return;
        }
      }
      const centerId = await claimDevice({ data: { code: clean } });
      try {
        localStorage.setItem("markazly-center", centerId);
      } catch {
        /* optional */
      }
      qc.clear();
      void navigate({ to: "/students", replace: true });
    } catch (err) {
      setError(t(errorMessage(err, "Could not set up the device.")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout
      title={t("Set up the front-desk device")}
      subtitle={t(
        "This computer stays signed in to the center. Each person switches in with their own 4-digit PIN.",
      )}
    >
      <form className="space-y-4" onSubmit={submit} noValidate>
        <Field
          id="device-code"
          label={t("Setup code")}
          dir="ltr"
          autoComplete="off"
          className="[&_input]:text-center [&_input]:text-lg [&_input]:uppercase [&_input]:tracking-[0.3em]"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          hint={t("The owner creates it in Settings → Staff. It works once, for 10 minutes.")}
        />
        <FormError message={error} />
        <Button type="submit" className="h-11 w-full" disabled={busy}>
          <MonitorSmartphone />
          {busy ? t("Setting up…") : t("Set up this device")}
        </Button>
      </form>
    </AuthLayout>
  );
}
