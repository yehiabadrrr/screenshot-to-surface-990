import { useState, type FormEvent, type KeyboardEvent } from "react";
import { toast } from "sonner";
import { X } from "lucide-react";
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
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { MoreDetails, PhoneField } from "./form-bits";
import { useCenter } from "@/lib/center-context";
import { useI18n } from "@/lib/i18n";
import { useSaveTeacher } from "@/lib/catalog/queries";
import { joinSubjects, splitSubjects } from "@/lib/catalog/model";
import { errorMessage } from "@/lib/students/queries";
import type { PayModel, TeacherRow } from "@/lib/supabase/types";
import { parsePounds, poundsText } from "@/lib/money";
import { foldDigits, parsePhone } from "@/lib/phone";
import { payModelForPreset } from "@/lib/setup/presets";

const ANY_BRANCH = "any";
const PAY_MODELS: { v: PayModel; label: string; amount: string }[] = [
  { v: "percentage", label: "Percentage of collections", amount: "Share (%)" },
  { v: "per_student", label: "Per present student", amount: "Amount per student (EGP)" },
  { v: "per_session", label: "Per session taught", amount: "Amount per session (EGP)" },
  { v: "monthly", label: "Fixed monthly", amount: "Monthly amount (EGP)" },
  { v: "room_rent", label: "Room rent", amount: "Rent per session (EGP)" },
];

/** Create or edit a persisted teacher: name and pay rule required; the rest is optional and collapsed. */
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
  const [subjects, setSubjects] = useState<string[]>(splitSubjects(initial?.subject ?? ""));
  const [subjectDraft, setSubjectDraft] = useState("");
  const [phone, setPhone] = useState(initial?.phone ?? "");
  const [branchId, setBranchId] = useState(initial?.branch_id ?? ANY_BRANCH);
  const [active, setActive] = useState(initial?.active ?? true);
  const [model, setModel] = useState<PayModel>(
    initial?.pay_model ?? payModelForPreset(center.preset_pay),
  );
  // Percent for percentage pay, otherwise pounds (the row holds piastres).
  const [value, setValue] = useState(
    !initial
      ? ""
      : initial.pay_model === "percentage"
        ? String(initial.pay_percent ?? "")
        : poundsText(initial.pay_amount ?? 0),
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const dir = lang === "ar" ? "rtl" : "ltr";
  const modelInfo = PAY_MODELS.find((m) => m.v === model)!;

  const addSubject = () => {
    const parts = splitSubjects(subjectDraft);
    if (parts.length) setSubjects((s) => splitSubjects(joinSubjects([...s, ...parts])));
    setSubjectDraft("");
  };
  const onSubjectKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" || e.key === "," || e.key === "،") {
      e.preventDefault();
      addSubject();
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    const next: Record<string, string> = {};
    const raw = foldDigits(value).trim();
    const n = model === "percentage" ? Number(raw) : parsePounds(raw);
    if (name.trim().length < 2) next["name"] = "Enter the teacher's name.";
    if (!raw || (model === "percentage" ? !(n >= 0 && n <= 100) : !(n >= 0)))
      next["value"] =
        model === "percentage"
          ? "Enter a percentage from 0 to 100."
          : "Enter an amount of 0 or more.";
    const normalized = parsePhone(phone);
    if (normalized === false) next["phone"] = "Enter an Egyptian mobile number (01xxxxxxxxx).";
    const allSubjects = joinSubjects([...subjects, ...splitSubjects(subjectDraft)]);
    if (allSubjects.length > 200) next["subjects"] = "Too many subjects.";
    setErrors(next);
    if (Object.keys(next).length) return;
    try {
      await save.mutateAsync({
        centerId: center.id,
        ...(initial ? { teacherId: initial.id } : {}),
        branchId: branchId === ANY_BRANCH ? null : branchId,
        name: name.trim(),
        subject: allSubjects,
        phone: normalized || "",
        model:
          model === "percentage" ? { type: "percentage", percent: n } : { type: model, amount: n },
        active,
      });
      toast.success(t(initial ? "Teacher saved" : "Teacher added"), { description: name.trim() });
      onOpenChange(false);
    } catch (err) {
      setError(t(errorMessage(err, "Could not save the teacher.")));
    }
  };

  const fieldError = (k: string) =>
    errors[k] ? (
      <p className="text-xs text-destructive" role="alert">
        {t(errors[k]!)}
      </p>
    ) : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent dir={dir} className="max-h-[92vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t(initial ? "Edit teacher" : "Add teacher")}</DialogTitle>
          <DialogDescription>
            {t("The pay rule is used for the teacher's payables. A change applies from today.")}
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={submit} noValidate>
          <div className="space-y-1.5">
            <Label htmlFor="tch-name">{t("Full name")}</Label>
            <Input
              id="tch-name"
              value={name}
              maxLength={120}
              autoFocus={!initial}
              aria-invalid={!!errors["name"]}
              onChange={(e) => setName(e.target.value)}
            />
            {fieldError("name")}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="tch-model">{t("How the teacher is paid")}</Label>
              <Select value={model} onValueChange={(v) => setModel(v as PayModel)} dir={dir}>
                <SelectTrigger id="tch-model" aria-label={t("How the teacher is paid")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PAY_MODELS.map((m) => (
                    <SelectItem key={m.v} value={m.v}>
                      {t(m.label)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tch-value">{t(modelInfo.amount)}</Label>
              <Input
                id="tch-value"
                dir="ltr"
                inputMode="decimal"
                value={value}
                aria-invalid={!!errors["value"]}
                onChange={(e) => setValue(e.target.value.slice(0, 10))}
              />
              {fieldError("value")}
            </div>
          </div>
          {model === "room_rent" && (
            <p className="text-xs text-muted-foreground">
              {t(
                "The teacher gets what their classes collect, minus the rent for every session they teach.",
              )}
            </p>
          )}

          <MoreDetails defaultOpen={!!initial && (!!initial.phone || !!initial.subject)}>
            <PhoneField
              id="tch-phone"
              label={t("Mobile number")}
              value={phone}
              onChange={setPhone}
              error={errors["phone"]}
            />
            <div className="space-y-1.5">
              <Label htmlFor="tch-subject">{t("Subjects")}</Label>
              {subjects.length > 0 && (
                <ul className="flex flex-wrap gap-1.5" aria-label={t("Subjects")}>
                  {subjects.map((s) => (
                    <li
                      key={s}
                      className="inline-flex items-center gap-1 rounded-full bg-muted py-0.5 ps-2.5 pe-1 text-xs"
                    >
                      <bdi>{s}</bdi>
                      <button
                        type="button"
                        className="grid size-6 place-items-center rounded-full hover:bg-background"
                        aria-label={t("Remove {name}", { name: s })}
                        onClick={() => setSubjects((x) => x.filter((y) => y !== s))}
                      >
                        <X className="size-3" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <Input
                id="tch-subject"
                value={subjectDraft}
                maxLength={80}
                placeholder={t("Type a subject and press Enter")}
                onChange={(e) => setSubjectDraft(e.target.value)}
                onKeyDown={onSubjectKey}
                onBlur={addSubject}
              />
              {fieldError("subjects")}
            </div>
            {branches.length > 1 && (
              <div className="space-y-1.5">
                <Label htmlFor="tch-branch">{t("Branch")}</Label>
                <Select value={branchId} onValueChange={setBranchId} dir={dir}>
                  <SelectTrigger id="tch-branch" aria-label={t("Branch")}>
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
            )}
            {initial && (
              <label className="flex min-h-11 items-center justify-between gap-3 text-sm">
                <span>
                  <span className="block font-medium">{t("Teaching at the center")}</span>
                  <span className="text-xs text-muted-foreground">
                    {t("Turn off when the teacher leaves. Their history stays.")}
                  </span>
                </span>
                <Switch checked={active} onCheckedChange={setActive} />
              </label>
            )}
          </MoreDetails>

          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter className="gap-2">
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
