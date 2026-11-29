import { useEffect, useMemo, useState } from "react";
import { sessionIdFor } from "./money-engine";
import { classWeekdays, weekdayOf } from "./schedule";
import { useLedger } from "./ledger-store";
import { attendanceLabel, cairoNow, classStartMinutes } from "./overview-display";
import { useOwing, usePackageLeft, useSessions } from "./money/hooks";

/** Current time, set after mount (so SSR and hydration agree) and refreshed every minute. */
export function useNow() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const id = window.setInterval(() => setNow(new Date()), 60000);
    return () => window.clearInterval(id);
  }, []);
  return now;
}

export const LOW_PACKAGE_THRESHOLD = 1;
/** Students who owe, largest first, listed by the overview, header and communications. */
const OWING_LIST = 200;

/**
 * Items that need someone's attention. Shared by the header notifications, the Overview and Communications so
 * they always list the same things. Money and attendance come from the data hooks (the database for real
 * centers, the in-browser engine in the demo); this file only selects and counts.
 */
export function useAttention() {
  const { students, classes, filter, branch, ruleFor, today: storeToday } = useLedger();
  const now = useNow();
  const day = useSessions({ from: storeToday, to: storeToday });
  const inBranch = (b: string) => branch === "all" || b === branch;
  const packageEnrollments = useMemo(
    () =>
      students.flatMap((s) =>
        s.status === "Active" && (branch === "all" || s.branch === branch)
          ? s.classIds
              .filter((cid) => ruleFor(s.id, cid).rule.kind === "package")
              .map((cid) => [s.id, cid] as const)
          : [],
      ),
    [students, branch, ruleFor],
  );
  const packages = usePackageLeft([...new Set(packageEnrollments.map(([s]) => s))]);
  const owing = useOwing({ asOf: filter.to, branch: filter.branch, limit: OWING_LIST });
  const sessions = day.data?.sessions;
  return useMemo(() => {
    const clock = now ? cairoNow(now) : null;
    const today = clock?.date ?? "";

    const todaysClasses = today
      ? classes
          .filter((c) => inBranch(c.branch) && classWeekdays(c.days).includes(weekdayOf(today)))
          .sort((a, b) => classStartMinutes(a.time) - classStartMinutes(b.time))
      : [];
    /** Classes that have started today and are not finalized yet. */
    const unfinalized = clock
      ? todaysClasses.filter(
          (c) =>
            classStartMinutes(c.time) <= clock.minutes &&
            attendanceLabel(sessions?.[sessionIdFor(c.id, today)]) !== "Finalized",
        )
      : [];

    const lowPackages: { studentId: string; classId: string; remaining: number }[] = [];
    if (packages.data)
      for (const [studentId, classId] of packageEnrollments) {
        const remaining = packages.data.get(`${studentId}|${classId}`) ?? 0;
        if (remaining <= LOW_PACKAGE_THRESHOLD) lowPackages.push({ studentId, classId, remaining });
      }
    lowPackages.sort((a, b) => a.remaining - b.remaining);

    const owingRows = owing.data?.rows ?? [];
    const owingCount = owing.data?.total ?? 0;
    const count = unfinalized.length + lowPackages.length + (owingCount > 0 ? 1 : 0);
    return {
      ready: !!clock,
      today,
      todaysClasses,
      unfinalized,
      lowPackages,
      /** The largest balances owed (at most 200), [student code, piastres]. */
      owing: owingRows,
      /** How many students owe, as of the period's end. */
      owingCount,
      count,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [students, classes, sessions, packages.data, owing.data, packageEnrollments, branch, now]);
}
