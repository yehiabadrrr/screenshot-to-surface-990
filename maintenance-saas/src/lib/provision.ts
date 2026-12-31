// Creating a company and its one-time invitation link. Uses the database owner login, so the web application
// itself can never create companies. The founder's admin screen (stage 2) will call this through its own role.
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { newCompanyKey, randomToken, sha256, wrapCompanyKey } from './crypto';
import { industryOf } from './industries';

export const INVITE_DAYS = 7;

export async function createCompanyWithInvite(options: {
  adminUrl: string;
  master: Buffer;
  industry: string;
}): Promise<{ companyId: string; token: string }> {
  const { adminUrl, master, industry } = options;
  industryOf(industry); // an unknown industry stops here
  const companyId = randomUUID();
  const token = randomToken();
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query('INSERT INTO companies (id, industry, wrapped_key) VALUES ($1, $2, $3)', [
      companyId,
      industry,
      wrapCompanyKey(master, companyId, newCompanyKey()),
    ]);
    await client.query(
      'INSERT INTO invites (id, company_id, token_hash, expires_at) VALUES ($1, $2, $3, now() + make_interval(days => $4))',
      [randomUUID(), companyId, sha256(token), INVITE_DAYS],
    );
    await client.query('COMMIT');
  } finally {
    await client.end(); // an unfinished transaction is rolled back
  }
  return { companyId, token };
}
