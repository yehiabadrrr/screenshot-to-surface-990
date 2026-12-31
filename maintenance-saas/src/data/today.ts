// The النهارده screen: today's visits, questions for the owner, who is overdue, and bookings this month.
import { cipherFor, withCompany } from '../lib/db';
import { cairoMonthStart, cairoToday, type IsoDate } from '../lib/time';
import { getCompany, type Company } from './companies';
import { listOpenQuestions, type OpenQuestion } from './questions';
import { listVisits, type VisitRow } from './visits';

export interface Today {
  date: IsoDate;
  company: Company;
  customers: number;
  overdue: number;
  bookedThisMonth: number;
  visits: VisitRow[];
  questions: OpenQuestion[];
  /** Asked to be reminded, and the day has come. */
  toRemind: { customerId: string; name: string; remindOn: IsoDate }[];
}

export async function todayOverview(companyId: string, today: IsoDate = cairoToday()): Promise<Today> {
  return withCompany(companyId, async (tx) => {
    const company = await getCompany(tx, companyId);
    const cipher = await cipherFor(tx, companyId);
    const counts = await tx.query<{ customers: number; overdue: number }>(
      `SELECT count(*)::int AS customers,
              count(*) FILTER (WHERE due_date <= $2 AND status IN ('ready', 'messaged', 'replied', 'later'))::int AS overdue
       FROM customers WHERE company_id = $1`,
      [companyId, today],
    );
    const booked = await tx.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM visits WHERE company_id = $1 AND status <> 'cancelled' AND created_at >= $2::timestamptz",
      [companyId, cairoMonthStart(today)],
    );
    const remind = await tx.query<{ id: string; name_enc: Buffer; remind_on: string }>(
      `SELECT id, name_enc, remind_on FROM customers
       WHERE company_id = $1 AND status = 'later' AND remind_on <= $2 ORDER BY remind_on`,
      [companyId, today],
    );
    return {
      date: today,
      company,
      customers: counts.rows[0]!.customers,
      overdue: counts.rows[0]!.overdue,
      bookedThisMonth: booked.rows[0]!.n,
      visits: (await listVisits(tx, cipher, companyId, today, today)).filter((v) => v.status !== 'cancelled'),
      questions: await listOpenQuestions(tx, cipher, companyId),
      toRemind: remind.rows.map((r) => ({ customerId: r.id, name: cipher.decrypt('name', r.id, r.name_enc), remindOn: r.remind_on })),
    };
  });
}
