import { describe, expect, it } from 'vitest';
import { isStopMessage } from '../src/lib/stop';

describe('stop words are recognised by code', () => {
  it.each([
    'إيقاف', 'ايقاف', 'وقف', 'stop', 'STOP', ' Stop! ', '«إيقاف»', 'إِيقَاف', 'ايقاااف', 'وقّف', 'أوقف', 'اوقفوا الرسائل',
    'إيقاف الرسائل من فضلك', 'لو سمحت وقف الرسايل', 'stop please', 'unsubscribe', 'إيقاف 🙏',
  ])('%s', (text) => expect(isStopMessage(text)).toBe(true));

  it.each([
    'الفلتر وقف', 'الموتور واقف', 'المية بتوقف كل شوية', 'المية وقفت خالص', 'ينفع توقف تحت العمارة؟', 'تمام', 'لا', 'بكام؟',
    'مش عايز دلوقتي', 'stop by tomorrow at 5 please', 'إيقاف التكييف بيعمل صوت لما بيشتغل', '', 'من فضلك',
  ])('%s is not an opt-out', (text) => expect(isStopMessage(text)).toBe(false));
});
