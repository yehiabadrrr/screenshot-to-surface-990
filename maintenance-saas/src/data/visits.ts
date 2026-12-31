// Visits. The customer (through the assistant) books within the company's days, times and capacity; the
// owner may override capacity. A done visit sets the next due date.
import { randomUUID } from 'node:crypto';
import { freeSlots, slotKey, slotProblem, BOOKING_HORIZON_DAYS, type Slot, type SlotProblem, type SlotRules } from '../lib/booking';
import type { CompanyCipher } from '../lib/crypto';
import type { Tx } from '../lib/db';
import { addDays, addMonths, cairoToday, isIsoDate, type IsoDate } from '../lib/time';
import type { Company } from './companies';

export type VisitStatus = 'booked' | 'done' | 'cancelled' | 'no_show';
export type Booker = 'ai' | 'owner';
export type BookProblem = SlotProblem | 'already_booked' | 'no_booking' | 'bad_input';
export type BookResult = { ok: true; date: IsoDate; time: string; unchanged?: boolean } | { ok: false; problem: BookProblem };

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

async function takenSlots(tx: Tx, companyId: string, from: IsoDate, to: IsoDate): Promise<Map<string, number>> {
  const { rows } = await tx.query<{ visit_date: string; slot: string; n: number }>(
    `SELECT visit_date, slot, count(*)::int AS n FROM visits
     WHERE company_id = $1 AND status = 'booked' AND visit_date BETWEEN $2 AND $3 GROUP BY 1, 2`,
    [companyId, from, to],
  );
  return new Map(rows.map((r) => [slotKey(r.visit_date, r.slot), r.n]));
}

function rules(company: Company, today: IsoDate, taken: Map<string, number>): SlotRules {
  const { closedDays, visitTimes, perSlot } = company.settings;
  return { today, closedDays, visitTimes, perSlot, taken };
}

export async function freeSlotsFor(
  tx: Tx,
  company: Company,
  options: { from?: IsoDate | undefined; days?: number; limit?: number } = {},
  today: IsoDate = cairoToday(),
): Promise<Slot[]> {
  const taken = await takenSlots(tx, company.id, today, addDays(today, BOOKING_HORIZON_DAYS));
  return freeSlots(rules(company, today, taken), options);
}

export async function activeVisit(tx: Tx, companyId: string, customerId: string): Promise<{ id: string; date: IsoDate; time: string } | null> {
  const { rows } = await tx.query<{ id: string; visit_date: string; slot: string }>(
    "SELECT id, visit_date, slot FROM visits WHERE company_id = $1 AND customer_id = $2 AND status = 'booked' FOR UPDATE",
    [companyId, customerId],
  );
  return rows[0] ? { id: rows[0].id, date: rows[0].visit_date, time: rows[0].slot } : null;
}

async function checkSlot(tx: Tx, company: Company, date: IsoDate, time: string, by: Booker, today: IsoDate): Promise<BookProblem | null> {
  if (!isIsoDate(date) || !TIME.test(time)) return 'bad_input';
  if (by === 'owner') return date < today ? 'past' : null;
  // Two customers asking for the last place at once: one waits for the other.
  await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`slot:${company.id}:${date}:${time}`]);
  return slotProblem(rules(company, today, await takenSlots(tx, company.id, date, date)), date, time);
}

async function setCustomerBooked(tx: Tx, companyId: string, customerId: string): Promise<void> {
  await tx.query(
    "UPDATE customers SET status = 'booked', remind_on = NULL, updated_at = now() WHERE company_id = $1 AND id = $2 AND status <> 'stopped'",
    [companyId, customerId],
  );
}

export async function bookVisit(
  tx: Tx,
  company: Company,
  customerId: string,
  date: IsoDate,
  time: string,
  by: Booker,
  today: IsoDate = cairoToday(),
): Promise<BookResult> {
  const active = await activeVisit(tx, company.id, customerId);
  if (active) return active.date === date && active.time === time ? { ok: true, date, time, unchanged: true } : { ok: false, problem: 'already_booked' };
  const problem = await checkSlot(tx, company, date, time, by, today);
  if (problem) return { ok: false, problem };
  await tx.query('INSERT INTO visits (id, company_id, customer_id, visit_date, slot, booked_by) VALUES ($1, $2, $3, $4, $5, $6)', [
    randomUUID(),
    company.id,
    customerId,
    date,
    time,
    by,
  ]);
  await setCustomerBooked(tx, company.id, customerId);
  return { ok: true, date, time };
}

export async function moveVisit(
  tx: Tx,
  company: Company,
  customerId: string,
  date: IsoDate,
  time: string,
  by: Booker,
  today: IsoDate = cairoToday(),
): Promise<BookResult> {
  const active = await activeVisit(tx, company.id, customerId);
  if (!active) return { ok: false, problem: 'no_booking' };
  if (active.date === date && active.time === time) return { ok: true, date, time, unchanged: true };
  const problem = await checkSlot(tx, company, date, time, by, today);
  if (problem) return { ok: false, problem };
  await tx.query(
    'UPDATE visits SET visit_date = $3, slot = $4, moved_count = moved_count + 1, updated_at = now() WHERE company_id = $1 AND id = $2',
    [company.id, active.id, date, time],
  );
  await setCustomerBooked(tx, company.id, customerId);
  return { ok: true, date, time };
}

export async function cancelVisit(tx: Tx, companyId: string, customerId: string): Promise<boolean> {
  const active = await activeVisit(tx, companyId, customerId);
  if (!active) return false;
  await tx.query("UPDATE visits SET status = 'cancelled', updated_at = now() WHERE company_id = $1 AND id = $2", [companyId, active.id]);
  await tx.query("UPDATE customers SET status = 'replied', updated_at = now() WHERE company_id = $1 AND id = $2 AND status = 'booked'", [
    companyId,
    customerId,
  ]);
  return true;
}

/** The owner records what happened to a booked visit. A done visit starts the next cycle. */
export async function setVisitStatus(
  tx: Tx,
  company: Company,
  visitId: string,
  status: 'done' | 'no_show' | 'cancelled',
  today: IsoDate = cairoToday(),
): Promise<boolean> {
  const { rows } = await tx.query<{ customer_id: string; visit_date: string }>(
    `UPDATE visits SET status = $3, updated_at = now() WHERE company_id = $1 AND id = $2 AND status = 'booked'
     RETURNING customer_id, visit_date`,
    [company.id, visitId, status],
  );
  const visit = rows[0];
  if (!visit) return false;
  if (status === 'done') {
    const served = visit.visit_date < today ? visit.visit_date : today;
    await tx.query(
      `UPDATE customers SET maintenance_date = $3, date_is_due = false, due_date = $4, remind_on = NULL,
         status = CASE WHEN status = 'stopped' THEN status ELSE 'done' END, updated_at = now()
       WHERE company_id = $1 AND id = $2`,
      [company.id, visit.customer_id, served, addMonths(served, company.settings.cycleMonths)],
    );
  } else {
    await tx.query("UPDATE customers SET status = 'replied', updated_at = now() WHERE company_id = $1 AND id = $2 AND status = 'booked'", [
      company.id,
      visit.customer_id,
    ]);
  }
  return true;
}

export interface VisitRow {
  id: string;
  date: IsoDate;
  time: string;
  status: VisitStatus;
  bookedBy: Booker;
  customerId: string;
  name: string;
  phone: string;
}

export async function listVisits(tx: Tx, cipher: CompanyCipher, companyId: string, from: IsoDate, to: IsoDate): Promise<VisitRow[]> {
  const { rows } = await tx.query<{
    id: string;
    visit_date: string;
    slot: string;
    status: VisitStatus;
    booked_by: Booker;
    customer_id: string;
    name_enc: Buffer;
    phone_enc: Buffer;
  }>(
    `SELECT v.id, v.visit_date, v.slot, v.status, v.booked_by, v.customer_id, c.name_enc, c.phone_enc
     FROM visits v JOIN customers c ON c.company_id = v.company_id AND c.id = v.customer_id
     WHERE v.company_id = $1 AND v.visit_date BETWEEN $2 AND $3 ORDER BY v.visit_date, v.slot, v.created_at`,
    [companyId, from, to],
  );
  return rows.map((r) => ({
    id: r.id,
    date: r.visit_date,
    time: r.slot,
    status: r.status,
    bookedBy: r.booked_by,
    customerId: r.customer_id,
    name: cipher.decrypt('name', r.customer_id, r.name_enc),
    phone: cipher.decrypt('phone', r.customer_id, r.phone_enc),
  }));
}
