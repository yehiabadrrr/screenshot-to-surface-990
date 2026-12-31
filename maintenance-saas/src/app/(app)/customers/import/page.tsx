import Link from 'next/link';
import { getCompany } from '../../../../data/companies';
import { withCompany } from '../../../../lib/db';
import { requireSession } from '../../../../lib/session';
import { ImportList } from './ImportList';

export default async function ImportPage() {
  const { companyId } = await requireSession();
  const company = await withCompany(companyId, (tx) => getCompany(tx, companyId));
  return (
    <>
      <Link href="/customers">‹ العملاء</Link>
      <h2>افتحوا كشف العملاء</h2>
      <ImportList cycleMonths={company.settings.cycleMonths} />
    </>
  );
}
