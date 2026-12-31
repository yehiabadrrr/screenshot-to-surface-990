'use server';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { ownerBook, ownerReply, resolveQuestion, setTakenOver } from '../../../../data/owner';
import { deleteCustomer } from '../../../../data/customers';
import { isUuid, withCompany } from '../../../../lib/db';
import { requireSession } from '../../../../lib/session';

const refresh = (customerId: string) => revalidatePath(`/chats/${customerId}`);

export async function reply(customerId: string, form: FormData): Promise<void> {
  const { companyId } = await requireSession();
  if (!isUuid(customerId)) return;
  await ownerReply(companyId, customerId, String(form.get('text') ?? ''));
  refresh(customerId);
}

export async function takeOver(customerId: string, taken: boolean): Promise<void> {
  const { companyId } = await requireSession();
  if (!isUuid(customerId)) return;
  await setTakenOver(companyId, customerId, taken);
  refresh(customerId);
}

export async function resolve(customerId: string): Promise<void> {
  const { companyId } = await requireSession();
  if (!isUuid(customerId)) return;
  await resolveQuestion(companyId, customerId);
  refresh(customerId);
}

export async function book(customerId: string, form: FormData): Promise<void> {
  const { companyId } = await requireSession();
  if (!isUuid(customerId)) return;
  const result = await ownerBook(companyId, customerId, String(form.get('date') ?? ''), String(form.get('time') ?? '').slice(0, 5));
  redirect(`/chats/${customerId}${result.ok ? '' : `?book=${result.problem}`}`);
}

export async function remove(customerId: string): Promise<void> {
  const { companyId } = await requireSession();
  if (!isUuid(customerId)) return;
  await withCompany(companyId, (tx) => deleteCustomer(tx, companyId, customerId));
  redirect('/customers');
}
