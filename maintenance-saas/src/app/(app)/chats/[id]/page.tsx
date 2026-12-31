import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AutoRefresh } from '../../../../components/AutoRefresh';
import { Submit } from '../../../../components/Submit';
import { Thread } from '../../../../components/Thread';
import { Phone, REASON_LABELS, StatusChip } from '../../../../components/ui';
import { getCustomer } from '../../../../data/customers';
import { listThread } from '../../../../data/messages';
import { listOpenQuestions } from '../../../../data/questions';
import { cipherFor, withCompany } from '../../../../lib/db';
import { requireSession } from '../../../../lib/session';
import { cairoToday, dayMonthYear, longDay, timeLabel } from '../../../../lib/time';
import { book, remove, reply, resolve, takeOver } from './actions';

const BOOK_PROBLEMS: Record<string, string> = {
  already_booked: 'العميل عنده ميعاد محجوز بالفعل.',
  past: 'اختاروا يوم من النهارده وانتم رايحين.',
  bad_input: 'اختاروا اليوم والساعة.',
};

export default async function ChatPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ book?: string }>;
}) {
  const { companyId } = await requireSession();
  const { id } = await params;
  const { book: bookProblem } = await searchParams;
  const data = await withCompany(companyId, async (tx) => {
    const cipher = await cipherFor(tx, companyId);
    const customer = await getCustomer(tx, cipher, companyId, id);
    if (!customer) return null;
    const messages = await listThread(tx, cipher, companyId, id);
    const question = (await listOpenQuestions(tx, cipher, companyId)).find((q) => q.customerId === id) ?? null;
    return { customer, messages, question };
  });
  if (!data) notFound();
  const { customer, messages, question } = data;
  const stopped = customer.status === 'stopped';

  return (
    <>
      <AutoRefresh seconds={4} />
      <div className="row spread">
        <Link href="/chats">‹ كل المحادثات</Link>
        <StatusChip status={customer.status} />
      </div>
      <section className="card">
        <h2>{customer.name}</h2>
        <p className="soft">
          <Phone number={customer.phone} /> · الميعاد {dayMonthYear(customer.dueDate)}
        </p>
        {customer.visit && (
          <p className="ok">
            محجوز: {longDay(customer.visit.date)}، {timeLabel(customer.visit.time)}
          </p>
        )}
        {question && (
          <div className="row spread">
            <span className="chip amber">{REASON_LABELS[question.reason]}</span>
            <form action={resolve.bind(null, id)}>
              <button type="submit" className="quiet">
                اتحلّ
              </button>
            </form>
          </div>
        )}
      </section>

      <div className="phone">
        <header>
          <span>{customer.name}</span>
          <span className="small">{customer.aiPaused ? 'انتم اللي بتردّوا' : 'المساعد بيرد'}</span>
        </header>
        <div className="talk">
          <Thread messages={messages} />
        </div>
        {stopped ? (
          <p className="says">العميل طلب إيقاف الرسايل، فمش هنبعتله من هنا. لو لازم، كلّموه بنفسكم.</p>
        ) : (
          <form className="send" action={reply.bind(null, id)}>
            <textarea name="text" rows={2} required maxLength={2000} aria-label="ردكم" placeholder="ردّوا بنفسكم (المساعد هيسكت)" />
            <Submit className="go">ابعتوا</Submit>
          </form>
        )}
      </div>

      {!stopped && (
        <form action={takeOver.bind(null, id, !customer.aiPaused)}>
          <Submit className="quiet wide">{customer.aiPaused ? 'رجّعوا المحادثة للمساعد' : 'وقّفوا المساعد لهذا العميل'}</Submit>
        </form>
      )}

      {!customer.visit && (
        <details className="card">
          <summary>احجزوا زيارة بنفسكم</summary>
          <form action={book.bind(null, id)} className="row">
            <label className="grow">
              اليوم
              <input type="date" name="date" required min={cairoToday()} />
            </label>
            <label className="grow">
              الساعة
              <input type="time" name="time" required />
            </label>
            <Submit className="go">احجزوا</Submit>
          </form>
        </details>
      )}
      {bookProblem && (
        <p className="warn" role="alert">
          {BOOK_PROBLEMS[bookProblem] ?? 'الميعاد ده ماينفعش.'}
        </p>
      )}

      <form action={remove.bind(null, id)}>
        <Submit className="danger wide" confirm="هنمسح العميل ومحادثته وزياراته نهائيًا. متأكدين؟">
          امسحوا العميل
        </Submit>
      </form>
    </>
  );
}
