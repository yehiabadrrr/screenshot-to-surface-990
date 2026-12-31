// Messages. The text is stored encrypted; a duplicate (same provider id, or same dedupe key) is never stored.
import { randomUUID } from 'node:crypto';
import type { CompanyCipher } from '../lib/crypto';
import type { Tx } from '../lib/db';
import type { CustomerStatus } from './customers';
import { enqueue } from './jobs';

export type Author = 'customer' | 'ai' | 'owner' | 'system';
export type MessageKind = 'text' | 'first' | 'followup' | 'voice' | 'image' | 'location' | 'other';
export type MessageStatus = 'received' | 'queued' | 'sending' | 'sent' | 'delivered' | 'read' | 'failed' | 'cancelled' | 'unknown';

export interface ThreadMessage {
  id: string;
  seq: string;
  direction: 'in' | 'out';
  author: Author;
  kind: MessageKind;
  text: string;
  status: MessageStatus;
  createdAt: Date;
  handledAt: Date | null;
}

export interface NewMessage {
  customerId: string;
  direction: 'in' | 'out';
  author: Author;
  kind: MessageKind;
  text: string;
  status: MessageStatus;
  providerId?: string | null;
  dedupeKey?: string | null;
}

export async function addMessage(tx: Tx, cipher: CompanyCipher, companyId: string, message: NewMessage): Promise<string | null> {
  const id = randomUUID();
  const { rowCount } = await tx.query(
    `INSERT INTO messages (id, company_id, customer_id, direction, author, kind, body_enc, status, provider_id, dedupe_key)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT DO NOTHING`,
    [
      id,
      companyId,
      message.customerId,
      message.direction,
      message.author,
      message.kind,
      cipher.encrypt('body', id, message.text),
      message.status,
      message.providerId ?? null,
      message.dedupeKey ?? null,
    ],
  );
  return rowCount ? id : null;
}

/** Stores an outgoing message and the job that sends it. Null when this message was already queued. */
export async function queueMessage(
  tx: Tx,
  cipher: CompanyCipher,
  companyId: string,
  message: Omit<NewMessage, 'direction' | 'status' | 'providerId'> & { delayMs?: number },
): Promise<string | null> {
  const id = await addMessage(tx, cipher, companyId, { ...message, direction: 'out', status: 'queued' });
  if (id) await enqueue(tx, companyId, 'send', id, message.delayMs ?? 0);
  return id;
}

/** The newest `limit` messages of a chat, oldest first. */
export async function listThread(
  tx: Tx,
  cipher: CompanyCipher,
  companyId: string,
  customerId: string,
  limit = 200,
): Promise<ThreadMessage[]> {
  const { rows } = await tx.query<{
    id: string;
    seq: string;
    direction: 'in' | 'out';
    author: Author;
    kind: MessageKind;
    body_enc: Buffer;
    status: MessageStatus;
    created_at: Date;
    handled_at: Date | null;
  }>(
    `SELECT id, seq, direction, author, kind, body_enc, status, created_at, handled_at FROM messages
     WHERE company_id = $1 AND customer_id = $2 ORDER BY seq DESC LIMIT $3`,
    [companyId, customerId, limit],
  );
  return rows.reverse().map((r) => ({
    id: r.id,
    seq: r.seq,
    direction: r.direction,
    author: r.author,
    kind: r.kind,
    text: cipher.decrypt('body', r.id, r.body_enc),
    status: r.status,
    createdAt: r.created_at,
    handledAt: r.handled_at,
  }));
}

export async function markHandled(tx: Tx, companyId: string, ids: string[]): Promise<void> {
  if (ids.length) await tx.query('UPDATE messages SET handled_at = now() WHERE company_id = $1 AND id = ANY($2)', [companyId, ids]);
}

export async function markAllHandled(tx: Tx, companyId: string, customerId: string): Promise<void> {
  await tx.query("UPDATE messages SET handled_at = now() WHERE company_id = $1 AND customer_id = $2 AND direction = 'in' AND handled_at IS NULL", [
    companyId,
    customerId,
  ]);
}

export interface Conversation {
  customerId: string;
  name: string;
  status: CustomerStatus;
  aiPaused: boolean;
  waiting: boolean;
  lastText: string;
  lastFromCustomer: boolean;
  lastAt: Date;
}

/** Every chat, the one with the newest message first. */
export async function listConversations(tx: Tx, cipher: CompanyCipher, companyId: string): Promise<Conversation[]> {
  const { rows } = await tx.query<{
    id: string;
    customer_id: string;
    seq: string;
    direction: 'in' | 'out';
    body_enc: Buffer;
    created_at: Date;
    name_enc: Buffer;
    status: CustomerStatus;
    ai_paused: boolean;
    waiting: boolean;
  }>(
    `SELECT DISTINCT ON (m.customer_id) m.id, m.customer_id, m.seq, m.direction, m.body_enc, m.created_at,
            c.name_enc, c.status, c.ai_paused,
            EXISTS (SELECT 1 FROM questions q WHERE q.company_id = m.company_id AND q.customer_id = m.customer_id AND q.answered_at IS NULL) AS waiting
     FROM messages m JOIN customers c ON c.company_id = m.company_id AND c.id = m.customer_id
     WHERE m.company_id = $1 AND m.status <> 'cancelled'
     ORDER BY m.customer_id, m.seq DESC`,
    [companyId],
  );
  return rows
    .sort((a, b) => Number(BigInt(b.seq) - BigInt(a.seq)))
    .map((r) => ({
      customerId: r.customer_id,
      name: cipher.decrypt('name', r.customer_id, r.name_enc),
      status: r.status,
      aiPaused: r.ai_paused,
      waiting: r.waiting,
      lastText: cipher.decrypt('body', r.id, r.body_enc),
      lastFromCustomer: r.direction === 'in',
      lastAt: r.created_at,
    }));
}

/** Drops replies that have not left yet (the customer asked to stop, or the owner took over). */
export async function cancelQueued(tx: Tx, companyId: string, customerId: string, authors: Author[]): Promise<void> {
  await tx.query(
    "UPDATE messages SET status = 'cancelled' WHERE company_id = $1 AND customer_id = $2 AND status = 'queued' AND author = ANY($3)",
    [companyId, customerId, authors],
  );
}
