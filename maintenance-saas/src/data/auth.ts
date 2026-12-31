// Sign-up by one-time invitation link, sign-in with a password, and sessions.
import { randomUUID } from 'node:crypto';
import { hashPassword, randomToken, sha256, verifyPassword } from '../lib/crypto';
import { pool, withCompany, type Tx } from '../lib/db';
import { Core } from '../lib/engine';
import { ProfileSchema } from './companies';

export const SESSION_DAYS = 30;
export const MIN_PASSWORD = 8;
const MAX_FAILURES = 5;
const FAILURE_WINDOW = '15 minutes';

/** A mobile number or a name; numbers are compared in one form, names without case. */
export function normalizeUsername(raw: string): string {
  return Core.parsePhone(raw) ?? raw.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
}

export async function lookupInvite(token: string): Promise<{ inviteId: string; companyId: string; industry: string } | null> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
  const { rows } = await pool().query<{ invite_id: string; company_id: string }>('SELECT * FROM invite_lookup($1)', [sha256(token)]);
  const invite = rows[0];
  if (!invite) return null;
  const industry = await withCompany(invite.company_id, async (tx) => {
    const company = await tx.query<{ industry: string }>('SELECT industry FROM companies WHERE id = $1', [invite.company_id]);
    return company.rows[0]!.industry;
  });
  return { inviteId: invite.invite_id, companyId: invite.company_id, industry };
}

async function createSession(tx: Tx, userId: string, companyId: string): Promise<string> {
  const token = randomToken();
  await tx.query('DELETE FROM sessions WHERE company_id = $1 AND expires_at < now()', [companyId]);
  await tx.query('INSERT INTO sessions (token_hash, user_id, company_id, expires_at) VALUES ($1, $2, $3, now() + make_interval(days => $4))', [
    sha256(token),
    userId,
    companyId,
    SESSION_DAYS,
  ]);
  return token;
}

export type SignUpError = 'invite' | 'name' | 'username' | 'username_taken' | 'password';

export async function acceptInvite(
  token: string,
  input: { companyName: string; shortName: string; username: string; password: string },
): Promise<{ ok: true; session: string } | { ok: false; error: SignUpError }> {
  const profile = ProfileSchema.safeParse({ name: input.companyName, shortName: input.shortName });
  if (!profile.success) return { ok: false, error: 'name' };
  const username = normalizeUsername(input.username);
  if (username.length < 3 || username.length > 60) return { ok: false, error: 'username' };
  if (input.password.length < MIN_PASSWORD || input.password.length > 200) return { ok: false, error: 'password' };
  const invite = await lookupInvite(token);
  if (!invite) return { ok: false, error: 'invite' };
  const taken = await pool().query<{ username_taken: boolean }>('SELECT username_taken($1)', [username]);
  if (taken.rows[0]?.username_taken) return { ok: false, error: 'username_taken' };
  const passwordHash = await hashPassword(input.password);
  try {
    return await withCompany(invite.companyId, async (tx) => {
      // One use only, even if the form is sent twice.
      const used = await tx.query('UPDATE invites SET used_at = now() WHERE company_id = $1 AND id = $2 AND used_at IS NULL', [
        invite.companyId,
        invite.inviteId,
      ]);
      if (!used.rowCount) return { ok: false as const, error: 'invite' as const };
      const userId = randomUUID();
      await tx.query('INSERT INTO users (id, company_id, username, password_hash) VALUES ($1, $2, $3, $4)', [
        userId,
        invite.companyId,
        username,
        passwordHash,
      ]);
      await tx.query('UPDATE companies SET name = $2, short_name = $3 WHERE id = $1', [invite.companyId, profile.data.name, profile.data.shortName]);
      return { ok: true as const, session: await createSession(tx, userId, invite.companyId) };
    });
  } catch (error) {
    if ((error as { code?: string }).code === '23505') return { ok: false, error: 'username_taken' };
    throw error;
  }
}

let dummyHash: Promise<string> | undefined;

export async function signIn(
  rawUsername: string,
  password: string,
): Promise<{ ok: true; session: string } | { ok: false; error: 'wrong' | 'too_many' }> {
  const username = normalizeUsername(rawUsername);
  const key = sha256(username);
  const failures = await pool().query<{ login_failures: number }>('SELECT login_failures($1, $2::interval)', [key, FAILURE_WINDOW]);
  if ((failures.rows[0]?.login_failures ?? 0) >= MAX_FAILURES) return { ok: false, error: 'too_many' };
  const { rows } = await pool().query<{ id: string; company_id: string; password_hash: string }>(
    'SELECT * FROM auth_user_by_username($1)',
    [username],
  );
  const user = rows[0];
  // A missing user costs as much time as a wrong password, so names can't be discovered.
  const matches = await verifyPassword(password, user?.password_hash ?? (await (dummyHash ??= hashPassword(randomToken()))));
  if (!user || !matches) {
    await pool().query('SELECT login_failed($1)', [key]);
    return { ok: false, error: 'wrong' };
  }
  await pool().query('SELECT login_succeeded($1)', [key]);
  return { ok: true, session: await withCompany(user.company_id, (tx) => createSession(tx, user.id, user.company_id)) };
}

export interface Session {
  userId: string;
  companyId: string;
}

export async function readSession(token: string | undefined): Promise<Session | null> {
  if (!token || token.length > 100) return null;
  const { rows } = await pool().query<{ user_id: string; company_id: string }>('SELECT * FROM auth_session($1)', [sha256(token)]);
  return rows[0] ? { userId: rows[0].user_id, companyId: rows[0].company_id } : null;
}

export async function signOut(token: string, companyId: string): Promise<void> {
  await withCompany(companyId, (tx) => tx.query('DELETE FROM sessions WHERE company_id = $1 AND token_hash = $2', [companyId, sha256(token)]));
}

/** Used before deleting everything: the owner types their password again. */
export async function checkPassword(companyId: string, userId: string, password: string): Promise<boolean> {
  return withCompany(companyId, async (tx) => {
    const { rows } = await tx.query<{ password_hash: string }>('SELECT password_hash FROM users WHERE company_id = $1 AND id = $2', [
      companyId,
      userId,
    ]);
    return rows[0] ? verifyPassword(password, rows[0].password_hash) : false;
  });
}
