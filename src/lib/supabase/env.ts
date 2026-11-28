/**
 * Public Supabase configuration. Only the project URL and the publishable (anon) key may be used by
 * this app; both are safe in the browser because every table is protected by RLS. The service-role
 * key is never read here.
 */
const env = import.meta.env as Record<string, string | undefined>;

export const SUPABASE_URL = (env["VITE_SUPABASE_URL"] ?? "").trim();
export const SUPABASE_PUBLISHABLE_KEY = (env["VITE_SUPABASE_PUBLISHABLE_KEY"] ?? "").trim();

export const isSupabaseConfigured = Boolean(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY);

export function assertSupabaseConfigured() {
  if (!isSupabaseConfigured) {
    throw new Error(
      "Supabase is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY (see .env.example).",
    );
  }
}

/**
 * How staff receive their one-time sign-in code. "sms" needs an SMS provider in Supabase (Auth → Phone);
 * until one is configured, leave VITE_AUTH_CHANNEL unset and codes go by email from the same screen.
 */
export type AuthChannel = "sms" | "email";
export const AUTH_CHANNEL: AuthChannel =
  (env["VITE_AUTH_CHANNEL"] ?? "").trim().toLowerCase() === "sms" ? "sms" : "email";
