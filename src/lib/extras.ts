/**
 * Extras: booklets, handouts, exam and registration fees, charged to a student as one invoice of price × quantity
 * (charge_extra in SQL, chargeExtra in the money engine). Real centers keep them in the extras table; the Demo
 * Center and /demo use the sample list below.
 */
import type { ExtraKind, ExtraRow } from "@/lib/supabase/types";
import { pounds } from "@/lib/money";

export type ExtraItem = {
  id: string;
  kind: ExtraKind;
  name: string;
  /** Unit price, piastres. */
  price: number;
  /** Class code (C-101) when the item belongs to a class. */
  classId?: string | undefined;
  active: boolean;
};

export const EXTRA_KINDS: ExtraKind[] = ["booklet", "exam_fee", "registration_fee", "other"];
export const extraKindLabel: Record<ExtraKind, string> = {
  booklet: "Booklet or handout",
  exam_fee: "Exam fee",
  registration_fee: "Registration fee",
  other: "Other",
};

export const extraFromRow = (r: ExtraRow, classCode: (id: string) => string | undefined) => ({
  id: r.id,
  kind: r.kind,
  name: r.name,
  price: Number(r.price_piastres),
  classId: r.class_id ? classCode(r.class_id) : undefined,
  active: r.active,
});

/** Demo Center and /demo only. Names stay as entered (Arabic), like the sample data elsewhere. */
export const sampleExtras: ExtraItem[] = [
  {
    id: "X-1",
    kind: "registration_fee",
    name: "رسوم التسجيل",
    price: pounds(100),
    active: true,
  },
  {
    id: "X-2",
    kind: "booklet",
    name: "ملزمة الفيزيا",
    price: pounds(75),
    classId: "C-201",
    active: true,
  },
  { id: "X-3", kind: "exam_fee", name: "امتحان الشهر", price: pounds(50), active: true },
];

/** The center's registration fee, if it offers one (Add student ticks it by default). */
export const registrationFee = (items: ExtraItem[]) =>
  items.find((x) => x.active && x.kind === "registration_fee");
