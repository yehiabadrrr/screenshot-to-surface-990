// Customers: only the three fields the owner chose (name, mobile, maintenance date), plus what happens next.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { CompanyCipher } from '../lib/crypto';
import { cipherFor, isUuid, withCompany, type Tx } from '../lib/db';
import { Core, NO_NAME } from '../lib/engine';
import { addDays, addMonths, cairoToday, isIsoDate, type IsoDate } from '../lib/time';
import { getCompany } from './companies';

export type CustomerStatus = 'ready' | 'messaged' | 'replied' | 'booked' | 'done' | 'later' | 'stopped';

export interface Customer {
  id: string;
  name: string;
  phone: string;
  maintenanceDate: IsoDate;
  dateIsDue: boolean;
  dueDate: IsoDate;
  status: CustomerStatus;
  aiPaused: boolean;
  remindOn: IsoDate | null;
  lastInboundAt: Date | null;
  lastMessageAt: Date | null;
  visit: { id: string; date: IsoDate; time: string } | null;
}

/** Exactly what the browser sends to be saved: nothing else is accepted. */
export const ImportSchema = z
  .array(
    z.strictObject({
      name: z.string().max(200),
      phone: z.string().max(40),
      date: z.string().max(10),
      dateIsDue: z.boolean(),
    }),
  )
  .min(1)
  .max(5000);
export type ImportRow = z.infer<typeof ImportSchema>[number];

export interface ImportResult {
  added: number;
  updated: number;
  unchanged: number;
  /** Saved, but never to be messaged: they had asked to stop. */
  stopped: number;
  invalid: number;
}

export async function importCustomers(companyId: string, input: ImportRow[], today: IsoDate = cairoToday()): Promise<ImportResult> {
  const rows = ImportSchema.parse(input);
  const result: ImportResult = { added: 0, updated: 0, unchanged: 0, stopped: 0, invalid: 0 };
  const latest = addDays(today, 730);
  // One row per mobile, keeping the newest date.
  const byPhone = new Map<string, { name: string; phone: string; date: IsoDate; dateIsDue: boolean }>();
  for (const row of rows) {
    const phone = Core.parsePhone(row.phone);
    if (!phone || !isIsoDate(row.date) || row.date < '2000-01-01' || row.date > latest) {
      result.invalid++;
      continue;
    }
    const name = Core.text(row.name).slice(0, 120) || NO_NAME;
    const seen = byPhone.get(phone);
    if (!seen || row.date > seen.date) byPhone.set(phone, { name: name === NO_NAME && seen ? seen.name : name, phone, date: row.date, dateIsDue: row.dateIsDue });
  }
  if (!byPhone.size) return result;

  await withCompany(companyId, async (tx) => {
    const company = await getCompany(tx, companyId);
    const cipher = await cipherFor(tx, companyId);
    const people = [...byPhone.values()].map((p) => ({
      ...p,
      hash: cipher.phoneHash(p.phone),
      due: p.dateIsDue ? p.date : addMonths(p.date, company.settings.cycleMonths),
    }));
    const hashes = people.map((p) => p.hash);
    const existing = await tx.query<{ id: string; phone_hash: Buffer; due_date: string; name_enc: Buffer }>(
      'SELECT id, phone_hash, due_date, name_enc FROM customers WHERE company_id = $1 AND phone_hash = ANY($2) FOR UPDATE',
      [companyId, hashes],
    );
    const found = new Map(existing.rows.map((r) => [r.phone_hash.toString('hex'), r]));
    const suppressed = new Set(
      (
        await tx.query<{ phone_hash: Buffer }>('SELECT phone_hash FROM suppressions WHERE company_id = $1 AND phone_hash = ANY($2)', [
          companyId,
          hashes,
        ])
      ).rows.map((r) => r.phone_hash.toString('hex')),
    );

    const inserts: unknown[][] = [[], [], [], [], [], [], [], [], []];
    for (const p of people) {
      const key = p.hash.toString('hex');
      const old = found.get(key);
      if (old) {
        const name = p.name === NO_NAME ? cipher.decrypt('name', old.id, old.name_enc) : p.name;
        if (p.due > old.due_date) {
          await tx.query(
            `UPDATE customers SET name_enc = $3, maintenance_date = $4, date_is_due = $5, due_date = $6, remind_on = NULL,
               status = CASE WHEN status IN ('booked', 'stopped') THEN status ELSE 'ready' END, updated_at = now()
             WHERE company_id = $1 AND id = $2`,
            [companyId, old.id, cipher.encrypt('name', old.id, name), p.date, p.dateIsDue, p.due],
          );
          result.updated++;
        } else if (name !== cipher.decrypt('name', old.id, old.name_enc)) {
          await tx.query('UPDATE customers SET name_enc = $3, updated_at = now() WHERE company_id = $1 AND id = $2', [
            companyId,
            old.id,
            cipher.encrypt('name', old.id, name),
          ]);
          result.updated++;
        } else {
          result.unchanged++;
        }
        continue;
      }
      const id = randomUUID();
      const status: CustomerStatus = suppressed.has(key) ? 'stopped' : 'ready';
      if (status === 'stopped') result.stopped++;
      [
        id,
        companyId,
        p.hash,
        cipher.encrypt('phone', id, p.phone),
        cipher.encrypt('name', id, p.name),
        p.date,
        p.dateIsDue,
        p.due,
        status,
      ].forEach((value, i) => inserts[i]!.push(value));
      result.added++;
    }
    if (inserts[0]!.length) {
      await tx.query(
        `INSERT INTO customers (id, company_id, phone_hash, phone_enc, name_enc, maintenance_date, date_is_due, due_date, status)
         SELECT * FROM unnest($1::uuid[], $2::uuid[], $3::bytea[], $4::bytea[], $5::bytea[], $6::date[], $7::boolean[], $8::date[], $9::text[])`,
        inserts,
      );
    }
  });
  return result;
}

interface CustomerRow {
  id: string;
  name_enc: Buffer;
  phone_enc: Buffer;
  maintenance_date: string;
  date_is_due: boolean;
  due_date: string;
  status: CustomerStatus;
  ai_paused: boolean;
  remind_on: string | null;
  last_inbound_at: Date | null;
  last_message_at: Date | null;
  visit_id: string | null;
  visit_date: string | null;
  slot: string | null;
}

const SELECT = `
  SELECT c.id, c.name_enc, c.phone_enc, c.maintenance_date, c.date_is_due, c.due_date, c.status, c.ai_paused,
         c.remind_on, c.last_inbound_at, c.last_message_at, v.id AS visit_id, v.visit_date, v.slot
  FROM customers c
  LEFT JOIN visits v ON v.company_id = c.company_id AND v.customer_id = c.id AND v.status = 'booked'
  WHERE c.company_id = $1`;

const toCustomer = (cipher: CompanyCipher, r: CustomerRow): Customer => ({
  id: r.id,
  name: cipher.decrypt('name', r.id, r.name_enc),
  phone: cipher.decrypt('phone', r.id, r.phone_enc),
  maintenanceDate: r.maintenance_date,
  dateIsDue: r.date_is_due,
  dueDate: r.due_date,
  status: r.status,
  aiPaused: r.ai_paused,
  remindOn: r.remind_on,
  lastInboundAt: r.last_inbound_at,
  lastMessageAt: r.last_message_at,
  visit: r.visit_id ? { id: r.visit_id, date: r.visit_date!, time: r.slot! } : null,
});

export async function listCustomers(tx: Tx, cipher: CompanyCipher, companyId: string): Promise<Customer[]> {
  const { rows } = await tx.query<CustomerRow>(`${SELECT} ORDER BY c.due_date, c.created_at`, [companyId]);
  return rows.map((r) => toCustomer(cipher, r));
}

export async function getCustomer(tx: Tx, cipher: CompanyCipher, companyId: string, customerId: string): Promise<Customer | null> {
  if (!isUuid(customerId)) return null;
  const { rows } = await tx.query<CustomerRow>(`${SELECT} AND c.id = $2`, [companyId, customerId]);
  return rows[0] ? toCustomer(cipher, rows[0]) : null;
}

/** Deletes one customer with their chat, visits and questions. A "stop" request stays, as a hash only. */
export async function deleteCustomer(tx: Tx, companyId: string, customerId: string): Promise<boolean> {
  await tx.query(
    `DELETE FROM jobs WHERE company_id = $1 AND (ref_id = $2 OR ref_id IN
       (SELECT id FROM messages WHERE company_id = $1 AND customer_id = $2))`,
    [companyId, customerId],
  );
  const { rowCount } = await tx.query('DELETE FROM customers WHERE company_id = $1 AND id = $2', [companyId, customerId]);
  return Boolean(rowCount);
}

export async function setAiPaused(tx: Tx, companyId: string, customerId: string, paused: boolean): Promise<void> {
  await tx.query('UPDATE customers SET ai_paused = $3, updated_at = now() WHERE company_id = $1 AND id = $2', [companyId, customerId, paused]);
}

/** Privacy and sending rule: an opt-out is remembered by mobile hash, so re-importing never messages them. */
export async function markStopped(tx: Tx, companyId: string, customerId: string): Promise<void> {
  await tx.query(
    `INSERT INTO suppressions (company_id, phone_hash)
     SELECT company_id, phone_hash FROM customers WHERE company_id = $1 AND id = $2 ON CONFLICT DO NOTHING`,
    [companyId, customerId],
  );
  await tx.query("UPDATE customers SET status = 'stopped', remind_on = NULL, updated_at = now() WHERE company_id = $1 AND id = $2", [
    companyId,
    customerId,
  ]);
}
