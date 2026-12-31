// Small pieces shared by the screens.
import type { CustomerStatus } from '../data/customers';
import type { QuestionReason } from '../data/questions';

export function Logo({ path, size = 30 }: { path: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 56 56" aria-hidden="true">
      <circle cx="28" cy="28" r="28" fill="#FBFEFE" />
      <path d={path} fill="#0F86A8" />
    </svg>
  );
}

/** A number reads left to right, but stays where the Arabic text around it puts it. */
export const Phone = ({ number }: { number: string }) => <bdi dir="ltr">{number}</bdi>;

export const LockIcon = () => (
  <svg width="26" height="26" viewBox="0 0 24 24" fill="none" strokeWidth="2.2" aria-hidden="true">
    <rect x="4" y="10.5" width="16" height="10.5" rx="3" />
    <path d="M8 10.5V7a4 4 0 0 1 8 0v3.5" />
  </svg>
);

export const STATUS_LABELS: Record<CustomerStatus, [string, string]> = {
  ready: ['لسه ما اتبعتلوش', ''],
  messaged: ['مستنيين رده', ''],
  replied: ['رد', 'sea'],
  booked: ['حاجز', 'sea'],
  done: ['اتعمل', ''],
  later: ['نفكّره بعدين', ''],
  stopped: ['طلب إيقاف', 'amber'],
};

export function StatusChip({ status }: { status: CustomerStatus }) {
  const [label, tone] = STATUS_LABELS[status];
  return <span className={`chip ${tone}`}>{label}</span>;
}

export const REASON_LABELS: Record<QuestionReason, string> = {
  unsure: 'سؤال محتاج ردكم',
  complaint: 'شكوى',
  price: 'سؤال عن سعر أو خصم',
  api_down: 'المساعد ماقدرش يرد',
  media: 'رسالة صوتية أو صورة',
  guard: 'المساعد كان هيقول حاجة مش مكتوبة عندكم',
  stopped: 'عميل طلب الإيقاف',
  message: 'رسالة وانتم ماسكين المحادثة',
  other: 'محتاج ردكم',
};
