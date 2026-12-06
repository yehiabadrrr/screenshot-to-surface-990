import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { BookMarked, Pencil, Plus } from "lucide-react";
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
import { EmptyState, Pill } from "./ui";
import { MoreDetails } from "./form-bits";
import { useI18n } from "@/lib/i18n";
import { useCenter } from "@/lib/center-context";
import { useLedger } from "@/lib/ledger-store";
import { useExtras, useLocalCenter, useSaveExtra } from "@/lib/setup/queries";
import { EXTRA_KINDS, extraKindLabel, type ExtraItem } from "@/lib/extras";
import { formatMoney } from "@/lib/format";
import { parsePounds, poundsText } from "@/lib/money";
import { foldDigits } from "@/lib/phone";
import { errorMessage } from "@/lib/students/queries";
import type { ExtraKind } from "@/lib/supabase/types";

const NO_CLASS = "none";

/** Booklets, handouts, exam and registration fees: the center's chargeable items (Classes page). */
export function ExtrasSection() {
  const { t, lang } = useI18n();
  const { canManageCatalog } = useCenter();
  const local = useLocalCenter();
  const extras = useExtras();
  const [dialog, setDialog] = useState<{ item?: ExtraItem } | null>(null);
  const canEdit = canManageCatalog && !local;
  const { classById } = useLedger();

  return (
    <section className="mt-8" aria-labelledby="extras-title">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="extras-title" className="text-section-title font-medium">
            {t("Extras and fees")}
          </h2>
          <p className="text-xs text-muted-foreground">
            {t(
              "Booklets, handouts, exam and registration fees. Charge them from a student's page.",
            )}
          </p>
        </div>
        {canEdit && (
          <Button variant="outline" onClick={() => setDialog({})}>
            <Plus />
            {t("Add item")}
          </Button>
        )}
      </div>
      {extras.data.length === 0 ? (
        <div className="surface">
          <EmptyState
            compact
            icon={BookMarked}
            title={t(extras.isPending ? "Loading…" : "No extras yet")}
            {...(!extras.isPending && canEdit
              ? { hint: t("Add a registration fee, a booklet or an exam fee.") }
              : {})}
          />
        </div>
      ) : (
        <ul className="surface divide-y">
          {extras.data.map((x) => (
            <li
              key={x.id}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 data-[inactive=true]:opacity-60"
              data-inactive={!x.active}
            >
              <div className="min-w-0 flex-1">
                <bdi className="block truncate text-sm font-medium">{x.name}</bdi>
                <div className="text-xs text-muted-foreground">
                  {t(extraKindLabel[x.kind])}
                  {x.classId && (
                    <>
                      {" · "}
                      <bdi>{classById(x.classId)?.name ?? x.classId}</bdi>
                    </>
                  )}
                </div>
              </div>
              {!x.active && <Pill tone="neutral">{t("Not offered")}</Pill>}
              <span className="text-sm font-medium num">
                <bdi>{formatMoney(x.price, lang)}</bdi>
              </span>
              {canEdit && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-9"
                  aria-label={`${t("Edit")} · ${x.name}`}
                  onClick={() => setDialog({ item: x })}
                >
                  <Pencil />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {dialog && (
        <ExtraDialog
          key={dialog.item?.id ?? "new"}
          initial={dialog.item}
          onClose={() => setDialog(null)}
        />
      )}
    </section>
  );
}

function ExtraDialog({
  initial,
  onClose,
}: {
  initial?: ExtraItem | undefined;
  onClose: () => void;
}) {
  const { t, lang } = useI18n();
  const { classes, catalogData } = useLedger();
  const save = useSaveExtra();
  const [kind, setKind] = useState<ExtraKind>(initial?.kind ?? "booklet");
  const [name, setName] = useState(initial?.name ?? "");
  const [price, setPrice] = useState(initial ? poundsText(initial.price) : "");
  const [classCode, setClassCode] = useState(initial?.classId ?? NO_CLASS);
  const [active, setActive] = useState(initial?.active ?? true);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const dir = lang === "ar" ? "rtl" : "ltr";

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    const piastres = parsePounds(foldDigits(price));
    const next: Record<string, string> = {};
    if (name.trim().length < 2) next["name"] = "Enter a name.";
    if (!(piastres > 0)) next["price"] = "Enter a price greater than zero.";
    setErrors(next);
    if (Object.keys(next).length) return;
    try {
      await save.mutateAsync({
        ...(initial ? { extraId: initial.id } : {}),
        kind,
        name: name.trim(),
        pricePiastres: piastres,
        classId:
          classCode === NO_CLASS ? null : (catalogData?.classByCode.get(classCode)?.id ?? null),
        active,
      });
      toast.success(t(initial ? "Item saved" : "Item added"), { description: name.trim() });
      onClose();
    } catch (err) {
      setError(t(errorMessage(err, "Could not save the item.")));
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent dir={dir} className="max-h-[92vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t(initial ? "Edit item" : "Add item")}</DialogTitle>
          <DialogDescription>{t("A price change applies to new charges only.")}</DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={submit} noValidate>
          <div className="space-y-1.5">
            <Label htmlFor="ext-kind">{t("Type")}</Label>
            <Select value={kind} onValueChange={(v) => setKind(v as ExtraKind)} dir={dir}>
              <SelectTrigger id="ext-kind" aria-label={t("Type")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {EXTRA_KINDS.map((k) => (
                  <SelectItem key={k} value={k}>
                    {t(extraKindLabel[k])}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid grid-cols-[minmax(0,1fr)_7.5rem] gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="ext-name">{t("Name")}</Label>
              <Input
                id="ext-name"
                value={name}
                maxLength={80}
                placeholder={t(
                  kind === "registration_fee" ? "Registration fee" : "e.g. Chapter 1 booklet",
                )}
                aria-invalid={!!errors["name"]}
                onChange={(e) => setName(e.target.value)}
              />
              {errors["name"] && <p className="text-xs text-destructive">{t(errors["name"])}</p>}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ext-price">{t("Price (EGP)")}</Label>
              <Input
                id="ext-price"
                dir="ltr"
                inputMode="decimal"
                value={price}
                aria-invalid={!!errors["price"]}
                onChange={(e) => setPrice(e.target.value.slice(0, 10))}
              />
              {errors["price"] && <p className="text-xs text-destructive">{t(errors["price"])}</p>}
            </div>
          </div>
          <MoreDetails defaultOpen={!!initial?.classId || initial?.active === false}>
            <div className="space-y-1.5">
              <Label htmlFor="ext-class">{t("For a class")}</Label>
              <Select value={classCode} onValueChange={setClassCode} dir={dir}>
                <SelectTrigger id="ext-class" aria-label={t("For a class")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_CLASS}>{t("Any class")}</SelectItem>
                  {classes.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      <bdi>{c.name}</bdi>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {initial && (
              <label className="flex min-h-11 items-center justify-between gap-3 text-sm">
                <span className="font-medium">{t("Still offered")}</span>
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
            <Button type="button" variant="outline" onClick={onClose}>
              {t("Cancel")}
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? t("Saving…") : t(initial ? "Save changes" : "Add item")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
