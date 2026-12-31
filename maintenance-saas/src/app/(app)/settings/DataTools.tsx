'use client';
// Privacy rule 8: the owner can take everything with them, or delete everything, alone.
import { useActionState, useState } from 'react';
import { Submit } from '../../../components/Submit';
import { STATUS_LABELS } from '../../../components/ui';
import type { Export } from '../../../data/export';
import { loadXlsx } from '../../../lib/load-xlsx';
import { deleteEverything } from './actions';

const AUTHORS: Record<string, string> = { customer: 'العميل', ai: 'المساعد', owner: 'انتم', system: 'رسالة تلقائية' };
const VISITS: Record<string, string> = { booked: 'محجوزة', done: 'تمت', cancelled: 'اتلغت', no_show: 'ماجاش' };

export function ExportButton() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function download() {
    setBusy(true);
    setError('');
    try {
      const [XLSX, response] = await Promise.all([loadXlsx(), fetch('/api/export')]);
      if (!response.ok) throw new Error('export');
      const data = (await response.json()) as Export;
      const book = XLSX.utils.book_new();
      const add = (title: string, rows: Record<string, unknown>[]) =>
        XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(rows), title);
      add(
        'العملاء',
        data.customers.map((c) => ({
          الاسم: c.name,
          الموبايل: c.phone,
          التاريخ: c.maintenanceDate,
          'التاريخ ده': c.dateIsDue ? 'الميعاد الجاي' : 'آخر صيانة',
          'الميعاد الجاي': c.dueDate,
          الحالة: STATUS_LABELS[c.status][0],
        })),
      );
      add(
        'الزيارات',
        data.visits.map((v) => ({ اليوم: v.date, الساعة: v.time, الاسم: v.name, الموبايل: v.phone, الحالة: VISITS[v.status] })),
      );
      add(
        'المحادثات',
        data.messages.map((m) => ({ الاسم: m.name, الموبايل: m.phone, من: AUTHORS[m.from], الرسالة: m.text, الحالة: m.status, الوقت: m.at })),
      );
      add('الأسئلة', data.questions.map((q) => ({ الاسم: q.name, السبب: q.reason, ملاحظة: q.note ?? '' })));
      add(
        'الإعدادات',
        Object.entries({ name: data.company.name, industry: data.company.industry, ...data.company.settings }).map(([key, value]) => ({
          البند: key,
          القيمة: typeof value === 'string' ? value : JSON.stringify(value),
        })),
      );
      book.Workbook = { Views: [{ RTL: true }] };
      XLSX.writeFile(book, 'بياناتنا.xlsx');
    } catch {
      setError('ماقدرناش نجهز الملف. جرّبوا تاني.');
    }
    setBusy(false);
  }

  return (
    <>
      <button type="button" className="quiet" onClick={download} disabled={busy}>
        {busy ? 'بنجهز الملف…' : 'نزّلوا كل بياناتكم (Excel)'}
      </button>
      {error && <p className="warn">{error}</p>}
    </>
  );
}

export function DeleteEverything() {
  const [state, action] = useActionState(deleteEverything, null);
  return (
    <details>
      <summary>امسحوا كل حاجة نهائيًا</summary>
      <form action={action} style={{ display: 'grid', gap: 10 }}>
        <p className="warn">هيتمسح العملاء والمحادثات والزيارات والإعدادات وحسابكم، ومفيش رجوع. نزّلوا بياناتكم الأول لو محتاجينها.</p>
        <label>
          اكتبوا كلمة «امسح»
          <input name="word" required />
        </label>
        <label>
          كلمة السر
          <input name="password" type="password" required autoComplete="current-password" />
        </label>
        {state && <p className="warn">{state.message}</p>}
        <Submit className="danger wide" confirm="آخر سؤال: نمسح كل حاجة نهائيًا؟">
          امسحوا كل حاجة
        </Submit>
      </form>
    </details>
  );
}
