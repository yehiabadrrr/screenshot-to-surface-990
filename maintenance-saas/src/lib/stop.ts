// «إيقاف», «ايقاف», «وقف» and "stop" are handled here, by code, before the AI sees anything.
// Only a short opt-out counts: "الفلتر وقف" (the filter stopped) is a complaint, not an opt-out.
// Other ways of saying it ("متبعتليش تاني") reach the AI, which has a stop tool.

const normalize = (text: string): string =>
  text
    .normalize('NFKC')
    .replace(/[\u064B-\u065F\u0670\u0640\u200C-\u200F]/g, '') // tashkeel, tatweel, direction marks
    .replace(/[إأآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/(\p{L})\1{2,}/gu, '$1') // ايقاااااف
    .replace(/[^\p{L}\p{N}]+/gu, ' ') // punctuation, «», emoji
    .trim()
    .toLowerCase();

const STOP = new Set(['ايقاف', 'stop', 'unsubscribe', 'وقف', 'وقفو', 'وقفوا', 'اوقف', 'اوقفوا', 'توقفوا']);
// Words that may sit next to a stop word without changing its meaning.
const COMPANIONS = new Set(
  ('من فضلك فضلكم لو سمحت سمحتو سمحتوا ارجو برجاء رجاء الرسايل رسايل الرسائل رسائل الرساله رساله ' +
    'البعت الرسايلدي دي الارسال ارسال خدمه الخدمه الاشتراك اشتراك تاني بقي يا ريت ممكن علي الرقم ده ' +
    'please pls messages message sms sending the me').split(' '),
);

export function isStopMessage(text: string): boolean {
  const words = normalize(text).split(' ').filter(Boolean);
  if (!words.length || words.length > 6) return false;
  return words.some((w) => STOP.has(w)) && words.every((w) => STOP.has(w) || COMPANIONS.has(w));
}
