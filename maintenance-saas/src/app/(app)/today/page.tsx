import Link from 'next/link';
import { AutoRefresh } from '../../../components/AutoRefresh';
import { Phone, REASON_LABELS } from '../../../components/ui';
import { workerStatus } from '../../../data/status';
import { todayOverview } from '../../../data/today';
import { industryOf } from '../../../lib/industries';
import { requireSession } from '../../../lib/session';
import { longDay, many, num, timeLabel } from '../../../lib/time';

export default async function TodayPage() {
  const { companyId } = await requireSession();
  const [today, worker] = await Promise.all([todayOverview(companyId), workerStatus()]);
  const industry = industryOf(today.company.industry);
  return (
    <>
      <AutoRefresh seconds={5} />
      <h2>النهارده {longDay(today.date)}</h2>

      {!worker.running && <p className="card warn">المساعد مش شغال دلوقتي، والردود هتستنى لحد ما يشتغل.</p>}
      {worker.running && !worker.ai && (
        <p className="card warn">المساعد لسه مش متوصل بالذكاء الاصطناعي: هيقول للعميل إن زميل هيرد عليه، والسؤال هيظهر هنا.</p>
      )}

      {today.customers === 0 ? (
        <section className="card">
          <h3>لسه مفيش عملاء</h3>
          <p>افتحوا كشف العملاء وهنقول لكم مين {industry.late}.</p>
          <Link className="button go wide" href="/customers/import">
            افتحوا كشف العملاء
          </Link>
        </section>
      ) : (
        <section className="hero">
          <b>{num(today.overdue)}</b>
          <h3>{today.overdue === 0 ? 'محدش' : today.overdue > 2 && today.overdue < 11 ? 'عملاء' : 'عميل'} {industry.late}</h3>
          <p>
            العملاء المحفوظين: {num(today.customers)}.{' '}
            {today.bookedThisMonth === 0
              ? 'لسه مفيش زيارات اتحجزت الشهر ده.'
              : `${many(today.bookedThisMonth, 'زيارة واحدة اتحجزت', 'زيارتين اتحجزوا', 'زيارات اتحجزت', 'زيارة اتحجزت')} الشهر ده.`}
          </p>
        </section>
      )}

      {!today.company.settingsConfirmedAt && (
        <section className="card">
          <p>
            <strong>راجعوا الإعدادات قبل أول رسالة:</strong> كلام الرسالة، والأسعار، ومواعيد الزيارات.
          </p>
          <Link className="button quiet" href="/settings">
            افتحوا الإعدادات
          </Link>
        </section>
      )}

      <section className="card">
        <h3>أسئلة مستنياكم</h3>
        {today.questions.length === 0 ? (
          <p className="soft">مفيش حاجة مستنية ردكم.</p>
        ) : (
          <ul className="plain list">
            {today.questions.map((q) => (
              <li key={q.customerId}>
                <Link className="item" href={`/chats/${q.customerId}`}>
                  <strong>{q.name}</strong>
                  <span className="chip amber">{REASON_LABELS[q.reason]}</span>
                  {q.note && (
                    <span className="soft small" dir="auto">
                      {q.note}
                    </span>
                  )}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card">
        <h3>زيارات النهارده</h3>
        {today.visits.length === 0 ? (
          <p className="soft">مفيش زيارات النهارده.</p>
        ) : (
          <ul className="plain list">
            {today.visits.map((v) => (
              <li key={v.id}>
                <Link className="item" href="/visits">
                  <strong>{v.name}</strong>
                  <span className="end">{timeLabel(v.time)}</span>
                  <span className="soft small">
                    <Phone number={v.phone} />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      {today.toRemind.length > 0 && (
        <section className="card">
          <h3>طلبوا نفكّرهم، وجه معادهم</h3>
          <ul className="plain list">
            {today.toRemind.map((r) => (
              <li key={r.customerId}>
                <Link className="item" href={`/chats/${r.customerId}`}>
                  <strong>{r.name}</strong>
                  <span className="end soft">{longDay(r.remindOn)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
