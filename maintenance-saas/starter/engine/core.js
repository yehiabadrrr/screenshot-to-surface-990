// The shared engine: reads any customer list and works out who is overdue.
// It has no network code. Nothing in this file can send data anywhere.
const Core = (() => {
  const DAY = 864e5;
  const MONTHS = { يناير:1, فبراير:2, مارس:3, ابريل:4, أبريل:4, إبريل:4, مايو:5, يونيو:6, يونيه:6, يوليو:7, يوليه:7, اغسطس:8, أغسطس:8, سبتمبر:9, اكتوبر:10, أكتوبر:10, نوفمبر:11, ديسمبر:12,
    jan:1, feb:2, mar:3, apr:4, may:5, jun:6, jul:7, aug:8, sep:9, oct:10, nov:11, dec:12 };

  const text = v => String(v ?? '')
    .replace(/[٠-٩]/g, d => d.charCodeAt(0) - 0x660).replace(/[۰-۹]/g, d => d.charCodeAt(0) - 0x6f0)
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').replace(/\u00a0/g, ' ').trim();

  // ---- dates are kept as whole days (UTC midnight), so clocks and time zones cannot shift them
  const make = (y, m, d) => {
    if (y < 100) y += 2000;
    if (y < 2000 || y > 2100) return null;
    const t = Date.UTC(y, m - 1, d), x = new Date(t);
    return x.getUTCMonth() === m - 1 && x.getUTCDate() === d ? t : null;
  };
  const fromSerial = n => Date.UTC(1899, 11, 30) + Math.floor(n) * DAY;
  function parseDate(v, monthFirst) {
    const s = text(v).replace(/^\D*?(?=\d)/, m => /[A-Za-z\u0600-\u06ff]/.test(m) ? m : '');
    if (!s) return null;
    if (/^\d{5}(\.\d+)?$/.test(s)) { const n = +s; return n >= 36526 && n <= 62000 ? fromSerial(n) : null; }
    let m = s.match(/(?:^|\s)(\d{4})\s*[-\/.\\]\s*(\d{1,2})\s*[-\/.\\]\s*(\d{1,2})(?!\d)/);
    if (m) return make(+m[1], +m[2], +m[3]);
    m = s.match(/(?:^|\s)(\d{1,2})\s*[-\/.\\]\s*(\d{1,2})\s*[-\/.\\]\s*(\d{4}|\d{2})(?!\d)/);
    if (m) {
      let d = +m[1], mo = +m[2];
      if (monthFirst || (mo > 12 && d <= 12)) [d, mo] = [mo, d];
      return make(+m[3], mo, d);
    }
    m = s.match(/(\d{1,2})?[\s\-\/]*([A-Za-z\u0600-\u06ff]+)[\s\-\/,]*(\d{4}|\d{2})(?!\d)/);
    if (m) { const mo = MONTHS[m[2]] || MONTHS[m[2].slice(0, 3).toLowerCase()]; if (mo) return make(+m[3], mo, +(m[1] || 1)); }
    m = s.match(/^(\d{1,2})\s*[-\/]\s*(\d{4})$/);
    return m ? make(+m[2], +m[1], 1) : null;
  }
  // 9/25/2026 anywhere in a column, and never 25/9/2026, means the whole column is month first
  const monthFirst = values => {
    let a = 0, b = 0;
    for (const v of values) { const m = text(v).match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.]\d{2,4}/); if (m) { if (+m[1] > 12) a++; if (+m[2] > 12) b++; } }
    return b > 0 && a === 0;
  };
  const addMonths = (t, n) => {
    const x = new Date(t), y = x.getUTCFullYear(), m = x.getUTCMonth() + n;
    return Date.UTC(y, m, Math.min(x.getUTCDate(), new Date(Date.UTC(y, m + 1, 0)).getUTCDate()));
  };
  const today = () => { const n = new Date(); return Date.UTC(n.getFullYear(), n.getMonth(), n.getDate()); };

  // ---- Egyptian mobile numbers. Excel eats the first zero, so 1001234567 is put right
  function parsePhone(v) {
    const one = s => {
      let d = s.replace(/\D/g, '');
      if (d.startsWith('0020')) d = d.slice(4); else if (d.startsWith('20') && d.length >= 12) d = d.slice(2);
      if (/^1[0125]\d{8}$/.test(d)) d = '0' + d;
      return /^01[0125]\d{8}$/.test(d) ? d : null;
    };
    const s = text(v);
    return one(s) || s.split(/[\/,،;؛|\n]|\s-\s|\sو\s*|\s{2,}/).map(one).find(Boolean) || s.split(/\s+/).map(one).find(Boolean) || null;
  }

  // ---- opening files
  function parseText(raw) {
    const s = raw.replace(/^\ufeff/, ''), head = s.split(/\r?\n/).slice(0, 5).join('\n');
    const sep = ['\t', ';', ',', '،', '|'].map(c => [c, head.split(c).length]).sort((a, b) => b[1] - a[1])[0];
    const c = sep[1] > 1 ? sep[0] : '\t', rows = [[]];
    let cell = '', q = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (q) { if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; }
      else if (ch === '"' && !cell) q = true;
      else if (ch === c) { rows.at(-1).push(cell); cell = ''; }
      else if (ch === '\n') { rows.at(-1).push(cell.replace(/\r$/, '')); cell = ''; rows.push([]); }
      else cell += ch;
    }
    rows.at(-1).push(cell);
    return rows.filter(r => r.some(x => text(x)));
  }
  function decode(buf) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { return new TextDecoder('windows-1256').decode(buf); }
  }
  function openFile(buf, name, XLSX) {
    const b = new Uint8Array(buf);
    const isBook = (b[0] === 0x50 && b[1] === 0x4b) || (b[0] === 0xd0 && b[1] === 0xcf);
    if (!isBook) {
      if (b.slice(0, 4000).includes(0) || /\.(pdf|jpe?g|png|heic|docx?)$/i.test(name)) throw new Error('type');
      return [{ name, rows: parseText(decode(buf)) }];
    }
    const wb = XLSX.read(b, { type: 'array', cellNF: true, cellHTML: false, cellFormula: false });
    const shift = wb.Workbook?.WBProps?.date1904 ? 1462 : 0;
    const sheets = wb.SheetNames.map(n => {
      const ws = wb.Sheets[n], rows = [];
      if (!ws || !ws['!ref']) return { name: n, rows };
      const r = XLSX.utils.decode_range(ws['!ref']);
      for (let R = r.s.r; R <= Math.min(r.e.r, r.s.r + 60000); R++) {
        const row = [];
        for (let C = r.s.c; C <= Math.min(r.e.c, r.s.c + 60); C++) {
          const c = ws[XLSX.utils.encode_cell({ r: R, c: C })];
          row.push(!c || c.v == null || c.t === 'e' ? '' : c.t === 'n' && c.z && XLSX.SSF.is_date(c.z) && c.v > 366 ? new Date(fromSerial(c.v + shift)).toISOString().slice(0, 10) : c.v);
        }
        if (row.some(x => text(x))) rows.push(row);
      }
      return { name: n, rows };
    }).filter(s => s.rows.length);
    if (!sheets.length) throw new Error('empty');
    return sheets.sort((a, b) => b.rows.length - a.rows.length);
  }

  // ---- finding which column is which, from the headings and from what is inside
  const RX = {
    name: /اسم|عميل|زبون|name|customer|client/i,
    phone: /تل[يـ]?فون|موب[ا]?يل|محمول|هاتف|واتس|رقم|phone|mobile|tel|whats/i,
    next: /القادم|الجاي|جاي|المقبل|التالي|next|due/i,
    last: /[آاأ]خر|last|صيان|تغيير/i,
    date: /تاريخ|ميعاد|موعد|زيار|تركيب|date|visit|install/i,
    area: /منطق|عنوان|الحي|مدين|area|address|city/i
  };
  function guess(rows) {
    const width = Math.max(...rows.slice(0, 200).map(r => r.length));
    let head = -1, best = 1;
    rows.slice(0, 10).forEach((r, i) => {
      if (r.some(c => parsePhone(c))) return;
      const n = r.filter(c => { const t = text(c); return t && t.length < 40 && Object.values(RX).some(x => x.test(t)); }).length;
      if (n > best) { best = n; head = i; }
    });
    const names = Array.from({ length: width }, (_, i) => text(head >= 0 ? rows[head][i] : '') || `عمود ${i + 1}`);
    const body = rows.slice(head + 1, head + 301);
    const cols = names.map((h, i) => {
      const v = body.map(r => r[i]).filter(x => text(x)), n = v.length || 1;
      const H = head >= 0 ? h : '';
      return { i, H, n: v.length,
        phone: v.filter(parsePhone).length / n,
        date: v.filter(x => (typeof x !== 'number' || RX.date.test(H) || RX.last.test(H) || RX.next.test(H)) && !parsePhone(x) && parseDate(x)).length / n,
        words: v.filter(x => /[A-Za-z\u0600-\u06ff]/.test(text(x))).length / n };
    });
    const top = (list, score) => list.map(c => [score(c), c.i]).filter(x => x[0] > 0).sort((a, b) => b[0] - a[0])[0]?.[1] ?? -1;
    const phone = top(cols, c => c.phone > .3 ? c.phone * Math.min(1, c.n / (body.length || 1) + .2) + (RX.phone.test(c.H) ? .3 : 0) : 0);
    const dates = cols.filter(c => c.i !== phone && c.date > .3);
    const date = top(dates, c => 1 + c.date + (RX.last.test(c.H) ? 2 : 0) + (RX.date.test(c.H) ? .5 : 0) - (RX.next.test(c.H) ? 1.5 : 0));
    const free = cols.filter(c => c.i !== phone && c.i !== date && c.date < .3 && c.words > .3);
    const area = top(free, c => RX.area.test(c.H) && !RX.name.test(c.H) ? 1 : 0);
    const name = top(free.filter(c => c.i !== area), c => (RX.name.test(c.H) ? 2 : 0) + c.words - c.i * .01);
    return { head, names, name, phone, date, area, next: date >= 0 && RX.next.test(cols[date].H) && !/[آاأ]خر|last/i.test(cols[date].H) };
  }

  // ---- the list itself: one line per phone number, newest visit wins
  function build(rows, map, cycle, now = today()) {
    const body = rows.slice(map.head + 1), mf = monthFirst(body.map(r => r[map.date]));
    const byPhone = new Map(), problems = [];
    let merged = 0;
    body.forEach((r, k) => {
      const name = text(r[map.name]) || 'من غير اسم', line = k + map.head + 2;
      const phone = parsePhone(r[map.phone]), date = parseDate(r[map.date], mf);
      if (!phone && !date) { if (text(r[map.phone]) || text(r[map.date])) problems.push({ line, name, why: 'الرقم والتاريخ مش واضحين' }); return; }
      if (!phone) return problems.push({ line, name, why: text(r[map.phone]) ? 'رقم الموبايل ناقص أو غلط' : 'مفيش رقم موبايل' });
      if (!date) return problems.push({ line, name, why: text(r[map.date]) ? 'التاريخ مش مفهوم' : 'مفيش تاريخ' });
      if (!map.next && date > now) return problems.push({ line, name, why: 'تاريخ الصيانة لسه ما جاش' });
      const old = byPhone.get(phone);
      if (old) merged++;
      if (!old || date > old.date) byPhone.set(phone, { name: name === 'من غير اسم' && old ? old.name : name, phone, date, area: text(r[map.area]) || old?.area || '' });
    });
    const people = [...byPhone.values()].map(p => {
      const due = map.next ? p.date : addMonths(p.date, cycle);
      return { ...p, due, days: Math.round((now - due) / DAY) };
    }).sort((a, b) => b.days - a.days);
    return { total: people.length, people, late: people.filter(p => p.days > 0), soon: people.filter(p => p.days <= 0 && p.days > -30).length, merged, problems };
  }
  return { DAY, text, parseDate, parsePhone, parseText, openFile, guess, build, today, addMonths, monthFirst };
})();
if (typeof module !== 'undefined') module.exports = Core;
