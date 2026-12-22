type Locale = "en" | "ar";

export function formatNumber(n: number, _lang: Locale = "en") {
  return n.toLocaleString("en-US", { maximumFractionDigits: 20 });
}

/**
 * Presentation only. Takes integer piastres (src/lib/money.ts) and shows pounds: whole pounds without decimals,
 * anything else with two. This is the only place money is turned into pounds.
 */
export function formatMoney(piastres: number, lang: Locale = "en", signed = false) {
  const p = Math.round(piastres);
  const sign = p < 0 ? "−" : signed && p > 0 ? "+" : "";
  const amount = formatAmount(Math.abs(p));
  return lang === "ar" ? `${sign}${amount} ج.م` : `${sign}EGP ${amount}`;
}
/** Piastres as a pound number for a spreadsheet cell (the cell's number format shows the decimals). */
export const poundsValue = (piastres: number) => Math.round(piastres) / 100;
/** Piastres as a bare pound amount (12,400 or 12,400.50), for formulas where only the result carries the currency. */
export function formatAmount(piastres: number) {
  const p = Math.round(piastres);
  const abs = Math.abs(p);
  const whole = Math.floor(abs / 100).toLocaleString("en-US");
  const frac = abs % 100;
  return `${p < 0 ? "−" : ""}${frac ? `${whole}.${String(frac).padStart(2, "0")}` : whole}`;
}

/** The figures a statement's formula line shows, as the database returned them. */
export interface PayFormulaFigures {
  payKind:
    "percentage" | "per_session" | "per_present_student" | "fixed_monthly" | "room_rent" | null;
  payAmount: number | null;
  payPercent: number | null;
  collections: number;
  sessionsHeld: number;
  presentStudents: number;
  base: number;
}
/**
 * A statement's formula line, e.g. "40% × 12,400 = 4,960 ج.م". Presentation only: every figure comes from the
 * database (teacher_pay_months), nothing is calculated here.
 */
export function payFormula(
  f: PayFormulaFigures,
  lang: Locale,
  t: (k: string, v?: Record<string, string | number>) => string,
) {
  const total = formatMoney(f.base, lang);
  const n = (x: number) => formatNumber(x, lang);
  // The formula reads left to right. A worded part ("224 حاضر") sits in a left-to-right isolate: otherwise its
  // Arabic word turns the numbers after it into a right-to-left run and the line scrambles.
  const part = (s: string) => `\u2066${s}\u2069`;
  switch (f.payKind) {
    case "percentage":
      return `${n(f.payPercent ?? 0)}% × ${formatAmount(f.collections)} = ${total}`;
    case "per_session":
      return `${formatAmount(f.payAmount ?? 0)} × ${part(t("{n} sessions", { n: n(f.sessionsHeld) }))} = ${total}`;
    case "per_present_student":
      return `${formatAmount(f.payAmount ?? 0)} × ${part(t("{n} present", { n: n(f.presentStudents) }))} = ${total}`;
    case "fixed_monthly":
      return `${part(t("Fixed monthly"))} = ${total}`;
    case "room_rent":
      return `${formatAmount(f.collections)} − ${formatAmount(f.payAmount ?? 0)} × ${part(t("{n} sessions", { n: n(f.sessionsHeld) }))} = ${total}`;
    default:
      return `${part(t("No pay rule"))} = ${total}`;
  }
}

export function formatPercent(n: number, lang: Locale = "en") {
  return `${formatNumber(n, lang)}${lang === "ar" ? "٪" : "%"}`;
}

/** Compatibility alias: existing screens keep their integer English currency output. */
export const egp = formatMoney;
/** Piastres → compact pounds: EGP 12.5k. */
export function compactEgp(piastres: number) {
  const n = piastres / 100;
  return n >= 1000 ? `EGP ${(n / 1000).toFixed(n >= 100000 ? 0 : 1)}k` : `EGP ${Math.round(n)}`;
}
export function shortDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}
