// Questions waiting for the owner (النهارده). One open question per customer.
import { randomUUID } from 'node:crypto';
import type { CompanyCipher } from '../lib/crypto';
import type { Tx } from '../lib/db';

export type QuestionReason = 'unsure' | 'complaint' | 'price' | 'api_down' | 'media' | 'guard' | 'stopped' | 'message' | 'other';

export async function openQuestion(
  tx: Tx,
  cipher: CompanyCipher,
  companyId: string,
  customerId: string,
  reason: QuestionReason,
  note?: string,
): Promise<void> {
  const { rows } = await tx.query<{ id: string; reason: QuestionReason }>(
    'SELECT id, reason FROM questions WHERE company_id = $1 AND customer_id = $2 AND answered_at IS NULL FOR UPDATE',
    [companyId, customerId],
  );
  const open = rows[0];
  const id = open?.id ?? randomUUID();
  const noteEnc = note ? cipher.encrypt('note', id, note.slice(0, 500)) : null;
  if (!open) {
    await tx.query(
      `INSERT INTO questions (id, company_id, customer_id, reason, note_enc) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (company_id, customer_id) WHERE answered_at IS NULL DO NOTHING`,
      [id, companyId, customerId, reason, noteEnc],
    );
    return;
  }
  // A complaint stays a complaint until the owner answers it.
  await tx.query(
    'UPDATE questions SET reason = $3, note_enc = coalesce($4, note_enc), updated_at = now() WHERE company_id = $1 AND id = $2',
    [companyId, id, open.reason === 'complaint' ? 'complaint' : reason, noteEnc],
  );
}

export async function closeQuestions(tx: Tx, companyId: string, customerId: string): Promise<void> {
  await tx.query('UPDATE questions SET answered_at = now() WHERE company_id = $1 AND customer_id = $2 AND answered_at IS NULL', [
    companyId,
    customerId,
  ]);
}

export interface OpenQuestion {
  customerId: string;
  name: string;
  reason: QuestionReason;
  note: string | null;
  at: Date;
}

export async function listOpenQuestions(tx: Tx, cipher: CompanyCipher, companyId: string): Promise<OpenQuestion[]> {
  const { rows } = await tx.query<{
    id: string;
    customer_id: string;
    reason: QuestionReason;
    note_enc: Buffer | null;
    updated_at: Date;
    name_enc: Buffer;
  }>(
    `SELECT q.id, q.customer_id, q.reason, q.note_enc, q.updated_at, c.name_enc
     FROM questions q JOIN customers c ON c.company_id = q.company_id AND c.id = q.customer_id
     WHERE q.company_id = $1 AND q.answered_at IS NULL ORDER BY q.updated_at`,
    [companyId],
  );
  return rows.map((r) => ({
    customerId: r.customer_id,
    name: cipher.decrypt('name', r.customer_id, r.name_enc),
    reason: r.reason,
    note: r.note_enc ? cipher.decrypt('note', r.id, r.note_enc) : null,
    at: r.updated_at,
  }));
}
