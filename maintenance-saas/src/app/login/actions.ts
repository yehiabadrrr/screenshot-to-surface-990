'use server';
import { redirect } from 'next/navigation';
import { signIn } from '../../data/auth';
import { startSession } from '../../lib/session';

export interface LoginState {
  error: string;
  username: string;
}

export async function login(_: LoginState | null, form: FormData): Promise<LoginState> {
  const username = String(form.get('username') ?? '');
  const result = await signIn(username, String(form.get('password') ?? ''));
  if (!result.ok) {
    const error = result.error === 'too_many' ? 'محاولات كتير غلط. استنوا ربع ساعة وجرّبوا تاني.' : 'الاسم أو كلمة السر غلط.';
    return { error, username };
  }
  await startSession(result.session);
  redirect('/today');
}
