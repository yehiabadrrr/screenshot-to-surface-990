/**
 * The owner's monthly report as a spreadsheet: the figures owner_monthly_report returned (or, in the demo, the
 * engine), one row per branch, the row for teachers without a branch, and the total. Presentation only.
 */
import { poundsValue } from "./format";
import type { Lang } from "./i18n";
import { monthLong } from "./l10n";
import type { OwnerReportRow } from "./teacher-pay-engine";
import type { XlsxCell, XlsxSheet } from "./xlsx";

type T = (k: string, v?: Record<string, string | number>) => string;

export const REPORT_COLUMNS = [
  ["Billed", "billed"],
  ["Discounts", "discounts"],
  ["Collected", "collected"],
  ["Unassigned collections", "unassigned"],
  ["Outstanding", "outstanding"],
  ["Prepaid", "prepaid"],
  ["Students owing", "owingStudents"],
  ["Teacher dues", "teacherDues"],
  ["Paid to teachers", "payouts"],
  ["Net for the center", "net"],
] as const satisfies readonly (readonly [string, keyof OwnerReportRow])[];

export const reportRowName = (r: OwnerReportRow, t: T) =>
  r.rowKind === "total"
    ? t("Total")
    : r.rowKind === "none"
      ? t("Teachers without a branch")
      : t(r.branchName ?? "");

export function ownerReportSheet(
  rows: OwnerReportRow[],
  month: string,
  centerName: string,
  t: T,
  lang: Lang,
): XlsxSheet {
  const bold = (text: string): XlsxCell => ({ text, bold: true });
  return {
    name: `${t("Monthly report")} ${month.slice(0, 7)}`,
    rtl: lang === "ar",
    widths: [26, ...REPORT_COLUMNS.map(() => 16)],
    rows: [
      [bold(`${t("Monthly owner report")} · ${monthLong(month, lang)}`)],
      [centerName],
      [],
      [bold(t("Branch")), ...REPORT_COLUMNS.map(([label]) => bold(t(label)))],
      ...rows.map((r): XlsxCell[] => {
        const total = r.rowKind === "total";
        return [
          total ? bold(reportRowName(r, t)) : reportRowName(r, t),
          ...REPORT_COLUMNS.map(([, k]): XlsxCell =>
            k === "owingStudents"
              ? { number: r[k], bold: total }
              : { number: poundsValue(r[k] as number), money: true, bold: total },
          ),
        ];
      }),
      [],
      [t("Amounts in Egyptian pounds.")],
      [t("Net for the center = collected − teacher dues.")],
      [
        t(
          "Unassigned collections: payments that could not be linked to a class (students in two or more classes). They count in collected but in no teacher's pay.",
        ),
      ],
      [t("Teacher dues and payouts count in the branch of the teacher's home branch.")],
    ],
  };
}
