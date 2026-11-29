/**
 * The setup wizard's answers (centers.preset_billing / preset_pay) become the starting point of every new class
 * and teacher form. Amounts are left for the person to fill in: a preset picks the model, never a price.
 */
import type { BillingRule } from "@/lib/money-engine";
import type { BillingPreset, PayModel, PayPreset } from "@/lib/supabase/types";

export const BILLING_PRESETS: { v: BillingPreset; label: string; hint: string }[] = [
  { v: "per_session", label: "Per session", hint: "Each student pays for every class they attend" },
  { v: "monthly", label: "Monthly", hint: "A fixed fee every month" },
  { v: "package", label: "Package of sessions", hint: "They buy a number of sessions in advance" },
  { v: "term", label: "Term fee", hint: "One fee per term, paid in installments" },
];

export const PAY_PRESETS: { v: PayPreset; label: string; hint: string }[] = [
  { v: "percentage", label: "Percentage", hint: "A share of what their students pay" },
  {
    v: "per_present_student",
    label: "Per student",
    hint: "An amount for every student who attends",
  },
  { v: "per_session", label: "Per session", hint: "An amount for every class they teach" },
  {
    v: "room_rent",
    label: "Room rent",
    hint: "They keep the fees and pay the center rent per session",
  },
];

/** A new class's rule under the center's preset, with the price still to fill in (0). */
export function ruleForPreset(preset: BillingPreset | null | undefined): BillingRule {
  switch (preset) {
    case "per_session":
      return { kind: "per_session", rate: 0, chargeNoShow: false };
    case "package":
      return { kind: "package", sessions: 8, price: 0, countNoShow: true };
    case "term":
      return { kind: "term", price: 0, installments: 3 };
    default:
      return { kind: "monthly", fee: 0 };
  }
}

/** A new teacher's pay model under the center's preset. */
export const payModelForPreset = (preset: PayPreset | null | undefined): PayModel =>
  preset === "per_present_student"
    ? "per_student"
    : preset === "per_session"
      ? "per_session"
      : preset === "room_rent"
        ? "room_rent"
        : "percentage";
