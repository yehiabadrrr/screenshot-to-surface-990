'use server';
import { revalidatePath } from 'next/cache';
import { deleteCustomer } from '../../../data/customers';
import { isUuid, withCompany } from '../../../lib/db';
import { sendFirstMessages } from '../../../lib/outreach';
import { requireSession } from '../../../lib/session';

/** The owner approved the list: queue the first message for everyone who is due. */
export async function approveAndSend(): Promise<void> {
  const { companyId } = await requireSession();
  await sendFirstMessages(companyId);
  revalidatePath('/customers');
}

export async function removeCustomer(customerId: string): Promise<void> {
  const { companyId } = await requireSession();
  if (!isUuid(customerId)) return;
  await withCompany(companyId, (tx) => deleteCustomer(tx, companyId, customerId));
  revalidatePath('/customers');
}
