import { inject } from 'vitest';
import pg from 'pg';
import { masterKey } from '../src/lib/config';
import { createCompanyWithInvite } from '../src/lib/provision';

export async function newCompany(industry = 'filters'): Promise<{ companyId: string; token: string }> {
  return createCompanyWithInvite({ adminUrl: inject('adminUrl'), master: masterKey(), industry });
}

/** Every place in the database (any table, any column) where one of these readable values is stored. */
export async function plaintextHits(needles: string[]): Promise<string[]> {
  const tables = await asOwner<{ relname: string }>(
    "SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'",
  );
  const hits = new Set<string>();
  for (const { relname } of tables) {
    for (const row of await asOwner(`SELECT * FROM "${relname}"`)) {
      for (const [column, value] of Object.entries(row)) {
        const bytes = Buffer.isBuffer(value)
          ? value
          : Buffer.from(typeof value === 'string' ? value : (JSON.stringify(value) ?? ''), 'utf8');
        for (const needle of needles) if (bytes.includes(Buffer.from(needle, 'utf8'))) hits.add(`${relname}.${column}`);
      }
    }
  }
  return [...hits];
}

/** A query as the database owner, which sees every company: only tests use it, to check what is stored. */
export async function asOwner<T extends pg.QueryResultRow>(sql: string, params: unknown[] = []): Promise<T[]> {
  const client = new pg.Client({ connectionString: inject('adminUrl') });
  await client.connect();
  try {
    return (await client.query<T>(sql, params)).rows;
  } finally {
    await client.end();
  }
}
