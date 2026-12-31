import Link from 'next/link';
import { AutoRefresh } from '../../../components/AutoRefresh';
import { Submit } from '../../../components/Submit';
import { listCustomers } from '../../../data/customers';
import { cipherFor, withCompany } from '../../../lib/db';
import { isDueForFirstMessage, previewFirstSend } from '../../../lib/outreach';
import { requireSession } from '../../../lib/session';
import { cairoToday, clientsCount, forClients, num } from '../../../lib/time';
import { approveAndSend } from './actions';
import { CustomerList } from './CustomerList';

export default async function CustomersPage() {
  const { companyId } = await requireSession();
  const today = cairoToday();
  const [preview, customers] = await Promise.all([
    previewFirstSend(companyId, today),
    withCompany(companyId, async (tx) => listCustomers(tx, await cipherFor(tx, companyId), companyId)),
  ]);
  const waiting = customers.filter((c) => isDueForFirstMessage(c, today));

  return (
    <>
      <AutoRefresh seconds={5} />
      <div className="row spread">
        <h2>العملاء ({num(customers.length)})</h2>
        <Link className="button go" href="/customers/import">
          افتحوا كشف
        </Link>
      </div>

      {preview.count > 0 && (
        <section className="card">
          <h3>
            {preview.count === 1
              ? 'عميل واحد جه ميعاده ولسه ما اتبعتلوش'
              : `${clientsCount(preview.count)} جه ميعادهم ولسه ما اتبعتلهمش`}
          </h3>
          <p className="small soft">الرسالة هتوصل كده (بمثال أول واحد فيهم):</p>
          <div className="phone">
            <div className="talk" style={{ minHeight: 0 }}>
              <p className="bubble co">{preview.sample}</p>
            </div>
          </div>
          <details>
            <summary>مين هيوصله؟</summary>
            <p className="small">{waiting.map((c) => c.name).join('، ')}</p>
          </details>
          {preview.settingsConfirmed ? (
            <form action={approveAndSend}>
              <Submit className="go wide" confirm={`هنبعت الرسالة دي ${forClients(preview.count)}. موافقين؟`}>
                موافقين، ابعتوا
              </Submit>
            </form>
          ) : (
            <>
              <p className="warn">قبل أول رسالة: راجعوا الإعدادات واحفظوها (الكلام، والأسعار، والمواعيد).</p>
              <Link className="button quiet" href="/settings">
                افتحوا الإعدادات
              </Link>
            </>
          )}
        </section>
      )}

      {customers.length === 0 ? (
        <p className="card soft">لسه مفيش عملاء محفوظين. افتحوا كشف العملاء واختاروا منه.</p>
      ) : (
        <CustomerList
          today={today}
          customers={customers.map(({ id, name, phone, dueDate, status, visit }) => ({ id, name, phone, dueDate, status, visit }))}
        />
      )}
    </>
  );
}
