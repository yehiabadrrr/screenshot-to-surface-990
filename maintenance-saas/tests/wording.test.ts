// Privacy rule 9: the product never claims that we "cannot" see the data. This reads everything that ships.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const CLAIMS = [
  /\b(?:cannot|can't|can not|unable to)\s+(?:ever\s+)?(?:access|see|read|view)\b/i,
  /\bno (?:one|body) (?:else )?can\b/i,
  /(?:منقدرش|مانقدرش|ما\s?نقدرش|(?:مش|لا)\s+(?:بنقدر|هنقدر|نقدر|ممكن|يمكننا|نستطيع))\s+(?:حتى\s+)?(?:نشوف|نطلع|نطّلع|نقرا|نقرأ|نوصل|الوصول|الاطلاع)/,
  /(?:محدش|ماحدش|مفيش حد)\s+(?:غيرك(?:م)?\s+)?(?:يقدر|بيقدر|هيقدر)\s+(?:يشوف|يطلع|يقرا|يوصل)/,
  /ولا حتى (?:إحنا|احنا)/,
];

const claims = (text: string): boolean => CLAIMS.some((claim) => claim.test(text));
const src = fileURLToPath(new URL('../src', import.meta.url));

describe('privacy wording', () => {
  it('recognises the claims it is looking for', () => {
    const bad = [
      'we cannot access your data',
      'محدش غيركم يقدر يشوف الأرقام',
      'إحنا منقدرش نشوف الرسايل',
      'مش هنقدر نطّلع عليها',
      'ولا حتى إحنا',
    ];
    for (const text of bad) expect(claims(text), text).toBe(true);
    expect(claims('مفيش عند فريقنا شاشة بتعرضها')).toBe(false);
  });

  it('no shipped file makes one', () => {
    const files = readdirSync(src, { recursive: true, withFileTypes: true }).filter(
      (f) => f.isFile() && /\.(tsx?|css)$/.test(f.name),
    );
    expect(files.length).toBeGreaterThan(20);
    const guilty = files.map((f) => join(f.parentPath, f.name)).filter((file) => claims(readFileSync(file, 'utf8')));
    expect(guilty).toEqual([]);
  });
});
