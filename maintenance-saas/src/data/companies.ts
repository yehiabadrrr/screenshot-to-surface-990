// The company's own record: profile, settings, switches and dates.
import { z } from 'zod';
import { SettingsSchema, readSettings, type CompanySettings } from '../lib/company-settings';
import { pool, withCompany, type Tx } from '../lib/db';
import { addMonths } from '../lib/time';

export interface Company {
  id: string;
  industry: string;
  name: string;
  shortName: string;
  settings: CompanySettings;
  settingsConfirmedAt: Date | null;
  firstSendApprovedAt: Date | null;
  automaticMode: boolean;
  liveSending: boolean;
  paidUntil: string | null;
  pausedAt: Date | null;
  createdAt: Date;
}

export async function getCompany(tx: Tx, companyId: string): Promise<Company> {
  const { rows } = await tx.query<{
    industry: string;
    name: string;
    short_name: string;
    settings: unknown;
    settings_confirmed_at: Date | null;
    first_send_approved_at: Date | null;
    automatic_mode: boolean;
    live_sending: boolean;
    paid_until: string | null;
    paused_at: Date | null;
    created_at: Date;
  }>('SELECT * FROM companies WHERE id = $1', [companyId]);
  const r = rows[0];
  if (!r) throw new Error('company not found');
  return {
    id: companyId,
    industry: r.industry,
    name: r.name,
    shortName: r.short_name,
    settings: readSettings(r.industry, r.settings),
    settingsConfirmedAt: r.settings_confirmed_at,
    firstSendApprovedAt: r.first_send_approved_at,
    automaticMode: r.automatic_mode,
    liveSending: r.live_sending,
    paidUntil: r.paid_until,
    pausedAt: r.paused_at,
    createdAt: r.created_at,
  };
}

export const ProfileSchema = z.object({
  name: z.string().trim().min(2, 'اكتبوا اسم الشركة').max(80),
  shortName: z.string().trim().min(2, 'اكتبوا اسم مختصر').max(40),
});

export async function saveProfile(tx: Tx, companyId: string, input: z.input<typeof ProfileSchema>): Promise<void> {
  const { name, shortName } = ProfileSchema.parse(input);
  await tx.query('UPDATE companies SET name = $2, short_name = $3 WHERE id = $1', [companyId, name, shortName]);
}

/** Saves the settings the owner reviewed. A new service cycle moves the due dates counted from a last visit. */
export async function saveSettings(tx: Tx, companyId: string, input: CompanySettings): Promise<CompanySettings> {
  const settings = SettingsSchema.parse(input);
  const before = await getCompany(tx, companyId);
  await tx.query('UPDATE companies SET settings = $2, settings_confirmed_at = now() WHERE id = $1', [companyId, JSON.stringify(settings)]);
  if (settings.cycleMonths !== before.settings.cycleMonths) {
    const { rows } = await tx.query<{ id: string; maintenance_date: string }>(
      'SELECT id, maintenance_date FROM customers WHERE company_id = $1 AND NOT date_is_due FOR UPDATE',
      [companyId],
    );
    await tx.query(
      `UPDATE customers c SET due_date = v.due, updated_at = now()
       FROM unnest($2::uuid[], $3::date[]) AS v(id, due) WHERE c.company_id = $1 AND c.id = v.id`,
      [companyId, rows.map((r) => r.id), rows.map((r) => addMonths(r.maintenance_date, settings.cycleMonths))],
    );
  }
  return settings;
}

export async function approveFirstSend(tx: Tx, companyId: string): Promise<void> {
  await tx.query('UPDATE companies SET first_send_approved_at = coalesce(first_send_approved_at, now()) WHERE id = $1', [companyId]);
}

/** Privacy rule 8: removes the company and everything in it, for good. Only a count-only record remains. */
export async function deleteCompany(companyId: string): Promise<void> {
  await withCompany(companyId, (tx) => tx.query('DELETE FROM companies WHERE id = $1', [companyId]));
  await pool().query('SELECT company_deleted($1)', [companyId]);
}
