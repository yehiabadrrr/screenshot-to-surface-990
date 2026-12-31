'use client';
import { useState, useTransition, type FormEvent } from 'react';
import type { CompanySettings } from '../../../lib/company-settings';
import { saveAll, type SaveState } from './actions';

const DAYS = ['الأحد', 'الاتنين', 'التلات', 'الأربع', 'الخميس', 'الجمعة', 'السبت'];

export function SettingsForm({
  name,
  shortName,
  settings,
  priceLabel,
  priceExample,
  stopLine,
}: {
  name: string;
  shortName: string;
  settings: CompanySettings;
  priceLabel: string;
  priceExample: number;
  stopLine: string;
}) {
  const [state, setState] = useState<SaveState | null>(null);
  const [saving, start] = useTransition();

  // Submitting by hand keeps what was typed when something needs fixing.
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setState(null);
    start(async () => {
      try {
        setState(await saveAll(data));
      } catch {
        setState({ ok: false, message: 'ماقدرناش نحفظ. جرّبوا تاني.' });
      }
    });
  }

  const priceRows = [...settings.prices, ...Array.from({ length: Math.max(1, 3 - settings.prices.length) }, () => null)];
  const answerRows = [...settings.answers, null, null];
  const times = [...settings.visitTimes, '', ''];

  return (
    <form onSubmit={submit} style={{ display: 'grid', gap: 16 }}>
      <section className="card">
        <h3>الشركة</h3>
        <label>
          اسم الشركة
          <input name="name" required maxLength={80} defaultValue={name} />
        </label>
        <label>
          الاسم المختصر اللي بيظهر في الرسايل
          <input name="shortName" required maxLength={40} defaultValue={shortName} />
        </label>
      </section>

      <section className="card">
        <h3>كلام الرسالة</h3>
        <p className="soft small">
          بيتبدّلوا لوحدهم: {'{الاسم}'} و{'{الشركة}'} و{'{المدة}'} (فات من قد إيه) و{'{اليوم}'} (أقرب يوم فيه ميعاد).
        </p>
        <label>
          أول رسالة
          <textarea name="firstMessage" rows={4} required defaultValue={settings.firstMessage} />
        </label>
        <label>
          رسالة المتابعة (مرة واحدة بعد 3 أيام من غير رد)
          <textarea name="followUp" rows={4} required defaultValue={settings.followUp} />
        </label>
        <p className="soft small">السطر ده بيتضاف لوحده آخر كل رسالة: {stopLine}</p>
      </section>

      <section className="card">
        <h3>الأسعار</h3>
        <p className="soft small">المساعد مش بيقول أي سعر غير اللي مكتوب هنا. سيبوا الخانة فاضية لو مش عايزينه يقول سعر.</p>
        {priceRows.map((price, i) => (
          <div className="row" key={i}>
            <label className="grow">
              الخدمة
              <input name="priceLabel" maxLength={60} defaultValue={price?.label} placeholder={i === 0 ? priceLabel : ''} />
            </label>
            <label style={{ width: 110 }}>
              بالجنيه
              <input name="priceAmount" inputMode="numeric" defaultValue={price?.amount} placeholder={i === 0 ? String(priceExample) : ''} />
            </label>
          </div>
        ))}
      </section>

      <section className="card">
        <h3>معلومات المساعد يقدر يقولها</h3>
        <p className="soft small">اكتبوا الإجابات اللي تحبوا العميل يسمعها. اللي من غير إجابة، المساعد هيقول إن زميل هيرد.</p>
        {answerRows.map((row, i) => (
          <div key={i} style={{ display: 'grid', gap: 6 }}>
            <input name="question" maxLength={200} defaultValue={row?.q} placeholder="سؤال تاني" aria-label="السؤال" />
            <textarea name="answer" rows={2} maxLength={600} defaultValue={row?.a} aria-label="الإجابة" placeholder="الإجابة" />
          </div>
        ))}
        <label>
          معلومات تانية (المناطق، طرق الدفع، الضمان…)
          <textarea name="notes" rows={4} maxLength={3000} defaultValue={settings.notes} />
        </label>
      </section>

      <section className="card">
        <h3>المواعيد</h3>
        <label>
          الصيانة كل كام شهر؟
          <input name="cycleMonths" inputMode="numeric" required defaultValue={settings.cycleMonths} />
        </label>
        <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
          <legend style={{ fontWeight: 600, fontSize: 15 }}>أيام الأجازة</legend>
          <div className="row">
            {DAYS.map((day, i) => (
              <label className="check" key={day}>
                <input type="checkbox" name="closedDay" value={i} defaultChecked={settings.closedDays.includes(i)} />
                {day}
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
          <legend style={{ fontWeight: 600, fontSize: 15 }}>مواعيد الزيارات في اليوم</legend>
          <div className="row">
            {times.map((time, i) => (
              <input key={i} type="time" name="visitTime" defaultValue={time} style={{ width: 130 }} aria-label={`ميعاد ${i + 1}`} />
            ))}
          </div>
        </fieldset>
        <label>
          كام زيارة تنفع في نفس الميعاد؟
          <input name="perSlot" inputMode="numeric" required defaultValue={settings.perSlot} />
        </label>
      </section>

      <button type="submit" className="go wide" disabled={saving}>
        {saving ? 'بنحفظ…' : 'احفظوا الإعدادات'}
      </button>
      {state && (
        <p className={state.ok ? 'ok' : 'warn'} role="status">
          {state.message}
        </p>
      )}
    </form>
  );
}
