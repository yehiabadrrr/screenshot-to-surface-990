/**
 * Staff stay signed in for 30 days after entering a code; then they enter a new one. Supabase refresh tokens do
 * not expire on their own (a server-side time box needs a paid plan), so the app enforces the limit.
 */
export const SESSION_DAYS = 30;
export const SIGNED_IN_AT_KEY = "markazly-signed-in-at";
const DAY_MS = 24 * 60 * 60 * 1000;

/** True when a sign-in made at `signedInAt` (epoch ms) is older than 30 days at `now`. */
export const sessionExpired = (signedInAt: number, now: number) =>
  now - signedInAt > SESSION_DAYS * DAY_MS;

/** Reads the stored sign-in time; a session from before this rule starts its 30 days now. */
export function readSignedInAt(storage: Pick<Storage, "getItem" | "setItem">, now: number): number {
  const raw = Number(storage.getItem(SIGNED_IN_AT_KEY));
  if (Number.isFinite(raw) && raw > 0 && raw <= now) return raw;
  storage.setItem(SIGNED_IN_AT_KEY, String(now));
  return now;
}
