/**
 * Sharing a teacher statement: a WhatsApp click-to-chat message and a printable page (the browser's "Save as PDF").
 * Presentation only: every figure is what the database (or, in the demo, the engine) returned.
 */
import { formatMoney, payFormula } from "./format";
import type { Lang } from "./i18n";
import { isolate, monthLong, shortDateL } from "./l10n";
import type { StatementView } from "./money/pay-rows";
import { appMethod } from "./money/rows";

type T = (k: string, v?: Record<string, string | number>) => string;
type Tone = "positive" | "warning" | "neutral";

const statusText = (v: StatementView, t: T) =>
  v.status === "approved"
    ? t("Approved")
    : v.status === "closed"
      ? t("Folded into the next statement")
      : v.ended
        ? t("Awaiting approval")
        : t("Month in progress");

/** The figure lines every share shows, in order; zero lines that add nothing are left out. */
export function statementLines(v: StatementView, t: T, lang: Lang): [string, string][] {
  const f = v.figures;
  const m = (x: number, signed = false) => formatMoney(x, lang, signed);
  const out: [string, string][] = [[t("Pay"), payFormula(f, lang, t)]];
  if (f.late) out.push([t("Changes to earlier months"), m(f.late, true)]);
  if (f.bonuses) out.push([t("Bonuses"), m(f.bonuses, true)]);
  if (f.deductions) out.push([t("Deductions"), m(-f.deductions, true)]);
  out.push([t("Due"), m(f.due)]);
  if (f.advanceDeducted) out.push([t("Advance deducted"), m(-f.advanceDeducted, true)]);
  if (f.payouts) out.push([t("Paid out"), m(-f.payouts, true)]);
  out.push([t("Remaining"), m(f.remaining)]);
  return out;
}

export function statementWhatsAppText(v: StatementView, t: T, lang: Lang) {
  const f = v.figures;
  return [
    `${t("Statement")} · ${isolate(v.teacher.name)} · ${monthLong(v.month, lang)}`,
    isolate(v.centerName),
    `${t("Status")}: ${statusText(v, t)}`,
    `${t("{n} sessions", { n: f.sessionsHeld })} · ${t("{n} present", { n: f.presentStudents })}`,
    "",
    ...statementLines(v, t, lang).map(([k, x]) => `${k}: ${x}`),
  ].join("\n");
}

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) =>
    c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : c === '"' ? "&quot;" : "&#39;",
  );

/** A self-contained, printable statement page. */
export function statementPrintHtml(v: StatementView, t: T, lang: Lang) {
  const dir = lang === "ar" ? "rtl" : "ltr";
  const m = (x: number) => formatMoney(x, lang);
  const row = (cells: string[], head = false) =>
    `<tr>${cells.map((c) => (head ? `<th>${esc(c)}</th>` : `<td>${esc(c)}</td>`)).join("")}</tr>`;
  const table = (head: string[], rows: string[][]) =>
    rows.length ? `<table>${row(head, true)}${rows.map((r) => row(r)).join("")}</table>` : "";
  const section = (title: string, body: string) => (body ? `<h2>${esc(title)}</h2>${body}` : "");
  return `<!doctype html>
<html lang="${lang}" dir="${dir}"><head><meta charset="utf-8">
<title>${esc(`${t("Statement")} · ${v.teacher.name} · ${monthLong(v.month, lang)}`)}</title>
<style>
  body { font: 13px/1.5 system-ui, "Segoe UI", Tahoma, sans-serif; color: #111; margin: 24px; }
  h1 { font-size: 18px; margin: 0 0 2px; } h2 { font-size: 14px; margin: 18px 0 6px; }
  .muted { color: #555; } table { width: 100%; border-collapse: collapse; margin-top: 4px; }
  th, td { border-bottom: 1px solid #ddd; padding: 4px 6px; text-align: start; vertical-align: top; }
  th { font-weight: 600; background: #f5f5f5; } .num { font-variant-numeric: tabular-nums; }
  .total td { font-weight: 700; } @page { margin: 14mm; }
</style></head><body>
<h1><bdi>${esc(v.teacher.name)}</bdi> · ${esc(monthLong(v.month, lang))}</h1>
<div class="muted"><bdi>${esc(v.centerName)}</bdi> · ${esc(t("Status"))}: ${esc(statusText(v, t))}${
    v.approvedAt
      ? ` · ${esc(t("Approved by {name} on {date}", { name: isolate(v.approvedByName ?? ""), date: shortDateL(v.approvedAt, lang) }))}`
      : ""
  }</div>
<table>${statementLines(v, t, lang)
    .map(
      ([k, x], i) =>
        // The first line is the formula: left to right as written, as on screen.
        `<tr class="${k === t("Due") || k === t("Remaining") ? "total" : ""}"><td>${esc(k)}</td><td class="num">${
          i === 0 ? `<bdi dir="ltr">${esc(x)}</bdi>` : esc(x)
        }</td></tr>`,
    )
    .join("")}</table>
${section(
  t("Sessions"),
  table(
    [t("Date"), t("Class"), t("Present"), t("Absent")],
    v.sessions.map((s) => [
      shortDateL(s.date, lang),
      `${s.className} · ${s.classCode}${s.substitute ? ` (${t("Substitute")})` : ""}`,
      String(s.present),
      String(s.absent),
    ]),
  ),
)}
${section(
  t("Collections by class"),
  table(
    [t("Class"), t("Collected"), t("Sessions"), t("Share")],
    v.classes.map((c) => [
      `${c.className} · ${c.classCode}`,
      m(c.net),
      `${c.sessionsMine} / ${c.sessionsTotal}`,
      m(c.share),
    ]),
  ),
)}
${section(
  t("Adjustments"),
  table(
    [t("Date"), t("Type"), t("Reason"), t("Amount")],
    v.adjustments.map((a) => [
      shortDateL(a.date, lang),
      t(a.kind === "deduction" ? "Deduction" : "Bonus") + (a.reversed ? ` (${t("Reversed")})` : ""),
      a.reason ?? "",
      m(a.amount),
    ]),
  ),
)}
${section(
  t("Payouts"),
  table(
    [t("Date"), t("Method"), t("Amount")],
    v.payouts.map((p) => [
      shortDateL(p.date, lang),
      t(appMethod(p.method) ?? p.method ?? "") + (p.reversed ? ` (${t("Reversed")})` : ""),
      m(p.amount),
    ]),
  ),
)}
</body></html>`;
}

/** Opens the printable statement in a new tab and asks the browser to print it (or save it as a PDF). */
export function printStatement(v: StatementView, t: T, lang: Lang) {
  const w = window.open("", "_blank");
  if (!w) return false;
  w.document.open();
  w.document.write(statementPrintHtml(v, t, lang));
  w.document.close();
  w.focus();
  setTimeout(() => w.print(), 250);
  return true;
}

export const payKindLabel = (kind: string | null, t: T) =>
  t(
    kind === "percentage"
      ? "Revenue share"
      : kind === "per_session"
        ? "Per session"
        : kind === "per_present_student"
          ? "Per student"
          : kind === "fixed_monthly"
            ? "Monthly salary"
            : kind === "room_rent"
              ? "Room rent"
              : "No pay rule",
  );

export function statementStatus(v: Pick<StatementView, "status" | "ended">): {
  label: string;
  tone: Tone;
} {
  if (v.status === "approved") return { label: "Approved", tone: "positive" };
  if (v.status === "closed") return { label: "Folded into the next statement", tone: "neutral" };
  return v.ended
    ? { label: "Awaiting approval", tone: "warning" }
    : { label: "Month in progress", tone: "neutral" };
}
