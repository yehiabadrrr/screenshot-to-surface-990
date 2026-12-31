// Free-slot rules, Cairo days and Arabic wording of times.
import { describe, expect, it } from 'vitest';
import { freeSlots, slotKey, slotProblem, type SlotRules } from '../src/lib/booking';
import { readSettings } from '../src/lib/company-settings';
import { outreachText, STOP_LINE } from '../src/lib/templates';
import { ago, addMonths, cairoMonthStart, cairoToday, isIsoDate, longDay, timeLabel } from '../src/lib/time';

const rules: SlotRules = { today: '2027-01-03', closedDays: [5], visitTimes: ['17:00', '11:00'], perSlot: 2, taken: new Map() };

describe('visit slots', () => {
  it('offers free times from tomorrow, soonest first, never on the closed day', () => {
    const slots = freeSlots(rules, { limit: 20, days: 6 });
    expect(slots[0]).toEqual({ date: '2027-01-04', time: '11:00' });
    expect(slots.some((s) => s.date === '2027-01-08')).toBe(false);
    expect(slots.map((s) => s.date)).not.toContain('2027-01-03');
  });

  it('refuses past, too far, closed, unknown and full times', () => {
    const full = { ...rules, taken: new Map([[slotKey('2027-01-09', '11:00'), 2]]) };
    expect(slotProblem(full, '2027-01-03', '11:00')).toBe('past');
    expect(slotProblem(full, '2027-03-01', '11:00')).toBe('too_far');
    expect(slotProblem(full, '2027-01-08', '11:00')).toBe('closed_day');
    expect(slotProblem(full, '2027-01-09', '12:00')).toBe('not_a_visit_time');
    expect(slotProblem(full, '2027-01-09', '11:00')).toBe('full');
    expect(slotProblem(full, '2027-01-09', '17:00')).toBeNull();
    expect(freeSlots(full, { from: '2027-01-09', limit: 1 })).toEqual([{ date: '2027-01-09', time: '17:00' }]);
  });
});

describe('Cairo dates and words', () => {
  it('uses the calendar day in Cairo, not in UTC', () => {
    expect(cairoToday(new Date('2027-01-03T22:30:00Z'))).toBe('2027-01-04');
    expect(cairoToday(new Date('2027-07-03T21:30:00Z'))).toBe('2027-07-04'); // summer time
    expect(cairoMonthStart('2027-01-15')).toBe('2027-01-01 00:00:00 Africa/Cairo');
  });

  it('formats days and times the way the demo does', () => {
    expect(longDay('2027-01-09')).toBe('السبت 9 يناير');
    expect(timeLabel('11:00')).toBe('11 الصبح');
    expect(timeLabel('17:30')).toBe('5 ونص العصر');
    expect(ago(1)).toBe('يوم');
    expect(ago(12)).toBe('12 يوم');
    expect(ago(62)).toBe('شهرين');
    expect(addMonths('2027-01-31', 1)).toBe('2027-02-28');
    expect(isIsoDate('2027-02-30')).toBe(false);
  });
});

describe('messages and settings', () => {
  it('always adds the stop line, and requires the company name in the wording', () => {
    const text = outreachText('أهلًا {الاسم}، معاك {الشركة}. ميعادك من {المدة}. نعدّي {اليوم}؟', {
      name: 'من غير اسم',
      company: 'النور',
      dueDate: '2026-11-01',
      today: '2027-01-03',
      offerDate: '2027-01-04',
    });
    expect(text).toBe(`أهلًا، معاك النور. ميعادك من شهرين. نعدّي الاتنين؟\n${STOP_LINE}`);
    const settings = readSettings('filters', { firstMessage: 'بدون اسم الشركة خالص هنا', perSlot: 0, prices: [{ label: 'x', amount: -1 }] });
    expect(settings.firstMessage).toContain('{الشركة}');
    expect(settings.perSlot).toBe(4);
    expect(settings.prices).toEqual([]);
  });
});
