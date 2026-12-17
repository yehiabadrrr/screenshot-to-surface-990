import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { clearDoorCaches } from "@/lib/door/cache";
import type { Session, User } from "@supabase/supabase-js";
import { getBrowserSupabase } from "@/lib/supabase/client";
import { AUTH_CHANNEL, isSupabaseConfigured, type AuthChannel } from "@/lib/supabase/env";
import { readSignedInAt, sessionExpired, SIGNED_IN_AT_KEY } from "@/lib/auth-session";
import { fromE164, toE164 } from "@/lib/phone";

export type AuthStatus = "loading" | "signedOut" | "signedIn" | "unconfigured";
type AuthState = {
  status: AuthStatus;
  session: Session | null;
  user: User | null;
  /** A shared front-desk device: an anonymous account with no phone or email. */
  isDevice: boolean;
  signOut: () => Promise<void>;
};

const Ctx = createContext<AuthState>({
  status: "loading",
  session: null,
  user: null,
  isDevice: false,
  signOut: async () => {},
});

/** Display name for a Supabase user: the name they gave, else the email's local part, else the phone. */
export const displayName = (user: User | null | undefined) =>
  (user?.user_metadata as { full_name?: string } | undefined)?.full_name?.trim() ||
  user?.email?.split("@")[0] ||
  (user?.phone ? fromE164(user.phone) : "");

/** True once the user has told us their name (asked once, after the first code sign-in). */
export const hasGivenName = (user: User | null | undefined) =>
  Boolean((user?.user_metadata as { full_name?: string } | undefined)?.full_name?.trim());

const clearLocal = () => {
  try {
    localStorage.removeItem("markazly-center");
    localStorage.removeItem(SIGNED_IN_AT_KEY);
  } catch {
    /* storage may be unavailable */
  }
  // Door Mode's cached roster never outlives the sign-in (the outbox of unsynced payments stays: it is cash taken).
  clearDoorCaches();
};

/** Tracks the Supabase session in the browser. The server never relies on this; it verifies tokens itself. */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [status, setStatus] = useState<AuthStatus>("loading");

  useEffect(() => {
    if (!isSupabaseConfigured) {
      setStatus("unconfigured");
      return;
    }
    const supabase = getBrowserSupabase();
    let active = true;
    const accept = (next: Session | null) => {
      if (next && sessionExpired(readSignedInAt(localStorage, Date.now()), Date.now())) {
        // 30 days since the code was entered: sign out locally and ask for a new code.
        clearLocal();
        void supabase.auth.signOut({ scope: "local" });
        next = null;
      }
      if (!active) return;
      setSession(next);
      setStatus(next ? "signedIn" : "signedOut");
    };
    void supabase.auth.getSession().then(({ data }) => accept(data.session));
    const { data: sub } = supabase.auth.onAuthStateChange((_event, next) => accept(next));
    return () => {
      active = false;
      sub.subscription.unsubscribe();
    };
  }, []);

  const value = useMemo<AuthState>(
    () => ({
      status,
      session,
      user: session?.user ?? null,
      isDevice: Boolean(session?.user?.is_anonymous),
      signOut: async () => {
        if (!isSupabaseConfigured) return;
        await getBrowserSupabase().auth.signOut({ scope: "local" });
        clearLocal();
      },
    }),
    [status, session],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useAuth = () => useContext(Ctx);

/** Resolves the current session once, for route guards (`beforeLoad` runs client-side on console routes). */
export async function currentSession(): Promise<Session | null> {
  if (!isSupabaseConfigured || typeof window === "undefined") return null;
  const { data } = await getBrowserSupabase().auth.getSession();
  return data.session;
}

export type CodeTarget = { channel: "sms"; phone: string } | { channel: "email"; email: string };
export const authChannel: AuthChannel = AUTH_CHANNEL;

/**
 * Sends a one-time sign-in code. `phone` is a normalized 01xxxxxxxxx number. Creates the account if new.
 * Email: Supabase's default email (no custom SMTP yet) carries a sign-in link rather than the code; the link
 * comes back to `returnTo` on this site and signs in just the same.
 */
export async function sendCode(target: CodeTarget, returnTo?: string) {
  const auth = getBrowserSupabase().auth;
  const { error } =
    target.channel === "sms"
      ? await auth.signInWithOtp({
          phone: toE164(target.phone),
          options: { shouldCreateUser: true },
        })
      : await auth.signInWithOtp({
          email: target.email,
          options: { shouldCreateUser: true, ...(returnTo ? { emailRedirectTo: returnTo } : {}) },
        });
  return error;
}

/** Checks the code. On success the session starts and its 30 days begin now. */
export async function verifyCode(target: CodeTarget, code: string) {
  const auth = getBrowserSupabase().auth;
  const { error } =
    target.channel === "sms"
      ? await auth.verifyOtp({ phone: toE164(target.phone), token: code, type: "sms" })
      : await auth.verifyOtp({ email: target.email, token: code, type: "email" });
  if (!error) {
    try {
      localStorage.setItem(SIGNED_IN_AT_KEY, String(Date.now()));
    } catch {
      /* the limit then starts on the next load */
    }
  }
  return error;
}

/** Saves the person's name on their account (shown on every entry they record). */
export async function saveMyName(name: string) {
  const { error } = await getBrowserSupabase().auth.updateUser({
    data: { full_name: name.trim() },
  });
  return error;
}

/**
 * Starts a shared front-desk device session: signs out whoever is here (on this browser only) and signs in
 * as a new anonymous account, which the pairing code then joins to the center.
 */
export async function startDeviceSession() {
  const auth = getBrowserSupabase().auth;
  await auth.signOut({ scope: "local" });
  clearLocal();
  const { error } = await auth.signInAnonymously();
  if (!error) {
    try {
      localStorage.setItem(SIGNED_IN_AT_KEY, String(Date.now()));
    } catch {
      /* optional */
    }
  }
  return error;
}
