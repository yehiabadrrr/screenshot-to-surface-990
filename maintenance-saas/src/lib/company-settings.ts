// What a company controls about itself. Defaults come from its industry entry; prices start empty so the
// assistant can never quote a number the owner did not write.
import { z } from 'zod';
import { industryOf, type Industry } from './industries';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const template = z
  .string()
  .trim()
  .min(10, 'الرسالة قصيرة قوي')
  .max(600, 'الرسالة طويلة قوي')
  .refine((t) => t.includes('{الشركة}'), 'لازم الرسالة تقول اسم الشركة: اكتبوا {الشركة}');

export const SettingsSchema = z.object({
  cycleMonths: z.number().int().min(1).max(60),
  closedDays: z.array(z.number().int().min(0).max(6)).max(6),
  visitTimes: z.array(z.string().regex(TIME)).min(1, 'لازم ميعاد واحد على الأقل').max(12),
  perSlot: z.number().int().min(1).max(200),
  prices: z.array(z.object({ label: z.string().trim().min(1).max(60), amount: z.number().int().min(0).max(1_000_000) })).max(20),
  answers: z.array(z.object({ q: z.string().trim().min(1).max(200), a: z.string().trim().max(600) })).max(40),
  notes: z.string().max(3000),
  firstMessage: template,
  followUp: template,
});
export type CompanySettings = z.infer<typeof SettingsSchema>;

export function defaultSettings(industry: Industry): CompanySettings {
  return {
    cycleMonths: industry.cycleMonths,
    closedDays: [5],
    visitTimes: ['11:00', '17:00'],
    perSlot: 4,
    prices: [],
    answers: industry.questions.map((q) => ({ q, a: '' })),
    notes: '',
    firstMessage: industry.firstMessage,
    followUp: industry.followUp,
  };
}

/** Stored settings on top of the industry's defaults. Anything invalid falls back to the default. */
export function readSettings(industryId: string, stored: unknown): CompanySettings {
  const defaults = defaultSettings(industryOf(industryId));
  const raw = (stored && typeof stored === 'object' ? stored : {}) as Record<string, unknown>;
  const out: Record<string, unknown> = { ...defaults };
  for (const key of Object.keys(defaults) as (keyof CompanySettings)[]) {
    const parsed = SettingsSchema.shape[key].safeParse(raw[key]);
    if (parsed.success) out[key] = parsed.data;
  }
  return out as CompanySettings;
}
