'use server';
// Play the customer. It goes through handleInbound, the same door the WhatsApp webhook will use.
import { randomUUID } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { getCompany } from '../../../data/companies';
import { getCustomer } from '../../../data/customers';
import { liveSendingAllowed } from '../../../lib/config';
import { cipherFor, isUuid, withCompany } from '../../../lib/db';
import { handleInbound, type InboundType } from '../../../lib/inbound';
import { requireSession } from '../../../lib/session';

export async function sendAsCustomer(customerId: string, form: FormData): Promise<void> {
  const { companyId } = await requireSession();
  if (!isUuid(customerId)) return;
  const { company, customer } = await withCompany(companyId, async (tx) => ({
    company: await getCompany(tx, companyId),
    customer: await getCustomer(tx, await cipherFor(tx, companyId), companyId, customerId),
  }));
  // Never when messages are real: a pretend customer message would get a real reply.
  if (!customer || (company.liveSending && liveSendingAllowed())) return;
  const kind = String(form.get('kind') ?? 'text');
  const type: InboundType = kind === 'voice' || kind === 'image' ? kind : 'text';
  await handleInbound(companyId, { from: customer.phone, providerId: `sim.in.${randomUUID()}`, type, text: String(form.get('text') ?? '') });
  revalidatePath('/simulator');
}
