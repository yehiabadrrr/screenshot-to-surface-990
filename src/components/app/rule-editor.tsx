import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { termSchedule, type BillingRule } from "@/lib/money-engine";
import { useI18n } from "@/lib/i18n";
import { parsePounds, poundsText } from "@/lib/money";
import { foldDigits } from "@/lib/phone";
import { formatMoney } from "@/lib/format";
import { fmtNum } from "@/lib/l10n";

const RULE_KINDS: { v: BillingRule["kind"]; label: string }[] = [
  { v: "per_session", label: "Per attended session" },
  { v: "monthly", label: "Monthly fee" },
  { v: "package", label: "Session package" },
  { v: "term", label: "Term fee in installments" },
];

/** Whole pounds typed (Arabic digits allowed) → piastres; empty → 0. */
const money = (s: string) => parsePounds(foldDigits(s).replace(/\D/g, ""));
const count = (s: string) => Number(foldDigits(s).replace(/\D/g, "")) || 0;
const shown = (piastres: number) => (piastres ? poundsText(piastres) : "");

/** Billing rule of a class (or a per-student override): the model and its price. */
export function RuleEditor({
  value,
  onChange,
  fallbackFee,
  idPrefix = "rule",
}: {
  value: BillingRule;
  onChange: (r: BillingRule) => void;
  /** The price carried over when the model changes (piastres). */
  fallbackFee: number;
  idPrefix?: string;
}) {
  const { t, lang } = useI18n();
  const dir = lang === "ar" ? "rtl" : "ltr";
  const price =
    value.kind === "monthly" ? value.fee : value.kind === "per_session" ? value.rate : value.price;
  const setKind = (k: string) => {
    const carry = price || fallbackFee;
    if (k === "monthly") onChange({ kind: "monthly", fee: carry });
    if (k === "per_session") onChange({ kind: "per_session", rate: carry, chargeNoShow: false });
    if (k === "package")
      onChange({ kind: "package", sessions: 8, price: carry, countNoShow: true });
    if (k === "term") onChange({ kind: "term", price: carry, installments: 3 });
  };
  const priceLabel =
    value.kind === "monthly"
      ? "Monthly fee (EGP)"
      : value.kind === "per_session"
        ? "Rate per session (EGP)"
        : value.kind === "package"
          ? "Package price (EGP)"
          : "Term fee (EGP)";
  const setPrice = (p: number) =>
    onChange(
      value.kind === "monthly"
        ? { ...value, fee: p }
        : value.kind === "per_session"
          ? { ...value, rate: p }
          : { ...value, price: p },
    );
  const schedule =
    value.kind === "term" && value.price > 0 ? termSchedule(value, "2000-01-01") : [];
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="space-y-1.5 sm:col-span-2">
        <Label htmlFor={`${idPrefix}-kind`}>{t("How students pay")}</Label>
        <Select value={value.kind} onValueChange={setKind} dir={dir}>
          <SelectTrigger id={`${idPrefix}-kind`} aria-label={t("How students pay")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {RULE_KINDS.map((k) => (
              <SelectItem key={k.v} value={k.v}>
                {t(k.label)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${idPrefix}-price`}>{t(priceLabel)}</Label>
        <Input
          id={`${idPrefix}-price`}
          dir="ltr"
          inputMode="numeric"
          value={shown(price)}
          onChange={(e) => setPrice(money(e.target.value))}
        />
      </div>
      {value.kind === "package" && (
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-sessions`}>{t("Sessions in package")}</Label>
          <Input
            id={`${idPrefix}-sessions`}
            dir="ltr"
            inputMode="numeric"
            value={value.sessions || ""}
            onChange={(e) => onChange({ ...value, sessions: Math.min(200, count(e.target.value)) })}
          />
        </div>
      )}
      {value.kind === "term" && (
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-inst`}>{t("Installments (1–12)")}</Label>
          <Input
            id={`${idPrefix}-inst`}
            dir="ltr"
            inputMode="numeric"
            value={value.installments || ""}
            onChange={(e) =>
              onChange({ ...value, installments: Math.min(12, count(e.target.value)) })
            }
          />
        </div>
      )}
      {value.kind === "per_session" && (
        <label className="flex min-h-11 items-center gap-2 text-sm sm:self-end">
          <Checkbox
            checked={value.chargeNoShow}
            onCheckedChange={(c) => onChange({ ...value, chargeNoShow: c === true })}
          />
          {t("Charge unexcused absences")}
        </label>
      )}
      {value.kind === "package" && (
        <label className="flex min-h-11 items-center gap-2 text-sm sm:col-span-2">
          <Checkbox
            checked={value.countNoShow}
            onCheckedChange={(c) => onChange({ ...value, countNoShow: c === true })}
          />
          {t("Unexcused absence uses a session")}
        </label>
      )}
      {schedule.length > 1 && (
        <p className="text-xs text-muted-foreground sm:col-span-2">
          {t(
            "{n} installments of {amount}, one a month from the day the student joins. Each is charged when it falls due.",
            {
              n: fmtNum(schedule.length, lang),
              amount: formatMoney(schedule[0]!.amount, lang),
            },
          )}
        </p>
      )}
    </div>
  );
}

export const ruleIsValid = (r: BillingRule) =>
  r.kind === "monthly"
    ? r.fee > 0
    : r.kind === "per_session"
      ? r.rate > 0
      : r.kind === "term"
        ? r.price > 0 && r.installments >= 1 && r.installments <= 12
        : r.sessions > 0 && r.price > 0;
