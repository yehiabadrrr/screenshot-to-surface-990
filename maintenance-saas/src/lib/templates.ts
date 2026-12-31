// Message wording. The stop line is added by code to every first and follow-up message, so no edit to the
// wording can remove it.
import { NO_NAME } from './engine';
import { ago, dayName, type IsoDate, daysBetween } from './time';

export const STOP_LINE = 'لو مش عايز رسايل اكتب «إيقاف».';
export const STOP_CONFIRMATION = 'تمام، مش هنبعتلك تاني.';
export const COLLEAGUE_REPLY = 'زميلنا هيرد عليك في أقرب وقت.';
export const VOICE_REPLY = 'معلش، مش بقدر أسمع الرسايل الصوتية. ممكن تكتبلي؟ وزميلنا كمان هيرد عليك.';
export const MEDIA_REPLY = 'وصلتنا، وزميلنا هيشوفها ويرد عليك.';

export interface MessageValues {
  name: string;
  company: string;
  dueDate: IsoDate;
  today: IsoDate;
  /** The first day with a free visit slot, offered in the message. */
  offerDate: IsoDate | null;
}

export function renderTemplate(template: string, values: MessageValues): string {
  const name = values.name === NO_NAME ? '' : values.name;
  return template
    .replaceAll('{الاسم}', name)
    .replaceAll('{الشركة}', values.company)
    .replaceAll('{المدة}', ago(daysBetween(values.dueDate, values.today)))
    .replaceAll('{اليوم}', values.offerDate ? dayName(values.offerDate) : 'في أقرب يوم')
    .replace(/ +([،,؟?.!])/g, '$1')
    .replace(/ {2,}/g, ' ')
    .trim();
}

/** The full text of a first or follow-up message. */
export const outreachText = (template: string, values: MessageValues): string =>
  `${renderTemplate(template, values)}\n${STOP_LINE}`;
