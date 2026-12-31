// Business days are Africa/Cairo calendar days, written 'YYYY-MM-DD' (UTC midnight in arithmetic, so no
// time zone can shift them). The words and number forms follow the starter demo.
import { Core } from './engine';

export type IsoDate = string;

export const DAY_NAMES = ['الأحد', 'الاتنين', 'التلات', 'الأربع', 'الخميس', 'الجمعة', 'السبت'];
export const MONTH_NAMES = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

const DAY_MS = 864e5;
const cairoFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Africa/Cairo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export function cairoNow(now: Date = new Date()): { date: IsoDate; hour: number; minute: number } {
  const parts = Object.fromEntries(cairoFormat.formatToParts(now).map((p) => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour), minute: Number(parts.minute) };
}
export const cairoToday = (now?: Date): IsoDate => cairoNow(now).date;
/** The first instant of the current Cairo month, as a timestamp Postgres can compare. */
export const cairoMonthStart = (today: IsoDate): string => `${today.slice(0, 7)}-01 00:00:00 Africa/Cairo`;

export const isIsoDate = (value: unknown): value is IsoDate =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && fromMs(toMs(value)) === value;
export const toMs = (date: IsoDate): number => Date.parse(`${date}T00:00:00Z`);
export const fromMs = (ms: number): IsoDate => {
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
};
export const addDays = (date: IsoDate, days: number): IsoDate => fromMs(toMs(date) + days * DAY_MS);
export const addMonths = (date: IsoDate, months: number): IsoDate => fromMs(Core.addMonths(toMs(date), months));
export const daysBetween = (from: IsoDate, to: IsoDate): number => Math.round((toMs(to) - toMs(from)) / DAY_MS);
export const weekdayOf = (date: IsoDate): number => new Date(toMs(date)).getUTCDay();
export const dayName = (date: IsoDate): string => DAY_NAMES[weekdayOf(date)]!;
export const dayMonth = (date: IsoDate): string => `${Number(date.slice(8, 10))} ${MONTH_NAMES[Number(date.slice(5, 7)) - 1]}`;
export const dayMonthYear = (date: IsoDate): string => `${dayMonth(date)} ${date.slice(0, 4)}`;
export const longDay = (date: IsoDate): string => `${dayName(date)} ${dayMonth(date)}`;

/** '17:00' -> '5 العصر' */
export function timeLabel(time: string): string {
  const [h = 0, m = 0] = time.split(':').map(Number);
  const period = h < 4 ? 'بالليل' : h < 12 ? 'الصبح' : h < 15 ? 'الضهر' : h < 18 ? 'العصر' : h < 20 ? 'المغرب' : 'بالليل';
  const hour = h % 12 || 12;
  const minutes = m === 0 ? '' : m === 30 ? ' ونص' : `:${String(m).padStart(2, '0')}`;
  return `${hour}${minutes} ${period}`;
}

export const num = (n: number): string => Math.round(n).toLocaleString('en-US');

/** Arabic counting forms: one, two, 3-10, and 11 or more. */
export const many = (n: number, one: string, two: string, few: string, lots: string): string =>
  n === 1 ? one : n === 2 ? two : n >= 3 && n <= 10 ? `${num(n)} ${few}` : `${num(n)} ${lots}`;

export const clientsCount = (n: number): string => many(n, 'عميل واحد', 'عميلين', 'عملاء', 'عميل');

/** "لعميل واحد", "لـ8 عملاء": the joining stroke belongs only in front of a number. */
export const forClients = (n: number): string => `${n < 3 ? 'ل' : 'لـ'}${clientsCount(n)}`;

/** "5 أيام", "شهرين" ... as in the starter demo; 'النهارده' when not late. */
export const ago = (days: number): string =>
  days <= 0
    ? 'النهارده'
    : days < 30
      ? many(days, 'يوم', 'يومين', 'أيام', 'يوم')
      : many(Math.floor(days / 30.4) || 1, 'شهر', 'شهرين', 'شهور', 'شهر');
