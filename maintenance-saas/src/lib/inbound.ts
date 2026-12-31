// A message from a customer. The simulator calls this now; the WhatsApp webhook will call it in stage 3, so
// both use the same path. Opt-out words are handled here, by code, before the AI sees anything.
import { markStopped } from '../data/customers';
import { enqueueTurn } from '../data/jobs';
import { addMessage, cancelQueued, markHandled, queueMessage, type MessageKind } from '../data/messages';
import { openQuestion } from '../data/questions';
import { activeVisit } from '../data/visits';
import { cipherFor, withCompany } from './db';
import { Core } from './engine';
import { isStopMessage } from './stop';
import { STOP_CONFIRMATION } from './templates';

export type InboundType = 'text' | 'voice' | 'image' | 'location' | 'other';
export interface Inbound {
  /** The sender's number, as WhatsApp gives it (e.g. 2010…). */
  from: string;
  /** WhatsApp's message id: the same message delivered twice is stored once. */
  providerId: string;
  type: InboundType;
  text: string;
}
export type InboundOutcome = 'ignored' | 'duplicate' | 'stopped' | 'queued' | 'waiting';

/** Waits a little so that a few messages in a row get one answer. */
export const REPLY_DELAY_MS = 2500;

const LABELS: Record<Exclude<InboundType, 'text'>, string> = { voice: 'رسالة صوتية', image: 'صورة', location: 'لوكيشن', other: 'ملف' };

export async function handleInbound(companyId: string, message: Inbound, delayMs = REPLY_DELAY_MS): Promise<InboundOutcome> {
  const phone = Core.parsePhone(message.from);
  if (!phone) return 'ignored';
  const kind: MessageKind = message.type;
  const text = message.type === 'text' ? message.text.trim().slice(0, 4000) : LABELS[message.type];
  if (!text) return 'ignored';

  return withCompany(companyId, async (tx): Promise<InboundOutcome> => {
    const cipher = await cipherFor(tx, companyId);
    const { rows } = await tx.query<{ id: string; status: string; ai_paused: boolean }>(
      'SELECT id, status, ai_paused FROM customers WHERE company_id = $1 AND phone_hash = $2 FOR UPDATE',
      [companyId, cipher.phoneHash(phone)],
    );
    const customer = rows[0];
    if (!customer) return 'ignored'; // numbers that aren't on the list are not stored at all

    const id = await addMessage(tx, cipher, companyId, {
      customerId: customer.id,
      direction: 'in',
      author: 'customer',
      kind,
      text,
      status: 'received',
      providerId: message.providerId,
    });
    if (!id) return 'duplicate';
    await tx.query(
      `UPDATE customers SET last_inbound_at = now(), updated_at = now(),
         status = CASE WHEN status IN ('ready', 'messaged', 'done', 'later') THEN 'replied' ELSE status END
       WHERE company_id = $1 AND id = $2`,
      [companyId, customer.id],
    );

    if (kind === 'text' && isStopMessage(text)) {
      if (customer.status !== 'stopped') {
        await markStopped(tx, companyId, customer.id);
        await cancelQueued(tx, companyId, customer.id, ['ai', 'owner', 'system']);
        await queueMessage(tx, cipher, companyId, {
          customerId: customer.id,
          author: 'system',
          kind: 'text',
          text: STOP_CONFIRMATION,
          dedupeKey: `stop:${customer.id}:${id}`,
        });
        // A booked visit stays booked; the owner should know the customer asked to stop.
        if (await activeVisit(tx, companyId, customer.id)) await openQuestion(tx, cipher, companyId, customer.id, 'stopped');
      }
      await markHandled(tx, companyId, [id]);
      return 'stopped';
    }
    if (customer.status === 'stopped' || customer.ai_paused) {
      // The assistant stays silent; the owner sees the message and can answer.
      await openQuestion(tx, cipher, companyId, customer.id, customer.status === 'stopped' ? 'stopped' : 'message');
      await markHandled(tx, companyId, [id]);
      return 'waiting';
    }
    await enqueueTurn(tx, companyId, customer.id, delayMs);
    return 'queued';
  });
}
