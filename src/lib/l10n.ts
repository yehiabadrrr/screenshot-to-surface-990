import type { Lang } from "./i18n";
import { egp, formatNumber, formatPercent } from "./format";
import type { BillingRule, Outcome } from "./money-engine";
import { BUSINESS_TIME_ZONE } from "./business-date";

type T = (k: string, v?: Record<string, string | number>) => string;

export const fmtNum = formatNumber;
export const localTime = (s: string, lang: Lang) =>
  lang === "ar" ? s.replace("PM", "م").replace("AM", "ص") : s;
export const localDays = (days: string, t: T) =>
  days
    .split(" · ")
    .map((d) => t(d))
    .join(" · ");
export const longDate = (date: string, lang: Lang) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString(lang === "ar" ? "ar-EG-u-nu-latn" : "en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  });
/** A business date ("2026-12-21") as is; a timestamp (an approval time) as its Cairo calendar date. */
export const shortDateL = (iso: string, lang: Lang) =>
  new Date(iso.length === 10 ? `${iso}T12:00:00Z` : iso).toLocaleDateString(
    lang === "ar" ? "ar-EG-u-nu-latn" : "en-GB",
    { day: "numeric", month: "short", timeZone: iso.length === 10 ? "UTC" : BUSINESS_TIME_ZONE },
  );
export const timeOfDay = (iso: string, lang: Lang) =>
  new Date(iso).toLocaleString(lang === "ar" ? "ar-EG-u-nu-latn" : "en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Africa/Cairo",
  });

export const ruleKindLabel = (r: BillingRule, t: T) =>
  t(
    r.kind === "monthly"
      ? "Monthly fee"
      : r.kind === "per_session"
        ? "Per attended session"
        : r.kind === "term"
          ? "Term fee in installments"
          : "Session package",
  );

export function ruleSummary(r: BillingRule, t: T, lang: Lang) {
  if (r.kind === "monthly") return t("{amount} / month", { amount: egp(r.fee, lang) });
  if (r.kind === "per_session")
    return (
      t("{amount} per attended session", { amount: egp(r.rate, lang) }) +
      (r.chargeNoShow ? ` · ${t("no-shows charged")}` : "")
    );
  if (r.kind === "term")
    return r.installments > 1
      ? t("{amount} per term · {n} installments", {
          amount: egp(r.price, lang),
          n: fmtNum(r.installments, lang),
        })
      : t("{amount} per term", { amount: egp(r.price, lang) });
  return (
    t("{n} sessions for {amount}", { n: fmtNum(r.sessions, lang), amount: egp(r.price, lang) }) +
    (r.countNoShow ? ` · ${t("no-shows use a session")}` : "")
  );
}

export function outcomeText(o: Outcome, t: T, lang: Lang) {
  switch (o.code) {
    case "unmarked":
      return t("Unmarked · no charge");
    case "monthly":
      return t("Covered by monthly fee");
    case "term":
      return t("Covered by the term fee");
    case "excused":
      return t("Excused · no charge");
    case "absent_free":
      return t("Absent · no charge");
    case "charge":
      return t("Charge {amount}", { amount: egp(o.kind === "charge" ? o.amount : 0, lang) });
    case "no_show_charge":
      return t("No-show charge {amount}", {
        amount: egp(o.kind === "charge" ? o.amount : 0, lang),
      });
    case "package_use":
      return t("Uses 1 package session");
    case "package_exhausted":
      return t("Package used up · charge {amount}", {
        amount: egp(o.kind === "charge" ? o.amount : 0, lang),
      });
  }
}

/** Percent with locale digits and the Arabic percent sign in Arabic mode. */
export const pct = formatPercent;
export const monthShort = (ym: string, lang: Lang) =>
  new Date(`${ym}-15T00:00:00Z`).toLocaleDateString(lang === "ar" ? "ar-EG-u-nu-latn" : "en-GB", {
    month: "short",
    timeZone: "UTC",
  });
/** A calendar month ("2026-11-01" or "2026-11") as "November 2026" / "نوفمبر 2026". */
/**
 * Wraps text from data (a name) in invisible Unicode isolates before it goes into a translated sentence, so a
 * Latin name inside Arabic (or the reverse) keeps its own order and does not scramble the sentence around it.
 */
export const isolate = (s: string) => `\u2068${s}\u2069`;

export const monthLong = (month: string, lang: Lang) =>
  new Date(`${month.slice(0, 7)}-15T00:00:00Z`).toLocaleDateString(
    lang === "ar" ? "ar-EG-u-nu-latn" : "en-GB",
    { month: "long", year: "numeric", timeZone: "UTC" },
  );
/** Compact axis label for a piastres value: 12k / ١٢ ألف (thousands of pounds). */
export const kAxis = (v: number, lang: Lang) =>
  lang === "ar" ? `${fmtNum(Math.round(v / 100_000), lang)} ألف` : `${Math.round(v / 100_000)}k`;

/** Sample-ledger notes and reasons follow a few fixed patterns; translate them for display. Free text a user typed is shown as-is. */
export function noteText(s: string | undefined, t: T, lang: Lang): string | undefined {
  if (!s) return s;
  let m = /^Tuition (\d{4}-\d{2})$/.exec(s);
  if (m) return t("Tuition · {month}", { month: monthShort(m[1]!, lang) });
  m = /^Package · (\d+) sessions$/.exec(s);
  if (m) return t("Package · {n} sessions", { n: fmtNum(Number(m[1]), lang) });
  m = /^Session (\d{4}-\d{2}-\d{2}) · 1 package session$/.exec(s);
  if (m) return t("Session {date} · 1 package session", { date: shortDateL(m[1]!, lang) });
  m = /^Term fee · installment (\d+) of (\d+) · due (\d{4}-\d{2}-\d{2})$/.exec(s);
  if (m)
    return t("Term fee · installment {k} of {n} · due {date}", {
      k: fmtNum(Number(m[1]), lang),
      n: fmtNum(Number(m[2]), lang),
      date: shortDateL(m[3]!, lang),
    });
  m = /^(.+) × (\d+)$/.exec(s);
  if (m) return `${t(m[1]!)} × ${fmtNum(Number(m[2]), lang)}`;
  m = /^Session (\d{4}-\d{2}-\d{2})$/.exec(s);
  if (m) return t("Session {date}", { date: shortDateL(m[1]!, lang) });
  return t(s);
}

/** Errors thrown by the ledger/billing helpers carry English keys; show them in the current language. */
export const errText = (e: unknown, t: T) => t(e instanceof Error ? e.message : String(e));
