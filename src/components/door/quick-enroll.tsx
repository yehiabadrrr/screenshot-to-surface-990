import { useEffect, useMemo, useState } from "react";
import { CloudOff, Loader2, MessageCircle, Share2 } from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { GRADES } from "@/components/app/add-student";
import { LedgerCode } from "@/components/app/ui";
import { useCenter } from "@/lib/center-context";
import { useI18n } from "@/lib/i18n";
import { foldDigits, normalizeEgyptianMobile, waLink } from "@/lib/phone";
import { errorMessage } from "@/lib/students/queries";
import type { DoorModel } from "@/lib/door/model";
import type { DoorState } from "@/lib/door/hooks";
import { shareOrDownload, studentCardPng } from "@/lib/door/qr-card";

/**
 * Quick enroll at the door, under a minute: name, student phone, parent phone, grade, class. The database creates
 * the student, the enrollment and the opening charge in one call (quick_enroll); then the card with its QR code
 * and a WhatsApp welcome to the parent. Needs the connection: offline it says so instead of failing.
 */
export function QuickEnroll({
  door,
  model,
  defaultClassId,
  prefill,
  onClose,
  onEnrolled,
}: {
  door: DoorState;
  model: DoorModel;
  defaultClassId: string | null;
  prefill: string;
  onClose: () => void;
  onEnrolled: (studentId: string) => void;
}) {
  const { t } = useI18n();
  const { center } = useCenter();
  const digits = foldDigits(prefill).replace(/\D/g, "");
  const [name, setName] = useState(/\d/.test(prefill) ? "" : prefill.trim());
  const [phone, setPhone] = useState(digits.length >= 10 ? digits : "");
  const [parent, setParent] = useState("");
  const [grade, setGrade] = useState(GRADES[0]!);
  const classes = useMemo(
    () => [...model.classes.values()].sort((a, b) => a.code.localeCompare(b.code)),
    [model.classes],
  );
  const [classId, setClassId] = useState(defaultClassId ?? classes[0]?.id ?? "");
  const [saving, setSaving] = useState(false);
  // One set of keys per form: Save tapped again after a slow or lost answer replays the first save instead of
  // creating a second student and charging the registration fee twice.
  const [keys] = useState(() => ({
    studentId: crypto.randomUUID(),
    enrollmentId: crypto.randomUUID(),
    packageKey: crypto.randomUUID(),
    registrationKey: crypto.randomUUID(),
  }));
  const [errors, setErrors] = useState<
    Partial<Record<"name" | "phone" | "parent" | "class", string>>
  >({});
  const [done, setDone] = useState<{ id: string; code: string; card: Blob | null } | null>(null);
  const [cardUrl, setCardUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!done?.card) return;
    const url = URL.createObjectURL(done.card);
    setCardUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [done?.card]);

  const cls = model.classes.get(classId);
  const welcome = (code: string) =>
    t(
      "Welcome to {center}! {name} is enrolled in {class}. Student code: {code}. Show the card at the door.",
      { center: center.name, name: name.trim(), class: cls?.name ?? "", code },
    );
  const parentPhone = normalizeEgyptianMobile(parent);
  const studentPhone = normalizeEgyptianMobile(phone);

  const save = async () => {
    const e: Partial<Record<"name" | "phone" | "parent" | "class", string>> = {};
    if (name.trim().length < 3) e.name = "Enter a name.";
    if (!studentPhone) e.phone = "Enter an Egyptian mobile number (01xxxxxxxxx).";
    if (parent.trim() && !parentPhone) e.parent = "Enter an Egyptian mobile number (01xxxxxxxxx).";
    if (!cls) e.class = "Choose a class";
    setErrors(e);
    if (Object.keys(e).length || !cls || !studentPhone) return;
    setSaving(true);
    try {
      const res = await door.quickEnroll({
        name: name.trim(),
        phone: studentPhone,
        parentPhone: parentPhone ?? null,
        grade,
        classId: cls.id,
        branchId: cls.branchId,
        studentId: keys.studentId,
        enrollmentId: keys.enrollmentId,
        packageKey: cls.rule.kind === "package" ? keys.packageKey : null,
        registrationKey: keys.registrationKey,
      });
      const card = await studentCardPng({
        center: center.name,
        name: name.trim(),
        code: res.student_code,
      }).catch(() => null);
      setDone({ id: res.student_id, code: res.student_code, card });
      // The welcome opens at once; if the browser blocks it, the button below opens it.
      window.open(waLink(parentPhone ?? studentPhone, welcome(res.student_code)), "_blank");
    } catch (err) {
      toast.error(t(errorMessage(err, "Could not add the student.")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] max-w-md overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("Quick enroll")}</DialogTitle>
          <DialogDescription>
            {t("The student, the class and the opening charge, in one step.")}
          </DialogDescription>
        </DialogHeader>
        {done ? (
          <div className="flex flex-col gap-3">
            <p className="text-ui">
              {t("{name} is enrolled. Code:", { name: name.trim() })}{" "}
              <LedgerCode code={done.code} />
            </p>
            {cardUrl && (
              <img
                src={cardUrl}
                alt={t("Student card with QR code")}
                className="w-full rounded-lg border"
              />
            )}
            <div className="grid grid-cols-2 gap-2">
              {done.card && (
                <Button
                  variant="outline"
                  className="h-11"
                  onClick={() => void shareOrDownload(done.card!, `${done.code}.png`)}
                >
                  <Share2 /> {t("Share card")}
                </Button>
              )}
              <Button asChild variant="outline" className="h-11">
                <a
                  href={waLink(parentPhone ?? studentPhone, welcome(done.code))}
                  target="_blank"
                  rel="noreferrer"
                >
                  <MessageCircle /> {t("WhatsApp welcome")}
                </a>
              </Button>
            </div>
            <Button size="lg" className="h-12 text-base" onClick={() => onEnrolled(done.id)}>
              {t("Check in now")}
            </Button>
          </div>
        ) : !door.online ? (
          <p className="flex items-start gap-2 rounded-lg bg-warning-soft p-3 text-ui">
            <CloudOff className="mt-0.5 size-4 shrink-0" />
            {t("No connection. Add the student later.")}
          </p>
        ) : (
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <Field id="qe-name" label={t("Name")} error={errors.name}>
              <Input
                id="qe-name"
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="h-11"
                autoComplete="off"
              />
            </Field>
            <Field id="qe-phone" label={t("Student phone")} error={errors.phone}>
              <Input
                id="qe-phone"
                inputMode="tel"
                dir="ltr"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="h-11"
                placeholder="01xxxxxxxxx"
              />
            </Field>
            <Field id="qe-parent" label={t("Parent phone")} error={errors.parent}>
              <Input
                id="qe-parent"
                inputMode="tel"
                dir="ltr"
                value={parent}
                onChange={(e) => setParent(e.target.value)}
                className="h-11"
                placeholder="01xxxxxxxxx"
              />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field id="qe-grade" label={t("Grade")}>
                <select
                  id="qe-grade"
                  value={grade}
                  onChange={(e) => setGrade(e.target.value)}
                  className="h-11 w-full rounded-md border bg-background px-2 text-ui"
                >
                  {GRADES.map((g) => (
                    <option key={g} value={g}>
                      {t(g)}
                    </option>
                  ))}
                </select>
              </Field>
              <Field id="qe-class" label={t("Class")} error={errors.class}>
                <select
                  id="qe-class"
                  value={classId}
                  onChange={(e) => setClassId(e.target.value)}
                  className="h-11 w-full rounded-md border bg-background px-2 text-ui"
                >
                  {classes.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.code} · {c.name}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <Button type="submit" size="lg" disabled={saving} className="h-12 text-base">
              {saving && <Loader2 className="animate-spin" />}
              {t("Save and make the card")}
            </Button>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Field({
  id,
  label,
  error,
  children,
}: {
  id: string;
  label: string;
  error?: string | undefined;
  children: React.ReactNode;
}) {
  const { t } = useI18n();
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {error && <p className="text-meta text-destructive">{t(error)}</p>}
    </div>
  );
}
