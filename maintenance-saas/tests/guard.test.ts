import { describe, expect, it } from 'vitest';
import { checkReply, type GuardContext, type GuardProblem } from '../src/ai/guard';
import { maskText, unmaskReply } from '../src/ai/mask';

const base: GuardContext = {
  info: 'الزيارة: 400 جنيه\nتغيير 7 مراحل بـ 1,200 جنيه\nضمان شهر على الشغل، وبنرد خلال 48 ساعة.\nVisit times: 11 الصبح، 5 العصر. Closed days: الجمعة.',
  prices: [400, 1200],
  visitTimes: ['11:00', '17:00'],
  closedDays: [5],
  today: '2027-01-03',
  visit: null,
  previousVisit: null,
  effects: {},
};

const cases: [string, GuardProblem | null, Partial<GuardContext>?][] = [
  ['الزيارة بـ 400 جنيه', null],
  ['الزيارة بـ ٤٠٠ جنيه', null],
  ['السبع مراحل بـ 1,200 جنيه', null],
  ['الزيارة بـ 350 جنيه', 'money'],
  ['EGP 300 بس', 'money'],
  ['هنعملهالك بـ 300', 'number'],
  ['بنرد خلال 48 ساعة', null],
  ['نعدي عليك 9 يناير 2027 الساعة 5 العصر', null],
  ['ينفع الساعة 3؟', 'time'],
  ['ينفع 8 بالليل؟', 'time'],
  ['ينفع 11 الصبح أو 5 العصر', null],
  ['هنعملك خصم 10%', 'discount'],
  ['الزيارة ببلاش المرة دي', 'discount'],
  ['free visit', 'discount'],
  ['تمام اتحجز', 'claim'],
  ['تمام اتحجز', null, { visit: { date: '2027-01-09', time: '11:00' } }],
  ['لغينا الميعاد', 'claim'],
  ['اتلغى الميعاد', null, { effects: { cancelled: true } }],
  ['اتنقل الميعاد', 'claim'],
  ['اتحجز السبت 9 يناير. الجمعة أجازة', null, { effects: { booked: { date: '2027-01-09', time: '11:00' } } }],
  ['اتحجز الأحد الساعة 11', 'day', { effects: { booked: { date: '2027-01-09', time: '11:00' } } }],
  ['نقلتهالك من السبت للأحد', null, { effects: { moved: { date: '2027-01-10', time: '11:00' } }, previousVisit: { date: '2027-01-09', time: '11:00' } }],
  ['ولا يهمك، زميلنا هيرد عليك', null],
];

describe('the reply check', () => {
  it.each(cases)('%s → %s', (reply, problem, overrides) => {
    expect(checkReply(reply, { ...base, ...overrides })).toBe(problem);
  });
});

describe('masking', () => {
  it('hides phone numbers in any form and the customer name', () => {
    expect(maskText('رقمي 01012345678 أو +20 101 234 5678 أو ٠١٠١٢٣٤٥٦٧٨')).toBe('رقمي [رقم] أو [رقم] أو [رقم]');
    expect(maskText('أهلًا أحمد سمير، معاك النور', 'أحمد سمير')).toBe('أهلًا [اسم العميل]، معاك النور');
    expect(maskText('يا أحمد هنعدي', 'أحمد سمير', { firstName: true })).toBe('يا [اسم العميل] هنعدي');
    expect(maskText('تعدي علي يوم السبت', 'علي حسن')).toBe('تعدي علي يوم السبت');
    expect(maskText('السبت 11 أو 5', 'منى')).toBe('السبت 11 أو 5');
    expect(maskText('من غير اسم', 'من غير اسم')).toBe('من غير اسم');
  });

  it('puts the name back locally and drops masked numbers', () => {
    expect(unmaskReply('أيوه يا [اسم العميل]، تمام', 'منى')).toBe('أيوه يا منى، تمام');
    expect(unmaskReply('كلمنا على [رقم] .', 'منى')).toBe('كلمنا على.');
  });
});
