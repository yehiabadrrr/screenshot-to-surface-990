/** Shift close: cash counted by Egyptian note, in integer piastres (src/lib/money.ts). */
export const DENOMINATIONS = [200, 100, 50, 20, 10, 5] as const;
export type CashCounts = Partial<Record<(typeof DENOMINATIONS)[number] | number, number>>;

/** Counted cash in piastres. Negative or fractional counts count as nothing. */
export function countedPiastres(counts: CashCounts): number {
  return DENOMINATIONS.reduce((sum, note) => {
    const n = counts[note] ?? 0;
    return sum + (Number.isInteger(n) && n > 0 ? n * note * 100 : 0);
  }, 0);
}

/** Counted minus expected: negative means cash is short. */
export const cashDifference = (expected: number, counted: number) => counted - expected;
