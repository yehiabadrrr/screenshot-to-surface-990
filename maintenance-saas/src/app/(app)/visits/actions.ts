'use server';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { getCompany } from '../../../data/companies';
import { moveVisit, setVisitStatus } from '../../../data/visits';
import { isUuid, withCompany } from '../../../lib/db';
import { requireSession } from '../../../lib/session';

export async function markVisit(visitId: string, status: 'done' | 'no_show' | 'cancelled'): Promise<void> {
  const { companyId } = await requireSession();
  if (!isUuid(visitId) || !['done', 'no_show', 'cancelled'].includes(status)) return;
  await withCompany(companyId, async (tx) => setVisitStatus(tx, await getCompany(tx, companyId), visitId, status));
  revalidatePath('/visits');
}

export async function reschedule(customerId: string, form: FormData): Promise<void> {
  const { companyId } = await requireSession();
  if (!isUuid(customerId)) return;
  const result = await withCompany(companyId, async (tx) =>
    moveVisit(tx, await getCompany(tx, companyId), customerId, String(form.get('date') ?? ''), String(form.get('time') ?? '').slice(0, 5), 'owner'),
  );
  redirect(result.ok ? '/visits' : `/visits?problem=${result.problem}`);
}
