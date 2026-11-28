import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState, type FormEvent } from "react";
import { ArrowLeft, LogIn, MessageSquareText, UserRound } from "lucide-react";
import { AuthLayout, Field, FormError, authErrorText } from "@/components/app/auth-layout";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n";
import {
  authChannel,
  hasGivenName,
  saveMyName,
  sendCode,
  useAuth,
  verifyCode,
  type CodeTarget,
} from "@/lib/auth";
import { normalizeCode, normalizeEgyptianMobile } from "@/lib/phone";

/** Only same-origin paths are accepted as a post-sign-in destination. */
const safeRedirect = (value: unknown) =>
  typeof value === "string" &&
  value.startsWith("/") &&
  !value.startsWith("//") &&
  !/^\/(login|device|onboarding)([/?#]|$)/.test(value)
    ? value
    : "/overview";

export const Route = createFileRoute("/login")({
  ssr: false,
  validateSearch: (search: Record<string, unknown>): { redirect?: string } =>
    typeof search["redirect"] === "string" ? { redirect: search["redirect"] } : {},
  head: () => ({
    meta: [
      { title: "Sign in — Markazly" },
      {
        name: "description",
        content:
          "Sign in to Markazly to manage students, attendance, payments and teacher payouts.",
      },
      { property: "og:title", content: "Sign in — Markazly" },
      {
        property: "og:description",
        content: "Education center management and financial operations for Egypt.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: SignIn,
});

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const RESEND_SECONDS = 60;

/**
 * One screen for every staff member: phone number (or email, when VITE_AUTH_CHANNEL is not "sms") → one-time
 * code → their name the first time. No passwords. New numbers get an account; a center comes from
 * onboarding or an invitation.
 */
function SignIn() {
  const { t } = useI18n();
  const { status, user, isDevice } = useAuth();
  const search = Route.useSearch();
  const navigate = useNavigate();
  const target = safeRedirect(search.redirect);
  const [step, setStep] = useState<"id" | "code" | "name">("id");
  const [id, setId] = useState("");
  const [sentTo, setSentTo] = useState<CodeTarget | null>(null);
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState(0);

  useEffect(() => {
    if (status !== "signedIn" || !user) return;
    if (!isDevice && !hasGivenName(user)) setStep("name");
    else void navigate({ href: target, replace: true });
  }, [status, user, isDevice, navigate, target]);

  useEffect(() => {
    if (wait <= 0) return;
    const timer = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);

  const send = async (e?: FormEvent) => {
    e?.preventDefault();
    setError("");
    let next: CodeTarget;
    if (authChannel === "sms") {
      const phone = normalizeEgyptianMobile(id);
      if (!phone) {
        setError(t("Enter an Egyptian mobile number, e.g. 01012345678."));
        return;
      }
      next = { channel: "sms", phone };
    } else {
      const email = id.trim().toLowerCase();
      if (!EMAIL.test(email)) {
        setError(t("Enter your email address."));
        return;
      }
      next = { channel: "email", email };
    }
    setBusy(true);
    const err = await sendCode(
      next,
      `${window.location.origin}/login?redirect=${encodeURIComponent(target)}`,
    );
    setBusy(false);
    if (err) {
      setError(t(authErrorText(err)));
      return;
    }
    setSentTo(next);
    setCode("");
    setWait(RESEND_SECONDS);
    setStep("code");
  };

  const verify = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    const digits = normalizeCode(code);
    if (!sentTo || digits.length < 6) {
      setError(t("Enter the code we sent you."));
      return;
    }
    setBusy(true);
    const err = await verifyCode(sentTo, digits);
    setBusy(false);
    if (err) setError(t(authErrorText(err)));
    // On success the auth listener moves on (name step or the destination).
  };

  const saveName = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    if (name.trim().length < 2) {
      setError(t("Write your name as the center should see it."));
      return;
    }
    setBusy(true);
    const err = await saveMyName(name);
    setBusy(false);
    if (err) {
      setError(t(authErrorText(err)));
      return;
    }
    void navigate({ href: target, replace: true });
  };

  if (step === "name")
    return (
      <AuthLayout
        title={t("What's your name?")}
        subtitle={t("It appears on everything you record.")}
      >
        <form className="space-y-4" onSubmit={saveName} noValidate>
          <Field
            id="name"
            label={t("Your name")}
            autoComplete="name"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <FormError message={error} />
          <Button type="submit" className="h-11 w-full" disabled={busy}>
            <UserRound />
            {busy ? t("Saving…") : t("Continue")}
          </Button>
        </form>
      </AuthLayout>
    );

  if (step === "code" && sentTo)
    return (
      <AuthLayout
        title={t("Enter the code")}
        subtitle={t(
          sentTo.channel === "sms"
            ? "We sent a code by SMS to {to}"
            : "We emailed {to}. Type the code, or open the link in the email on this device.",
          { to: sentTo.channel === "sms" ? sentTo.phone : sentTo.email },
        )}
        footer={
          <button
            type="button"
            className="inline-flex items-center gap-1.5 font-medium text-brand hover:underline"
            onClick={() => {
              setStep("id");
              setError("");
            }}
          >
            <ArrowLeft className="size-3.5 rtl:-scale-x-100" />
            {t(sentTo.channel === "sms" ? "Change the number" : "Change the email")}
          </button>
        }
      >
        <form className="space-y-4" onSubmit={verify} noValidate>
          <Field
            id="code"
            label={t("Code")}
            inputMode="numeric"
            autoComplete="one-time-code"
            dir="ltr"
            className="[&_input]:text-center [&_input]:text-lg [&_input]:tracking-[0.4em]"
            maxLength={12}
            value={code}
            onChange={(e) => setCode(normalizeCode(e.target.value).slice(0, 8))}
            autoFocus
          />
          <FormError message={error} />
          <Button type="submit" className="h-11 w-full" disabled={busy}>
            <LogIn />
            {busy ? t("Checking…") : t("Sign in")}
          </Button>
          <Button
            type="button"
            variant="ghost"
            className="w-full"
            disabled={busy || wait > 0}
            onClick={() => void send()}
          >
            <MessageSquareText />
            {wait > 0 ? t("Send again in {s}s", { s: wait }) : t("Send a new code")}
          </Button>
        </form>
      </AuthLayout>
    );

  return (
    <AuthLayout
      title={t("Sign in to Markazly")}
      subtitle={t(
        authChannel === "sms"
          ? "Enter your mobile number and we'll text you a code. No password."
          : "Enter your email and we'll send you a code. No password.",
      )}
    >
      <form className="space-y-4" onSubmit={send} noValidate>
        {authChannel === "sms" ? (
          <Field
            id="phone"
            label={t("Mobile number")}
            type="tel"
            inputMode="tel"
            autoComplete="tel-national"
            dir="ltr"
            placeholder="01xxxxxxxxx"
            value={id}
            onChange={(e) => setId(e.target.value)}
            autoFocus
          />
        ) : (
          <Field
            id="email"
            label={t("Email")}
            type="email"
            autoComplete="email"
            dir="ltr"
            value={id}
            onChange={(e) => setId(e.target.value)}
            autoFocus
          />
        )}
        <FormError message={error} />
        <Button type="submit" className="h-11 w-full" disabled={busy}>
          <MessageSquareText />
          {busy ? t("Sending…") : t("Send code")}
        </Button>
      </form>
    </AuthLayout>
  );
}
