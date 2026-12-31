// Sign-up and sign-in, the import rules, visits, at-most-once sending, export and deletion.
import { describe, expect, it } from 'vitest';
import { acceptInvite, readSession, signIn, signOut } from '../src/data/auth';
import { deleteCompany, getCompany, saveSettings } from '../src/data/companies';
import { deleteCustomer, getCustomer, importCustomers, listCustomers, setAiPaused } from '../src/data/customers';
import { claimJobs } from '../src/data/jobs';
import { listThread } from '../src/data/messages';
import { listOpenQuestions } from '../src/data/questions';
import { exportAll } from '../src/data/export';
import { todayOverview } from '../src/data/today';
import { bookVisit, setVisitStatus } from '../src/data/visits';
import { cipherFor, withCompany } from '../src/lib/db';
import { handleInbound } from '../src/lib/inbound';
import { previewFirstSend, sendFirstMessages } from '../src/lib/outreach';
import { runDueJobs } from '../src/worker/run';
import { simulator, type Transport } from '../src/transport';
import { asOwner, newCompany, plaintextHits } from './helpers';
import { CUSTOMER, drain, setUpCompany } from './conversations/harness';
import { TODAY } from './conversations/scenarios';

const only = async (companyId: string) =>
  withCompany(companyId, async (tx) => (await listCustomers(tx, await cipherFor(tx, companyId), companyId))[0]!);

describe('invitation and sign-in', () => {
  const username = `0100${Math.floor(1_000_000 + Math.random() * 8_999_999)}`;

  it('signs up once with the link, then signs in', async () => {
    const { token } = await newCompany();
    const form = { companyName: 'النور لفلاتر المياه', shortName: 'النور', username, password: 'كلمة-سر-قوية' };
    expect(await acceptInvite(token, { ...form, password: 'short' })).toEqual({ ok: false, error: 'password' });
    expect((await acceptInvite('x'.repeat(43), form)).ok).toBe(false);
    const signedUp = await acceptInvite(token, form);
    expect(signedUp.ok).toBe(true);
    expect(await acceptInvite(token, { ...form, username: 'other' })).toEqual({ ok: false, error: 'invite' });

    const again = await newCompany();
    expect(await acceptInvite(again.token, form)).toEqual({ ok: false, error: 'username_taken' });

    const session = await signIn(`+2${username}`, 'كلمة-سر-قوية'); // the same mobile written another way
    expect(session.ok).toBe(true);
    if (!session.ok) return;
    const read = await readSession(session.session);
    expect(read).not.toBeNull();
    await signOut(session.session, read!.companyId);
    expect(await readSession(session.session)).toBeNull();
  });

  it('stops guessing after five wrong passwords', async () => {
    for (let i = 0; i < 5; i++) expect(await signIn(username, 'wrong-password')).toEqual({ ok: false, error: 'wrong' });
    expect(await signIn(username, 'كلمة-سر-قوية')).toEqual({ ok: false, error: 'too_many' });
  });
});

describe('importing', () => {
  it('saves one row per mobile and only when newer information arrives', async () => {
    const { companyId } = await setUpCompany();
    expect(await importCustomers(companyId, [CUSTOMER], TODAY)).toMatchObject({ added: 0, unchanged: 1 });
    expect(await importCustomers(companyId, [{ ...CUSTOMER, date: '2026-12-01' }], TODAY)).toMatchObject({ updated: 1 });
    expect((await only(companyId)).dueDate).toBe('2027-03-01');
    const bad = await importCustomers(companyId, [{ ...CUSTOMER, phone: '123' }, { ...CUSTOMER, date: '2090-01-01' }], TODAY);
    expect(bad).toMatchObject({ added: 0, invalid: 2 });
  });

  it('refuses any field beyond the three the owner saw', async () => {
    const { companyId } = await setUpCompany();
    const extra = { ...CUSTOMER, address: 'فيصل' } as unknown as typeof CUSTOMER;
    await expect(importCustomers(companyId, [extra], TODAY)).rejects.toThrow();
    expect(await plaintextHits(['فيصل'])).toEqual([]);
  });

  it('never messages someone who said stop, even after deleting and importing again', async () => {
    const { companyId, customerId } = await setUpCompany();
    await handleInbound(companyId, { from: CUSTOMER.phone, providerId: 'w1', type: 'text', text: 'ايقاف' }, 0);
    await drain({ model: null });
    await withCompany(companyId, (tx) => deleteCustomer(tx, companyId, customerId));
    expect(await importCustomers(companyId, [CUSTOMER], TODAY)).toMatchObject({ added: 1, stopped: 1 });
    expect((await only(companyId)).status).toBe('stopped');
    expect((await previewFirstSend(companyId, TODAY)).count).toBe(0);
    expect(await sendFirstMessages(companyId, TODAY)).toEqual({ queued: 0 });
  });

  it('moves due dates when the service cycle changes', async () => {
    const { companyId } = await setUpCompany();
    await withCompany(companyId, async (tx) => {
      const company = await getCompany(tx, companyId);
      await saveSettings(tx, companyId, { ...company.settings, cycleMonths: 6 });
    });
    expect((await only(companyId)).dueDate).toBe('2027-02-01');
  });
});

describe('first messages', () => {
  it('needs confirmed settings, sends once per due date, and marks the customer', async () => {
    const { companyId } = await newCompany();
    await importCustomers(companyId, [CUSTOMER], TODAY);
    expect(await sendFirstMessages(companyId, TODAY)).toEqual({ error: 'settings' });

    const set = await setUpCompany();
    const preview = await previewFirstSend(set.companyId, TODAY);
    expect(preview.count).toBe(1);
    expect(preview.sample).toContain('معاك النور');
    expect(preview.sample).toContain('«إيقاف»');
    expect(await sendFirstMessages(set.companyId, TODAY)).toEqual({ queued: 1 });
    expect(await sendFirstMessages(set.companyId, TODAY)).toEqual({ queued: 0 });
    await drain({ model: null });
    expect((await only(set.companyId)).status).toBe('messaged');
    expect((await todayOverview(set.companyId, TODAY)).overdue).toBe(1);
  });

  it('is never sent twice, even if the worker dies while sending', async () => {
    const { companyId, customerId } = await setUpCompany();
    await sendFirstMessages(companyId, TODAY);
    let calls = 0;
    const counting: Transport = { name: 'count', send: (m) => (calls++, simulator.send(m)) };
    // The worker claims the job, marks the message 'sending', and dies before recording the result.
    const [job] = await claimJobs('dead-worker', 1);
    await asOwner("UPDATE messages SET status = 'sending' WHERE id = $1", [job!.refId]);
    await asOwner("UPDATE jobs SET locked_at = now() - interval '1 hour' WHERE id = $1", [job!.id]);
    while (await runDueJobs('next-worker', { model: null, transport: counting }));
    expect(calls).toBe(0);
    const messages = await withCompany(companyId, async (tx) => listThread(tx, await cipherFor(tx, companyId), companyId, customerId));
    expect(messages.map((m) => m.status)).toEqual(['unknown']);
  });

  it('records a failed send without sending again', async () => {
    const { companyId, customerId } = await setUpCompany();
    await sendFirstMessages(companyId, TODAY);
    const broken: Transport = { name: 'broken', send: async () => Promise.reject(new Error('socket closed 01012345678')) };
    while (await runDueJobs('w', { model: null, transport: broken }));
    const messages = await withCompany(companyId, async (tx) => listThread(tx, await cipherFor(tx, companyId), companyId, customerId));
    expect(messages.map((m) => m.status)).toEqual(['unknown']);
  });
});

describe('incoming messages', () => {
  it('stores a repeated delivery once and ignores strangers', async () => {
    const { companyId } = await setUpCompany();
    const message = { from: `2${CUSTOMER.phone}`, providerId: 'wamid.same', type: 'text' as const, text: 'بكام؟' };
    expect(await handleInbound(companyId, message, 0)).toBe('queued');
    expect(await handleInbound(companyId, message, 0)).toBe('duplicate');
    expect(await handleInbound(companyId, { ...message, providerId: 'x', from: '201222222222' }, 0)).toBe('ignored');
    expect(await plaintextHits(['01222222222', '1222222222'])).toEqual([]);
  });

  it('stays silent after the owner takes over', async () => {
    const { companyId, customerId } = await setUpCompany();
    await withCompany(companyId, (tx) => setAiPaused(tx, companyId, customerId, true));
    expect(await handleInbound(companyId, { from: CUSTOMER.phone, providerId: 'p1', type: 'text', text: 'ألو' }, 0)).toBe('waiting');
    const open = await withCompany(companyId, async (tx) => listOpenQuestions(tx, await cipherFor(tx, companyId), companyId));
    expect(open.map((q) => q.reason)).toEqual(['message']);
  });
});

describe('visits', () => {
  it('sets the next due date from a finished visit', async () => {
    const { companyId, customerId } = await setUpCompany();
    const visitId = await withCompany(companyId, async (tx) => {
      const company = await getCompany(tx, companyId);
      expect(await bookVisit(tx, company, customerId, '2027-01-03', '11:00', 'owner', TODAY)).toMatchObject({ ok: true });
      const c = await getCustomer(tx, await cipherFor(tx, companyId), companyId, customerId);
      expect(c!.status).toBe('booked');
      return c!.visit!.id;
    });
    await withCompany(companyId, async (tx) => {
      const company = await getCompany(tx, companyId);
      expect(await setVisitStatus(tx, company, visitId, 'done', '2027-01-04')).toBe(true);
      expect(await setVisitStatus(tx, company, visitId, 'done', '2027-01-04')).toBe(false);
    });
    expect(await only(companyId)).toMatchObject({ status: 'done', maintenanceDate: '2027-01-03', dueDate: '2027-04-03', visit: null });
  });
});

describe('export and deletion', () => {
  it('exports everything, then deletes everything except a count-only record', async () => {
    const { companyId } = await setUpCompany();
    await sendFirstMessages(companyId, TODAY);
    await drain({ model: null });
    const data = await exportAll(companyId);
    expect(data.customers).toMatchObject([{ name: CUSTOMER.name, phone: CUSTOMER.phone }]);
    expect(data.messages[0]).toMatchObject({ name: CUSTOMER.name, from: 'system' });

    await deleteCompany(companyId);
    for (const table of ['companies', 'customers', 'messages', 'visits', 'questions', 'jobs', 'users', 'sessions', 'ai_calls', 'suppressions']) {
      const column = table === 'companies' ? 'id' : 'company_id';
      expect(await asOwner(`SELECT 1 FROM ${table} WHERE ${column} = $1`, [companyId]), table).toEqual([]);
    }
    expect(await asOwner('SELECT id FROM deleted_companies WHERE id = $1', [companyId])).toHaveLength(1);
  });
});
