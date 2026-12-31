// What the owner does in a chat: answering personally (which pauses the assistant), handing it back,
// closing a question, booking a visit.
import { cipherFor, withCompany } from '../lib/db';
import { cairoToday, type IsoDate } from '../lib/time';
import { getCompany } from './companies';
import { getCustomer, setAiPaused } from './customers';
import { cancelQueued, markAllHandled, queueMessage } from './messages';
import { closeQuestions } from './questions';
import { bookVisit, type BookResult } from './visits';

export type ReplyOutcome = 'queued' | 'stopped' | 'missing' | 'empty';

export async function ownerReply(companyId: string, customerId: string, text: string): Promise<ReplyOutcome> {
  const body = text.trim().slice(0, 2000);
  if (!body) return 'empty';
  return withCompany(companyId, async (tx) => {
    const cipher = await cipherFor(tx, companyId);
    const customer = await getCustomer(tx, cipher, companyId, customerId);
    if (!customer) return 'missing';
    if (customer.status === 'stopped') return 'stopped'; // they asked us to stop writing
    await setAiPaused(tx, companyId, customerId, true);
    await cancelQueued(tx, companyId, customerId, ['ai']);
    await markAllHandled(tx, companyId, customerId);
    await queueMessage(tx, cipher, companyId, { customerId, author: 'owner', kind: 'text', text: body });
    await closeQuestions(tx, companyId, customerId);
    return 'queued';
  });
}

/** Pause the assistant for this customer, or give the chat back to it. */
export async function setTakenOver(companyId: string, customerId: string, taken: boolean): Promise<void> {
  await withCompany(companyId, async (tx) => {
    const cipher = await cipherFor(tx, companyId);
    if (!(await getCustomer(tx, cipher, companyId, customerId))) return;
    await setAiPaused(tx, companyId, customerId, taken);
    if (taken) {
      await cancelQueued(tx, companyId, customerId, ['ai']);
      await markAllHandled(tx, companyId, customerId);
    }
  });
}

export async function resolveQuestion(companyId: string, customerId: string): Promise<void> {
  await withCompany(companyId, (tx) => closeQuestions(tx, companyId, customerId));
}

export async function ownerBook(companyId: string, customerId: string, date: IsoDate, time: string, today: IsoDate = cairoToday()): Promise<BookResult> {
  return withCompany(companyId, async (tx) => {
    const company = await getCompany(tx, companyId);
    const cipher = await cipherFor(tx, companyId);
    if (!(await getCustomer(tx, cipher, companyId, customerId))) return { ok: false, problem: 'bad_input' };
    return bookVisit(tx, company, customerId, date, time, 'owner', today);
  });
}
