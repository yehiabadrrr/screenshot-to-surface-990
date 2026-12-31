// The queue the worker reads. Jobs hold ids only, never message text or numbers.
import { pool, type Tx } from '../lib/db';

export type JobKind = 'inbound' | 'send';
export interface Job {
  id: string;
  companyId: string;
  kind: JobKind;
  /** inbound: the customer id. send: the message id. */
  refId: string;
  attempts: number;
}

export async function enqueue(tx: Tx, companyId: string, kind: JobKind, refId: string, delayMs = 0): Promise<void> {
  await tx.query(
    "INSERT INTO jobs (company_id, kind, ref_id, run_at) VALUES ($1, $2, $3, now() + $4::int * interval '1 millisecond')",
    [companyId, kind, refId, delayMs],
  );
}

/** One waiting reply job per customer: a burst of messages pushes it a little later instead of adding more. */
export async function enqueueTurn(tx: Tx, companyId: string, customerId: string, delayMs: number): Promise<void> {
  const { rowCount } = await tx.query(
    `UPDATE jobs SET run_at = now() + $3::int * interval '1 millisecond'
     WHERE company_id = $1 AND kind = 'inbound' AND ref_id = $2
       AND done_at IS NULL AND failed_at IS NULL AND locked_at IS NULL`,
    [companyId, customerId, delayMs],
  );
  if (!rowCount) await enqueue(tx, companyId, 'inbound', customerId, delayMs);
}

/** Takes due jobs, across companies (through a narrow database function). Stale locks are taken over. */
export async function claimJobs(worker: string, limit: number): Promise<Job[]> {
  const { rows } = await pool().query<{ id: string; company_id: string; kind: JobKind; ref_id: string; attempts: number }>(
    "SELECT * FROM jobs_claim($1, $2, interval '5 minutes')",
    [worker, limit],
  );
  return rows.map((r) => ({ id: r.id, companyId: r.company_id, kind: r.kind, refId: r.ref_id, attempts: r.attempts }));
}

export async function finishJob(tx: Tx, companyId: string, id: string): Promise<void> {
  await tx.query('UPDATE jobs SET done_at = now(), locked_at = NULL WHERE company_id = $1 AND id = $2', [companyId, id]);
}

export async function retryJob(tx: Tx, companyId: string, id: string, delayMs: number, code: string): Promise<void> {
  await tx.query(
    `UPDATE jobs SET locked_at = NULL, error_code = $3, run_at = now() + $4::int * interval '1 millisecond'
     WHERE company_id = $1 AND id = $2`,
    [companyId, id, code, delayMs],
  );
}

export async function failJob(tx: Tx, companyId: string, id: string, code: string): Promise<void> {
  await tx.query('UPDATE jobs SET failed_at = now(), locked_at = NULL, error_code = $3 WHERE company_id = $1 AND id = $2', [
    companyId,
    id,
    code,
  ]);
}
