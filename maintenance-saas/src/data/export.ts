// Privacy rule 8: the owner can take everything with them.
import { cipherFor, withCompany } from '../lib/db';
import { getCompany } from './companies';
import { listCustomers } from './customers';
import { listOpenQuestions } from './questions';
import { listVisits } from './visits';

export async function exportAll(companyId: string) {
  return withCompany(companyId, async (tx) => {
    const company = await getCompany(tx, companyId);
    const cipher = await cipherFor(tx, companyId);
    const customers = await listCustomers(tx, cipher, companyId);
    const names = new Map(customers.map((c) => [c.id, { name: c.name, phone: c.phone }]));
    const messages = await tx.query<{ id: string; customer_id: string; direction: string; author: string; body_enc: Buffer; status: string; created_at: Date }>(
      'SELECT id, customer_id, direction, author, body_enc, status, created_at FROM messages WHERE company_id = $1 ORDER BY customer_id, seq',
      [companyId],
    );
    return {
      company: { name: company.name, industry: company.industry, settings: company.settings },
      customers,
      visits: await listVisits(tx, cipher, companyId, '2000-01-01', '2100-12-31'),
      questions: await listOpenQuestions(tx, cipher, companyId),
      messages: messages.rows.map((m) => ({
        ...names.get(m.customer_id)!,
        from: m.direction === 'in' ? 'customer' : m.author,
        text: cipher.decrypt('body', m.id, m.body_enc),
        status: m.status,
        at: m.created_at,
      })),
    };
  });
}
export type Export = Awaited<ReturnType<typeof exportAll>>;
