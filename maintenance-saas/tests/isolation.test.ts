// Privacy rule 4: companies are isolated by row-level security. These tests try to read and change another
// company's data through the application's own database login, and must fail.
import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { masterKey } from '../src/lib/config';
import { unwrapCompanyKey, CompanyCipher } from '../src/lib/crypto';
import { cipherFor, pool, withCompany } from '../src/lib/db';
import { asOwner, newCompany, plaintextHits } from './helpers';

const PHONE = '01012345678';
const NAME = 'أحمد سمير';
const BODY = 'عايز أحجز يوم السبت الساعة 11';

let a = '';
let b = '';
const customerA = randomUUID();
const messageA = randomUUID();

const COMPANY_TABLES = ['users', 'invites', 'sessions', 'customers', 'suppressions', 'messages', 'visits', 'questions', 'jobs', 'ai_calls'];

beforeAll(async () => {
  a = (await newCompany()).companyId;
  b = (await newCompany()).companyId;
  await withCompany(a, async (tx) => {
    const cipher = await cipherFor(tx, a);
    const userId = randomUUID();
    await tx.query('INSERT INTO users (id, company_id, username, password_hash) VALUES ($1, $2, $3, $4)', [userId, a, `owner-${a}`, 'x']);
    await tx.query("INSERT INTO sessions (token_hash, user_id, company_id, expires_at) VALUES ($1, $2, $3, now() + interval '1 day')", [
      cipher.phoneHash('session'),
      userId,
      a,
    ]);
    await tx.query(
      `INSERT INTO customers (id, company_id, phone_hash, phone_enc, name_enc, maintenance_date, due_date)
       VALUES ($1, $2, $3, $4, $5, '2026-08-01', '2026-11-01')`,
      [customerA, a, cipher.phoneHash(PHONE), cipher.encrypt('phone', customerA, PHONE), cipher.encrypt('name', customerA, NAME)],
    );
    await tx.query(
      `INSERT INTO messages (id, company_id, customer_id, direction, author, kind, body_enc, status)
       VALUES ($1, $2, $3, 'in', 'customer', 'text', $4, 'received')`,
      [messageA, a, customerA, cipher.encrypt('body', messageA, BODY)],
    );
    await tx.query("INSERT INTO visits (id, company_id, customer_id, visit_date, slot, booked_by) VALUES ($1, $2, $3, '2026-12-05', '11:00', 'ai')", [
      randomUUID(),
      a,
      customerA,
    ]);
    const questionId = randomUUID();
    await tx.query("INSERT INTO questions (id, company_id, customer_id, reason, note_enc) VALUES ($1, $2, $3, 'unsure', $4)", [
      questionId,
      a,
      customerA,
      cipher.encrypt('note', questionId, BODY),
    ]);
    await tx.query('INSERT INTO suppressions (company_id, phone_hash) VALUES ($1, $2)', [a, cipher.phoneHash('01098765432')]);
    await tx.query("INSERT INTO jobs (company_id, kind, ref_id) VALUES ($1, 'send', $2)", [a, messageA]);
    await tx.query("INSERT INTO ai_calls (company_id, model, outcome) VALUES ($1, 'test', 'ok')", [a]);
  });
});

describe('another company', () => {
  it('sees none of my rows, whatever it asks for', async () => {
    await withCompany(b, async (tx) => {
      for (const table of COMPANY_TABLES) {
        const mine = await tx.query(`SELECT * FROM ${table} WHERE company_id = $1`, [a]);
        expect(mine.rows, table).toEqual([]);
        const all = await tx.query<{ company_id: string }>(`SELECT company_id FROM ${table}`);
        expect(all.rows.filter((r) => r.company_id !== b), table).toEqual([]);
      }
      const companies = await tx.query<{ id: string }>('SELECT id FROM companies');
      expect(companies.rows.map((r) => r.id)).toEqual([b]);
    });
  });

  it('cannot change or delete my rows', async () => {
    await withCompany(b, async (tx) => {
      expect((await tx.query("UPDATE customers SET status = 'stopped' WHERE id = $1", [customerA])).rowCount).toBe(0);
      expect((await tx.query('DELETE FROM messages WHERE id = $1', [messageA])).rowCount).toBe(0);
      expect((await tx.query('DELETE FROM customers')).rowCount).toBe(0);
      expect((await tx.query("UPDATE companies SET paid_until = '2030-01-01' WHERE id = $1", [a])).rowCount).toBe(0);
      expect((await tx.query('DELETE FROM companies WHERE id = $1', [a])).rowCount).toBe(0);
    });
    const [row] = await asOwner<{ status: string }>('SELECT status FROM customers WHERE id = $1', [customerA]);
    expect(row?.status).toBe('ready');
  });

  it('cannot write rows into my company', async () => {
    await expect(
      withCompany(b, (tx) => tx.query("INSERT INTO ai_calls (company_id, model, outcome) VALUES ($1, 'x', 'x')", [a])),
    ).rejects.toThrow(/row-level security/);
    await expect(
      withCompany(b, (tx) => tx.query("UPDATE customers SET company_id = $1", [a])),
    ).resolves.toMatchObject({ rowCount: 0 });
  });

  it('cannot attach a message to my customer', async () => {
    await expect(
      withCompany(b, (tx) =>
        tx.query(
          `INSERT INTO messages (id, company_id, customer_id, direction, author, kind, body_enc, status)
           VALUES ($1, $2, $3, 'out', 'owner', 'text', '\\x00', 'queued')`,
          [randomUUID(), b, customerA],
        ),
      ),
    ).rejects.toThrow(/foreign key/);
  });

  it('cannot decrypt my data with its own key, even holding the ciphertext', async () => {
    const [row] = await asOwner<{ phone_enc: Buffer }>('SELECT phone_enc FROM customers WHERE id = $1', [customerA]);
    const [other] = await asOwner<{ wrapped_key: Buffer }>('SELECT wrapped_key FROM companies WHERE id = $1', [b]);
    const theirs = new CompanyCipher(a, unwrapCompanyKey(masterKey(), b, other!.wrapped_key));
    expect(() => theirs.decrypt('phone', customerA, row!.phone_enc)).toThrow();
  });
});

describe('the application login', () => {
  it('sees nothing until a company is set', async () => {
    for (const table of [...COMPANY_TABLES, 'companies']) {
      expect((await pool().query(`SELECT * FROM ${table}`)).rows, table).toEqual([]);
    }
  });

  it('has no way around row-level security', async () => {
    const { rows } = await pool().query('SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user');
    expect(rows).toEqual([{ rolsuper: false, rolbypassrls: false }]);
    await expect(pool().query('SET ROLE app_definer')).rejects.toThrow(/permission denied/);
    await expect(pool().query('SELECT * FROM login_attempts')).rejects.toThrow(/permission denied/);
    await expect(pool().query('SELECT * FROM deleted_companies')).rejects.toThrow(/permission denied/);
    await expect(withCompany(a, (tx) => tx.query("INSERT INTO companies (id, industry, wrapped_key) VALUES (gen_random_uuid(), 'filters', '\\x00')"))).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      withCompany(b, async (tx) => {
        await tx.query('SET LOCAL row_security = off');
        return tx.query('SELECT * FROM customers');
      }),
    ).rejects.toThrow(/row-level security/);
  });

  it('refuses a company id that is not a UUID', async () => {
    await expect(withCompany("x' OR 1=1 --", async () => null)).rejects.toThrow('invalid company id');
  });
});

describe('the database schema', () => {
  it('forces row-level security on every company table', async () => {
    const open = await asOwner(
      `SELECT DISTINCT c.relname FROM pg_class c LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'company_id'
       WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
         AND (a.attname IS NOT NULL OR c.relname = 'companies')
         AND NOT (c.relrowsecurity AND c.relforcerowsecurity)`,
    );
    expect(open).toEqual([]);
  });

  it('has only the known cross-company functions', async () => {
    const functions = await asOwner<{ proname: string }>(
      "SELECT proname FROM pg_proc WHERE prosecdef AND pronamespace = 'public'::regnamespace ORDER BY proname",
    );
    expect(functions.map((f) => f.proname)).toEqual([
      'auth_session',
      'auth_user_by_username',
      'company_deleted',
      'invite_lookup',
      'jobs_claim',
      'login_failed',
      'login_failures',
      'login_succeeded',
      'username_taken',
    ]);
  });

  it('stores no readable name, number or message anywhere', async () => {
    expect(await plaintextHits([PHONE, PHONE.slice(1), NAME, 'سمير', BODY])).toEqual([]);
  });
});
