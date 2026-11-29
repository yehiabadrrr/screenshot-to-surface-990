import { useMemo } from "react";
import { billedStudents, computeMetrics, periodFilter, teacherPayables } from "./money-engine";
import { useLedger } from "./ledger-store";

/** Every financial number on Overview and Finance comes from here. */
export function useFinance() {
  const { entries, filter, compare, months, branch, today, teachers, classes } = useLedger();
  return useMemo(() => {
    const current = computeMetrics(entries, filter);
    const previous = computeMetrics(entries, compare);
    // The trend chart shows the last six of the selectable months.
    const series = months.slice(-6).map((m) => {
      const f = periodFilter(m, branch, today);
      const x = computeMetrics(entries, f);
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
        students: billedStudents(entries, f),
        payables: teacherPayables(entries, f, teachers, classes),
      };
    });
    return {
      current,
      previous,
      series,
      payables: teacherPayables(entries, filter, teachers, classes),
      payablesPrev: teacherPayables(entries, compare, teachers, classes),
      students: billedStudents(entries, filter),
      studentsPrev: billedStudents(entries, compare),
    };
  }, [entries, filter, compare, months, branch, today, teachers, classes]);
}
