import Link from 'next/link';
import { Submit } from '../../../components/Submit';
import { Phone } from '../../../components/ui';
import { getCompany } from '../../../data/companies';
import { listVisits, type VisitRow, type VisitStatus } from '../../../data/visits';
import { cipherFor, withCompany } from '../../../lib/db';
import { requireSession } from '../../../lib/session';
import { addDays, cairoToday, longDay, timeLabel } from '../../../lib/time';
import { markVisit, reschedule } from './actions';

const LABELS: Record<VisitStatus, [string, string]> = {
  booked: ['محجوزة', 'sea'],
  done: ['تمت', ''],
  cancelled: ['اتلغت', ''],
  no_show: ['العميل ماجاش', 'amber'],
};

const MOVE_PROBLEMS: Record<string, string> = {
  past: 'اختاروا يوم من النهارده وانتم رايحين.',
  bad_input: 'اختاروا اليوم والساعة.',
  no_booking: 'الزيارة دي مابقتش محجوزة.',
};

export default async function VisitsPage({ searchParams }: { searchParams: Promise<{ problem?: string }> }) {
  const { companyId } = await requireSession();
  const { problem } = await searchParams;
  const today = cairoToday();
  const { visits, company } = await withCompany(companyId, async (tx) => ({
    visits: await listVisits(tx, await cipherFor(tx, companyId), companyId, addDays(today, -30), addDays(today, 60)),
    company: await getCompany(tx, companyId),
  }));
  // Visits of past days that nobody has recorded come first: they hold the next due date back.
  const unrecorded = visits.filter((v) => v.status === 'booked' && v.date < today);
  const upcoming = visits.filter((v) => v.date >= today && v.status !== 'cancelled');
  const recent = visits.filter((v) => v.date < today && v.status !== 'booked' && v.date >= addDays(today, -7)).reverse();
  const days = [...new Set(upcoming.map((v) => v.date))];

  const card = (v: VisitRow, showDate = false) => (
    <li key={v.id}>
      {showDate && <p className="warn small">{longDay(v.date)}</p>}
      <div className="item">
        <Link href={`/chats/${v.customerId}`}>
          <strong>{v.name}</strong>
        </Link>
        <span className="end">{timeLabel(v.time)}</span>
        <span className="soft small">
          <Phone number={v.phone} />
        </span>
        <span className="end">
          <span className={`chip ${LABELS[v.status][1]}`}>{LABELS[v.status][0]}</span>
        </span>
      </div>
      {v.status === 'booked' && (
        <>
          <div className="row">
            <form action={markVisit.bind(null, v.id, 'done')}>
              <Submit className="go">تمت</Submit>
            </form>
            <form action={markVisit.bind(null, v.id, 'no_show')}>
              <Submit className="quiet">ماجاش</Submit>
            </form>
            <form action={markVisit.bind(null, v.id, 'cancelled')}>
              <Submit className="quiet" confirm="نلغي الزيارة دي؟">
                اتلغت
              </Submit>
            </form>
          </div>
          <details>
            <summary>اتأجلت</summary>
            <form action={reschedule.bind(null, v.customerId)} className="row">
              <label className="grow">
                اليوم
                <input type="date" name="date" required min={today} defaultValue={v.date < today ? today : v.date} />
              </label>
              <label className="grow">
                الساعة
                <input type="time" name="time" required defaultValue={v.time} />
              </label>
              <Submit className="go">احفظوا</Submit>
            </form>
            <p className="soft small">لو محتاج يعرف الميعاد الجديد، ابعتوا له من المحادثة.</p>
          </details>
        </>
      )}
    </li>
  );

  return (
    <>
      <h2>الزيارات</h2>
      <p className="soft small">
        لما تعلّموا على الزيارة «تمت»، الميعاد الجاي للعميل بيتحسب بعد {company.settings.cycleMonths} شهور.
      </p>
      {problem && (
        <p className="warn" role="alert">
          {MOVE_PROBLEMS[problem] ?? 'ماقدرناش نغيّر الميعاد.'}
        </p>
      )}
      {unrecorded.length > 0 && (
        <section className="card">
          <h3>محتاجة تتسجل</h3>
          <ul className="plain list">{unrecorded.map((v) => card(v, true))}</ul>
        </section>
      )}
      {days.length === 0 && unrecorded.length === 0 && <p className="card soft">مفيش زيارات جاية لسه.</p>}
      {days.map((date) => (
        <section className="card" key={date}>
          <h3>{date === today ? `النهارده، ${longDay(date)}` : longDay(date)}</h3>
          <ul className="plain list">{upcoming.filter((v) => v.date === date).map((v) => card(v))}</ul>
        </section>
      ))}
      {recent.length > 0 && (
        <details className="card">
          <summary>آخر أسبوع</summary>
          <ul className="plain list">{recent.map((v) => card(v, true))}</ul>
        </details>
      )}
    </>
  );
}
