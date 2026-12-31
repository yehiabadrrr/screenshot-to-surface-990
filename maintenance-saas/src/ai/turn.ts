// One answer to one customer: gather the unanswered messages, ask the assistant (running its tool calls),
// check the reply, and queue it. Runs in the worker.
import type Anthropic from '@anthropic-ai/sdk';
import { getCompany, type Company } from '../data/companies';
import { getCustomer, type Customer } from '../data/customers';
import { listThread, markHandled, queueMessage, type ThreadMessage } from '../data/messages';
import { openQuestion, type QuestionReason } from '../data/questions';
import { recordAiCall } from '../data/usage';
import { activeVisit } from '../data/visits';
import { cipherFor, withCompany, type Tx } from '../lib/db';
import { log } from '../lib/log';
import { COLLEAGUE_REPLY, MEDIA_REPLY, STOP_CONFIRMATION, VOICE_REPLY } from '../lib/templates';
import { cairoToday, longDay, timeLabel, type IsoDate } from '../lib/time';
import { checkReply, type GuardContext } from './guard';
import { maskText, unmaskReply } from './mask';
import { EFFORT, MAX_TOKENS, MODEL, type ModelClient } from './model';
import { companyInfo, dailyContext, stableSystem } from './prompt';
import { runTool, TOOLS, type ToolEffects } from './tools';

const HISTORY = 20;
const MAX_TOOL_ROUNDS = 6;
const NON_TEXT: Record<string, string> = {
  voice: '[رسالة صوتية مش هتقدر تسمعها]',
  image: '[صورة مش هتقدر تشوفها]',
  location: '[لوكيشن]',
  other: '[ملف]',
};

export type TurnOutcome = 'replied' | 'fallback' | 'skipped' | 'nothing' | 'busy';

export interface TurnDeps {
  model: ModelClient | null;
  today?: IsoDate;
}

/** History for the API: alternating, starting with the customer side, ending with their newest message. */
export function toApiMessages(thread: ThreadMessage[], name: string): Anthropic.MessageParam[] {
  const relevant = thread.filter((m) => m.status !== 'cancelled' && m.status !== 'failed');
  const lastInbound = relevant.findLastIndex((m) => m.direction === 'in');
  const history = relevant.slice(0, lastInbound + 1).slice(-HISTORY);
  const out: { role: 'user' | 'assistant'; content: string }[] = [];
  for (const m of history) {
    const role = m.direction === 'in' ? 'user' : 'assistant';
    const content = NON_TEXT[m.kind] && m.direction === 'in' ? NON_TEXT[m.kind]! : maskText(m.text, name, { firstName: m.author === 'owner' });
    const previous = out.at(-1);
    if (previous?.role === role) previous.content += `\n${content}`;
    else out.push({ role, content });
  }
  if (out[0]?.role === 'assistant') out.unshift({ role: 'user', content: '[بداية المحادثة]' });
  return out;
}

async function lease(companyId: string, customerId: string): Promise<boolean> {
  return withCompany(companyId, async (tx) => {
    const { rowCount } = await tx.query(
      `UPDATE customers SET turn_lease_until = now() + interval '3 minutes'
       WHERE company_id = $1 AND id = $2 AND (turn_lease_until IS NULL OR turn_lease_until < now())`,
      [companyId, customerId],
    );
    if (rowCount) return true;
    const exists = await tx.query('SELECT 1 FROM customers WHERE company_id = $1 AND id = $2', [companyId, customerId]);
    return !exists.rowCount; // a deleted customer is "leased": there is nothing to do
  });
}

const release = (companyId: string, customerId: string) =>
  withCompany(companyId, (tx) => tx.query('UPDATE customers SET turn_lease_until = NULL WHERE company_id = $1 AND id = $2', [companyId, customerId]));

export async function runTurn(companyId: string, customerId: string, deps: TurnDeps): Promise<TurnOutcome> {
  if (!(await lease(companyId, customerId))) return 'busy';
  try {
    return await answer(companyId, customerId, deps);
  } finally {
    await release(companyId, customerId);
  }
}

interface Loaded {
  company: Company;
  customer: Customer;
  thread: ThreadMessage[];
  pending: ThreadMessage[];
}

async function load(companyId: string, customerId: string): Promise<Loaded | 'skipped' | 'nothing'> {
  return withCompany(companyId, async (tx) => {
    const cipher = await cipherFor(tx, companyId);
    const customer = await getCustomer(tx, cipher, companyId, customerId);
    if (!customer) return 'nothing';
    const thread = await listThread(tx, cipher, companyId, customerId, 60);
    const pending = thread.filter((m) => m.direction === 'in' && !m.handledAt);
    if (!pending.length) return 'nothing';
    if (customer.status === 'stopped' || customer.aiPaused) {
      await markHandled(tx, companyId, pending.map((m) => m.id));
      return 'skipped';
    }
    return { company: await getCompany(tx, companyId), customer, thread, pending };
  });
}

interface Reply {
  text: string;
  author: 'ai' | 'system';
  question?: QuestionReason;
}

/** A reply made by code when the assistant can't be used or said something it shouldn't. */
function safeReply(effects: ToolEffects, question: QuestionReason): Reply {
  if (effects.stopped) return { text: STOP_CONFIRMATION, author: 'system' };
  const booked = effects.booked;
  if (booked) return { text: `اتحجز ${longDay(booked.date)} الساعة ${timeLabel(booked.time)}. نورتنا.`, author: 'system' };
  const moved = effects.moved;
  if (moved) return { text: `اتنقل الميعاد لـ ${longDay(moved.date)} الساعة ${timeLabel(moved.time)}.`, author: 'system' };
  if (effects.cancelled) return { text: 'اتلغى الميعاد. لو حبيت تحجز تاني قولنا.', author: 'system' };
  return { text: COLLEAGUE_REPLY, author: 'system', question };
}

async function answer(companyId: string, customerId: string, deps: TurnDeps): Promise<TurnOutcome> {
  const loaded = await load(companyId, customerId);
  if (loaded === 'skipped' || loaded === 'nothing') return loaded;
  const { company, customer, thread, pending } = loaded;
  const today = deps.today ?? cairoToday();
  const effects: ToolEffects = {};

  // Voice notes and pictures: the assistant can't open them, so a colleague does.
  const media = pending.filter((m) => m.kind !== 'text');
  if (media.length === pending.length) {
    const voice = media.some((m) => m.kind === 'voice');
    return finish(companyId, customerId, pending, effects, { text: voice ? VOICE_REPLY : MEDIA_REPLY, author: 'system', question: 'media' });
  }

  const reply = await ask(companyId, customerId, company, customer, thread, deps.model, today, effects);
  if (media.length && !reply.question && !effects.asked) reply.question = 'media';
  return finish(companyId, customerId, pending, effects, reply);
}

async function ask(
  companyId: string,
  customerId: string,
  company: Company,
  customer: Customer,
  thread: ThreadMessage[],
  model: ModelClient | null,
  today: IsoDate,
  effects: ToolEffects,
): Promise<Reply> {
  if (!model) return safeReply(effects, 'api_down');
  const messages = toApiMessages(thread, customer.name);
  const system: Anthropic.TextBlockParam[] = [
    { type: 'text', text: stableSystem(company), cache_control: { type: 'ephemeral' } },
    { type: 'text', text: dailyContext(today, customer.visit) },
  ];

  let response: Anthropic.Message | undefined;
  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const started = Date.now();
    try {
      response = await model.create({
        model: MODEL,
        max_tokens: MAX_TOKENS,
        output_config: { effort: EFFORT },
        system,
        tools: TOOLS,
        messages,
      });
    } catch (error) {
      log.error('ai.failed', error, { companyId, customerId });
      await recordAiCall(companyId, { model: MODEL, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outcome: 'error', ms: Date.now() - started });
      return safeReply(effects, 'api_down');
    }
    await recordAiCall(companyId, {
      model: response.model,
      inputTokens: response.usage.input_tokens,
      outputTokens: response.usage.output_tokens,
      cacheReadTokens: response.usage.cache_read_input_tokens ?? 0,
      cacheWriteTokens: response.usage.cache_creation_input_tokens ?? 0,
      outcome: response.stop_reason ?? 'none',
      ms: Date.now() - started,
    });
    if (response.stop_reason !== 'tool_use') break;
    messages.push({ role: 'assistant', content: response.content });
    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const block of response.content) {
      if (block.type !== 'tool_use') continue;
      const result = await runTool({ companyId, customerId, today }, block.name, block.input, effects);
      log.info('ai.tool', { companyId, customerId, tool: block.name, outcome: result.isError ? 'refused' : 'ok' });
      results.push({ type: 'tool_result', tool_use_id: block.id, content: result.content, ...(result.isError ? { is_error: true } : {}) });
    }
    messages.push({ role: 'user', content: results });
  }

  if (!response || (response.stop_reason !== 'end_turn' && response.stop_reason !== 'stop_sequence')) {
    log.warn('ai.no_answer', { companyId, customerId, reason: response?.stop_reason ?? 'none' });
    return safeReply(effects, 'api_down');
  }
  const text = response.content
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('\n')
    .trim();
  if (!text) return safeReply(effects, 'api_down');
  if (effects.stopped) return { text: STOP_CONFIRMATION, author: 'system' };

  const visit = await withCompany(companyId, (tx) => activeVisit(tx, companyId, customerId));
  const context: GuardContext = {
    info: companyInfo(company),
    prices: company.settings.prices.map((p) => p.amount),
    visitTimes: company.settings.visitTimes,
    closedDays: company.settings.closedDays,
    today,
    visit,
    previousVisit: customer.visit,
    effects,
  };
  const problem = checkReply(text, context);
  if (problem) {
    log.warn('ai.reply_blocked', { companyId, customerId, reason: problem });
    return safeReply(effects, 'guard');
  }
  return { text: unmaskReply(text, customer.name), author: 'ai' };
}

/** Saves the reply for sending, unless the customer stopped or the owner took over while it was written. */
async function finish(
  companyId: string,
  customerId: string,
  pending: ThreadMessage[],
  effects: ToolEffects,
  reply: Reply,
): Promise<TurnOutcome> {
  return withCompany(companyId, async (tx: Tx) => {
    const current = await tx.query<{ status: string; ai_paused: boolean }>(
      'SELECT status, ai_paused FROM customers WHERE company_id = $1 AND id = $2 FOR UPDATE',
      [companyId, customerId],
    );
    const state = current.rows[0];
    if (!state) return 'nothing';
    await markHandled(tx, companyId, pending.map((m) => m.id));
    if ((state.status === 'stopped' && !effects.stopped) || state.ai_paused) return 'skipped';

    const cipher = await cipherFor(tx, companyId);
    const lastSeq = pending.at(-1)!.seq;
    await queueMessage(tx, cipher, companyId, {
      customerId,
      author: reply.author,
      kind: 'text',
      text: reply.text,
      dedupeKey: effects.stopped ? `stop:${customerId}:${lastSeq}` : `reply:${lastSeq}`,
    });
    let question = reply.question;
    // "A colleague will reply" is a promise: make sure the owner sees it.
    if (!question && !effects.asked && /زميل/.test(reply.text)) question = 'unsure';
    if (question) await openQuestion(tx, cipher, companyId, customerId, question);
    return reply.author === 'system' && question ? 'fallback' : 'replied';
  });
}
