/**
 * Money is integer piastres everywhere (1 EGP = 100 piastres): the ledger, billing rules, teacher pay, the
 * database and every calculation. Only display (src/lib/format.ts) and form inputs convert to pounds.
 */
export const PIASTRES_PER_POUND = 100;

const ARABIC_DIGIT = /[٠-٩]/g;

/**
 * Pounds typed in a form ("1250", "1,250.5", "١٢٥٠") → piastres. Anything after two decimals is ignored;
 * an empty or invalid entry is 0.
 */
export function parsePounds(input: string): number {
  const ascii = input
    .replace(ARABIC_DIGIT, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/[^\d.]/g, "");
  const [whole = "", frac = ""] = ascii.split(".");
  return Number(whole || "0") * PIASTRES_PER_POUND + Number(`${frac}00`.slice(0, 2));
}

/** Piastres → the pounds text a form field shows: 125000 → "1250", 125050 → "1250.50". */
export function poundsText(piastres: number): string {
  const p = Math.round(piastres);
  const sign = p < 0 ? "-" : "";
  const abs = Math.abs(p);
  const whole = Math.floor(abs / PIASTRES_PER_POUND);
  const frac = abs % PIASTRES_PER_POUND;
  return `${sign}${whole}${frac ? `.${String(frac).padStart(2, "0")}` : ""}`;
}

/** Whole pounds → piastres (sample data and defaults written in pounds). */
export const pounds = (n: number) => Math.round(n * PIASTRES_PER_POUND);
