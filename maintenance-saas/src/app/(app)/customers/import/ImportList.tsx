'use client';
// Privacy rules 1 and 2: the file is read here, in the browser, and never uploaded. Only the ticked
// customers' name, mobile and date are sent, after the owner sees exactly that.
import Link from 'next/link';
import { useEffect, useMemo, useState, useTransition } from 'react';
import { LockIcon } from '../../../../components/ui';
import type { ImportResult, ImportRow } from '../../../../data/customers';
import { Core, type ColumnMap, type Person, type Sheet } from '../../../../lib/engine';
import { loadXlsx } from '../../../../lib/load-xlsx';
import { ago, cairoToday, clientsCount, dayMonthYear, forClients, fromMs, num, toMs } from '../../../../lib/time';
import { saveCustomers } from './actions';

const CHUNK = 2000;

function readError(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  if (message === 'type') return 'النوع ده لسه مش بنقراه. افتحوا ملف Excel أو CSV، أو الصقوا الكشف.';
  if (/password|encrypt/i.test(message)) return 'الملف عليه باسورد. شيلوا الباسورد من Excel وجرّبوا تاني.';
  if (message === 'empty') return 'الملف فاضي.';
  return 'مقدرناش نفتح الملف. احفظوه من Excel بصيغة xlsx وجرّبوا تاني.';
}

export function ImportList({ cycleMonths }: { cycleMonths: number }) {
  const [sheets, setSheets] = useState<Sheet[] | null>(null);
  const [sheetIndex, setSheetIndex] = useState(0);
  const [map, setMap] = useState<ColumnMap | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState('');
  const [pasted, setPasted] = useState('');
  const [saving, startSaving] = useTransition();

  useEffect(() => {
    void loadXlsx().catch(() => {});
  }, []);

  const built = useMemo(() => {
    if (!sheets || !map || map.phone < 0 || map.date < 0) return null;
    return Core.build(sheets[sheetIndex]!.rows, map, cycleMonths, toMs(cairoToday()));
  }, [sheets, sheetIndex, map, cycleMonths]);
  const due = built?.people.filter((p) => p.days >= 0) ?? [];
  const later = built?.people.filter((p) => p.days < 0) ?? [];
  const chosen = built?.people.filter((p) => selected.has(p.phone)) ?? [];
  const rows: ImportRow[] = chosen.map((p) => ({ name: p.name, phone: p.phone, date: fromMs(p.date), dateIsDue: Boolean(map?.next) }));

  function open(next: Sheet[]) {
    if (!next[0]?.rows.length) return setError('الملف فاضي.');
    setSheets(next);
    setSheetIndex(0);
    setMap(Core.guess(next[0].rows));
    setSelected(new Set());
    setConfirming(false);
    setResult(null);
    setError('');
  }

  function close() {
    setSheets(null);
    setMap(null);
    setSelected(new Set());
    setConfirming(false);
    setPasted('');
    setError('');
  }

  async function readFile(file: File | undefined) {
    if (!file) return;
    if (file.size > 25e6) return setError('الملف كبير قوي. جرّبوا ملف أصغر من 25 ميجا.');
    try {
      const xlsx = await loadXlsx().catch(() => undefined);
      open(Core.openFile(await file.arrayBuffer(), file.name, xlsx));
    } catch (e) {
      setError(readError(e));
    }
  }

  function readPasted() {
    const parsed = Core.parseText(pasted);
    if (parsed.length < 2) return setError('الصقوا سطرين على الأقل، بالأعمدة.');
    open([{ name: 'كشف', rows: parsed }]);
  }

  const toggle = (phone: string) =>
    setSelected((old) => {
      const next = new Set(old);
      if (!next.delete(phone)) next.add(phone);
      return next;
    });
  const toggleAll = (people: Person[], on: boolean) =>
    setSelected((old) => {
      const next = new Set(old);
      for (const p of people) {
        if (on) next.add(p.phone);
        else next.delete(p.phone);
      }
      return next;
    });

  function save() {
    startSaving(async () => {
      const total: ImportResult = { added: 0, updated: 0, unchanged: 0, stopped: 0, invalid: 0 };
      try {
        for (let i = 0; i < rows.length; i += CHUNK) {
          const part = await saveCustomers(rows.slice(i, i + CHUNK));
          if (!part) return setError('ماقدرناش نحفظ. راجعوا الأعمدة وجرّبوا تاني.');
          for (const key of Object.keys(total) as (keyof ImportResult)[]) total[key] += part[key];
        }
      } catch {
        return setError('حصلت مشكلة في الحفظ. جرّبوا تاني.');
      }
      close(); // the file leaves the page's memory
      setResult(total);
    });
  }

  if (result) {
    return (
      <section className="card">
        <h3>اتحفظ</h3>
        <p>
          {num(result.added)} جديد، {num(result.updated)} اتحدّث، {num(result.unchanged)} زي ما هو.
        </p>
        {result.stopped > 0 && (
          <p className="warn">
            {result.stopped === 1
              ? 'عميل واحد طلب الإيقاف قبل كده، ومش هيتبعتله.'
              : `${clientsCount(result.stopped)} طلبوا الإيقاف قبل كده، ومش هيتبعتلهم.`}
          </p>
        )}
        {result.invalid > 0 && <p className="warn">{num(result.invalid)} ماتحفظوش لأن الرقم أو التاريخ مش صالح.</p>}
        <Link className="button go wide" href="/customers">
          شوفوا العملاء وابعتوا أول رسالة
        </Link>
      </section>
    );
  }

  if (confirming && map) {
    return (
      <section className="card">
        <h3>ده اللي هيتحفظ بالظبط</h3>
        <p className="small soft">
          الاسم والموبايل و{map.next ? 'ميعاد الصيانة الجاي' : 'تاريخ آخر صيانة'} {forClients(rows.length)}. باقي أعمدة الكشف مش هتتبعت ولا هتتحفظ.
        </p>
        <div style={{ overflowX: 'auto' }}>
          <table className="table">
            <thead>
              <tr>
                <th>الاسم</th>
                <th>الموبايل</th>
                <th>{map.next ? 'الميعاد الجاي' : 'آخر صيانة'}</th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, 100).map((r) => (
                <tr key={r.phone}>
                  <td>{r.name}</td>
                  <td>
                    <bdi dir="ltr">{r.phone}</bdi>
                  </td>
                  <td>
                    <bdi dir="ltr">{r.date}</bdi>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {rows.length > 100 && <p className="soft small">و{num(rows.length - 100)} كمان بنفس الشكل.</p>}
        {error && (
          <p className="warn" role="alert">
            {error}
          </p>
        )}
        <button type="button" className="go wide" disabled={saving} onClick={save}>
          {saving ? 'بنحفظ…' : `احفظوا ${clientsCount(rows.length)}`}
        </button>
        <button type="button" className="quiet" disabled={saving} onClick={() => setConfirming(false)}>
          رجوع
        </button>
      </section>
    );
  }

  return (
    <>
      <section className="card">
        <label className="button go wide">
          افتحوا كشف العملاء
          <input
            type="file"
            accept=".xlsx,.xls,.xlsm,.xlsb,.ods,.csv,.tsv,.txt"
            className="sr-only"
            onChange={(e) => {
              void readFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </label>
        <details>
          <summary>أو الصقوا الكشف</summary>
          <label>
            انسخوا الأعمدة من Excel أو Google Sheets والصقوها هنا
            <textarea rows={5} dir="auto" value={pasted} onChange={(e) => setPasted(e.target.value)} />
          </label>
          <button type="button" className="go" onClick={readPasted}>
            اقروا الكشف
          </button>
        </details>
        <div className="lock">
          <LockIcon />
          <p>
            <strong>الملف بيتقري على جهازكم ومش بيتبعت.</strong> <span className="soft">اقفلوا النت بعد ما الصفحة تفتح، وهيتقري برضه.</span>
          </p>
        </div>
        {error && (
          <p className="warn" role="alert">
            {error}
          </p>
        )}
      </section>

      {sheets && map && (
        <section className="card">
          <details open={map.phone < 0 || map.date < 0}>
            <summary>راجعوا الأعمدة</summary>
            <div style={{ display: 'grid', gap: 10 }}>
              {sheets.length > 1 && (
                <label>
                  الصفحة
                  <select
                    value={sheetIndex}
                    onChange={(e) => {
                      const i = Number(e.target.value);
                      setSheetIndex(i);
                      setMap(Core.guess(sheets[i]!.rows));
                      setSelected(new Set());
                    }}
                  >
                    {sheets.map((s, i) => (
                      <option key={s.name} value={i}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {(
                [
                  ['name', 'اسم العميل'],
                  ['phone', 'الموبايل'],
                  ['date', 'تاريخ الصيانة'],
                ] as const
              ).map(([key, label]) => (
                <label key={key}>
                  {label}
                  <select value={map[key]} onChange={(e) => setMap({ ...map, [key]: Number(e.target.value) })}>
                    <option value={-1}>اختاروا</option>
                    {map.names.map((n, i) => (
                      <option key={`${i}-${n}`} value={i}>
                        {n.slice(0, 40)}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
              <label>
                التاريخ ده
                <select value={map.next ? 1 : 0} onChange={(e) => setMap({ ...map, next: e.target.value === '1' })}>
                  <option value={0}>تاريخ آخر صيانة</option>
                  <option value={1}>الميعاد الجاي</option>
                </select>
              </label>
              {!map.next && <p className="soft small">بنحسب إن الصيانة كل {cycleMonths} شهور (تتغيّر من الإعدادات).</p>}
            </div>
          </details>
          {(map.phone < 0 || map.date < 0) && <p className="warn">ناقص تختاروا عمود الموبايل وعمود التاريخ.</p>}
          {built && built.problems.length > 0 && (
            <details>
              <summary>{num(built.problems.length)} سطر محتاج مراجعة في كشفكم</summary>
              <ul className="small">
                {built.problems.slice(0, 100).map((p) => (
                  <li key={p.line}>
                    سطر {p.line}: {p.name}، {p.why}
                  </li>
                ))}
              </ul>
            </details>
          )}
          <button type="button" className="quiet" onClick={close}>
            امسحوا الكشف من الصفحة
          </button>
        </section>
      )}

      {built && (
        <>
          <section className="hero">
            <b>{num(due.length)}</b>
            <h3>{due.length === 0 ? 'محدش جه ميعاده' : due.length === 1 ? 'عميل جه ميعاده' : `${due.length > 2 && due.length < 11 ? 'عملاء' : 'عميل'} جه ميعادهم`}</h3>
            <p>
              من {clientsCount(built.total)} في الكشف{built.merged > 0 && `، و${num(built.merged)} سطر مكرر اتدمج`}.
            </p>
          </section>
          <p className="soft">اختاروا مين تحفظوه عشان نبعتله. محدش متحدد من نفسه.</p>
          {due.length > 0 && <Group title="جه ميعادهم" people={due} selected={selected} onToggle={toggle} onAll={toggleAll} />}
          {later.length > 0 && <Group title="ميعادهم لسه ما جاش" people={later} selected={selected} onToggle={toggle} onAll={toggleAll} />}
          <button type="button" className="go wide" disabled={!rows.length} onClick={() => setConfirming(true)}>
            {rows.length ? `كمّلوا مع ${clientsCount(rows.length)}` : 'اختاروا العملاء الأول'}
          </button>
        </>
      )}
    </>
  );
}

function Group({
  title,
  people,
  selected,
  onToggle,
  onAll,
}: {
  title: string;
  people: Person[];
  selected: Set<string>;
  onToggle: (phone: string) => void;
  onAll: (people: Person[], on: boolean) => void;
}) {
  const [shown, setShown] = useState(30);
  const all = people.every((p) => selected.has(p.phone));
  return (
    <section className="card">
      <h3>
        {title} ({num(people.length)})
      </h3>
      <label className="check">
        <input type="checkbox" checked={all} onChange={(e) => onAll(people, e.target.checked)} />
        <strong>حددوا الكل</strong>
      </label>
      <ul className="plain list">
        {people.slice(0, shown).map((p) => (
          <li key={p.phone}>
            <label className="check">
              <input type="checkbox" checked={selected.has(p.phone)} onChange={() => onToggle(p.phone)} />
              <span className="grow">
                <strong>{p.name}</strong>{' '}
                <span className="soft small" dir="ltr">
                  {p.phone}
                </span>
                <br />
                <span className={p.days > 0 ? 'warn small' : 'soft small'}>
                  {p.days > 0 ? `فات من ${ago(p.days)}` : p.days === 0 ? 'ميعاده النهارده' : `ميعاده ${dayMonthYear(fromMs(p.due))}`}
                </span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      {people.length > shown && (
        <button type="button" className="quiet" onClick={() => setShown((s) => s + 100)}>
          اعرضوا كمان ({num(people.length - shown)})
        </button>
      )}
    </section>
  );
}
