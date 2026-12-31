'use server';
// The only data that leaves the owner's device from their file: name, mobile and date (and which date it
// is), for the customers they ticked. Anything else is refused.
import { revalidatePath } from 'next/cache';
import { importCustomers, ImportSchema, type ImportResult, type ImportRow } from '../../../../data/customers';
import { requireSession } from '../../../../lib/session';

export async function saveCustomers(rows: ImportRow[]): Promise<ImportResult | null> {
  const { companyId } = await requireSession();
  const parsed = ImportSchema.safeParse(rows);
  if (!parsed.success) return null;
  const result = await importCustomers(companyId, parsed.data);
  revalidatePath('/customers');
  revalidatePath('/today');
  return result;
}
