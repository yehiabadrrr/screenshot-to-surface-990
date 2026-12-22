import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import {
  GraduationCap,
  Phone,
  MapPin,
  BookOpen,
  Users,
  Info,
  Pencil,
  Plus,
  ChevronLeft,
  FileText,
} from "lucide-react";
import { TeacherDialog } from "@/components/app/teacher-dialog";
import { useCenter } from "@/lib/center-context";
import {
  PageHeader,
  Pill,
  Avatar,
  MiniStat,
  EmptyState,
  tintDot,
  tintFor,
  Money,
} from "@/components/app/ui";
import { Button } from "@/components/ui/button";
import { useLedger } from "@/lib/ledger-store";
import { useI18n } from "@/lib/i18n";
import { fmtNum, localDays, localTime, monthLong } from "@/lib/l10n";
import { monthOf, usePayMonths } from "@/lib/money/hooks";
import { todayIso } from "@/lib/ledger-store";
import { formatMoney } from "@/lib/format";
import { pageHead } from "@/lib/head";
import type { CompensationModel } from "@/lib/money-engine";
import { cn } from "@/lib/utils";
import { splitSubjects } from "@/lib/catalog/model";

export const Route = createFileRoute("/_console/teachers/")({
  head: pageHead(
    "Teacher Management",
    "Teaching staff, subjects, assigned classes and pay models in Markezly.",
  ),
  component: Page,
});

/** Describes a pay model from the catalog. It shows the agreement only; no payout is computed here. */
function modelText(
  m: CompensationModel,
  t: (k: string, v?: Record<string, string | number>) => string,
  lang: "en" | "ar",
) {
  switch (m.type) {
    case "monthly":
      return t("{amount} monthly salary", { amount: formatMoney(m.amount, lang) });
    case "per_session":
      return t("{amount} per session taught", { amount: formatMoney(m.amount, lang) });
    case "per_student":
      return t("{amount} per attending student", { amount: formatMoney(m.amount, lang) });
    case "percentage":
      return t("{pct}% of collected tuition", { pct: fmtNum(m.percent, lang) });
    case "room_rent":
      return t("Keeps collections, pays {amount} rent per session", {
        amount: formatMoney(m.amount, lang),
      });
  }
}
const modelLabel: Record<CompensationModel["type"], string> = {
  monthly: "Monthly salary",
  per_session: "Per session",
  per_student: "Per student",
  percentage: "Revenue share",
  room_rent: "Room rent",
};

function Page() {
  const { t, lang } = useI18n();
  const { teachers, classes, students, branch, persistedCatalog, catalogData } = useLedger();
  const { canManageCatalog, branches } = useCenter();
  const [dialog, setDialog] = useState<{ id?: string } | null>(null);
  const canEdit = persistedCatalog && canManageCatalog;
  const scoped = teachers.filter((x) => branch === "all" || x.branch === branch || !x.branch);
  // Teachers who left stay listed (dimmed) so they can be brought back; their history stays in the ledger.
  const branchName = new Map(branches.map((b) => [b.id, b.name]));
  const former = (catalogData?.rows.teachers ?? []).filter(
    (r) =>
      !r.active && (branch === "all" || !r.branch_id || branchName.get(r.branch_id) === branch),
  );
  const activeByClass = useMemo(() => {
    const m = new Map<string, number>();
    for (const s of students)
      if (s.status === "Active") for (const cid of s.classIds) m.set(cid, (m.get(cid) ?? 0) + 1);
    return m;
  }, [students]);
  // Pay per teacher from the database (teacher_pay_months): this month so far, the month awaiting approval and
  // what approved months still owe.
  const payRows = usePayMonths();
  const thisMonth = monthOf(todayIso());
  const payOf = useMemo(() => {
    const m = new Map<string, { now: number; waiting: string | null; owed: number }>();
    for (const r of payRows.data ?? []) {
      const p = m.get(r.teacherId) ?? { now: 0, waiting: null, owed: 0 };
      if (r.month === thisMonth) p.now = r.due;
      if (r.status === "open" && r.month < thisMonth && !p.waiting) p.waiting = r.month;
      if (r.status === "approved") p.owed += r.remaining;
      m.set(r.teacherId, p);
    }
    return m;
  }, [payRows.data, thisMonth]);
  const subjects = new Set(scoped.flatMap((x) => splitSubjects(x.subject))).size;
  const models = scoped.reduce<Record<string, number>>((acc, x) => {
    acc[x.model.type] = (acc[x.model.type] ?? 0) + 1;
    return acc;
  }, {});

  return (
    <div className="mx-auto max-w-[90rem]">
      <PageHeader
        subtitle={t("{n} teachers · {s} subjects", {
          n: fmtNum(scoped.length, lang),
          s: fmtNum(subjects, lang),
        })}
        actions={
          canEdit && (
            <Button onClick={() => setDialog({})}>
              <Plus />
              {t("Add teacher")}
            </Button>
          )
        }
      />

      {!persistedCatalog && (
        <div className="mb-5 flex items-start gap-3 rounded-xl border bg-muted/60 px-4 py-3 text-sm">
          <Info className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <div>
            <div className="font-medium">{t("Sample teachers")}</div>
            <p className="mt-0.5 text-ui text-muted-foreground">
              {t(
                "In your own center you add teachers here, with their phone, subjects, branch and pay rule. Open a teacher for their monthly statement.",
              )}
            </p>
          </div>
        </div>
      )}

      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <MiniStat
          tone="brand"
          icon={GraduationCap}
          label={t("Teachers")}
          value={fmtNum(scoped.length, lang)}
          hint={branch === "all" ? t("All branches") : t(branch)}
        />
        <MiniStat
          tone="teal"
          icon={BookOpen}
          label={t("Subjects")}
          value={fmtNum(subjects, lang)}
          hint={t("Taught across the center")}
        />
        <MiniStat
          tone="lavender"
          icon={Users}
          label={t("Revenue share")}
          value={fmtNum(models["percentage"] ?? 0, lang)}
          hint={t("Teachers paid a share of tuition")}
        />
        <MiniStat
          tone="warning"
          icon={Info}
          label={t("Fixed or per-unit pay")}
          value={fmtNum(scoped.length - (models["percentage"] ?? 0), lang)}
          hint={t("Salary, per session or per student")}
        />
      </div>

      {scoped.length === 0 ? (
        <div className="surface">
          <EmptyState
            icon={GraduationCap}
            title={t(teachers.length ? "No teachers in this branch" : "No teachers yet")}
            {...(canEdit && !teachers.length
              ? {
                  hint: t("Add your first teacher with their pay rule."),
                  action: (
                    <Button onClick={() => setDialog({})}>
                      <Plus />
                      {t("Add teacher")}
                    </Button>
                  ),
                }
              : {})}
          />
        </div>
      ) : (
        <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
          {scoped.map((x) => {
            const own = classes.filter((c) => c.teacherId === x.id);
            const enrolled = own.reduce((n, c) => n + (activeByClass.get(c.id) ?? 0), 0);
            const tint = tintFor(x.subject);
            return (
              <article key={x.id} className="surface flex min-w-0 flex-col overflow-hidden">
                <div className="flex flex-1 flex-col p-5">
                  <div className="flex items-start gap-3">
                    <Avatar name={x.name} seed={x.id} size="lg" />
                    <div className="min-w-0 flex-1">
                      <bdi className="block truncate text-base font-medium">{x.name}</bdi>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        {splitSubjects(x.subject).map((subject) => (
                          <span
                            key={subject}
                            className="inline-flex items-center gap-1.5 text-meta font-medium text-muted-foreground"
                          >
                            <span className={cn("size-1.5 rounded-full", tintDot[tint])} />
                            <bdi>{t(subject)}</bdi>
                          </span>
                        ))}
                        <span className="inline-flex items-center gap-1 text-meta text-muted-foreground">
                          <MapPin className="size-3" />
                          {x.branch ? t(x.branch) : t("All branches")}
                        </span>
                      </div>
                    </div>
                    {canEdit && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-8 shrink-0"
                        aria-label={`${t("Edit teacher")} · ${x.name}`}
                        onClick={() => setDialog({ id: x.id })}
                      >
                        <Pencil />
                      </Button>
                    )}
                    {x.phone && (
                      <Button variant="ghost" size="icon" className="size-8 shrink-0" asChild>
                        <a
                          href={`tel:${x.phone}`}
                          aria-label={`${t("Call")} · ${x.name}`}
                          title={t("Call")}
                        >
                          <Phone className="size-4" />
                        </a>
                      </Button>
                    )}
                  </div>

                  <div className="mt-4 rounded-lg border border-dashed px-3 py-2.5">
                    <div className="text-meta font-medium text-muted-foreground">
                      {t("Pay model")}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-2">
                      <Pill tone="neutral">{t(modelLabel[x.model.type])}</Pill>
                      <span className="text-ui font-medium">
                        <bdi>{modelText(x.model, t, lang)}</bdi>
                      </span>
                    </div>
                  </div>

                  <Link
                    to="/teachers/$id"
                    params={{ id: x.id }}
                    className="mt-3 flex items-center gap-3 rounded-lg border px-3 py-2.5 hover:bg-muted/50"
                  >
                    <FileText className="size-4 shrink-0 text-muted-foreground" />
                    <div className="min-w-0 flex-1">
                      <div className="text-meta font-medium text-muted-foreground">
                        {t("This month so far")}
                      </div>
                      <div className="text-ui font-medium">
                        <Money value={payOf.get(x.id)?.now ?? 0} />
                      </div>
                    </div>
                    {payOf.get(x.id)?.waiting ? (
                      <Pill tone="warning" dot>
                        {t("{month} awaiting approval", {
                          month: monthLong(payOf.get(x.id)!.waiting!, lang),
                        })}
                      </Pill>
                    ) : (payOf.get(x.id)?.owed ?? 0) > 0 ? (
                      <Pill tone="warning">
                        {t("To pay")} <Money value={payOf.get(x.id)!.owed} />
                      </Pill>
                    ) : null}
                    <ChevronLeft className="size-4 shrink-0 text-muted-foreground ltr:rotate-180" />
                  </Link>

                  <div className="mt-4">
                    <div className="mb-2 flex items-center justify-between text-meta font-medium text-muted-foreground">
                      <span>{t("Assigned classes")}</span>
                      <span className="num">
                        {t("{n} students", { n: fmtNum(enrolled, lang) })}
                      </span>
                    </div>
                    <ul className="space-y-1.5">
                      {own.map((c) => (
                        <li key={c.id}>
                          <Link
                            to="/attendance"
                            search={{ classId: c.id }}
                            className="flex items-center gap-2 rounded-md bg-muted/50 px-2.5 py-1.5 text-xs hover:bg-muted"
                          >
                            <BookOpen className="size-3.5 shrink-0 text-muted-foreground" />
                            <bdi className="min-w-0 flex-1 truncate font-medium">{c.name}</bdi>
                            <span className="shrink-0 text-muted-foreground">
                              {localDays(c.days, t)} · <bdi>{localTime(c.time, lang)}</bdi>
                            </span>
                          </Link>
                        </li>
                      ))}
                      {!own.length && (
                        <li className="text-xs text-muted-foreground">
                          {t("No classes assigned")}
                        </li>
                      )}
                    </ul>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
      {former.length > 0 && (
        <section className="mt-6">
          <h2 className="mb-2 text-sm font-medium text-muted-foreground">
            {t("Not teaching anymore")}
          </h2>
          <ul className="surface divide-y">
            {former.map((r) => (
              <li key={r.id} className="flex items-center gap-3 px-4 py-2.5 opacity-80">
                <Avatar name={r.name} seed={r.id} size="sm" />
                <bdi className="min-w-0 flex-1 truncate text-sm">{r.name}</bdi>
                <Button variant="ghost" size="sm" asChild>
                  <Link to="/teachers/$id" params={{ id: r.id }}>
                    <FileText />
                    {t("Statement")}
                  </Link>
                </Button>
                {canEdit && (
                  <Button variant="ghost" size="sm" onClick={() => setDialog({ id: r.id })}>
                    <Pencil />
                    {t("Edit")}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {dialog && (
        <TeacherDialog
          key={dialog.id ?? "new"}
          open
          onOpenChange={(o) => !o && setDialog(null)}
          initial={
            dialog.id ? catalogData?.rows.teachers.find((r) => r.id === dialog.id) : undefined
          }
        />
      )}
    </div>
  );
}
