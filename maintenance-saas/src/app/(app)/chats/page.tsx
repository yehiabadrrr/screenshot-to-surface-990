import Link from 'next/link';
import { AutoRefresh } from '../../../components/AutoRefresh';
import { StatusChip } from '../../../components/ui';
import { listConversations } from '../../../data/messages';
import { cipherFor, withCompany } from '../../../lib/db';
import { requireSession } from '../../../lib/session';

export default async function ChatsPage() {
  const { companyId } = await requireSession();
  const chats = await withCompany(companyId, async (tx) => listConversations(tx, await cipherFor(tx, companyId), companyId));
  return (
    <>
      <AutoRefresh seconds={5} />
      <h2>المحادثات</h2>
      {chats.length === 0 ? (
        <p className="card soft">لسه مفيش رسايل. بعد ما توافقوا على أول رسالة، المحادثات هتظهر هنا.</p>
      ) : (
        <section className="card">
          <ul className="plain list">
            {chats.map((c) => (
              <li key={c.customerId}>
                <Link className="item" href={`/chats/${c.customerId}`}>
                  <strong>{c.name}</strong>
                  <span className="end">
                    {c.waiting ? <span className="chip amber">مستني ردكم</span> : <StatusChip status={c.status} />}
                  </span>
                  <span className="soft small" style={{ gridColumn: '1 / -1', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {c.lastFromCustomer ? 'العميل: ' : ''}
                    <bdi>{c.lastText.split('\n')[0]}</bdi>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
