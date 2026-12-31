// Everything that changes from one industry to the next lives here, following the starter kit's settings
// pattern.
// A new industry is a new entry: words, cycle, messages, price and common questions. No code changes, and no
// `if industry ===` anywhere.

export interface Industry {
  label: string;
  /** Shown in the header: an SVG path on a 56x56 circle. */
  icon: string;
  /** What gets done at a visit, as the customer would say it. */
  service: string;
  /** Headline words for the overdue count. */
  late: string;
  /** One English line that tells the AI what the business is. */
  about: string;
  cycleMonths: number;
  priceLabel: string;
  /** Only a placeholder in the settings form. The AI never quotes a price the owner has not saved. */
  priceExample: number;
  firstMessage: string;
  followUp: string;
  /** How the company phrases a price answer (a style example for the AI). */
  priceReply: string;
  /** Common questions. The owner writes the answers in settings; the AI only uses those answers. */
  questions: string[];
}

export const INDUSTRIES: Record<string, Industry> = {
  filters: {
    label: 'فلاتر مياه',
    icon: 'M28 11C34 20 40 27 40 34A12 12 0 0 1 16 34C16 27 22 20 28 11Z',
    service: 'تغيير شمعات الفلتر',
    late: 'فات ميعاد تغيير الشمع',
    about: 'a home water-filter maintenance company. A visit changes the filter cartridges and checks the filter.',
    cycleMonths: 3,
    priceLabel: 'الزيارة',
    priceExample: 400,
    firstMessage: 'أهلًا {الاسم}، معاك {الشركة}. شمعات الفلتر ميعادها جه من {المدة}. نعدّي عليك {اليوم}؟',
    followUp: 'أهلًا {الاسم}، معاك {الشركة}. لسه ميعاد تغيير شمعات الفلتر مستني. تحب نعدّي عليك {اليوم}؟',
    priceReply: 'الزيارة بـ {السعر} جنيه، والفني بيراجع الفلتر كله وهو عندك.',
    questions: [
      'المية طعمها متغيّر، ليه؟',
      'الشمع بيتغيّر كل قد إيه؟',
      'الزيارة بتاخد وقت قد إيه؟',
      'في ضمان على الشغل؟',
      'بتغطّوا مناطق إيه؟',
      'الدفع إزاي؟',
    ],
  },
  ac: {
    label: 'تكييفات',
    icon: 'M26 10h4v10l6-6 3 3-9 9v4h4l9-9 3 3-6 6h10v4H40l6 6-3 3-9-9h-4v4l9 9-3 3-6-6v10h-4V36l-6 6-3-3 9-9v-4h-4l-9 9-3-3 6-6H6v-4h10l-6-6 3-3 9 9h4v-4l-9-9 3-3 6 6Z',
    service: 'غسيل التكييف',
    late: 'فات ميعاد غسيل التكييف',
    about: 'an air-conditioner maintenance company. A visit washes and checks the air conditioner.',
    cycleMonths: 6,
    priceLabel: 'غسيل الجهاز',
    priceExample: 350,
    firstMessage: 'أهلًا {الاسم}، معاك {الشركة}. غسيل التكييف ميعاده جه من {المدة}. نعدّي عليك {اليوم}؟',
    followUp: 'أهلًا {الاسم}، معاك {الشركة}. لسه ميعاد غسيل التكييف مستني. تحب نعدّي عليك {اليوم}؟',
    priceReply: 'الغسيل بـ {السعر} جنيه للجهاز.',
    questions: ['التكييف بينقّط، ده من إيه؟', 'الغسيل بياخد وقت قد إيه؟', 'بتشحنوا فريون؟', 'في ضمان على الشغل؟', 'بتغطّوا مناطق إيه؟', 'الدفع إزاي؟'],
  },
  pest: {
    label: 'مكافحة حشرات',
    icon: 'M28 12a7 7 0 0 1 7 7v1l6-5 3 3-7 6v4h9v4h-9v3l7 6-3 3-6-5a9 9 0 0 1-14 0l-6 5-3-3 7-6v-3h-9v-4h9v-4l-7-6 3-3 6 5v-1a7 7 0 0 1 7-7Z',
    service: 'الرش الدوري',
    late: 'فات ميعاد الرش',
    about: 'a pest-control company. A visit sprays the home against insects.',
    cycleMonths: 3,
    priceLabel: 'رش الشقة',
    priceExample: 500,
    firstMessage: 'أهلًا {الاسم}، معاك {الشركة}. ميعاد الرش الدوري جه من {المدة}. نعدّي عليك {اليوم}؟',
    followUp: 'أهلًا {الاسم}، معاك {الشركة}. لسه ميعاد الرش الدوري مستني. تحب نعدّي عليك {اليوم}؟',
    priceReply: 'الرش بـ {السعر} جنيه للشقة.',
    questions: ['الريحة بتقعد قد إيه؟', 'المبيدات آمنة على الأطفال؟', 'لازم نسيب البيت؟', 'في ضمان على الشغل؟', 'بتغطّوا مناطق إيه؟', 'الدفع إزاي؟'],
  },
};

export function industryOf(id: string): Industry {
  const entry = INDUSTRIES[id];
  if (!entry) throw new Error('unknown industry');
  return entry;
}
