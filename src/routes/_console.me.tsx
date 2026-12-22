import { createFileRoute } from "@tanstack/react-router";
import { useMemo } from "react";
import { CalendarDays, ChevronLeft, ChevronRight, GraduationCap, Info } from "lucide-react";
import { EmptyState, LedgerCode, Panel, Pill } from "@/components/app/ui";
import { FirstDayChecklist } from "@/components/app/first-day-checklist";
import {
  ShareStatement,
  StatementDetails,
  StatementFigures,
} from "@/components/app/teacher-statement";
import { LoadError } from "@/components/app/unsaved";
import { statementStatus } from "@/lib/statement-share";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useCenter } from "@/lib/center-context";
import { pageHead } from "@/lib/head";
import { useI18n } from "@/lib/i18n";
import { displayTime } from "@/lib/catalog/model";
import { fmtNum, localTime, longDate, monthLong } from "@/lib/l10n";
import { todayIso, useLedger } from "@/lib/ledger-store";
import {
  monthOf,
  payMonthChoices,
  usePayMonths,
  useTeacherStatement,
  useTeacherWeek,
  weekdayOf,
} from "@/lib/money/hooks";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-\d{2}-01$/;
type Search = { tab?: "week" | "pay"; month?: string; from?: string; as?: string };

/**
 * A teacher's own page, made for the phone: their week (sessions taught and scheduled) and their statement for this
 * and past months. Read-only. The database returns only the signed-in teacher's own data; in the demo, "Viewing as"
 * picks a sample teacher.
 */
export const Route = createFileRoute("/_console/me")({
  validateSearch: (s: Record<string, unknown>): Search => ({
    ...(s["tab"] === "pay" || s["tab"] === "week" ? { tab: s["tab"] } : {}),
    ...(typeof s["month"] === "string" && MONTH.test(s["month"]) ? { month: s["month"] } : {}),
    ...(typeof s["from"] === "string" && DAY.test(s["from"]) ? { from: s["from"] } : {}),
    ...(typeof s["as"] === "string" && s["as"].length < 64 ? { as: s["as"] } : {}),
  }),
  head: pageHead("My week and pay", "A teacher's sessions this week and their monthly statements."),
  component: MePage,
});

const addDays = (date: string, n: number) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
/** The Saturday on or before `date` (the week starts on Saturday in Egypt). */
const weekStart = (date: string) => addDays(date, -((weekdayOf(date) + 1) % 7));

function MePage() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const { t, lang } = useI18n();
  const { center } = useCenter();
  const L = useLedger();
  const today = todayIso();
  const demo = center.is_demo;
  const set = (patch: Partial<Search>) =>
    void navigate({ search: (s: Search) => ({ ...s, ...patch }), replace: true });

  const from = search.from ?? weekStart(today);
  const week = useTeacherWeek(from, demo ? search.as : undefined);
  const teacherId = week.data?.teacher?.id;
  const rows = usePayMonths(demo ? teacherId : undefined);
  const months = useMemo(() => {
    const all = new Set([...payMonthChoices(today, 6), ...(rows.data ?? []).map((r) => r.month)]);
    return [...all].filter((m) => m <= monthOf(today)).sort((a, b) => b.localeCompare(a));
  }, [rows.data, today]);
  const month = search.month ?? monthOf(today);
  const st = useTeacherStatement(teacherId, month);
  const tab = search.tab ?? "week";

  if (week.isPending)
    return (
      <div className="mx-auto max-w-2xl space-y-4" aria-busy="true">
        <Skeleton className="h-10 w-full rounded-xl" />
        <Skeleton className="h-72 w-full rounded-xl" />
      </div>
    );
  if (!week.data?.teacher)
    return (
      <div className="mx-auto max-w-2xl">
        <LoadError error={week.error} retry={week.refetch} />
        <div className="surface">
          <EmptyState
            icon={GraduationCap}
            title={t("Your account is not linked to a teacher yet")}
            hint={t("Ask the center owner to link your account to your teacher profile.")}
          />
        </div>
      </div>
    );

  const days = Array.from({ length: 7 }, (_, i) => addDays(from, i));
  const w = week.data;
  return (
    <div className="mx-auto max-w-2xl">
      {demo && (
        <div className="mb-4 flex flex-wrap items-center gap-2 rounded-xl border bg-muted/50 px-3 py-2 text-sm">
          <Info className="size-4 shrink-0 text-muted-foreground" />
          <span>{t("Viewing as")}</span>
          <Select
            value={w.teacher!.id}
            onValueChange={(as) => set({ as })}
            dir={lang === "ar" ? "rtl" : "ltr"}
          >
            <SelectTrigger className="h-9 w-auto min-w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="max-h-72">
              {L.teachers.map((x) => (
                <SelectItem key={x.id} value={x.id}>
                  {x.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      <FirstDayChecklist home="/me" />
      <h2 className="mb-3 text-lg font-medium">
        <bdi>{w.teacher!.name}</bdi>
      </h2>
      <Tabs
        value={tab}
        onValueChange={(x) => set({ tab: x === "pay" ? "pay" : "week" })}
        dir={lang === "ar" ? "rtl" : "ltr"}
      >
        <TabsList className="mb-4 grid w-full grid-cols-2">
          <TabsTrigger value="week" className="min-h-10">
            {t("My week")}
          </TabsTrigger>
          <TabsTrigger value="pay" className="min-h-10">
            {t("My statement")}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="week">
          <div className="mb-3 flex items-center justify-between gap-2">
            <Button
              variant="outline"
              size="icon"
              aria-label={t("Previous week")}
              onClick={() => set({ from: addDays(from, -7) })}
            >
              <ChevronRight className="ltr:rotate-180" />
            </Button>
            <div className="text-sm font-medium">
              {longDate(from, lang)} – {longDate(addDays(from, 6), lang)}
            </div>
            <Button
              variant="outline"
              size="icon"
              aria-label={t("Next week")}
              onClick={() => set({ from: addDays(from, 7) })}
            >
              <ChevronLeft className="ltr:rotate-180" />
            </Button>
          </div>
          <ul className="space-y-3">
            {days.map((d) => {
              const sessions = w.sessions.filter((s) => s.date === d);
              const taught = new Set(sessions.map((s) => s.classCode));
              const slots = w.slots.filter(
                (s) => s.weekday === weekdayOf(d) && !taught.has(s.classCode),
              );
              return (
                <li key={d} className="surface px-4 py-3">
                  <div className="mb-1.5 flex items-center gap-2 text-sm font-medium">
                    <CalendarDays className="size-4 text-muted-foreground" />
                    {longDate(d, lang)}
                    {d === today && <Pill tone="brand">{t("Today")}</Pill>}
                  </div>
                  {!sessions.length && !slots.length && (
                    <p className="text-sm text-muted-foreground">{t("No classes")}</p>
                  )}
                  <ul className="divide-y">
                    {sessions.map((s) => (
                      <li
                        key={s.sessionId}
                        className="flex flex-wrap items-center gap-2 py-2 text-sm"
                      >
                        <bdi className="min-w-0 flex-1 truncate font-medium">{s.className}</bdi>
                        <LedgerCode code={s.classCode} />
                        {s.substitute && <Pill tone="info">{t("Substitute")}</Pill>}
                        <Pill tone={s.status === "approved" ? "positive" : "warning"}>
                          {t(s.status === "approved" ? "Approved" : "Not approved yet")}
                        </Pill>
                        <span className="basis-full text-meta text-muted-foreground">
                          {t("{n} present", { n: fmtNum(s.present, lang) })}
                        </span>
                      </li>
                    ))}
                    {slots.map((s) => (
                      <li
                        key={`${s.classId}-${s.start}`}
                        className="flex flex-wrap items-center gap-2 py-2 text-sm"
                      >
                        <bdi className="min-w-0 flex-1 truncate">{s.className}</bdi>
                        <span className="text-muted-foreground num">
                          {localTime(displayTime(s.start), lang)}
                        </span>
                        {s.branchName && (
                          <span className="text-meta text-muted-foreground">{t(s.branchName)}</span>
                        )}
                      </li>
                    ))}
                  </ul>
                </li>
              );
            })}
          </ul>
        </TabsContent>

        <TabsContent value="pay">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <Select
              value={month}
              onValueChange={(m) => set({ month: m })}
              dir={lang === "ar" ? "rtl" : "ltr"}
            >
              <SelectTrigger className="w-auto min-w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="max-h-72">
                {months.map((m) => (
                  <SelectItem key={m} value={m}>
                    {monthLong(m, lang)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {st.data && (
              <Pill tone={statementStatus(st.data).tone} dot>
                {t(statementStatus(st.data).label)}
              </Pill>
            )}
          </div>
          <LoadError error={st.error} retry={st.refetch} />
          {st.isPending && <Skeleton className="h-72 w-full rounded-xl" />}
          {st.data && (
            <div className="space-y-5">
              <Panel
                title={t("Pay for {month}", { month: monthLong(st.data.month, lang) })}
                action={<ShareStatement v={st.data} toTeacher={false} />}
              >
                <StatementFigures v={st.data} />
                {st.data.status !== "approved" && (
                  <p className="mt-3 text-meta text-muted-foreground">
                    {t("Figures so far. The center approves the month after it ends.")}
                  </p>
                )}
              </Panel>
              <StatementDetails v={st.data} />
            </div>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
