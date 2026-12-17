/** Class weekdays ("Sun · Tue") and business-date weekdays. */
export const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
export const classWeekdays = (days: string) =>
  days
    .split(" · ")
    .map((d) => WEEKDAYS.indexOf(d as (typeof WEEKDAYS)[number]))
    .filter((n) => n >= 0);
export const weekdayOf = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();

/** One of today's sessions, as Door Mode sees it. `start` is "HH:MM" (Cairo), `minutes` its length. */
export type TodaySession = {
  id: string;
  classCode: string;
  branch: string;
  start: string;
  minutes: number;
};

const minutesOf = (hhmm: string) => {
  const [h = 0, m = 0] = hhmm.split(":").map(Number);
  return h * 60 + m;
};

/** Door Mode opens on the session starting now: from 30 minutes before its start to its end. */
export const DOOR_LEAD_MINUTES = 30;

/**
 * Today's sessions that are open at the door now (several when they overlap, earliest first) in the branch
 * ("all" for every branch), and otherwise the next one today.
 */
export function sessionsNow(today: TodaySession[], nowMinutes: number, branch: string | "all") {
  const here = today
    .filter((s) => branch === "all" || s.branch === branch)
    .map((s, i) => ({
      s,
      i,
      from: minutesOf(s.start) - DOOR_LEAD_MINUTES,
      to: minutesOf(s.start) + s.minutes,
    }))
    .sort((a, b) => a.from - b.from || a.i - b.i);
  const current = here.filter((x) => nowMinutes >= x.from && nowMinutes < x.to).map((x) => x.s);
  const next = current.length ? undefined : here.find((x) => x.from > nowMinutes)?.s;
  return { current, next };
}
