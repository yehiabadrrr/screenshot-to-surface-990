// Sends one queued message, at most once: it is marked 'sending' before it leaves, so after a crash it is
// never sent again (it shows as 'unknown' instead).
import { finishJob, failJob, type Job } from '../data/jobs';
import { getCompany } from '../data/companies';
import { cipherFor, withCompany } from '../lib/db';
import { log } from '../lib/log';
import { NotSentError, transportFor, type Transport } from '../transport';

export async function processSend(job: Job, override?: Transport): Promise<void> {
  const { companyId, refId: messageId } = job;
  const outbound = await withCompany(companyId, async (tx) => {
    const { rows } = await tx.query<{ customer_id: string; status: string; body_enc: Buffer; dedupe_key: string | null }>(
      'SELECT customer_id, status, body_enc, dedupe_key FROM messages WHERE company_id = $1 AND id = $2 FOR UPDATE',
      [companyId, messageId],
    );
    const message = rows[0];
    if (!message || message.status !== 'queued') {
      // A message left 'sending' by a crash may or may not have gone: never send it again.
      if (message?.status === 'sending') {
        await tx.query("UPDATE messages SET status = 'unknown' WHERE company_id = $1 AND id = $2", [companyId, messageId]);
      }
      await finishJob(tx, companyId, job.id);
      return null;
    }
    const customer = await tx.query<{ status: string; phone_enc: Buffer }>(
      'SELECT status, phone_enc FROM customers WHERE company_id = $1 AND id = $2 FOR UPDATE',
      [companyId, message.customer_id],
    );
    const stopConfirmation = message.dedupe_key?.startsWith('stop:') ?? false;
    if (!customer.rows[0] || (customer.rows[0].status === 'stopped' && !stopConfirmation)) {
      await tx.query("UPDATE messages SET status = 'cancelled' WHERE company_id = $1 AND id = $2", [companyId, messageId]);
      await finishJob(tx, companyId, job.id);
      return null;
    }
    await tx.query("UPDATE messages SET status = 'sending' WHERE company_id = $1 AND id = $2", [companyId, messageId]);
    const cipher = await cipherFor(tx, companyId);
    return {
      customerId: message.customer_id,
      company: await getCompany(tx, companyId),
      to: cipher.decrypt('phone', message.customer_id, customer.rows[0].phone_enc),
      text: cipher.decrypt('body', messageId, message.body_enc),
    };
  });
  if (!outbound) return;

  let providerId: string;
  try {
    const transport = override ?? transportFor(outbound.company);
    providerId = (await transport.send({ companyId, to: outbound.to, text: outbound.text })).providerId;
  } catch (error) {
    const notSent = error instanceof NotSentError;
    const code = notSent ? error.code : 'send_unknown';
    log.error('send.failed', error, { companyId, messageId, code });
    await withCompany(companyId, async (tx) => {
      await tx.query('UPDATE messages SET status = $3, error_code = $4 WHERE company_id = $1 AND id = $2', [
        companyId,
        messageId,
        notSent ? 'failed' : 'unknown',
        code,
      ]);
      await failJob(tx, companyId, job.id, code);
    });
    return;
  }

  await withCompany(companyId, async (tx) => {
    const { rows } = await tx.query<{ kind: string }>(
      "UPDATE messages SET status = 'sent', provider_id = $3, sent_at = now() WHERE company_id = $1 AND id = $2 RETURNING kind",
      [companyId, messageId, providerId],
    );
    await tx.query(
      `UPDATE customers SET last_message_at = now(), updated_at = now(),
         status = CASE WHEN status = 'ready' AND $3 IN ('first', 'followup') THEN 'messaged' ELSE status END
       WHERE company_id = $1 AND id = $2`,
      [companyId, outbound.customerId, rows[0]?.kind ?? 'text'],
    );
    await finishJob(tx, companyId, job.id);
  });
}
