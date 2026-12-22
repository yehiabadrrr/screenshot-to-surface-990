import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Eye,
  GraduationCap,
  Lock,
  MapPin,
  Phone,
  Plus,
  Wallet,
  CheckCircle2,
} from "lucide-react";
import { Avatar, EmptyState, Panel, Pill } from "@/components/app/ui";
import {
  AdjustDialog,
  ApproveDialog,
  PayoutDialog,
  PendingPay,
  ReverseDialog,
  ShareStatement,
  StatementDetails,
  StatementFigures,
  type ReverseTarget,
} from "@/components/app/teacher-statement";
import { LoadError } from "@/components/app/unsaved";
import { payKindLabel, statementStatus } from "@/lib/statement-share";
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
import { pageHead } from "@/lib/head";
import { formatMoney } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { isolate, monthLong, shortDateL } from "@/lib/l10n";
import { todayIso, useLedger } from "@/lib/ledger-store";
import {
  addMonth,
  monthOf,
  payMonthChoices,
  usePayHold,
  usePayMonths,
  useTeacherStatement,
} from "@/lib/money/hooks";

const MONTH = /^\d{4}-\d{2}-01$/;

export const Route = createFileRoute("/_console/teachers/$id")({
  validateSearch: (search: Record<string, unknown>): { month?: string } =>
    typeof search["month"] === "string" && MONTH.test(search["month"])
      ? { month: search["month"] }
      : {},
  head: pageHead(
    "Teacher statement",
    "A teacher's monthly statement: sessions, collections, pay, adjustments, approval and payouts.",
  ),
  component: StatementPage,
});

type DialogState =
  | { kind: "approve" }
  | { kind: "payout" }
  | { kind: "advance" }
  | { kind: "adjust" }
  | { kind: "reverse"; target: ReverseTarget }
  | null;

function StatementPage() {
  const { id } = Route.useParams();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const { t, lang } = useI18n();
  const { role, center } = useCenter();
  const L = useLedger();
  const today = todayIso();
  const canPay = role === "owner" || role === "accountant";
  const rows = usePayMonths(id);
  // Default: the earliest month waiting for approval, else this month.
  const waiting = useMemo(
    () =>
      (rows.data ?? []).find((r) => r.status === "open" && r.month < monthOf(today))?.month ?? null,
    [rows.data, today],
  );
  const month = search.month ?? waiting ?? monthOf(today);
  const st = useTeacherStatement(id, month);
  const [dialog, setDialog] = useState<DialogState>(null);
  const v = st.data;
  const held = usePayHold(v?.teacher.id, st.refreshing);
  const teacher = L.teacherById(id);

  const choices = useMemo(() => {
    const set = new Set([
      ...payMonthChoices(today),
      ...(rows.data ?? []).map((r) => r.month),
      month,
    ]);
    return [...set].filter((m) => m <= monthOf(today)).sort((a, b) => b.localeCompare(a));
  }, [rows.data, today, month]);
  const statusOf = new Map((rows.data ?? []).map((r) => [r.month, r.status]));
  const go = (m: string) => void navigate({ search: { month: m }, replace: true });
  // A write can change which month is the default (approving the month waiting for approval): keep the month on
  // screen in the address before any dialog opens, so the page stays on it afterwards.
  const openDialog = (d: NonNullable<DialogState>) => {
    if (!search.month) go(month);
    setDialog(d);
  };

  if (!v) {
    if (st.isPending)
      return (
        <div className="mx-auto max-w-[90rem] space-y-4" aria-busy="true">
          <Skeleton className="h-28 w-full rounded-xl" />
          <Skeleton className="h-72 w-full rounded-xl" />
        </div>
      );
    return (
      <div className="mx-auto max-w-3xl">
        <LoadError error={st.error} retry={st.refetch} />
        <div className="surface">
          <EmptyState
            icon={GraduationCap}
            title={t("Statement not found")}
            hint={t("This teacher does not exist in your center, or you can't see their pay.")}
            action={
              <Button asChild variant="outline">
                <Link to="/teachers">
                  <ArrowLeft className="rtl:rotate-180" />
                  {t("All teachers")}
                </Link>
              </Button>
            }
          />
        </div>
      </div>
    );
  }

  const status = statementStatus(v);
  const f = v.figures;
  const earlierWaiting = waiting && waiting < v.month ? waiting : null;
  const branchName = teacher?.branch || null;

  return (
    <div className="mx-auto max-w-[90rem]">
      <Link
        to="/teachers"
        className="mb-4 inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4 rtl:rotate-180" />
        {t("All teachers")}
      </Link>

      <header className="surface mb-5 px-5 py-5 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex min-w-0 items-center gap-4">
            <Avatar name={v.teacher.name} seed={v.teacher.id} size="lg" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="break-words text-xl font-medium">
                  <bdi>{v.teacher.name}</bdi>
                </h2>
                {!v.teacher.active && <Pill tone="neutral">{t("Not teaching anymore")}</Pill>}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-1">
                  <MapPin className="size-3.5" />
                  {branchName ? t(branchName) : t("All branches")}
                </span>
                <span>{payKindLabel(f.payKind, t)}</span>
                {v.teacher.leftOn && (
                  <span>{t("Left on {date}", { date: shortDateL(v.teacher.leftOn, lang) })}</span>
                )}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {v.teacher.phone && (
              <Button variant="outline" size="icon" asChild>
                <a href={`tel:${v.teacher.phone}`} aria-label={t("Call")} title={t("Call")}>
                  <Phone />
                </a>
              </Button>
            )}
            <ShareStatement v={v} toTeacher />
            {center.is_demo && (
              <Button variant="ghost" asChild>
                <Link to="/me" search={{ as: v.teacher.id }}>
                  <Eye />
                  {t("Teacher's view")}
                </Link>
              </Button>
            )}
          </div>
        </div>
      </header>

      {/* Month */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="icon"
          aria-label={t("Previous month")}
          onClick={() => go(addMonth(v.month, -1))}
        >
          <ChevronRight className="ltr:rotate-180" />
        </Button>
        <Select value={v.month} onValueChange={go} dir={lang === "ar" ? "rtl" : "ltr"}>
          <SelectTrigger className="w-auto min-w-48">
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="max-h-72">
            {choices.map((m) => (
              <SelectItem key={m} value={m}>
                {monthLong(m, lang)}
                {statusOf.get(m) === "approved" ? ` · ${t("Approved")}` : ""}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          variant="outline"
          size="icon"
          aria-label={t("Next month")}
          disabled={v.month >= monthOf(today)}
          onClick={() => go(addMonth(v.month))}
        >
          <ChevronLeft className="ltr:rotate-180" />
        </Button>
        <Pill tone={status.tone} dot>
          {t(status.label)}
        </Pill>
      </div>

      <PendingPay teacherId={v.teacher.id} />

      {/* What can be done with this month */}
      <div className="mb-5 space-y-3">
        {v.status === "approved" && (
          <p className="flex items-start gap-2 rounded-xl border bg-muted/50 px-4 py-3 text-sm">
            <Lock className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <span>
              {t("Approved by {name} on {date}.", {
                name: isolate(v.approvedByName ?? ""),
                date: shortDateL(v.approvedAt ?? v.month, lang),
              })}{" "}
              {t("Locked: a correction becomes an adjustment in the next month, with a reason.")}
            </span>
          </p>
        )}
        {v.status === "closed" && (
          <p className="flex items-start gap-2 rounded-xl border bg-muted/50 px-4 py-3 text-sm">
            <Lock className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            {t(
              "This month is before the latest approval and is not approved on its own. Any pay from it is settled in the next statement.",
            )}
          </p>
        )}
        {v.status === "open" && v.ended && earlierWaiting && (
          <p className="rounded-xl border border-warning/40 bg-warning-soft px-4 py-3 text-sm">
            {t("Approve {month} first: months are approved in order.", {
              month: monthLong(earlierWaiting, lang),
            })}{" "}
            <button
              type="button"
              className="font-medium text-brand hover:underline"
              onClick={() => go(earlierWaiting)}
            >
              {t("Open {month}", { month: monthLong(earlierWaiting, lang) })}
            </button>
          </p>
        )}
        {canPay && (
          <div className="flex flex-wrap gap-2">
            {v.status === "open" && v.ended && !earlierWaiting && (
              <Button disabled={held} onClick={() => openDialog({ kind: "approve" })}>
                <CheckCircle2 />
                {t("Review and approve")}
              </Button>
            )}
            {v.status === "approved" && f.remaining > 0 && (
              <Button disabled={held} onClick={() => openDialog({ kind: "payout" })}>
                <Wallet />
                {t("Record payout")}
              </Button>
            )}
            {v.status === "open" && (
              <Button variant="outline" onClick={() => openDialog({ kind: "adjust" })}>
                <Plus />
                {t("Bonus or deduction")}
              </Button>
            )}
            <Button variant="outline" onClick={() => openDialog({ kind: "advance" })}>
              <Wallet />
              {t("Advance")}
            </Button>
          </div>
        )}
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)] lg:items-start">
        <Panel
          title={t("Pay for {month}", { month: monthLong(v.month, lang) })}
          className="lg:sticky lg:top-20"
        >
          <div>
            <StatementFigures v={v} />
            <p className="mt-3 text-meta text-muted-foreground">
              {t("Balance over all months: {amount}", { amount: formatMoney(v.balance, lang) })}
            </p>
          </div>
        </Panel>
        <StatementDetails
          v={v}
          onReverse={canPay ? (target) => openDialog({ kind: "reverse", target }) : undefined}
        />
      </div>

      {dialog?.kind === "approve" && (
        <ApproveDialog v={v} open onOpenChange={(o) => !o && setDialog(null)} />
      )}
      {(dialog?.kind === "payout" || dialog?.kind === "advance") && (
        <PayoutDialog v={v} kind={dialog.kind} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === "adjust" && <AdjustDialog v={v} onClose={() => setDialog(null)} />}
      {dialog?.kind === "reverse" && (
        <ReverseDialog v={v} target={dialog.target} onClose={() => setDialog(null)} />
      )}
    </div>
  );
}
