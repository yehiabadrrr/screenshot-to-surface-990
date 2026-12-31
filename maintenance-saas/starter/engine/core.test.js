// Run with: node --test starter/engine/core.test.js
const test = require('node:test'), assert = require('node:assert'), fs = require('node:fs'), path = require('node:path');
const Core = require('./core.js'), XLSX = require('../demo/xlsx.full.min.js');
const NOW = Date.UTC(2026, 11, 31), day = t => t == null ? null : new Date(t).toISOString().slice(0, 10);
const open = f => { const rows = Core.openFile(fs.readFileSync(path.join(__dirname, '../fixtures', f)), f, XLSX)[0].rows, map = Core.guess(rows); return { map, ...Core.build(rows, map, 3, NOW) }; };

test('dates people really type', () => {
  for (const v of ['25/9/2026', '9/25/2026', '٢٥/٩/٢٠٢٦', '2026-09-25', '25 سبتمبر 2026', 46290, 'السبت 25/9/2026']) assert.equal(day(Core.parseDate(v)), '2026-09-25', String(v));
  for (const v of ['31/2/2026', '12:30', '', '25/9']) assert.equal(Core.parseDate(v), null, String(v));
});
test('phones people really type', () => {
  for (const v of ['01000000001', 1000000001, '+20 100 000 0001', '00201000000001', '٠١٠٠٠٠٠٠٠٠١', '01000000001 / 01112223334', '0100-000-0001']) assert.equal(Core.parsePhone(v), '01000000001', String(v));
  for (const v of ['010012345', '0238371234', '']) assert.equal(Core.parsePhone(v), null, String(v));
});
test('messy workbook: title rows, second sheet, mixed dates, lost zeros, a repeat visit', () => {
  const r = open('messy.xlsx');
  assert.equal(r.total, 300); assert.equal(r.late.length, 231); assert.equal(r.merged, 1); assert.equal(r.problems.length, 2);
});
test('Windows-1256 CSV holding the next due date', () => { const r = open('win.csv'); assert.equal(r.map.next, true); assert.equal(r.total, 2); assert.equal(r.late.length, 1); });
test('no headings', () => assert.equal(open('nohead.xlsx').late.length, 30));
test('old .xls', () => assert.equal(open('old.xls').total, 2));
test('missing phone column is reported, not guessed', () => assert.equal(open('nophone.xlsx').map.phone, -1));
