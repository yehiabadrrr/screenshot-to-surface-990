import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import {
  BarChart3,
  Download,
  Users,
  Receipt,
  CalendarCheck,
  GraduationCap,
  TrendingUp,
  Building2,
  FileSpreadsheet,
  ArrowUpRight,
  Construction,
  Info,
} from "lucide-react";
import {
  PageHeader,
  Pill,
  IconTile,
  Panel,
  Money,
  EmptyState,
  type Tone,
} from "@/components/app/ui";
import { LoadError } from "@/components/app/unsaved";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useCenter } from "@/lib/center-context";
import { useI18n } from "@/lib/i18n";
import { pageHead } from "@/lib/head";
import { fmtNum, monthLong } from "@/lib/l10n";
import { todayIso } from "@/lib/ledger-store";
import { addMonth, monthOf, payMonthChoices, useOwnerReport } from "@/lib/money/hooks";
import { REPORT_COLUMNS, ownerReportSheet, reportRowName } from "@/lib/owner-report-sheet";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_console/reports")({
  head: pageHead("Reports & Analytics", "Reports and exports in Markezly."),
  component: Page,
});

const planned: { icon: typeof BarChart3; tone: Tone; title: string; body: string }[] = [
  {
    icon: TrendingUp,
    tone: "brand",
    title: "Revenue and collections by month",
    body: "Billed, collected and outstanding over time, per branch.",
  },
  {
    icon: Receipt,
    tone: "negative",
    title: "Receivables ageing",
    body: "What each student owes, grouped by how long it has been due.",
  },
  {
    icon: CalendarCheck,
    tone: "lavender",
    title: "Attendance by class and student",
    body: "Session-level attendance with absence patterns.",
  },
  {
    icon: Building2,
    tone: "warning",
    title: "Branch comparison",
    body: "Enrollment, revenue and attendance side by side.",
  },
  {
    icon: FileSpreadsheet,
    tone: "neutral",
    title: "Excel import",
    body: "Bring students in from a spreadsheet.",
  },
];

function Page() {
  const { t } = useI18n();
  return (
    <div className="mx-auto max-w-[90rem]">
      <PageHeader subtitle={t("Exports that work today, and the reports that come next")} />

      <OwnerReport />

      <Panel
        title={t("Available now")}
        subtitle={t("CSV exports built into existing screens; they follow the screen's filters")}
        icon={Download}
        className="mb-5"
      >
        <div className="grid gap-3 md:grid-cols-2">
          <ExportCard
            icon={Users}
            tone="teal"
            title={t("Student list")}
            body={t(
              "Name, phone, classes, balance, attendance and status. Export from the Students page.",
            )}
            to="/students"
          />
          <ExportCard
            icon={Receipt}
            tone="positive"
            title={t("Transactions")}
            body={t(
              "Every payment, refund, discount and reversal in the selected month. Export from Finance.",
            )}
            to="/finance"
          />
        </div>
      </Panel>

      <div className="mb-3 flex items-center gap-2">
        <Construction className="size-4 text-muted-foreground" />
        <h2 className="text-section-title font-medium">{t("Planned reports")}</h2>
        <Pill tone="warning">{t("Not built yet")}</Pill>
      </div>
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {planned.map((r) => (
          <li
            key={r.title}
            aria-disabled
            className="flex gap-3 rounded-xl border border-dashed bg-card/50 p-4"
          >
            <IconTile icon={r.icon} tone={r.tone} className="opacity-70" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium">{t(r.title)}</span>
                <Pill tone="neutral">{t("Planned")}</Pill>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">{t(r.body)}</p>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ExportCard({
  icon,
  tone,
  title,
  body,
  to,
}: {
  icon: typeof BarChart3;
  tone: Tone;
  title: string;
  body: string;
  to: "/students" | "/finance";
}) {
  const { t } = useI18n();
  return (
    <div className="flex items-start gap-3 rounded-xl border p-4">
      <IconTile icon={icon} tone={tone} />
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium">{title}</div>
        <p className="mt-0.5 text-xs text-muted-foreground">{body}</p>
      </div>
      <Button variant="outline" size="sm" asChild>
        <Link to={to}>
          {t("Open")}
          <ArrowUpRight className="rtl:-scale-x-100" />
        </Link>
      </Button>
    </div>
  );
}

/**
 * The owner's monthly report: billed, collected, outstanding, teacher dues and payouts, and the center's net, per
 * branch and in total, as the database returns them (owner_monthly_report). Exports to Excel.
 */
function OwnerReport() {
  const { t, lang } = useI18n();
  const { center } = useCenter();
  const today = todayIso();
  const [month, setMonth] = useState(() => addMonth(monthOf(today), -1));
  const report = useOwnerReport(month);
  const [exporting, setExporting] = useState(false);
  const rows = report.data ?? [];
  const total = rows.find((r) => r.rowKind === "total");
  return (
    <Panel
      title={t("Monthly owner report")}
      subtitle={t("Per branch and in total. Net for the center = collected − teacher dues.")}
      className="mb-5"
      bodyClass="px-0 pb-0"
      action={
        <div className="flex flex-wrap items-center gap-2">
          <Select value={month} onValueChange={setMonth} dir={lang === "ar" ? "rtl" : "ltr"}>
            <SelectTrigger className="h-9 w-auto min-w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="max-h-72">
              {payMonthChoices(today).map((m) => (
                <SelectItem key={m} value={m}>
                  {monthLong(m, lang)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            variant="outline"
            size="sm"
            className="h-9"
            disabled={!rows.length || exporting}
            onClick={async () => {
              setExporting(true);
              try {
                const { downloadXlsx } = await import("@/lib/xlsx");
                await downloadXlsx(
                  `markezly-report-${month.slice(0, 7)}.xlsx`,
                  ownerReportSheet(rows, month, center.name, t, lang),
                );
              } catch {
                toast.error(t("Could not create the Excel file."));
              } finally {
                setExporting(false);
              }
            }}
          >
            <FileSpreadsheet />
            {t("Excel")}
          </Button>
        </div>
      }
    >
      <div className="px-5">
        <LoadError error={report.error} retry={report.refetch} />
      </div>
      {report.isPending ? (
        <div className="px-5 pb-5">
          <Skeleton className="h-40 w-full rounded-lg" />
        </div>
      ) : !rows.length ? (
        <EmptyState compact title={t("No figures for this month")} />
      ) : (
        <>
          {total && total.unassigned !== 0 && (
            <p className="mx-5 mb-3 flex items-start gap-2 rounded-lg bg-warning-soft px-3 py-2 text-xs">
              <Info className="mt-0.5 size-3.5 shrink-0 text-warning" />
              <span>
                {t("Unassigned collections")}: <Money value={total.unassigned} /> ·{" "}
                {t(
                  "Payments that could not be linked to a class (students in two or more classes). They count in collected but in no teacher's pay.",
                )}
              </span>
            </p>
          )}
          {/* Phones: one card per branch */}
          <ul className="divide-y border-t sm:hidden">
            {rows.map((r) => (
              <li key={`${r.rowKind}-${r.branchId ?? ""}`} className="px-5 py-3">
                <div className={cn("mb-1.5 text-sm", r.rowKind === "total" && "font-semibold")}>
                  {reportRowName(r, t)}
                </div>
                <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
                  {REPORT_COLUMNS.map(([label, k]) => (
                    <div key={k} className="min-w-0">
                      <dt className="truncate text-meta text-muted-foreground">{t(label)}</dt>
                      <dd className="whitespace-nowrap text-sm font-medium num">
                        {k === "owingStudents" ? fmtNum(r[k], lang) : <Money value={r[k]} />}
                      </dd>
                    </div>
                  ))}
                </dl>
              </li>
            ))}
          </ul>
          {/* Larger screens: the table */}
          <div className="hidden overflow-x-auto border-t sm:block">
            <table className="w-full min-w-[60rem] text-sm">
              <thead>
                <tr className="text-xs text-muted-foreground">
                  <th className="px-5 py-2 text-start font-medium">{t("Branch")}</th>
                  {REPORT_COLUMNS.map(([label, k]) => (
                    <th key={k} className="px-3 py-2 text-end font-medium">
                      {t(label)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y">
                {rows.map((r) => (
                  <tr
                    key={`${r.rowKind}-${r.branchId ?? ""}`}
                    className={cn(r.rowKind === "total" && "bg-muted/40 font-semibold")}
                  >
                    <td className="whitespace-nowrap px-5 py-2">{reportRowName(r, t)}</td>
                    {REPORT_COLUMNS.map(([, k]) => (
                      <td key={k} className="whitespace-nowrap px-3 py-2 text-end num">
                        {k === "owingStudents" ? fmtNum(r[k], lang) : <Money value={r[k]} />}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="border-t px-5 py-2.5 text-meta text-muted-foreground">
            {t("Teacher dues and payouts count in the branch of the teacher's home branch.")}
          </p>
        </>
      )}
    </Panel>
  );
}
