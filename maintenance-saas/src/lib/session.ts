// The sign-in cookie. Every page and every server action checks it itself.
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { readSession, SESSION_DAYS, type Session } from '../data/auth';
import { cookieSecure } from './config';

const COOKIE = 'session';

export const sessionToken = async (): Promise<string | undefined> => (await cookies()).get(COOKIE)?.value;

export const currentSession = async (): Promise<Session | null> => readSession(await sessionToken());

export async function requireSession(): Promise<Session> {
  const session = await currentSession();
  if (!session) redirect('/login');
  return session;
}

export async function startSession(token: string): Promise<void> {
  (await cookies()).set(COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: cookieSecure(),
    path: '/',
    maxAge: SESSION_DAYS * 86_400,
  });
}

export async function endSession(): Promise<void> {
  (await cookies()).delete(COOKIE);
}
