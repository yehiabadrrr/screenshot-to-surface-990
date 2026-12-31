import Link from 'next/link';
import { AutoRefresh } from '../../../components/AutoRefresh';
import { Submit } from '../../../components/Submit';
import { Thread } from '../../../components/Thread';
import { REASON_LABELS, StatusChip } from '../../../components/ui';
import { getCompany } from '../../../data/companies';
import { getCustomer, listCustomers } from '../../../data/customers';
import { listThread } from '../../../data/messages';
import { listOpenQuestions } from '../../../data/questions';
import { workerStatus } from '../../../data/status';
import { freeSlotsFor } from '../../../data/visits';
import { liveSendingAllowed } from '../../../lib/config';
import { cipherFor, withCompany } from '../../../lib/db';
import { industryOf } from '../../../lib/industries';
import { requireSession } from '../../../lib/session';
import { dayName, longDay, timeLabel } from '../../../lib/time';
import { sendAsCustomer } from './actions';

export default async function SimulatorPage({ searchParams }: { searchParams: Promise<{ c?: string }> }) {
  const { companyId } = await requireSession();
  const { c } = await searchParams;
  const worker = await workerStatus();
  const data = await withCompany(companyId, async (tx) => {
    const company = await getCompany(tx, companyId);
    const cipher = await cipherFor(tx, companyId);
    const customers = await listCustomers(tx, cipher, companyId);
    const chosen = customers.find((x) => x.id === c) ?? customers.find((x) => x.status !== 'ready') ?? customers[0];
    if (!chosen) return { company, customers, customer: null };
    const customer = (await getCustomer(tx, cipher, companyId, chosen.id))!;
    const messages = await listThread(tx, cipher, companyId, chosen.id);
    const question = (await listOpenQuestions(tx, cipher, companyId)).find((q) => q.customerId === chosen.id) ?? null;
    const slots = await freeSlotsFor(tx, company, { limit: 20, days: 3 });
    return { company, customers, customer, messages, question, slots };
  });

  if (data.company.liveSending && liveSendingAllowed()) {
    return <p className="card warn">التجربة مقفولة لأن الإرسال الحقيقي شغال.</p>;
  }
  if (!data.customer) {
    return (
      <section className="card">
        <p>احفظوا عميل واحد على الأقل، وبعدين ارجعوا هنا وردّوا مكانه.</p>
        <Link className="button go" href="/customers/import">
          افتحوا كشف العملاء
        </Link>
      </section>
    );
  }
  const { customer, customers, messages, question, slots, company } = data;
  const first = slots![0];
  const otherDay = slots!.find((s) => s.date !== first?.date);
  const chips = [
    first && `تمام، ${dayName(first.date)} ${timeLabel(first.time)}`,
    otherDay && `ينفع ${dayName(otherDay.date)}؟`,
    'بكام؟',
    industryOf(company.industry).questions[0],
    'مش دلوقتي',
    'إيقاف',
  ].filter((x): x is string => Boolean(x));
  const send = sendAsCustomer.bind(null, customer.id);

  return (
    <>
      <AutoRefresh seconds={2} />
      <h2>جرّبوا كأنكم العميل</h2>
      <p className="soft small">
        اللي هنا بيمشي من نفس الطريق اللي رسايل واتساب هتمشي منه، بس مفيش حاجة بتتبعت لأي حد. أول رسالة بتتبعت من صفحة <Link href="/customers">العملاء</Link>.
      </p>
      {!worker.running && <p className="card warn">المساعد مش شغال دلوقتي، والردود هتستنى.</p>}
      {worker.running && !worker.ai && (
        <p className="card warn">مفيش مفتاح للذكاء الاصطناعي، فالمساعد هيقول إن زميل هيرد. «إيقاف» والرسايل الصوتية شغالين عادي.</p>
      )}
      <form method="get" className="row">
        <select name="c" defaultValue={customer.id} className="grow" aria-label="العميل">
          {customers.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </select>
        <button type="submit" className="quiet">
          اختاروا
        </button>
      </form>

      <div className="phone">
        <header>
          <span>{customer.name}</span>
          <StatusChip status={customer.status} />
        </header>
        <div className="talk">
          <Thread messages={messages!} />
        </div>
        <form className="says" action={send}>
          {chips.map((chip) => (
            <Submit key={chip} name="text" value={chip}>
              {chip}
            </Submit>
          ))}
          <Submit name="kind" value="voice" className="quiet">
            🎤 رسالة صوتية
          </Submit>
          <Submit name="kind" value="image" className="quiet">
            📷 صورة
          </Submit>
        </form>
        <form className="send" action={send}>
          <textarea name="text" rows={2} required aria-label="رسالة العميل" placeholder="اكتبوا رسالة كأنكم العميل (ممكن فرانكو)" />
          <Submit className="go">ابعتوا</Submit>
        </form>
      </div>

      {(customer.visit || question) && (
        <section className="card">
          {customer.visit && (
            <p className="ok">
              اتحجز: {longDay(customer.visit.date)}، {timeLabel(customer.visit.time)}. <Link href="/visits">الزيارات</Link>
            </p>
          )}
          {question && (
            <p>
              <span className="chip amber">{REASON_LABELS[question.reason]}</span> ظاهر في <Link href="/today">النهارده</Link>.
            </p>
          )}
        </section>
      )}
    </>
  );
}
