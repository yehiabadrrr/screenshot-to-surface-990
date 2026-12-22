import { useMemo } from "react";
import { METHODS, periodFilter, type Metrics } from "./money-engine";
import { useLedger } from "./ledger-store";
import { usePayables, usePeriodFigures } from "./money/hooks";

const ZERO: Metrics & { billedStudents: number } = {
  billed: 0,
  discounts: 0,
  netBilled: 0,
  grossCollections: 0,
  refunds: 0,
  netCollections: 0,
  reversed: 0,
  reversedCount: 0,
  outstanding: 0,
  prepaid: 0,
  studentsOwing: 0,
  billedStudents: 0,
  byMethod: METHODS.map((method) => ({ method, amount: 0, count: 0 })),
  refundsByMethod: METHODS.map((method) => ({ method, amount: 0 })),
};

/**
 * Every financial number on Overview and Finance comes from here: the current period, the comparison period and
 * the six-month trend, in one database call for real centers (finance_summaries) and from the in-browser engine
 * in the demo. Teacher dues come from teacher_payables_monthly (the demo: teacher-pay-engine.ts). While loading, figures are zero and
 * `isPending` is true; `error` is set when they could not be loaded.
 */
export function useFinance() {
  const { filter, compare, months, branch, today } = useLedger();
  const seriesFilters = useMemo(
    () => months.slice(-6).map((m) => ({ m, f: periodFilter(m, branch, today) })),
    [months, branch, today],
  );
  const filters = useMemo(
    () => [filter, compare, ...seriesFilters.map((x) => x.f)],
    [filter, compare, seriesFilters],
  );
  const figures = usePeriodFigures(filters);
  const payables = usePayables(filters);
  return useMemo(() => {
    const at = (i: number) => figures.data?.[i] ?? ZERO;
    const pay = (i: number) => payables.data?.[i]?.total ?? 0;
    const current = at(0);
    const previous = at(1);
    // The trend chart shows the last six of the selectable months.
    const series = seriesFilters.map(({ m }, i) => {
      const x = at(i + 2);
      return {
        m,
        label: new Date(`${m}-15T00:00:00Z`).toLocaleDateString("en-GB", {
          month: "short",
          timeZone: "UTC",
        }),
        billed: x.billed,
        gross: x.grossCollections,
        net: x.netCollections,
        outstanding: x.outstanding,
        students: x.billedStudents,
        payables: pay(i + 2),
      };
    });
    return {
      current,
      previous,
      series,
      /** Teacher dues for the period's month: calculated, paid and remaining. */
      payables: pay(0),
      payablesPaid: payables.data?.[0]?.paid ?? 0,
      payablesRemaining: payables.data?.[0]?.remaining ?? 0,
      payablesPrev: pay(1),
      /** Payable per teacher id for the current period. */
      payablesByTeacher: payables.data?.[0]?.byTeacher ?? new Map<string, number>(),
      students: current.billedStudents,
      studentsPrev: previous.billedStudents,
      isPending: figures.isPending || payables.isPending,
      error: figures.error ?? payables.error,
      refetch: () => {
        figures.refetch();
        payables.refetch();
      },
    };
  }, [figures, payables, seriesFilters]);
}
