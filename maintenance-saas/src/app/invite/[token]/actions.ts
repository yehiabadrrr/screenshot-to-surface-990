'use server';
import { redirect } from 'next/navigation';
import { acceptInvite, MIN_PASSWORD, type SignUpError } from '../../../data/auth';
import { startSession } from '../../../lib/session';

export interface InviteState {
  error: string;
  values: { companyName: string; shortName: string; username: string };
}

const ERRORS: Record<SignUpError, string> = {
  invite: 'رابط الدعوة خلص أو اتستخدم قبل كده. اطلبوا رابط جديد.',
  name: 'اكتبوا اسم الشركة واسم مختصر (حرفين على الأقل).',
  username: 'اكتبوا رقم موبايل أو اسم دخول (3 حروف على الأقل).',
  username_taken: 'الاسم أو الرقم ده مستخدم. اختاروا غيره.',
  password: `كلمة السر لازم تكون ${MIN_PASSWORD} حروف أو أرقام على الأقل.`,
};

export async function signUp(token: string, _: InviteState | null, form: FormData): Promise<InviteState> {
  const value = (name: string) => String(form.get(name) ?? '');
  const values = { companyName: value('companyName'), shortName: value('shortName'), username: value('username') };
  const result = await acceptInvite(token, { ...values, password: value('password') });
  if (!result.ok) return { error: ERRORS[result.error], values };
  await startSession(result.session);
  redirect('/today');
}
