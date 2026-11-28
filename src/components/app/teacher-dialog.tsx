import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useCenter } from "@/lib/center-context";
import { useI18n } from "@/lib/i18n";
import { useSaveTeacher } from "@/lib/catalog/queries";
import { errorMessage } from "@/lib/students/queries";
import { EGYPT_MOBILE } from "@/lib/students/schema";
import type { PayModel, TeacherRow } from "@/lib/supabase/types";
import { parsePounds, poundsText } from "@/lib/money";

const ANY_BRANCH = "any";
const MODELS: { v: PayModel; label: string }[] = [
  { v: "percentage", label: "Revenue share (% of collected tuition)" },
  { v: "monthly", label: "Monthly salary" },
  { v: "per_session", label: "Per session taught" },
  { v: "per_student", label: "Per attending student" },
];

/** Create or edit a persisted teacher and their pay agreement. */
export function TeacherDialog({
  open,
  onOpenChange,
  initial,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initial?: TeacherRow | undefined;
}) {
  const { t, lang } = useI18n();
  const { center, branches } = useCenter();
  const save = useSaveTeacher(center.id);
  const [name, setName] = useState(initial?.name ?? "");
  const [subject, setSubject] = useState(initial?.subject ?? "");
  const [phone, setPhone] = useState(initial?.phone ?? "");
  const [branchId, setBranchId] = useState(initial?.branch_id ?? ANY_BRANCH);
  const [model, setModel] = useState<PayModel>(initial?.pay_model ?? "percentage");
  // Percent for percentage pay, otherwise pounds (the row holds piastres).
  const [value, setValue] = useState(
    initial?.pay_model === "percentage" || !initial
      ? String(initial?.pay_percent ?? 40)
      : poundsText(initial.pay_amount ?? 0),
  );
  const [error, setError] = useState("");
  const dir = lang === "ar" ? "rtl" : "ltr";

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    const n = model === "percentage" ? Number(value) : parsePounds(value);
    if (name.trim().length < 2) return setError(t("Enter the teacher's name."));
    if (phone && !EGYPT_MOBILE.test(phone))
      return setError(t("Enter an 11-digit Egyptian mobile number."));
    if (model === "percentage" ? !(n >= 0 && n <= 100) : !(n >= 0))
      return setError(
        t(
          model === "percentage"
            ? "Enter a percentage from 0 to 100."
            : "Enter an amount of 0 or more.",
        ),
      );
    try {
      await save.mutateAsync({
        centerId: center.id,
        ...(initial ? { teacherId: initial.id } : {}),
        branchId: branchId === ANY_BRANCH ? null : branchId,
        name: name.trim(),
        subject: subject.trim(),
        phone,
        model:
          model === "percentage" ? { type: "percentage", percent: n } : { type: model, amount: n },
        active: initial?.active ?? true,
      });
      toast.success(t(initial ? "Teacher saved" : "Teacher added"), { description: name.trim() });
      onOpenChange(false);
    } catch (err) {
      setError(t(errorMessage(err, "Could not save the teacher.")));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent dir={dir} className="max-h-[92vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t(initial ? "Edit teacher" : "Add teacher")}</DialogTitle>
          <DialogDescription>
            {t("Saved to your center. The pay agreement is used for accrued teacher payables.")}
          </DialogDescription>
        </DialogHeader>
        <form className="grid gap-3 sm:grid-cols-2" onSubmit={submit}>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="tch-name">{t("Full name")}</Label>
            <Input
              id="tch-name"
              value={name}
              maxLength={120}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="tch-subject">{t("Subject")}</Label>
            <Input
              id="tch-subject"
              value={subject}
              maxLength={80}
              onChange={(e) => setSubject(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="tch-phone">{t("Phone")}</Label>
            <Input
              id="tch-phone"
              dir="ltr"
              inputMode="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value.replace(/\D/g, "").slice(0, 11))}
            />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label>{t("Branch")}</Label>
            <Select value={branchId} onValueChange={setBranchId} dir={dir}>
              <SelectTrigger aria-label={t("Branch")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ANY_BRANCH}>{t("All branches")}</SelectItem>
                {branches.map((b) => (
                  <SelectItem key={b.id} value={b.id}>
                    <bdi>{b.name}</bdi>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label>{t("Pay model")}</Label>
            <Select value={model} onValueChange={(v) => setModel(v as PayModel)} dir={dir}>
              <SelectTrigger aria-label={t("Pay model")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {MODELS.map((m) => (
                  <SelectItem key={m.v} value={m.v}>
                    {t(m.label)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="tch-value">
              {t(model === "percentage" ? "Share (%)" : "Amount (EGP)")}
            </Label>
            <Input
              id="tch-value"
              dir="ltr"
              inputMode="decimal"
              value={value}
              onChange={(e) => setValue(e.target.value.replace(/[^\d.]/g, "").slice(0, 10))}
            />
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive sm:col-span-2">
              {error}
            </p>
          )}
          <DialogFooter className="sm:col-span-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t("Cancel")}
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? t("Saving…") : t(initial ? "Save changes" : "Add teacher")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
