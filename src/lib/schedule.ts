/** Class weekdays ("Sun · Tue") and business-date weekdays. */
export const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
export const classWeekdays = (days: string) =>
  days
    .split(" · ")
    .map((d) => WEEKDAYS.indexOf(d as (typeof WEEKDAYS)[number]))
    .filter((n) => n >= 0);
export const weekdayOf = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();
