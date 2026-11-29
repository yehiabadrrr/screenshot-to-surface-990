import { useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Info } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useCenter } from "@/lib/center-context";
import { METHODS, type Method } from "@/lib/money-engine";
import { useBalances, useMoneyWrites } from "@/lib/money/hooks";
import { newKey } from "@/lib/money/save-queue";
import { useLedger, todayIso } from "@/lib/ledger-store";
import { useI18n } from "@/lib/i18n";
import { egp } from "@/lib/format";
import { parsePounds, poundsText } from "@/lib/money";
import { cn } from "@/lib/utils";

const NO_CLASS = "none";

export function RecordPaymentDialog({
  trigger,
  studentId,
  controlledOpen,
  onOpenChange,
}: {
  trigger: ReactNode;
  studentId?: string;
  controlledOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const { t, lang } = useI18n();
  const dir = lang === "ar" ? "rtl" : "ltr";
  const { students, filter, currentUser: CURRENT_USER, classById } = useLedger();
  const writes = useMoneyWrites();
  // One idempotency key per opening of the dialog: submitting twice can only record one payment.
  const [submissionKey, setSubmissionKey] = useState(newKey);
  const { branchNames: branches } = useCenter();
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const setOpen = (value: boolean) => {
    setInternalOpen(value);
    onOpenChange?.(value);
  };
  const [sid, setSid] = useState(studentId ?? "");
  const initialStudent = students.find((student) => student.id === studentId);
  const [classId, setClassId] = useState(initialStudent?.classIds[0] ?? NO_CLASS);
  const [branch, setBranch] = useState<string>(initialStudent?.branch ?? "");
  const [method, setMethod] = useState<Method>("Cash");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(todayIso());
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const s = students.find((x) => x.id === sid);
  const balances = useBalances(s ? [s.id] : []);
  const balance = s ? (balances.data?.get(s.id) ?? 0) : 0;
  // Real centers: the database dates the payment today and books it to the class's branch (else the student's).
  const fixed = !writes.local;
  const bookedBranch =
    (classId !== NO_CLASS ? classById(classId)?.branch : undefined) ?? s?.branch ?? branch;

  const pickStudent = (id: string) => {
    setSid(id);
    const st = students.find((x) => x.id === id);
    if (st) {
      setBranch(st.branch);
      setClassId(st.classIds[0] ?? NO_CLASS);
    }
  };
  const reset = () => {
    setAmount("");
    setMethod("Cash");
    setReference("");
    setNote("");
    setError("");
    setDate(todayIso());
    setSubmissionKey(newKey());
  };
  const optional = <span className="font-normal text-muted-foreground">({t("optional")})</span>;

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) {
          reset();
          if (studentId) pickStudent(studentId);
        }
      }}
    >
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-lg" dir={dir}>
        <DialogHeader>
          <DialogTitle>{t("Record payment")}</DialogTitle>
          {writes.local ? (
            <DialogDescription className="flex items-start gap-2 rounded-lg bg-warning-soft px-3 py-2 text-xs text-foreground">
              <Info className="mt-0.5 size-3.5 shrink-0 text-warning" />
              {t(
                "Demo only: this adds the payment to the sample data in this tab. It is not saved to a real ledger and disappears on refresh.",
              )}
            </DialogDescription>
          ) : (
            <DialogDescription className="text-xs text-muted-foreground">
              {t(
                "Saved to your center's ledger, dated today. A wrong entry is corrected with a reversal, never edited.",
              )}
            </DialogDescription>
          )}
        </DialogHeader>
        <form
          className="grid gap-4 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            const n = parsePounds(amount);
            if (!s) return setError(t("Choose a student."));
            if (!(n > 0)) return setError(t("Enter an amount greater than zero."));
            if (!date || date > todayIso())
              return setError(t("Choose a transaction date that is not in the future."));
            if (!branch && !fixed) return setError(t("Choose a branch."));
            try {
              const entry = writes.recordPayment(
                {
                  studentId: s.id,
                  branch: fixed ? bookedBranch : branch,
                  date: fixed ? todayIso() : date,
                  amount: n,
                  method,
                  ...(classId !== NO_CLASS ? { classId } : {}),
                  ...(reference.trim() ? { reference: reference.trim() } : {}),
                  ...(note.trim() ? { note: note.trim() } : {}),
                },
                submissionKey,
              );
              setOpen(false);
              if (!writes.local) {
                // Shown at once in the statement and lists; the header strip says if saving fails.
                toast.success(t("Payment recorded"), {
                  description: [egp(n, lang), t(method), t("Saving…")].join(" · "),
                });
                return;
              }
              const outside =
                date < filter.from ||
                date > filter.to ||
                (filter.branch !== "all" && filter.branch !== branch);
              toast.success(t("{id} added to demo data", { id: entry.id }), {
                description:
                  [
                    egp(n, lang),
                    t(method),
                    t("counted in collections"),
                    outside ? t("outside the current filter") : "",
                  ]
                    .filter(Boolean)
                    .join(" · ") +
                  ". " +
                  t("Not saved to a real ledger."),
              });
              setOpen(false);
            } catch (err) {
              setError(err instanceof Error ? t(err.message) : t("Could not add payment"));
            }
          }}
        >
          <div className="space-y-1.5 sm:col-span-2">
            <Label>{t("Student")}</Label>
            <Select value={sid} onValueChange={pickStudent} dir={dir}>
              <SelectTrigger>
                <SelectValue placeholder={t("Select student")} />
              </SelectTrigger>
              <SelectContent className="max-h-64">
                {students
                  .filter((x) => x.status !== "Inactive")
                  .map((x) => (
                    <SelectItem key={x.id} value={x.id}>
                      {x.name} · {x.id}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
            {s && (
              <p
                className={cn(
                  "text-xs font-medium",
                  balance > 0
                    ? "text-destructive"
                    : balance < 0
                      ? "text-positive"
                      : "text-muted-foreground",
                )}
              >
                {t("Balance today")}:{" "}
                {balance > 0
                  ? t("{amount} due", { amount: egp(balance, lang) })
                  : balance < 0
                    ? t("{amount} prepaid credit", { amount: egp(-balance, lang) })
                    : t("settled")}
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="pay-amount">
              {t("Amount")} ({t("EGP")})
            </Label>
            <Input
              id="pay-amount"
              inputMode="numeric"
              dir="ltr"
              className="font-medium num"
              value={amount}
              onChange={(e) => setAmount(e.target.value.replace(/\D/g, ""))}
              placeholder={balance > 0 ? poundsText(balance) : "0"}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="pay-date">{t("Date")}</Label>
            <Input
              id="pay-date"
              type="date"
              value={date}
              max={todayIso()}
              disabled={fixed}
              onChange={(e) => setDate(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label>{t("Method")}</Label>
            <Select value={method} onValueChange={(v) => setMethod(v as Method)} dir={dir}>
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
            <Label>{t("Branch")}</Label>
            <Select
              value={fixed ? bookedBranch : branch}
              onValueChange={setBranch}
              disabled={fixed}
              dir={dir}
            >
              <SelectTrigger>
                <SelectValue placeholder={t("Choose branch")} />
              </SelectTrigger>
              <SelectContent>
                {branches.map((b) => (
                  <SelectItem key={b} value={b}>
                    {t(b)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label>
              {t("Class")} {optional}
            </Label>
            <Select value={classId} onValueChange={setClassId} dir={dir}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_CLASS}>{t("Not linked to a class")}</SelectItem>
                {s?.classIds
                  .filter((c) => classById(c))
                  .map((c) => (
                    <SelectItem key={c} value={c}>
                      {classById(c)!.name}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="pay-ref">
              {t("Receipt / reference")} {optional}
            </Label>
            <Input
              id="pay-ref"
              dir="ltr"
              value={reference}
              onChange={(e) => setReference(e.target.value)}
              placeholder={t(
                method === "InstaPay"
                  ? "InstaPay transaction ID"
                  : method === "Fawry"
                    ? "Fawry reference"
                    : "Receipt no.",
              )}
              maxLength={60}
            />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="pay-note">
              {t("Note")} {optional}
            </Label>
            <Textarea
              id="pay-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={2}
              maxLength={300}
            />
          </div>
          <p className="text-xs text-muted-foreground sm:col-span-2">
            {t(
              "Entered by {name} ({role}). A new transaction ID is assigned on save; existing IDs never change.",
              { name: CURRENT_USER.name, role: t(CURRENT_USER.role) },
            )}
          </p>
          {error && (
            <p role="alert" className="text-sm text-destructive sm:col-span-2">
              {error}
            </p>
          )}
          <DialogFooter className="gap-2 sm:col-span-2">
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              {t("Cancel")}
            </Button>
            <Button type="submit">{t(writes.local ? "Add to demo data" : "Save payment")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
