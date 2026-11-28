import { useState } from "react";
import { toast } from "sonner";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useCenter } from "@/lib/center-context";
import { useEnrollmentActions } from "@/lib/catalog/queries";
import { useI18n } from "@/lib/i18n";
import { useLedger } from "@/lib/ledger-store";
import { errorMessage } from "@/lib/students/queries";

/** Enroll a student in another class of the center (persisted catalog only). The class rule applies. */
export function EnrollControls({
  studentCode,
  enrolled,
}: {
  studentCode: string;
  enrolled: string[];
}) {
  const { t, lang } = useI18n();
  const { center } = useCenter();
  const { classes } = useLedger();
  const actions = useEnrollmentActions(center.id);
  const options = classes.filter((c) => !enrolled.includes(c.id));
  const [pick, setPick] = useState("");
  const [busy, setBusy] = useState(false);
  if (!classes.length)
    return (
      <p className="px-5 py-3 text-xs text-muted-foreground">
        {t("Create a class first, then enroll students in it.")}
      </p>
    );
  if (!options.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 border-t px-5 py-3">
      <Select value={pick} onValueChange={setPick} dir={lang === "ar" ? "rtl" : "ltr"}>
        <SelectTrigger className="h-9 w-64 max-w-full" aria-label={t("Enroll in class")}>
          <SelectValue placeholder={t("Enroll in class")} />
        </SelectTrigger>
        <SelectContent>
          {options.map((c) => (
            <SelectItem key={c.id} value={c.id}>
              <bdi>{c.name}</bdi> · <span dir="ltr">{c.id}</span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Button
        size="sm"
        disabled={!pick || busy}
        onClick={async () => {
          setBusy(true);
          try {
            await actions.enroll(studentCode, pick, null);
            toast.success(t("Enrolled"), { description: classes.find((c) => c.id === pick)?.name });
            setPick("");
          } catch (err) {
            toast.error(t(errorMessage(err, "Could not enroll the student.")));
          } finally {
            setBusy(false);
          }
        }}
      >
        <Plus className="size-4" />
        {t("Enroll")}
      </Button>
    </div>
  );
}

/** Ends an active enrollment (kept as history, never deleted). */
export function EndEnrollmentButton({
  studentCode,
  classCode,
}: {
  studentCode: string;
  classCode: string;
}) {
  const { t } = useI18n();
  const { center } = useCenter();
  const actions = useEnrollmentActions(center.id);
  const [busy, setBusy] = useState(false);
  return (
    <Button
      size="sm"
      variant="ghost"
      className="text-muted-foreground"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          await actions.end(studentCode, classCode);
          toast.success(t("Enrollment ended"));
        } catch (err) {
          toast.error(t(errorMessage(err, "Could not end the enrollment.")));
          setBusy(false);
        }
      }}
    >
      {t("End enrollment")}
    </Button>
  );
}
