import Link from 'next/link';
import type { ReactNode } from 'react';
import { Tabs } from '../../components/Tabs';
import { Logo } from '../../components/ui';
import { getCompany } from '../../data/companies';
import { liveSendingAllowed } from '../../lib/config';
import { withCompany } from '../../lib/db';
import { industryOf } from '../../lib/industries';
import { requireSession } from '../../lib/session';

export default async function AppLayout({ children }: { children: ReactNode }) {
  const { companyId } = await requireSession();
  const company = await withCompany(companyId, (tx) => getCompany(tx, companyId));
  const testMode = !(company.liveSending && liveSendingAllowed());
  return (
    <>
      <header className="top">
        <div className="top-in">
          <Logo path={industryOf(company.industry).icon} />
          <span>{company.name}</span>
        </div>
      </header>
      {testMode && (
        <div className="testbar" role="status">
          وضع التجربة: مفيش أي رسالة بتتبعت على واتساب. <Link href="/simulator">جرّبوا كأنكم العميل</Link>
        </div>
      )}
      <main className="page">{children}</main>
      <Tabs />
    </>
  );
}
