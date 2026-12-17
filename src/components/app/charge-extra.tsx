import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { BookMarked, Minus, Plus } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { MoreDetails } from "./form-bits";
import { Choice } from "./setup-bits";
import { useI18n } from "@/lib/i18n";
import { useCenter } from "@/lib/center-context";
import { useMoneyWrites } from "@/lib/money/hooks";
import { newKey } from "@/lib/money/save-queue";
import { useExtras } from "@/lib/setup/queries";
import { extraKindLabel } from "@/lib/extras";
import { formatMoney } from "@/lib/format";
import { fmtNum } from "@/lib/l10n";
import { errorMessage } from "@/lib/students/queries";

/**
 * Charges a booklet, exam or registration fee to the student (charge_extra): one invoice of price × quantity, dated
 * today. Shown at once and saved in the background; one idempotency key per opening, so a double tap charges once.
 */
export function ChargeExtraButton({ studentId }: { studentId: string }) {
  const { t, lang } = useI18n();
  const { canEditStudents } = useCenter();
  const extras = useExtras().data.filter((x) => x.active);
  const writes = useMoneyWrites();
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState(newKey);
  const [pick, setPick] = useState("");
  const [qty, setQty] = useState(1);
  const [error, setError] = useState("");
  if (!canEditStudents || !extras.length) return null;
  const item = extras.find((x) => x.id === pick);
  const dir = lang === "ar" ? "rtl" : "ltr";

  const start = () => {
    setKey(newKey());
    setPick(extras.length === 1 ? extras[0]!.id : "");
    setQty(1);
    setError("");
    setOpen(true);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setError("");
    if (!item) return setError(t("Choose what to charge."));
    try {
      writes.chargeExtra(studentId, item, qty, key);
      toast.success(t("Charge added"), {
        description: `${item.name} · ${formatMoney(item.price * qty, lang)}`,
      });
      setOpen(false);
    } catch (err) {
      setError(t(errorMessage(err, "Could not save the charge.")));
    }
  };

  return (
    <>
      <Button variant="outline" onClick={start}>
        <BookMarked />
        {t("Charge an extra")}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent dir={dir} className="max-h-[92vh] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("Charge an extra")}</DialogTitle>
            <DialogDescription>
              {t("Added to the student's balance today. Record the payment separately.")}
            </DialogDescription>
          </DialogHeader>
          <form className="space-y-4" onSubmit={submit}>
            <div role="radiogroup" aria-label={t("Item")} className="grid gap-2">
              {extras.map((x) => (
                <Choice
                  key={x.id}
                  selected={pick === x.id}
                  onSelect={() => setPick(x.id)}
                  title={`${x.name} · ${formatMoney(x.price, lang)}`}
                  hint={t(extraKindLabel[x.kind])}
                />
              ))}
            </div>
            <MoreDetails label="Quantity">
              <div className="flex items-center gap-3">
                <Label className="sr-only" htmlFor="extra-qty">
                  {t("Quantity")}
                </Label>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  className="size-11"
                  aria-label={t("Fewer")}
                  disabled={qty <= 1}
                  onClick={() => setQty((q) => Math.max(1, q - 1))}
                >
                  <Minus />
                </Button>
                <output id="extra-qty" className="min-w-8 text-center text-lg font-medium num">
                  {fmtNum(qty, lang)}
                </output>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  className="size-11"
                  aria-label={t("More")}
                  disabled={qty >= 20}
                  onClick={() => setQty((q) => Math.min(20, q + 1))}
                >
                  <Plus />
                </Button>
              </div>
            </MoreDetails>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <DialogFooter className="gap-2">
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                {t("Cancel")}
              </Button>
              <Button type="submit" disabled={!item}>
                {item
                  ? t("Charge {amount}", { amount: formatMoney(item.price * qty, lang) })
                  : t("Charge")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
