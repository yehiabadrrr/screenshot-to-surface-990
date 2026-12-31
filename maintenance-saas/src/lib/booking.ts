// Which visit slots are free. Pure rules, shared by the AI tools, the screens and the tests.
import { addDays, weekdayOf, type IsoDate } from './time';

export const BOOKING_HORIZON_DAYS = 30;

export interface Slot {
  date: IsoDate;
  time: string;
}
export const slotKey = (date: IsoDate, time: string): string => `${date} ${time}`;

export interface SlotRules {
  today: IsoDate;
  closedDays: number[];
  visitTimes: string[];
  perSlot: number;
  /** Booked visits per slotKey. */
  taken: Map<string, number>;
}

export type SlotProblem = 'past' | 'too_far' | 'closed_day' | 'not_a_visit_time' | 'full';

/** Customers book from tomorrow up to 30 days ahead. */
export function slotProblem(rules: SlotRules, date: IsoDate, time: string): SlotProblem | null {
  if (date <= rules.today) return 'past';
  if (date > addDays(rules.today, BOOKING_HORIZON_DAYS)) return 'too_far';
  if (rules.closedDays.includes(weekdayOf(date))) return 'closed_day';
  if (!rules.visitTimes.includes(time)) return 'not_a_visit_time';
  if ((rules.taken.get(slotKey(date, time)) ?? 0) >= rules.perSlot) return 'full';
  return null;
}

/** The next free slots, soonest first, optionally from a given day. */
export function freeSlots(rules: SlotRules, options: { from?: IsoDate | undefined; days?: number; limit?: number } = {}): Slot[] {
  const { from, days = 7, limit = 12 } = options;
  const start = from && from > rules.today ? from : addDays(rules.today, 1);
  const out: Slot[] = [];
  let openDays = 0;
  for (let date = start; openDays < days && out.length < limit && date <= addDays(rules.today, BOOKING_HORIZON_DAYS); date = addDays(date, 1)) {
    const free = [...rules.visitTimes].sort().filter((time) => !slotProblem(rules, date, time));
    if (free.length) openDays++;
    for (const time of free) if (out.length < limit) out.push({ date, time });
  }
  return out;
}
