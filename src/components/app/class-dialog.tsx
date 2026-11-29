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
import { RuleEditor, ruleIsValid } from "./rule-editor";
import type { BillingRule } from "@/lib/money-engine";
import { WEEKDAYS } from "@/lib/schedule";
import { pounds } from "@/lib/money";
import { useCenter } from "@/lib/center-context";
import { useI18n } from "@/lib/i18n";
import { useSaveClass } from "@/lib/catalog/queries";
import { ruleFromColumns } from "@/lib/catalog/model";
import { errorMessage } from "@/lib/students/queries";
import type { ClassRow, ScheduleRow, TeacherRow } from "@/lib/supabase/types";
import { cn } from "@/lib/utils";

const WEEK_ORDER = [6, 0, 1, 2, 3, 4, 5];
const NO_TEACHER = "none";

/** Create or edit a persisted class: details, weekly schedule and default billing rule. */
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
  const [kind, setKind] = useState<ClassRow["kind"]>(row?.kind ?? "Tutoring");
  const [branchId, setBranchId] = useState(row?.branch_id ?? branches[0]?.id ?? "");
  const [teacherId, setTeacherId] = useState(row?.teacher_id ?? NO_TEACHER);
  const [capacity, setCapacity] = useState(String(row?.capacity ?? 30));
  const [days, setDays] = useState<number[]>(initial?.schedule.map((s) => s.weekday) ?? []);
  const [start, setStart] = useState(initial?.schedule[0]?.start_time.slice(0, 5) ?? "16:00");
  const [duration, setDuration] = useState(String(initial?.schedule[0]?.duration_minutes ?? 90));
  const [rule, setRule] = useState<BillingRule>(
    (row && ruleFromColumns(row)) ?? { kind: "monthly", fee: pounds(400) },
  );
  const [error, setError] = useState("");
  const dir = lang === "ar" ? "rtl" : "ltr";

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    const cap = Number(capacity);
    const mins = Number(duration);
    if (name.trim().length < 2) return setError(t("Enter the class name."));
    if (!branchId) return setError(t("Choose a branch."));
    if (!(cap >= 1 && cap <= 1000)) return setError(t("Capacity must be between 1 and 1,000."));
    if (!(mins >= 15 && mins <= 600))
      return setError(t("Session length must be between 15 and 600 minutes."));
    if (!ruleIsValid(rule))
      return setError(t("Every amount in a billing rule must be greater than zero."));
    try {
      await save.mutateAsync({
        centerId: center.id,
        ...(row ? { classId: row.id } : {}),
        branchId,
        teacherId: teacherId === NO_TEACHER ? null : teacherId,
        name: name.trim(),
        kind,
        capacity: cap,
        rule,
        schedule: [...new Set(days)].map((weekday) => ({ weekday, start, durationMinutes: mins })),
        active: row?.active ?? true,
      });
      toast.success(t(row ? "Class saved" : "Class created"), { description: name.trim() });
      onOpenChange(false);
    } catch (err) {
      setError(t(errorMessage(err, "Could not save the class.")));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent dir={dir} className="max-h-[92vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t(row ? "Edit class" : "New class")}</DialogTitle>
          <DialogDescription>
            {t(
              "Saved to your center. A billing rule change applies to sessions finalized after it; posted charges are not recalculated.",
            )}
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={submit}>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="cls-name">{t("Class name")}</Label>
              <Input
                id="cls-name"
                value={name}
                maxLength={120}
                placeholder={t("e.g. Physics · Thanaweya 3")}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label>{t("Type")}</Label>
              <Select value={kind} onValueChange={(v) => setKind(v as ClassRow["kind"])} dir={dir}>
                <SelectTrigger aria-label={t("Type")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="Tutoring">{t("Tutoring")}</SelectItem>
                  <SelectItem value="Language course">{t("Language course")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>{t("Branch")}</Label>
              <Select value={branchId} onValueChange={setBranchId} dir={dir}>
                <SelectTrigger aria-label={t("Branch")}>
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
            </div>
            <div className="space-y-1.5">
              <Label>{t("Teacher")}</Label>
              <Select value={teacherId} onValueChange={setTeacherId} dir={dir}>
                <SelectTrigger aria-label={t("Teacher")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_TEACHER}>{t("No teacher yet")}</SelectItem>
                  {teachers
                    .filter((x) => x.active)
                    .map((x) => (
                      <SelectItem key={x.id} value={x.id}>
                        <bdi>{x.name}</bdi>
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="cls-cap">{t("Capacity")}</Label>
              <Input
                id="cls-cap"
                inputMode="numeric"
                dir="ltr"
                value={capacity}
                onChange={(e) => setCapacity(e.target.value.replace(/\D/g, "").slice(0, 4))}
              />
            </div>
          </div>

          <fieldset className="space-y-2">
            <legend className="mb-1 text-sm font-medium">{t("Weekly schedule")}</legend>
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
                      "h-9 min-w-12 rounded-md border px-2.5 text-sm transition-colors",
                      on ? "border-primary bg-primary text-primary-foreground" : "hover:bg-muted",
                    )}
                  >
                    {t(WEEKDAYS[d]!)}
                  </button>
                );
              })}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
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
                <Label htmlFor="cls-dur">{t("Session length (minutes)")}</Label>
                <Input
                  id="cls-dur"
                  inputMode="numeric"
                  dir="ltr"
                  value={duration}
                  onChange={(e) => setDuration(e.target.value.replace(/\D/g, "").slice(0, 3))}
                />
              </div>
            </div>
          </fieldset>

          <RuleEditor value={rule} onChange={setRule} fallbackFee={400} />

          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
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
