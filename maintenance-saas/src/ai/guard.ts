// A last check of the assistant's reply before it is sent, so a made-up price, discount, time or "booked"
// never reaches a customer. A failed check sends a safe reply and tells the owner.
import { weekdayOf, type IsoDate } from '../lib/time';
import type { ToolEffects } from './tools';

export interface GuardContext {
  /** Everything the company wrote: prices, answers, notes, visit times. */
  info: string;
  prices: number[];
  visitTimes: string[];
  closedDays: number[];
  today: IsoDate;
  /** The customer's booked visit after this turn, and before it. */
  visit: { date: IsoDate; time: string } | null;
  previousVisit: { date: IsoDate; time: string } | null;
  effects: ToolEffects;
}

export type GuardProblem = 'discount' | 'money' | 'number' | 'time' | 'claim' | 'day';

const western = (text: string) =>
  text
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0));

const numbersIn = (text: string): number[] => [...western(text).matchAll(/\d+(?:[.,]\d+)*/g)].map((m) => Number(m[0].replace(/,/g, '')));

const DISCOUNT = [/خصم|خصومات/, /تخفيض/, /مجان|ببلاش/, /هدي[ةه]|هدايا/, /عرض خاص|عروض/, /discount/i, /\bfree\b/i];
const MONEY = /(\d+(?:[.,]\d+)*)\s*(?:جنيه|جنيها|ج\.م|ج(?![\p{L}])|le\b|egp|pounds?)|(?:egp|le)\s*(\d+(?:[.,]\d+)*)/giu;
const CLOCK = /(?:الساع[ةه]\s*)(\d{1,2})(?::\d{2})?|(\d{1,2})(?::\d{2})?\s*(?:الصبح|صباحا|صباحًا|الضهر|الظهر|العصر|المغرب|بالليل|مساء|am\b|pm\b)/giu;
const DATE_WORDS = /\d{4}-\d{2}-\d{2}|\d{1,2}\s*(?:\/\s*\d{1,2}|يناير|فبراير|مارس|أبريل|ابريل|مايو|يونيو|يوليو|أغسطس|اغسطس|سبتمبر|أكتوبر|اكتوبر|نوفمبر|ديسمبر)/g;
const BOOKED_CLAIM = /اتحجز|حجزت(?:لك|هالك)?(?![\p{L}])|حجزنا|تم الحجز|اتأكد الحجز|ميعادك اتحدد/u;
const MOVED_CLAIM = /اتنقل|نقلت(?:لك|هالك)?(?![\p{L}])|نقلنا|غيرنا الميعاد|اتغير الميعاد|غيرتلك/u;
const CANCEL_CLAIM = /اتلغ[يى]|لغينا|لغيت(?:لك|هالك)?(?![\p{L}])|تم الإلغاء|تم الغاء/u;
const DAYS: [RegExp, number][] = [
  [/الأحد|الاحد|(?<![\p{L}])الحد(?![\p{L}])/u, 0],
  [/الاتنين|الإتنين|الإثنين|الاثنين/, 1],
  [/التلات|التلاتاء|الثلاثاء/, 2],
  [/الأربع|الاربع/, 3],
  [/الخميس/, 4],
  [/الجمع[ةه]/, 5],
  [/السبت/, 6],
];

export function checkReply(reply: string, context: GuardContext): GuardProblem | null {
  const text = western(reply);
  const info = western(context.info);
  if (DISCOUNT.some((word) => word.test(text) && !word.test(info))) return 'discount';

  const year = Number(context.today.slice(0, 4));
  const known = new Set([...context.prices, ...numbersIn(info), year, year + 1]);
  for (const match of text.matchAll(MONEY)) {
    if (!known.has(Number((match[1] ?? match[2] ?? '').replace(/,/g, '')))) return 'money';
  }
  const rest = text.replace(DATE_WORDS, ' ').replace(CLOCK, ' ');
  if (numbersIn(rest).some((n) => n > 31 && !known.has(n))) return 'number';

  const hours = new Set(context.visitTimes.map((t) => Number(t.slice(0, 2)) % 12 || 12));
  for (const n of numbersIn(info)) if (n >= 1 && n <= 12) hours.add(n);
  for (const match of text.matchAll(CLOCK)) {
    const hour = Number(match[1] ?? match[2]) % 12 || 12;
    if (!hours.has(hour)) return 'time';
  }

  const { effects, visit } = context;
  if (BOOKED_CLAIM.test(text) && !(effects.booked || effects.moved || visit)) return 'claim';
  if (MOVED_CLAIM.test(text) && !(effects.moved || effects.booked)) return 'claim';
  if (CANCEL_CLAIM.test(text) && !effects.cancelled) return 'claim';

  const changed = effects.booked ?? effects.moved;
  if (changed) {
    const allowed = new Set([weekdayOf(changed.date), ...context.closedDays]);
    if (context.previousVisit) allowed.add(weekdayOf(context.previousVisit.date));
    if (DAYS.some(([word, day]) => word.test(text) && !allowed.has(day))) return 'day';
  }
  return null;
}
