/**
 * A teacher's monthly statement as the database returns it (teacher_statement): owners and accountants manage it on
 * /teachers/$id, a teacher reads their own on /me. Nothing here calculates pay; the formula line and every total are
 * the figures the database (or, in the demo, the engine) returned.
 */
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import {
  CalendarCheck,
  FileDown,
  Info,
  Lock,
  MessageCircle,
  Minus,
  Plus,
  Undo2,
  Wallet,
} from "lucide-react";
import { EmptyState, LedgerCode, Money, Panel, Pill } from "@/components/app/ui";
import { MoreDetails } from "@/components/app/form-bits";
import { SaveBadge } from "@/components/app/unsaved";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useI18n } from "@/lib/i18n";
import { formatMoney, payFormula } from "@/lib/format";
import { fmtNum, isolate, monthLong, shortDateL } from "@/lib/l10n";
import { parsePounds, poundsText } from "@/lib/money";
import { METHODS, type Method } from "@/lib/money-engine";
import { appMethod } from "@/lib/money/rows";
import { newKey } from "@/lib/money/save-queue";
import { usePayWrites, usePayJobs } from "@/lib/money/hooks";
import type { StatementEntry, StatementView } from "@/lib/money/pay-rows";
import { waLink } from "@/lib/phone";
import { payKindLabel, printStatement, statementWhatsAppText } from "@/lib/statement-share";
import { todayIso } from "@/lib/ledger-store";
import { cn } from "@/lib/utils";

/* ------------------------------------------------------------------ the sheet */

function Row({
  label,
  value,
  strong,
  hint,
}: {
  label: ReactNode;
  value: ReactNode;
  strong?: boolean;
  hint?: ReactNode;
}) {
  return (
    <div className={cn("flex items-start justify-between gap-3 py-2", strong && "font-medium")}>
      <div className="min-w-0">
        <div className={cn("text-sm", !strong && "text-muted-foreground")}>{label}</div>
        {hint && <div className="text-meta text-muted-foreground">{hint}</div>}
      </div>
      <div className={cn("shrink-0 text-sm num", strong && "text-base")}>{value}</div>
    </div>
  );
}

/** The figures: the formula line, then due, what was paid and what remains. */
export function StatementFigures({ v }: { v: StatementView }) {
  const { t, lang } = useI18n();
  const f = v.figures;
  return (
    <div>
      <div className="rounded-lg bg-muted/60 px-3 py-2.5">
        <div className="text-meta font-medium text-muted-foreground">
          {payKindLabel(f.payKind, t)}
        </div>
        {/* Left to right as written ("40% × 12,400 = 4,960 ج.م"), on the reading side of the card. */}
        <div className="mt-0.5 text-base font-medium">
          <bdi dir="ltr" className="num">
            {payFormula(f, lang, t)}
          </bdi>
        </div>
        <div className="mt-1 text-meta text-muted-foreground">
          {t("{n} sessions", { n: fmtNum(f.sessionsHeld, lang) })} ·{" "}
          {t("{n} present", { n: fmtNum(f.presentStudents, lang) })} · {t("Collected")}{" "}
          <Money value={f.collections} />
        </div>
      </div>
      <div className="mt-2 divide-y">
        {f.late !== 0 && (
          <Row
            label={t("Changes to earlier months")}
            value={<Money value={f.late} signed />}
            hint={t("Approved months stay as approved; the difference is settled here.")}
          />
        )}
        {f.bonuses !== 0 && <Row label={t("Bonuses")} value={<Money value={f.bonuses} signed />} />}
        {f.deductions !== 0 && (
          <Row label={t("Deductions")} value={<Money value={-f.deductions} signed />} />
        )}
        <Row strong label={t("Due")} value={<Money value={f.due} />} />
        {f.advanceDeducted !== 0 && (
          <Row label={t("Advance deducted")} value={<Money value={-f.advanceDeducted} signed />} />
        )}
        <Row label={t("Paid out")} value={<Money value={-f.payouts} signed />} />
        <Row
          strong
          label={t("Remaining")}
          value={
            <span
              className={cn(
                f.remaining > 0 && "text-warning",
                f.remaining < 0 && "text-destructive",
              )}
            >
              <Money value={f.remaining} />
            </span>
          }
          hint={
            f.remaining < 0 ? t("Paid more than due: settled from the next statement.") : undefined
          }
        />
      </div>
    </div>
  );
}

function EntryRow({
  e,
  title,
  sub,
  amount,
  action,
}: {
  e: StatementEntry;
  title: ReactNode;
  sub?: ReactNode;
  amount: number;
  action?: ReactNode;
}) {
  const { t, lang } = useI18n();
  return (
    <li className="flex items-start gap-3 px-5 py-2.5">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className={cn("font-medium", e.reversed && "line-through opacity-60")}>
            {title}
          </span>
          {e.reversed && <Pill tone="neutral">{t("Reversed")}</Pill>}
        </div>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-meta text-muted-foreground">
          <LedgerCode code={e.entryCode} />
          <span>{shortDateL(e.date, lang)}</span>
          {e.by && <bdi>{e.by}</bdi>}
          {sub}
        </div>
      </div>
      <div className={cn("shrink-0 text-sm num", e.reversed && "line-through opacity-60")}>
        <Money value={amount} />
      </div>
      {action}
    </li>
  );
}

export type ReverseTarget = { entry: StatementEntry; label: string };

/** Sessions, collections, adjustments, advances and payouts. `onReverse` adds a reverse button (owner, accountant). */
export function StatementDetails({
  v,
  onReverse,
}: {
  v: StatementView;
  onReverse?: ((x: ReverseTarget) => void) | undefined;
}) {
  const { t, lang } = useI18n();
  const reverse = (e: StatementEntry, label: string, allowed = true) =>
    onReverse && allowed && !e.reversed && e.type !== "reversal" ? (
      <Button
        variant="ghost"
        size="icon"
        className="size-8 shrink-0"
        aria-label={`${t("Reverse")} · ${e.entryCode}`}
        title={t("Reverse")}
        onClick={() => onReverse({ entry: e, label })}
      >
        <Undo2 className="size-4" />
      </Button>
    ) : null;
  const open = v.status === "open";
  return (
    <div className="space-y-5">
      {v.late.length > 0 && (
        <Panel
          bodyClass="px-0 pb-0"
          title={t("Changes to earlier months")}
          subtitle={t("Sessions approved or attendance changed after those months were approved.")}
        >
          <ul className="divide-y border-t">
            {v.late.map((l) => (
              <li key={l.month} className="px-5 py-2.5 text-sm">
                <div className="flex items-center justify-between gap-3">
                  <span className="font-medium">{monthLong(l.month, lang)}</span>
                  <Money value={l.now - l.approved - l.alreadyCarried} signed />
                </div>
                <div className="mt-0.5 text-meta text-muted-foreground">
                  {t("Approved {a} · now {b}", {
                    a: formatMoney(l.approved, lang),
                    b: formatMoney(l.now, lang),
                  })}
                  {l.alreadyCarried !== 0 &&
                    ` · ${t("{amount} already settled", { amount: formatMoney(l.alreadyCarried, lang) })}`}
                  {l.lateSessions.length > 0 &&
                    ` · ${t("{n} late sessions", { n: fmtNum(l.lateSessions.length, lang) })}`}
                  {l.amendments > 0 &&
                    ` · ${t("{n} attendance changes", { n: fmtNum(l.amendments, lang) })}`}
                </div>
              </li>
            ))}
          </ul>
        </Panel>
      )}

      <Panel
        bodyClass="px-0 pb-0"
        title={t("Sessions")}
        subtitle={t("Approved sessions this teacher taught, substitutions included.")}
      >
        {v.sessions.length ? (
          <ul className="divide-y border-t">
            {v.sessions.map((s) => (
              <li key={s.sessionId} className="flex items-start gap-3 px-5 py-2.5">
                <div className="w-14 shrink-0 text-meta text-muted-foreground">
                  {shortDateL(s.date, lang)}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5 text-sm">
                    <bdi className="truncate font-medium">{s.className}</bdi>
                    <LedgerCode code={s.classCode} />
                    {s.substitute && (
                      <Pill tone="info">
                        {s.classTeacherName
                          ? t("Substitute for {name}", { name: isolate(s.classTeacherName) })
                          : t("Substitute")}
                      </Pill>
                    )}
                  </div>
                  <div className="mt-0.5 text-meta text-muted-foreground">
                    {t("{n} present", { n: fmtNum(s.present, lang) })}
                    {s.makeups > 0 && ` · ${t("{n} make-ups", { n: fmtNum(s.makeups, lang) })}`}
                    {s.absent > 0 && ` · ${t("{n} absent", { n: fmtNum(s.absent, lang) })}`}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState compact icon={CalendarCheck} title={t("No approved sessions this month")} />
        )}
        {v.drafts.length > 0 && (
          <p className="flex items-start gap-2 border-t bg-warning-soft px-5 py-2.5 text-xs">
            <Info className="mt-0.5 size-3.5 shrink-0 text-warning" />
            {t("{n} sessions are not approved yet and do not count until they are.", {
              n: fmtNum(v.drafts.length, lang),
            })}
          </p>
        )}
      </Panel>

      <Panel
        bodyClass="px-0 pb-0"
        title={t("Collections by class")}
        subtitle={t(
          "Payments minus refunds for each class this month, shared by the sessions each teacher taught.",
        )}
      >
        {v.classes.length ? (
          <ul className="divide-y border-t">
            {v.classes.map((c) => (
              <li key={c.classCode} className="px-5 py-2.5">
                <div className="flex items-center justify-between gap-3 text-sm">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <bdi className="truncate font-medium">{c.className}</bdi>
                    <LedgerCode code={c.classCode} />
                  </span>
                  <Money value={c.share} />
                </div>
                <div className="mt-0.5 text-meta text-muted-foreground">
                  {t("Collected {amount}", { amount: formatMoney(c.net, lang) })}
                  {c.refunds > 0 &&
                    ` (${t("{amount} refunded", { amount: formatMoney(c.refunds, lang) })})`}
                  {" · "}
                  {c.sessionsTotal
                    ? t("{a} of {b} sessions", {
                        a: fmtNum(c.sessionsMine, lang),
                        b: fmtNum(c.sessionsTotal, lang),
                      })
                    : t("No sessions: all to the class teacher")}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            compact
            icon={Wallet}
            title={t("No collections for this teacher's classes")}
          />
        )}
      </Panel>

      {(v.adjustments.length > 0 || open) && (
        <Panel
          bodyClass="px-0 pb-0"
          title={t("Adjustments")}
          subtitle={t("Bonuses and deductions, each with a reason.")}
        >
          {v.adjustments.length ? (
            <ul className="divide-y border-t">
              {v.adjustments.map((a) => (
                <EntryRow
                  key={a.id}
                  e={a}
                  title={t(a.kind === "deduction" ? "Deduction" : "Bonus")}
                  sub={a.reason && <bdi>{a.reason}</bdi>}
                  amount={a.kind === "deduction" ? -a.amount : a.amount}
                  action={reverse(a, t(a.kind === "deduction" ? "Deduction" : "Bonus"), open)}
                />
              ))}
            </ul>
          ) : (
            <p className="border-t px-5 py-3 text-sm text-muted-foreground">
              {t("No bonuses or deductions.")}
            </p>
          )}
        </Panel>
      )}

      {(v.advances.length > 0 || v.advancePool !== 0) && (
        <Panel
          bodyClass="px-0 pb-0"
          title={t("Advances")}
          subtitle={t("Paid before approval; deducted from this statement, up to what is due.")}
        >
          <ul className="divide-y border-t">
            {v.advances.map((a) => (
              <EntryRow
                key={a.id}
                e={a}
                title={a.type === "reversal" ? t("Advance reversed") : t("Advance")}
                sub={a.reason && <bdi>{a.reason}</bdi>}
                amount={a.type === "reversal" ? -a.amount : a.amount}
                action={a.type === "reversal" ? null : reverse(a, t("Advance"))}
              />
            ))}
            <li className="flex items-center justify-between gap-3 px-5 py-2.5 text-sm font-medium">
              <span>{t("Advances not yet deducted")}</span>
              <Money value={v.advancePool} />
            </li>
          </ul>
        </Panel>
      )}

      <Panel
        bodyClass="px-0 pb-0"
        title={t("Payouts")}
        subtitle={t("Payments to the teacher settling this month.")}
      >
        {v.payouts.length ? (
          <ul className="divide-y border-t">
            {v.payouts.map((p) => (
              <EntryRow
                key={p.id}
                e={p}
                title={t(appMethod(p.method) ?? "Payout")}
                sub={p.reference && <bdi dir="ltr">{p.reference}</bdi>}
                amount={p.amount}
                action={reverse(p, t("Payout"))}
              />
            ))}
          </ul>
        ) : (
          <p className="border-t px-5 py-3 text-sm text-muted-foreground">
            {v.status === "approved" ? t("Nothing paid yet.") : t("Paid after approval.")}
          </p>
        )}
      </Panel>
    </div>
  );
}

/* ------------------------------------------------------------------ sharing */

export function ShareStatement({ v, toTeacher }: { v: StatementView; toTeacher: boolean }) {
  const { t, lang } = useI18n();
  return (
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" asChild className="text-positive">
        <a
          href={waLink(toTeacher ? v.teacher.phone : null, statementWhatsAppText(v, t, lang))}
          target="_blank"
          rel="noreferrer"
        >
          <MessageCircle />
          {t("WhatsApp")}
        </a>
      </Button>
      <Button
        variant="outline"
        onClick={() => {
          if (!printStatement(v, t, lang))
            toast.error(t("Allow pop-ups to print or save the PDF."));
        }}
      >
        <FileDown />
        {t("PDF")}
      </Button>
    </div>
  );
}

/* ------------------------------------------------------------------ pending saves */

/** Pay writes for this teacher that are still saving (or failed), shown at once. */
export function PendingPay({ teacherId }: { teacherId: string }) {
  const { t, lang } = useI18n();
  const { jobs, discard } = usePayJobs(teacherId);
  if (!jobs.length) return null;
  return (
    <ul className="mb-4 divide-y rounded-xl border">
      {jobs.map((j) => {
        const i = j.input;
        const what =
          i.kind === "approveStatement"
            ? t("Approve {month}", { month: monthLong(i.month, lang) })
            : i.kind === "teacherPayout"
              ? `${t(i.payoutKind === "advance" ? "Advance" : "Payout")} · ${formatMoney(i.amount, lang)}`
              : i.kind === "teacherAdjustment"
                ? `${t(i.adjustmentKind === "deduction" ? "Deduction" : "Bonus")} · ${formatMoney(i.amount, lang)}`
                : `${t("Reverse")} ${i.entryCode} · ${formatMoney(i.amount, lang)}`;
        return (
          <li key={j.key} className="flex flex-wrap items-center gap-2 px-4 py-2 text-sm">
            <span className="min-w-0 flex-1">{what}</span>
            <SaveBadge state={j.state} saveKey={j.key} error={j.error} />
            {j.state === "failed" && (
              <Button variant="ghost" size="sm" onClick={() => discard(j.key)}>
                {t("Discard")}
              </Button>
            )}
            {j.state === "failed" && j.error && (
              <p className="basis-full text-xs text-destructive">{t(j.error)}</p>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/* ------------------------------------------------------------------ dialogs */

function DemoNote() {
  const { t } = useI18n();
  return (
    <DialogDescription className="flex items-start gap-2 rounded-lg bg-warning-soft px-3 py-2 text-xs text-foreground">
      <Info className="mt-0.5 size-3.5 shrink-0 text-warning" />
      {t("Demo only: this changes the sample data in this tab and disappears on refresh.")}
    </DialogDescription>
  );
}

function FormError({ error }: { error: string }) {
  return error ? (
    <p role="alert" className="text-sm text-destructive">
      {error}
    </p>
  ) : null;
}

/** Approval shows the whole statement first; approving locks the month for this teacher. */
export function ApproveDialog({
  v,
  open,
  onOpenChange,
}: {
  v: StatementView;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const { t, lang } = useI18n();
  const dir = lang === "ar" ? "rtl" : "ltr";
  const writes = usePayWrites();
  const [key] = useState(newKey);
  const [error, setError] = useState("");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl" dir={dir}>
        <DialogHeader>
          <DialogTitle>
            {t("Approve {month} for {name}", {
              month: monthLong(v.month, lang),
              name: isolate(v.teacher.name),
            })}
          </DialogTitle>
          <DialogDescription>
            {t(
              "Approving locks this month for this teacher. Later corrections become adjustments in the next month, with a reason; the approved statement is never edited.",
            )}
          </DialogDescription>
          {writes.local && <DemoNote />}
        </DialogHeader>
        <div className="rounded-xl border p-3">
          <StatementFigures v={v} />
        </div>
        <StatementDetails v={v} />
        <FormError error={error} />
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t("Cancel")}
          </Button>
          <Button
            onClick={() => {
              try {
                writes.approve(
                  { teacherId: v.teacher.id, teacherName: v.teacher.name },
                  v.month,
                  v.figures.due,
                  key,
                );
                onOpenChange(false);
                toast.success(t("Statement approved"), {
                  description: `${v.teacher.name} · ${monthLong(v.month, lang)} · ${formatMoney(v.figures.due, lang)}${writes.local ? "" : ` · ${t("Saving…")}`}`,
                });
              } catch (e) {
                setError(t(e instanceof Error ? e.message : String(e)));
              }
            }}
          >
            <Lock />
            {t("Approve and lock")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A payout settling an approved month (defaults: what remains, cash, today), or an advance with a reason. */
export function PayoutDialog({
  v,
  kind,
  onClose,
}: {
  v: StatementView;
  kind: "payout" | "advance";
  onClose: () => void;
}) {
  const { t, lang } = useI18n();
  const dir = lang === "ar" ? "rtl" : "ltr";
  const writes = usePayWrites();
  const [key] = useState(newKey);
  const [amount, setAmount] = useState(
    kind === "payout" && v.figures.remaining > 0 ? poundsText(v.figures.remaining) : "",
  );
  const [method, setMethod] = useState<Method>("Cash");
  const [date, setDate] = useState(todayIso());
  const [reference, setReference] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const advance = kind === "advance";
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-md" dir={dir}>
        <DialogHeader>
          <DialogTitle>
            {advance
              ? t("Advance to {name}", { name: isolate(v.teacher.name) })
              : t("Pay {name} for {month}", {
                  name: isolate(v.teacher.name),
                  month: monthLong(v.month, lang),
                })}
          </DialogTitle>
          <DialogDescription>
            {advance
              ? t("An advance is deducted from the teacher's next statement automatically.")
              : t("Remaining for this month: {amount}", {
                  amount: formatMoney(v.figures.remaining, lang),
                })}
          </DialogDescription>
          {writes.local && <DemoNote />}
        </DialogHeader>
        <form
          className="grid gap-4 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            const n = parsePounds(amount);
            if (!(n > 0)) return setError(t("Enter an amount greater than zero."));
            if (!date || date > todayIso())
              return setError(t("Choose a date that is not in the future."));
            if (advance && !reason.trim()) return setError(t("A reason is required."));
            if (!advance && n > v.figures.remaining)
              return setError(t("This is more than what remains for this month."));
            try {
              writes.payout(
                {
                  teacherId: v.teacher.id,
                  teacherName: v.teacher.name,
                  kind,
                  amount: n,
                  method,
                  date,
                  month: advance ? undefined : v.month,
                  reference: reference.trim() || undefined,
                  reason: reason.trim() || undefined,
                },
                key,
              );
              onClose();
              toast.success(t(advance ? "Advance recorded" : "Payout recorded"), {
                description: [formatMoney(n, lang), t(method), writes.local ? "" : t("Saving…")]
                  .filter(Boolean)
                  .join(" · "),
              });
            } catch (err) {
              setError(t(err instanceof Error ? err.message : String(err)));
            }
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="payout-amount">
              {t("Amount")} ({t("EGP")})
            </Label>
            <Input
              id="payout-amount"
              inputMode="decimal"
              dir="ltr"
              className="font-medium num"
              value={amount}
              onChange={(e) => setAmount(e.target.value.replace(/[^\d.\u0660-\u0669]/g, ""))}
              placeholder="0"
              autoFocus
            />
          </div>
          <div className="space-y-1.5">
            <Label>{t("Method")}</Label>
            <Select value={method} onValueChange={(x) => setMethod(x as Method)} dir={dir}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {METHODS.map((m) => (
                  <SelectItem key={m} value={m}>
                    {t(m)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="payout-date">{t("Date")}</Label>
            <Input
              id="payout-date"
              type="date"
              value={date}
              max={todayIso()}
              onChange={(e) => setDate(e.target.value)}
            />
          </div>
          {advance && (
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="payout-reason">{t("Reason")}</Label>
              <Textarea
                id="payout-reason"
                rows={2}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </div>
          )}
          <div className="sm:col-span-2">
            <MoreDetails>
              <div className="space-y-1.5">
                <Label htmlFor="payout-ref">{t("Reference")}</Label>
                <Input
                  id="payout-ref"
                  dir="ltr"
                  value={reference}
                  onChange={(e) => setReference(e.target.value)}
                />
              </div>
            </MoreDetails>
          </div>
          <div className="sm:col-span-2">
            <FormError error={error} />
          </div>
          <DialogFooter className="gap-2 sm:col-span-2">
            <Button type="button" variant="outline" onClick={onClose}>
              {t("Cancel")}
            </Button>
            <Button type="submit">
              <Wallet />
              {t(advance ? "Record advance" : "Record payout")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** A bonus or deduction in an open month, with a reason. */
export function AdjustDialog({ v, onClose }: { v: StatementView; onClose: () => void }) {
  const { t, lang } = useI18n();
  const dir = lang === "ar" ? "rtl" : "ltr";
  const writes = usePayWrites();
  const [key] = useState(newKey);
  const [kind, setKind] = useState<"bonus" | "deduction">("bonus");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md" dir={dir}>
        <DialogHeader>
          <DialogTitle>
            {t("Adjustment for {name} · {month}", {
              name: isolate(v.teacher.name),
              month: monthLong(v.month, lang),
            })}
          </DialogTitle>
          <DialogDescription>
            {t("Recorded in the ledger with its reason. A mistake is reversed, never edited.")}
          </DialogDescription>
          {writes.local && <DemoNote />}
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            const n = parsePounds(amount);
            if (!(n > 0)) return setError(t("Enter an amount greater than zero."));
            if (!reason.trim()) return setError(t("A reason is required."));
            try {
              writes.adjust(
                {
                  teacherId: v.teacher.id,
                  teacherName: v.teacher.name,
                  kind,
                  month: v.month,
                  amount: n,
                  reason,
                },
                key,
              );
              onClose();
              toast.success(t(kind === "bonus" ? "Bonus recorded" : "Deduction recorded"), {
                description: [formatMoney(n, lang), writes.local ? "" : t("Saving…")]
                  .filter(Boolean)
                  .join(" · "),
              });
            } catch (err) {
              setError(t(err instanceof Error ? err.message : String(err)));
            }
          }}
        >
          <ToggleGroup
            type="single"
            value={kind}
            onValueChange={(x) => x && setKind(x as "bonus" | "deduction")}
            className="justify-start"
            dir={dir}
          >
            <ToggleGroupItem value="bonus" className="min-h-11 px-4">
              <Plus className="size-4" />
              {t("Bonus")}
            </ToggleGroupItem>
            <ToggleGroupItem value="deduction" className="min-h-11 px-4">
              <Minus className="size-4" />
              {t("Deduction")}
            </ToggleGroupItem>
          </ToggleGroup>
          <div className="space-y-1.5">
            <Label htmlFor="adj-amount">
              {t("Amount")} ({t("EGP")})
            </Label>
            <Input
              id="adj-amount"
              inputMode="decimal"
              dir="ltr"
              className="font-medium num"
              value={amount}
              onChange={(e) => setAmount(e.target.value.replace(/[^\d.\u0660-\u0669]/g, ""))}
              placeholder="0"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="adj-reason">{t("Reason")}</Label>
            <Textarea
              id="adj-reason"
              rows={2}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
          <FormError error={error} />
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              {t("Cancel")}
            </Button>
            <Button type="submit">{t("Save")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Reverses a payout, advance or adjustment: a reversal dated today with a reason; the entry stays in the ledger. */
export function ReverseDialog({
  v,
  target,
  onClose,
}: {
  v: StatementView;
  target: ReverseTarget;
  onClose: () => void;
}) {
  const { t, lang } = useI18n();
  const dir = lang === "ar" ? "rtl" : "ltr";
  const writes = usePayWrites();
  const [key] = useState(newKey);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const e = target.entry;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md" dir={dir}>
        <DialogHeader>
          <DialogTitle>
            {t("Reverse {what} {code}", { what: target.label, code: e.entryCode })}
          </DialogTitle>
          <DialogDescription>
            {t(
              "Adds a reversal dated today with your reason. The original stays in the ledger; a closed month never changes.",
            )}
          </DialogDescription>
          {writes.local && <DemoNote />}
        </DialogHeader>
        <div className="flex items-center justify-between rounded-lg bg-muted/60 px-3 py-2 text-sm">
          <span>
            {target.label} · {shortDateL(e.date, lang)}
          </span>
          <Money value={e.amount} />
        </div>
        <form
          className="space-y-4"
          onSubmit={(ev) => {
            ev.preventDefault();
            if (!reason.trim()) return setError(t("A reason is required."));
            try {
              writes.reverse(
                {
                  teacherId: v.teacher.id,
                  teacherName: v.teacher.name,
                  entryId: e.id,
                  entryCode: e.entryCode,
                  amount: e.amount,
                },
                reason,
                key,
              );
              onClose();
              toast.success(t("Reversal recorded"), {
                description: [
                  e.entryCode,
                  formatMoney(e.amount, lang),
                  writes.local ? "" : t("Saving…"),
                ]
                  .filter(Boolean)
                  .join(" · "),
              });
            } catch (err) {
              setError(t(err instanceof Error ? err.message : String(err)));
            }
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="rev-reason">{t("Reason")}</Label>
            <Textarea
              id="rev-reason"
              rows={2}
              value={reason}
              onChange={(x) => setReason(x.target.value)}
              autoFocus
            />
          </div>
          <FormError error={error} />
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              {t("Cancel")}
            </Button>
            <Button type="submit" variant="destructive">
              <Undo2 />
              {t("Reverse")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
