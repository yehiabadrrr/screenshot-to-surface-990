// Database access. Company data is only reachable through withCompany(), which sets app.company_id for
// row-level security inside one transaction. Queries also filter by company_id themselves.
import pg from 'pg';
import { databaseUrl, masterKey } from './config';
import { CompanyCipher, unwrapCompanyKey } from './crypto';
import { log } from './log';

// Calendar dates stay 'YYYY-MM-DD' strings: no time zone can shift them.
pg.types.setTypeParser(1082, (value) => value);

export type Tx = pg.PoolClient;

let shared: pg.Pool | undefined;

export function pool(): pg.Pool {
  if (!shared) {
    shared = new pg.Pool({ connectionString: databaseUrl(), max: 10, idleTimeoutMillis: 30_000 });
    shared.on('error', (error) => log.error('db.pool', error));
  }
  return shared;
}

export async function closePool(): Promise<void> {
  const current = shared;
  shared = undefined;
  await current?.end();
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);

export async function withCompany<T>(companyId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (!isUuid(companyId)) throw new Error('invalid company id');
  const client = await pool().connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.company_id', $1, true)", [companyId]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/** The company's field cipher. The wrapped key is read inside the company's own row-level scope. */
export async function cipherFor(tx: Tx, companyId: string): Promise<CompanyCipher> {
  const { rows } = await tx.query<{ wrapped_key: Buffer }>('SELECT wrapped_key FROM companies WHERE id = $1', [companyId]);
  const row = rows[0];
  if (!row) throw new Error('company not found');
  return new CompanyCipher(companyId, unwrapCompanyKey(masterKey(), companyId, row.wrapped_key));
}
