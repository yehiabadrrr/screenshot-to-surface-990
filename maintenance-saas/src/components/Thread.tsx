// A conversation as the owner sees it: the company on one side, the customer on the other, like the demo.
import type { ThreadMessage } from '../data/messages';
import { dayMonth, cairoNow, timeLabel } from '../lib/time';

const AUTHORS = { ai: 'المساعد', owner: 'انتم', system: 'رسالة تلقائية', customer: '' };
const SEND_STATUS: Partial<Record<ThreadMessage['status'], string>> = {
  queued: 'بتتبعت…',
  sending: 'بتتبعت…',
  failed: 'ماتبعتتش',
  unknown: 'مش متأكدين إنها وصلت',
  delivered: 'وصلت',
  read: 'اتقرت',
};

function when(at: Date): string {
  const now = cairoNow(at);
  return `${dayMonth(now.date)}، ${timeLabel(`${String(now.hour).padStart(2, '0')}:${String(now.minute).padStart(2, '0')}`)}`;
}

export function Thread({ messages }: { messages: ThreadMessage[] }) {
  const visible = messages.filter((m) => m.status !== 'cancelled');
  if (!visible.length) return <p className="bubble co">لسه مفيش رسايل.</p>;
  return visible.map((m) => (
    <p key={m.id} className={`bubble ${m.direction === 'in' ? 'me' : 'co'}`}>
      <span dir="auto" className="words">
        {m.text}
      </span>
      <small>
        {[AUTHORS[m.author], when(m.createdAt), SEND_STATUS[m.status]].filter(Boolean).join(' · ')}
      </small>
    </p>
  ));
}
