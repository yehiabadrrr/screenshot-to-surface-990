'use client';
import Link from 'next/link';
import { useState } from 'react';
import { Submit } from '../../../components/Submit';
import { Phone, STATUS_LABELS, StatusChip } from '../../../components/ui';
import type { Customer, CustomerStatus } from '../../../data/customers';
import { Core } from '../../../lib/engine';
import { ago, dayMonthYear, daysBetween, longDay, num, timeLabel } from '../../../lib/time';
import { removeCustomer } from './actions';

export type ListedCustomer = Pick<Customer, 'id' | 'name' | 'phone' | 'dueDate' | 'status' | 'visit'>;

export function CustomerList({ customers, today }: { customers: ListedCustomer[]; today: string }) {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<CustomerStatus | ''>('');
  const [shown, setShown] = useState(30);
  const q = Core.text(query).toLowerCase();
  const found = customers.filter((c) => (!status || c.status === status) && (!q || c.name.toLowerCase().includes(q) || c.phone.includes(q)));

  return (
    <section className="card">
      <div className="row">
        <input className="grow" type="search" placeholder="دوّروا باسم أو رقم" aria-label="بحث" value={query} onChange={(e) => setQuery(e.target.value)} />
        <select
          aria-label="الحالة"
          style={{ width: 'auto' }}
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as CustomerStatus | '');
            setShown(30);
          }}
        >
          <option value="">كل الحالات</option>
          {(Object.keys(STATUS_LABELS) as CustomerStatus[]).map((s) => (
            <option key={s} value={s}>
              {STATUS_LABELS[s][0]}
            </option>
          ))}
        </select>
      </div>
      {found.length === 0 && <p className="soft">مفيش حد بالاختيارات دي.</p>}
      <ul className="plain list">
        {found.slice(0, shown).map((c) => {
          const late = daysBetween(c.dueDate, today);
          return (
            <li key={c.id}>
              <div className="item">
                <Link href={`/chats/${c.id}`}>
                  <strong>{c.name}</strong>
                </Link>
                <span className="end">
                  <StatusChip status={c.status} />
                </span>
                <span className="soft small">
                  <Phone number={c.phone} />
                </span>
                <span className="end small">
                  {c.visit ? (
                    <span className="ok">
                      {longDay(c.visit.date)}، {timeLabel(c.visit.time)}
                    </span>
                  ) : late > 0 ? (
                    <span className="warn">فات من {ago(late)}</span>
                  ) : (
                    <span className="soft">ميعاده {dayMonthYear(c.dueDate)}</span>
                  )}
                </span>
              </div>
              <div className="row spread">
                <Link className="small" href={`/chats/${c.id}`}>
                  المحادثة
                </Link>
                <form action={removeCustomer.bind(null, c.id)}>
                  <Submit className="danger small" confirm="هنمسح العميل ومحادثته وزياراته نهائيًا. متأكدين؟">
                    امسح
                  </Submit>
                </form>
              </div>
            </li>
          );
        })}
      </ul>
      {found.length > shown && (
        <button type="button" className="quiet" onClick={() => setShown((s) => s + 100)}>
          اعرضوا كمان ({num(found.length - shown)})
        </button>
      )}
    </section>
  );
}
