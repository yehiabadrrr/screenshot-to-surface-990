'use server';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { checkPassword, signOut } from '../../../data/auth';
import { deleteCompany, ProfileSchema, saveProfile, saveSettings } from '../../../data/companies';
import { SettingsSchema, type CompanySettings } from '../../../lib/company-settings';
import { withCompany } from '../../../lib/db';
import { Core } from '../../../lib/engine';
import { endSession, requireSession, sessionToken } from '../../../lib/session';

export interface SaveState {
  ok: boolean;
  message: string;
}

const PROBLEMS: Record<string, string> = {
  name: 'اكتبوا اسم الشركة.',
  shortName: 'اكتبوا اسم مختصر.',
  cycleMonths: 'كل كام شهر؟ اكتبوا رقم من 1 لـ 60.',
  closedDays: 'لازم يوم شغل واحد على الأقل.',
  visitTimes: 'اكتبوا ميعاد زيارة واحد على الأقل.',
  perSlot: 'كام زيارة في الميعاد الواحد؟ رقم من 1 لـ 200.',
  prices: 'راجعوا الأسعار: اسم الخدمة وسعرها بالأرقام.',
  answers: 'راجعوا الأسئلة والإجابات (الإجابة أقل من 600 حرف).',
  notes: 'المعلومات طويلة قوي.',
};

export async function saveAll(form: FormData): Promise<SaveState> {
  const { companyId } = await requireSession();
  const all = (name: string) => form.getAll(name).map((v) => String(v));
  const one = (name: string) => String(form.get(name) ?? '');
  const number = (value: string) => {
    const digits = Core.text(value).replace(/[,،\s]/g, '');
    return /^\d+$/.test(digits) ? Number(digits) : NaN;
  };

  const profile = ProfileSchema.safeParse({ name: one('name'), shortName: one('shortName') });
  if (!profile.success) return { ok: false, message: PROBLEMS[String(profile.error.issues[0]?.path[0])] ?? 'راجعوا اسم الشركة.' };

  const amounts = all('priceAmount');
  const answers = all('answer');
  const input: CompanySettings = {
    cycleMonths: number(one('cycleMonths')),
    closedDays: all('closedDay').map(Number),
    visitTimes: [...new Set(all('visitTime').filter(Boolean).map((t) => t.slice(0, 5)))].sort(),
    perSlot: number(one('perSlot')),
    prices: all('priceLabel')
      .map((label, i) => ({ label: label.trim(), amount: number(amounts[i] ?? '') }))
      .filter((p, i) => p.label || (amounts[i] ?? '').trim()),
    answers: all('question')
      .map((q, i) => ({ q: q.trim(), a: (answers[i] ?? '').trim() }))
      .filter((x) => x.q),
    notes: one('notes'),
    firstMessage: one('firstMessage'),
    followUp: one('followUp'),
  };
  const parsed = SettingsSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    const field = String(issue.path[0]);
    const template = field === 'firstMessage' || field === 'followUp';
    return { ok: false, message: (template ? issue.message : PROBLEMS[field]) ?? 'راجعوا الإعدادات.' };
  }
  await withCompany(companyId, async (tx) => {
    await saveProfile(tx, companyId, profile.data);
    await saveSettings(tx, companyId, parsed.data);
  });
  revalidatePath('/', 'layout');
  return { ok: true, message: 'اتحفظت.' };
}

export async function logout(): Promise<void> {
  const { companyId } = await requireSession();
  const token = await sessionToken();
  if (token) await signOut(token, companyId);
  await endSession();
  redirect('/login');
}

export async function deleteEverything(_: SaveState | null, form: FormData): Promise<SaveState> {
  const { companyId, userId } = await requireSession();
  if (Core.text(form.get('word')) !== 'امسح') return { ok: false, message: 'اكتبوا كلمة «امسح» بالظبط.' };
  if (!(await checkPassword(companyId, userId, String(form.get('password') ?? '')))) return { ok: false, message: 'كلمة السر غلط.' };
  await deleteCompany(companyId);
  await endSession();
  redirect('/deleted');
}
