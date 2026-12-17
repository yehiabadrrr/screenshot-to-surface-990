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
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { RuleEditor, ruleIsValid } from "./rule-editor";
import { MoreDetails } from "./form-bits";
import type { BillingRule } from "@/lib/money-engine";
import { WEEKDAYS } from "@/lib/schedule";
import { useCenter } from "@/lib/center-context";
import { useI18n } from "@/lib/i18n";
import { useSaveClass } from "@/lib/catalog/queries";
import { ruleFromColumns } from "@/lib/catalog/model";
import { errorMessage } from "@/lib/students/queries";
import { ruleForPreset } from "@/lib/setup/presets";
import { foldDigits } from "@/lib/phone";
import type { ClassRow, ScheduleRow, TeacherRow } from "@/lib/supabase/types";
import { cn } from "@/lib/utils";

const WEEK_ORDER = [6, 0, 1, 2, 3, 4, 5];
const NO_TEACHER = "none";
const digits = (s: string, max: number) => foldDigits(s).replace(/\D/g, "").slice(0, max);

/**
 * Create or edit a persisted class. Required: name, branch and how students pay (the model comes from the center's
 * setup preset). Teacher, subject, grade, schedule, capacity and type are optional and collapsed.
 */
export function ClassDialog({
  open,
  onOpenChange,
  teachers,
  initial,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  teachers: TeacherRow[];
  initial?: { row: ClassRow; schedule: ScheduleRow[] } | undefined;
}) {
  const { t, lang } = useI18n();
  const { center, branches } = useCenter();
  const save = useSaveClass(center.id);
  const row = initial?.row;
  const [name, setName] = useState(row?.name ?? "");
  const [subject, setSubject] = useState(row?.subject ?? "");
  const [grade, setGrade] = useState(row?.grade ?? "");
  const [kind, setKind] = useState<ClassRow["kind"]>(row?.kind ?? "Tutoring");
  const [branchId, setBranchId] = useState(
    row?.branch_id ?? (branches.length === 1 ? branches[0]!.id : ""),
  );
  const [teacherId, setTeacherId] = useState(row?.teacher_id ?? NO_TEACHER);
  const [capacity, setCapacity] = useState(String(row?.capacity ?? 30));
  const [days, setDays] = useState<number[]>(initial?.schedule.map((s) => s.weekday) ?? []);
  const [start, setStart] = useState(initial?.schedule[0]?.start_time.slice(0, 5) ?? "16:00");
  const [duration, setDuration] = useState(String(initial?.schedule[0]?.duration_minutes ?? 90));
  const [active, setActive] = useState(row?.active ?? true);
  const [rule, setRule] = useState<BillingRule>(
    (row && ruleFromColumns(row)) ?? ruleForPreset(center.preset_billing),
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const dir = lang === "ar" ? "rtl" : "ltr";

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    const cap = Number(capacity);
    const mins = Number(duration);
    const next: Record<string, string> = {};
    if (name.trim().length < 2) next["name"] = "Enter the class name.";
    if (!branchId) next["branch"] = "Choose a branch.";
    if (!ruleIsValid(rule)) next["rule"] = "Enter the price.";
    if (!(cap >= 1 && cap <= 1000)) next["more"] = "Capacity must be between 1 and 1,000.";
    else if (!(mins >= 15 && mins <= 600))
      next["more"] = "Session length must be between 15 and 600 minutes.";
    setErrors(next);
    if (Object.keys(next).length) return;
    try {
      await save.mutateAsync({
        centerId: center.id,
        ...(row ? { classId: row.id } : {}),
        branchId,
        teacherId: teacherId === NO_TEACHER ? null : teacherId,
        name: name.trim(),
        subject: subject.trim(),
        grade: grade.trim(),
        kind,
        capacity: cap,
        rule,
        schedule: [...new Set(days)].map((weekday) => ({ weekday, start, durationMinutes: mins })),
        active,
      });
      toast.success(t(row ? "Class saved" : "Class created"), { description: name.trim() });
      onOpenChange(false);
    } catch (err) {
      setError(t(errorMessage(err, "Could not save the class.")));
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
      <DialogContent dir={dir} className="max-h-[92vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t(row ? "Edit class" : "New class")}</DialogTitle>
          <DialogDescription>
            {t(
              "A price change applies to what is charged from now on; posted charges are not recalculated.",
            )}
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={submit} noValidate>
          <div className="space-y-1.5">
            <Label htmlFor="cls-name">{t("Class name")}</Label>
            <Input
              id="cls-name"
              value={name}
              maxLength={120}
              autoFocus={!row}
              aria-invalid={!!errors["name"]}
              placeholder={t("e.g. Physics · Thanaweya 3")}
              onChange={(e) => setName(e.target.value)}
            />
            {fieldError("name")}
          </div>
          {branches.length > 1 && (
            <div className="space-y-1.5">
              <Label htmlFor="cls-branch">{t("Branch")}</Label>
              <Select value={branchId} onValueChange={setBranchId} dir={dir}>
                <SelectTrigger id="cls-branch" aria-label={t("Branch")}>
                  <SelectValue placeholder={t("Choose branch")} />
                </SelectTrigger>
                <SelectContent>
                  {branches.map((b) => (
                    <SelectItem key={b.id} value={b.id}>
                      <bdi>{b.name}</bdi>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {fieldError("branch")}
            </div>
          )}

          <RuleEditor value={rule} onChange={setRule} fallbackFee={0} idPrefix="cls-rule" />
          {fieldError("rule")}

          <MoreDetails defaultOpen={!!row}>
            <div className="space-y-1.5">
              <Label htmlFor="cls-teacher">{t("Teacher")}</Label>
              <Select value={teacherId} onValueChange={setTeacherId} dir={dir}>
                <SelectTrigger id="cls-teacher" aria-label={t("Teacher")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_TEACHER}>{t("No teacher yet")}</SelectItem>
                  {teachers
                    .filter((x) => x.active || x.id === row?.teacher_id)
                    .map((x) => (
                      <SelectItem key={x.id} value={x.id}>
                        <bdi>{x.name}</bdi>
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="cls-subject">{t("Subject")}</Label>
                <Input
                  id="cls-subject"
                  value={subject}
                  maxLength={80}
                  onChange={(e) => setSubject(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="cls-grade">{t("Grade")}</Label>
                <Input
                  id="cls-grade"
                  value={grade}
                  maxLength={40}
                  placeholder={t("e.g. Sec 3")}
                  onChange={(e) => setGrade(e.target.value)}
                />
              </div>
            </div>
            <fieldset className="space-y-2">
              <legend className="mb-1 text-sm font-medium">{t("Days")}</legend>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("Days")}>
                {WEEK_ORDER.map((d) => {
                  const on = days.includes(d);
                  return (
                    <button
                      key={d}
                      type="button"
                      aria-pressed={on}
                      onClick={() => setDays((x) => (on ? x.filter((y) => y !== d) : [...x, d]))}
                      className={cn(
                        "h-10 min-w-11 rounded-md border px-2 text-sm transition-colors",
                        on ? "border-primary bg-primary text-primary-foreground" : "hover:bg-muted",
                      )}
                    >
                      {t(WEEKDAYS[d]!)}
                    </button>
                  );
                })}
              </div>
            </fieldset>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="cls-start">{t("Start time")}</Label>
                <Input
                  id="cls-start"
                  type="time"
                  dir="ltr"
                  value={start}
                  onChange={(e) => e.target.value && setStart(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="cls-dur">{t("Length (minutes)")}</Label>
                <Input
                  id="cls-dur"
                  inputMode="numeric"
                  dir="ltr"
                  value={duration}
                  onChange={(e) => setDuration(digits(e.target.value, 3))}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="cls-cap">{t("Capacity")}</Label>
                <Input
                  id="cls-cap"
                  inputMode="numeric"
                  dir="ltr"
                  value={capacity}
                  onChange={(e) => setCapacity(digits(e.target.value, 4))}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="cls-type">{t("Type")}</Label>
                <Select
                  value={kind}
                  onValueChange={(v) => setKind(v as ClassRow["kind"])}
                  dir={dir}
                >
                  <SelectTrigger id="cls-type" aria-label={t("Type")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="Tutoring">{t("Tutoring")}</SelectItem>
                    <SelectItem value="Language course">{t("Language course")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            {fieldError("more")}
            {row && (
              <label className="flex min-h-11 items-center justify-between gap-3 text-sm">
                <span>
                  <span className="block font-medium">{t("Class is running")}</span>
                  <span className="text-xs text-muted-foreground">
                    {t("Turn off to close the class. Its history stays.")}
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
              {save.isPending ? t("Saving…") : t(row ? "Save changes" : "Create class")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
