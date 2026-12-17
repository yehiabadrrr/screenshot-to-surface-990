import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CloudOff, Loader2, MessageCircle } from "lucide-react";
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
import { Textarea } from "@/components/ui/textarea";
import { useDevice } from "@/components/app/device-gate";
import { useCenter } from "@/lib/center-context";
import { useI18n } from "@/lib/i18n";
import { formatMoney } from "@/lib/format";
import { foldDigits, waLink } from "@/lib/phone";
import { useSaveQueue } from "@/lib/money/save-queue";
import { errorMessage } from "@/lib/students/queries";
import { closeMyShift, getMyShift, getOwnerContact } from "@/lib/api/door";
import { DENOMINATIONS, cashDifference, countedPiastres, type CashCounts } from "@/lib/door/cash";
import type { DoorState } from "@/lib/door/hooks";
import type { ShiftSummary } from "@/lib/door/model";

/**
 * Shift close: count the drawer by note, see expected against counted, explain any difference, then send the
 * owner a WhatsApp summary. Refused while anything collected on this device has not reached the database
 * (owner's change 5): the expected cash would be wrong.
 */
export function ShiftClose({ door, onClose }: { door: DoorState; onClose: () => void }) {
  const { t, lang } = useI18n();
  const { center, user } = useCenter();
  const device = useDevice();
  const person = device?.person.name ?? user.name;
  const queue = useSaveQueue();
  const qc = useQueryClient();
  const unsynced = door.outbox.length + queue.jobs.length;
  const remote = !door.local;
  const shift = useQuery({
    queryKey: ["door-shift", center.id, person],
    queryFn: () => getMyShift({ data: { centerId: center.id } }),
    enabled: remote,
  });
  const owner = useQuery({
    queryKey: ["owner-contact", center.id],
    queryFn: () => getOwnerContact({ data: { centerId: center.id } }),
    enabled: remote,
    staleTime: 10 * 60_000,
  });
  // The Demo Center has no shifts: today's door payments stand in for one.
  const local = useMemo<ShiftSummary | null>(() => {
    if (remote || !door.model) return null;
    const byMethod: Record<string, number> = {};
    let n = 0;
    for (const list of door.model.paid.values())
      for (const p of list) {
        byMethod[p.method] = (byMethod[p.method] ?? 0) + Number(p.amount_piastres);
        n++;
      }
    return {
      shift_id: "demo",
      opened_at: "",
      closed_at: null,
      expected_cash_piastres: byMethod["cash"] ?? 0,
      by_method: byMethod,
      payments: n,
    };
  }, [remote, door.model]);
  const summary = remote ? shift.data : local;

  const [counts, setCounts] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [closed, setClosed] = useState<string | null>(null);
  const parsed: CashCounts = Object.fromEntries(
    DENOMINATIONS.map((d) => [d, Number(foldDigits(counts[d] ?? "").replace(/\D/g, "") || 0)]),
  );
  const counted = countedPiastres(parsed);
  const expected = summary?.expected_cash_piastres ?? 0;
  const diff = cashDifference(expected, counted);
  const money = (p: number) => formatMoney(p, lang);

  const message = () =>
    [
      t("Shift closed — {center}", { center: center.name }),
      person,
      t("Expected cash: {amount}", { amount: money(expected) }),
      t("Counted: {amount}", { amount: money(counted) }),
      t("Difference: {amount}", { amount: formatMoney(diff, lang, true) }),
      ...Object.entries(summary?.by_method ?? {})
        .filter(([m]) => m !== "cash")
        .map(
          ([m, v]) =>
            `${t(m === "instapay" ? "InstaPay" : m === "wallet" ? "Wallet" : m)}: ${money(v)}`,
        ),
      t("Payments: {n}", { n: summary?.payments ?? 0 }),
      ...(note.trim() ? [t("Note: {note}", { note: note.trim() })] : []),
    ].join("\n");

  const close = async () => {
    if (!summary || unsynced) return;
    if (diff !== 0 && !note.trim()) {
      toast.error(t("Explain the difference in the note."));
      return;
    }
    setSaving(true);
    try {
      if (remote)
        await closeMyShift({
          data: {
            shiftId: summary.shift_id,
            counts: Object.fromEntries(
              DENOMINATIONS.map((d) => [String(d), parsed[d] ?? 0]),
            ) as Record<"200" | "100" | "50" | "20" | "10" | "5", number>,
            note: note.trim() || null,
          },
        });
      const text = message();
      setClosed(text);
      void qc.invalidateQueries({ queryKey: ["door-shift", center.id] });
      window.open(waLink(owner.data?.phone ?? null, text), "_blank");
    } catch (e) {
      toast.error(t(errorMessage(e, "Could not close the shift.")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] max-w-md overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("Close shift")}</DialogTitle>
          <DialogDescription>{t("Count the cash in the drawer by note.")}</DialogDescription>
        </DialogHeader>
        {closed ? (
          <div className="flex flex-col gap-3">
            <p dir="auto" className="whitespace-pre-wrap rounded-lg bg-muted p-3 text-ui">
              {closed}
            </p>
            <Button asChild size="lg" className="h-12 text-base">
              <a href={waLink(owner.data?.phone ?? null, closed)} target="_blank" rel="noreferrer">
                <MessageCircle /> {t("Send to the owner on WhatsApp")}
              </a>
            </Button>
          </div>
        ) : unsynced > 0 ? (
          <p className="flex items-start gap-2 rounded-lg bg-warning-soft p-3 text-ui">
            <CloudOff className="mt-0.5 size-4 shrink-0" />
            {t(
              "{n} payments or check-ins are not synced yet. Close the shift once they are saved.",
              { n: unsynced },
            )}
          </p>
        ) : remote && shift.isPending ? (
          <Loader2 className="mx-auto size-6 animate-spin text-muted-foreground" />
        ) : !summary ? (
          <p className="text-ui text-muted-foreground">
            {shift.error
              ? t(errorMessage(shift.error, "Could not load your shift."))
              : t("You have no open shift. Nothing was collected yet.")}
          </p>
        ) : (
          <div className="flex flex-col gap-3">
            <div className="grid grid-cols-2 gap-2">
              {DENOMINATIONS.map((d) => (
                <div key={d} className="flex items-center gap-2">
                  <Label htmlFor={`note-${d}`} className="num w-14 shrink-0 text-ui font-semibold">
                    {d} ×
                  </Label>
                  <Input
                    id={`note-${d}`}
                    inputMode="numeric"
                    value={counts[d] ?? ""}
                    onChange={(e) => setCounts((c) => ({ ...c, [d]: e.target.value }))}
                    className="num h-11"
                    placeholder="0"
                  />
                </div>
              ))}
            </div>
            <dl className="grid grid-cols-3 gap-2 rounded-lg bg-muted p-3 text-center">
              <div>
                <dt className="text-meta text-muted-foreground">{t("Expected")}</dt>
                <dd className="num font-semibold">{money(expected)}</dd>
              </div>
              <div>
                <dt className="text-meta text-muted-foreground">{t("Counted")}</dt>
                <dd className="num font-semibold">{money(counted)}</dd>
              </div>
              <div>
                <dt className="text-meta text-muted-foreground">{t("Difference")}</dt>
                <dd
                  className={
                    diff === 0
                      ? "num font-semibold text-positive"
                      : "num font-semibold text-destructive"
                  }
                >
                  {formatMoney(diff, lang, true)}
                </dd>
              </div>
            </dl>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="shift-note">
                {diff === 0 ? t("Note (optional)") : t("Note (required: explain the difference)")}
              </Label>
              <Textarea
                id="shift-note"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                maxLength={300}
                rows={2}
              />
            </div>
            <Button
              size="lg"
              className="h-12 text-base"
              disabled={saving || (diff !== 0 && !note.trim())}
              onClick={() => void close()}
            >
              {saving && <Loader2 className="animate-spin" />}
              {t("Close shift and send summary")}
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
