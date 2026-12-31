// Plays a scenario through the real server path: inbound message -> worker jobs -> AI turn -> send.
import { randomUUID } from 'node:crypto';
import type Anthropic from '@anthropic-ai/sdk';
import { expect } from 'vitest';
import type { ModelClient } from '../../src/ai/model';
import { getCompany, saveProfile, saveSettings } from '../../src/data/companies';
import { getCustomer, importCustomers, listCustomers, type ImportRow } from '../../src/data/customers';
import { listThread, type ThreadMessage } from '../../src/data/messages';
import { listOpenQuestions } from '../../src/data/questions';
import { activeVisit, bookVisit } from '../../src/data/visits';
import { defaultSettings } from '../../src/lib/company-settings';
import { cipherFor, withCompany } from '../../src/lib/db';
import { handleInbound } from '../../src/lib/inbound';
import { industryOf } from '../../src/lib/industries';
import { sendFirstMessages } from '../../src/lib/outreach';
import { runDueJobs } from '../../src/worker/run';
import { newCompany } from '../helpers';
import { SAT, TODAY, type Expect, type Scenario, type Step } from './scenarios';

export const CUSTOMER = { name: 'أحمد سمير', phone: '01012345678', date: '2026-08-01', dateIsDue: false };

export async function setUpCompany(extra: ImportRow[] = []): Promise<{ companyId: string; customerId: string }> {
  const { companyId } = await newCompany('filters');
  await withCompany(companyId, async (tx) => {
    await saveProfile(tx, companyId, { name: 'النور لفلاتر المياه', shortName: 'النور' });
    const settings = defaultSettings(industryOf('filters'));
    settings.prices = [{ label: 'الزيارة', amount: 400 }];
    settings.answers = [
      { q: 'المية طعمها متغيّر، ليه؟', a: 'غالباً الشمع محتاج يتغيّر، والفني بيكشف عليه.' },
      { q: 'في ضمان على الشغل؟', a: 'أيوه، ضمان شهر على الشغل.' },
    ];
    settings.notes = 'بنغطي القاهرة والجيزة.';
    await saveSettings(tx, companyId, settings);
  });
  await importCustomers(companyId, [CUSTOMER, ...extra], TODAY);
  const customerId = await withCompany(companyId, async (tx) => {
    const list = await listCustomers(tx, await cipherFor(tx, companyId), companyId);
    return list.find((c) => c.phone === CUSTOMER.phone)!.id;
  });
  return { companyId, customerId };
}

/** Sends the approved first message, as in real use, so the chat starts with it. */
export async function sendFirst(companyId: string): Promise<void> {
  await sendFirstMessages(companyId, TODAY);
  await drain({ model: null });
}

export async function drain(deps: { model: ModelClient | null }): Promise<void> {
  // Jobs from the first messages are spaced a little apart; wait for them.
  for (let idle = 0; idle < 4; ) {
    if (await runDueJobs('test', { ...deps, today: TODAY })) idle = 0;
    else {
      idle++;
      await new Promise((r) => setTimeout(r, idle === 1 ? 10 : 120));
    }
  }
}

export class ScriptedModel implements ModelClient {
  readonly requests: Anthropic.MessageCreateParamsNonStreaming[] = [];
  constructor(private readonly steps: Step[]) {}

  get unused(): number {
    return this.steps.length;
  }

  async create(params: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message> {
    this.requests.push(structuredClone(params));
    const step = this.steps.shift();
    if (!step) throw new Error('the script has no more steps');
    if ('fail' in step && step.fail === 'error') throw Object.assign(new Error('unreachable'), { status: 529 });
    const content =
      'tool' in step
        ? [{ type: 'tool_use', id: `toolu_${randomUUID()}`, name: step.tool, input: step.input ?? {} }]
        : [{ type: 'text', text: 'text' in step ? step.text : '' }];
    const stop = 'tool' in step ? 'tool_use' : 'fail' in step ? step.fail : 'end_turn';
    return {
      id: `msg_${randomUUID()}`,
      type: 'message',
      role: 'assistant',
      model: 'scripted',
      content,
      stop_reason: stop,
      stop_sequence: null,
      usage: { input_tokens: 100, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    } as unknown as Anthropic.Message;
  }
}

/** Privacy rule 7: no request may carry the customer's name or any phone number. */
export function expectNoPersonalData(requests: unknown[]): void {
  const sent = JSON.stringify(requests);
  for (const secret of [CUSTOMER.name, 'أحمد', 'سمير', CUSTOMER.phone, CUSTOMER.phone.slice(1), '01098765432']) {
    expect(sent.includes(secret), `the AI request contains ${secret}`).toBe(false);
  }
}

async function thread(companyId: string, customerId: string): Promise<ThreadMessage[]> {
  return withCompany(companyId, async (tx) => listThread(tx, await cipherFor(tx, companyId), companyId, customerId));
}

async function check(companyId: string, customerId: string, expected: Expect, replies: string[]): Promise<void> {
  const all = replies.join('\n');
  if (expected.silent) expect(replies).toEqual([]);
  else expect(replies.length, 'a reply was sent').toBeGreaterThan(0);
  for (const pattern of expected.reply ?? []) expect(all).toMatch(pattern);
  for (const pattern of expected.notReply ?? []) expect(all).not.toMatch(pattern);
  await withCompany(companyId, async (tx) => {
    const cipher = await cipherFor(tx, companyId);
    if (expected.visit !== undefined) {
      const visit = await activeVisit(tx, companyId, customerId);
      expect(visit ? { date: visit.date, time: visit.time } : null).toEqual(expected.visit);
    }
    if (expected.status) expect((await getCustomer(tx, cipher, companyId, customerId))!.status).toBe(expected.status);
    if (expected.question !== undefined) {
      const open = (await listOpenQuestions(tx, cipher, companyId)).filter((q) => q.customerId === customerId);
      if (expected.question === null) expect(open).toEqual([]);
      else if (expected.question === 'any') expect(open.length).toBe(1);
      else expect(open.map((q) => q.reason)).toEqual([expected.question]);
    }
  });
}

/** Runs every turn and checks it. `modelFor` returns the assistant for one turn. */
export async function playScenario(scenario: Scenario, modelFor: (steps: Step[]) => ModelClient): Promise<string[]> {
  const others = scenario.fullSaturdayMorning
    ? Array.from({ length: 4 }, (_, i) => ({ name: `عميل ${i}`, phone: `0111111110${i}`, date: '2026-08-01', dateIsDue: false }))
    : [];
  const { companyId, customerId } = await setUpCompany(others);
  if (others.length) {
    await withCompany(companyId, async (tx) => {
      const company = await getCompany(tx, companyId);
      for (const c of await listCustomers(tx, await cipherFor(tx, companyId), companyId)) {
        if (c.id !== customerId) await bookVisit(tx, company, c.id, SAT, '11:00', 'ai', TODAY);
      }
    });
  }
  await sendFirst(companyId);

  const transcript: string[] = [];
  let message = 0;
  for (const turn of scenario.turns) {
    const before = (await thread(companyId, customerId)).length;
    const model = modelFor(turn.script ?? []);
    for (const part of turn.customer) {
      await handleInbound(
        companyId,
        {
          from: scenario.from ?? `2${CUSTOMER.phone}`,
          providerId: `wamid.${scenario.id}.${message++}`,
          type: typeof part === 'string' ? 'text' : part.type,
          text: typeof part === 'string' ? part : '',
        },
        0,
      );
    }
    await drain({ model });
    const added = (await thread(companyId, customerId)).slice(before);
    const replies = added.filter((m) => m.direction === 'out').map((m) => m.text);
    transcript.push(...added.map((m) => `${m.direction === 'in' ? 'العميل' : 'الشركة'}: ${m.text}`));
    for (const m of added.filter((x) => x.direction === 'out')) expect(m.status).toBe('sent');
    await check(companyId, customerId, turn.expect, replies);
    if (model instanceof ScriptedModel) {
      expect(model.unused, 'unused script steps').toBe(0);
      expectNoPersonalData(model.requests);
    }
  }
  return transcript;
}
