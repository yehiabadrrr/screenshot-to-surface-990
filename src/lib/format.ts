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
  const abs = Math.abs(p);
  const whole = Math.floor(abs / 100).toLocaleString("en-US");
  const frac = abs % 100;
  const amount = frac ? `${whole}.${String(frac).padStart(2, "0")}` : whole;
  return lang === "ar" ? `${sign}${amount} ج.م` : `${sign}EGP ${amount}`;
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
