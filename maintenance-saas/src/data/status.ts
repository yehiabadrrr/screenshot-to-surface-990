// The worker says it is alive, so the screens can warn when nothing is answering.
import { pool } from '../lib/db';

export async function beat(ai: boolean): Promise<void> {
  await pool().query(
    `INSERT INTO heartbeats (service, ai, seen_at) VALUES ('worker', $1, now())
     ON CONFLICT (service) DO UPDATE SET ai = excluded.ai, seen_at = excluded.seen_at`,
    [ai],
  );
}

export async function workerStatus(): Promise<{ running: boolean; ai: boolean }> {
  const { rows } = await pool().query<{ ai: boolean; running: boolean }>(
    "SELECT ai, seen_at > now() - interval '90 seconds' AS running FROM heartbeats WHERE service = 'worker'",
  );
  const row = rows[0];
  return { running: Boolean(row?.running), ai: Boolean(row?.running && row.ai) };
}
