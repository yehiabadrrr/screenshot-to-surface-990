/**
 * Egyptian mobile numbers. Stored and compared as 01xxxxxxxxx (11 digits, prefixes 010/011/012/015);
 * Supabase Auth uses E.164 (+201xxxxxxxxx); WhatsApp links use 201xxxxxxxxx.
 */

/** Arabic-Indic (٠-٩) and Persian (۰-۹) digits → ASCII digits. Everything else is kept. */
export const foldDigits = (s: string) =>
  s.replace(/[٠-٩۰-۹]/g, (d) => String(d.charCodeAt(0) & 0xf));

/**
 * A number as typed ("٠١٠ ١٢٣٤ ٥٦٧٨", "+20 10 1234 5678", "0020-101-234-5678") → "01012345678",
 * or null when it is not an Egyptian mobile number.
 */
export function normalizeEgyptianMobile(input: string): string | null {
  let d = foldDigits(input ?? "").replace(/[\s\-().‎‏‪-‮]/g, "");
  if (d.startsWith("+")) d = d.slice(1);
  if (d.startsWith("0020")) d = d.slice(4);
  else if (d.startsWith("20") && d.length === 12) d = d.slice(2);
  if (/^1[0125]\d{8}$/.test(d)) d = `0${d}`;
  return /^01[0125]\d{8}$/.test(d) ? d : null;
}

/** "01012345678" → "+201012345678" (Supabase phone auth). */
export const toE164 = (local: string) => `+2${local}`;

/** "+201012345678" or "201012345678" → "01012345678". */
export const fromE164 = (phone: string) => phone.replace(/^\+?20/, "0");

/** WhatsApp click-to-chat link with prefilled text. Never sends anything by itself. */
export const waLink = (local: string | null | undefined, text: string) =>
  `https://wa.me/${local ? `2${local}` : ""}?text=${encodeURIComponent(text)}`;

/** A typed one-time code (Arabic digits allowed) → ASCII digits only. */
export const normalizeCode = (input: string) => foldDigits(input ?? "").replace(/\D/g, "");

/** A phone field's value: "" → null (no number); a valid number → 01xxxxxxxxx; anything else → false. */
export function parsePhone(v: string): string | null | false {
  if (!foldDigits(v ?? "").trim()) return null;
  return normalizeEgyptianMobile(v) ?? false;
}
