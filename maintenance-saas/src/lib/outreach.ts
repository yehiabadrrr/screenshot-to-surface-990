// The first message to the customers who are due, sent only after the owner approves it.
// Sending hours, the monthly limit and follow-ups come with automatic mode (stage 2).
import { approveFirstSend, getCompany, type Company } from '../data/companies';
import { listCustomers, type Customer } from '../data/customers';
import { queueMessage } from '../data/messages';
import { freeSlotsFor } from '../data/visits';
import type { CompanyCipher } from './crypto';
import { cipherFor, withCompany, type Tx } from './db';
import { outreachText } from './templates';
import { cairoToday, type IsoDate } from './time';

export interface SendPreview {
  count: number;
  /** The exact first message as the first customer in line would get it. */
  sample: string | null;
  settingsConfirmed: boolean;
}

/** Gets the first message now: due, never messaged in this cycle, and the owner isn't handling them. */
export const isDueForFirstMessage = (c: Customer, today: IsoDate): boolean => c.status === 'ready' && c.dueDate <= today && !c.aiPaused;

async function eligible(tx: Tx, cipher: CompanyCipher, companyId: string, today: IsoDate): Promise<Customer[]> {
  return (await listCustomers(tx, cipher, companyId)).filter((c) => isDueForFirstMessage(c, today));
}

async function textFor(tx: Tx, company: Company, today: IsoDate): Promise<(customer: Customer) => string> {
  const [slot] = await freeSlotsFor(tx, company, { limit: 1 }, today);
  return (customer) =>
    outreachText(company.settings.firstMessage, {
      name: customer.name,
      company: company.shortName || company.name,
      dueDate: customer.dueDate,
      today,
      offerDate: slot?.date ?? null,
    });
}

export async function previewFirstSend(companyId: string, today: IsoDate = cairoToday()): Promise<SendPreview> {
  return withCompany(companyId, async (tx) => {
    const company = await getCompany(tx, companyId);
    const list = await eligible(tx, await cipherFor(tx, companyId), companyId, today);
    const text = await textFor(tx, company, today);
    return { count: list.length, sample: list[0] ? text(list[0]) : null, settingsConfirmed: Boolean(company.settingsConfirmedAt) };
  });
}

/** The owner's approval. Each customer gets at most one first message per due date, however often this runs. */
export async function sendFirstMessages(companyId: string, today: IsoDate = cairoToday()): Promise<{ queued: number } | { error: 'settings' }> {
  return withCompany(companyId, async (tx) => {
    const company = await getCompany(tx, companyId);
    if (!company.settingsConfirmedAt) return { error: 'settings' as const };
    const cipher = await cipherFor(tx, companyId);
    const list = await eligible(tx, cipher, companyId, today);
    const text = await textFor(tx, company, today);
    let queued = 0;
    for (const customer of list) {
      const id = await queueMessage(tx, cipher, companyId, {
        customerId: customer.id,
        author: 'system',
        kind: 'first',
        text: text(customer),
        dedupeKey: `first:${customer.id}:${customer.dueDate}`,
        delayMs: queued * 300,
      });
      if (id) queued++;
    }
    await approveFirstSend(tx, companyId);
    return { queued };
  });
}
