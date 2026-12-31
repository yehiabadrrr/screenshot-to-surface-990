// The tools the assistant may call. Each call is checked here and acts only on the conversation's own
// customer: no tool takes a customer id, a name or a number.
import type Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { getCompany } from '../data/companies';
import { markStopped } from '../data/customers';
import { cancelQueued } from '../data/messages';
import { openQuestion } from '../data/questions';
import { bookVisit, cancelVisit, freeSlotsFor, moveVisit, type BookProblem, type BookResult } from '../data/visits';
import { cipherFor, withCompany } from '../lib/db';
import { addDays, isIsoDate, longDay, timeLabel, type IsoDate } from '../lib/time';

const dateTime = {
  type: 'object' as const,
  properties: {
    date: { type: 'string', description: 'YYYY-MM-DD' },
    time: { type: 'string', description: 'HH:MM, 24-hour, exactly as get_free_times returned it' },
  },
  required: ['date', 'time'],
  additionalProperties: false,
};
const nothing = { type: 'object' as const, properties: {}, additionalProperties: false };

export const TOOLS: Anthropic.Tool[] = [
  {
    name: 'get_free_times',
    description: 'Free visit times, soonest first. Call it before offering any day or time.',
    input_schema: {
      type: 'object',
      properties: {
        from_date: { type: 'string', description: 'Start at this date (YYYY-MM-DD), e.g. the day the customer asked about. Omit for the soonest.' },
      },
      additionalProperties: false,
    },
  },
  { name: 'book_visit', description: 'Book the visit at a date and time the customer agreed to.', input_schema: dateTime },
  { name: 'move_visit', description: "Move the customer's booked visit to another date and time they agreed to.", input_schema: dateTime },
  { name: 'cancel_visit', description: "Cancel the customer's booked visit.", input_schema: nothing },
  {
    name: 'remind_later',
    description: 'The customer wants to be contacted again later. Give the date they meant.',
    input_schema: { type: 'object', properties: { date: { type: 'string', description: 'YYYY-MM-DD' } }, required: ['date'], additionalProperties: false },
  },
  { name: 'stop_messages', description: 'The customer asked not to get any more messages.', input_schema: nothing },
  {
    name: 'ask_owner',
    description:
      'Pass a question or complaint to a colleague at the company: when you are unsure, for complaints and discount requests, or anything the company information does not answer.',
    input_schema: {
      type: 'object',
      properties: {
        reason: { type: 'string', enum: ['unsure', 'complaint', 'price', 'other'] },
        note: { type: 'string', description: 'One short Arabic sentence telling the colleague what the customer needs.' },
      },
      required: ['reason', 'note'],
      additionalProperties: false,
    },
  },
];

export interface ToolEffects {
  booked?: { date: IsoDate; time: string };
  moved?: { date: IsoDate; time: string };
  cancelled?: boolean;
  remindOn?: IsoDate;
  stopped?: boolean;
  asked?: boolean;
}

export interface ToolContext {
  companyId: string;
  customerId: string;
  today: IsoDate;
}

export interface ToolResult {
  content: string;
  isError?: boolean;
}

const PROBLEMS: Record<BookProblem, string> = {
  past: 'That date is today or in the past. Customers book from tomorrow.',
  too_far: 'Too far ahead: bookings are open for the next 30 days.',
  closed_day: 'The company is closed that day.',
  not_a_visit_time: 'That is not one of the visit times.',
  full: 'That time is full.',
  already_booked: 'They already have a visit booked. Use move_visit to change it.',
  no_booking: 'They have no booked visit to move.',
  bad_input: 'Use date YYYY-MM-DD and time HH:MM.',
};

const describe = (date: IsoDate, time: string) => `${longDay(date)} (${date}) at ${timeLabel(time)} (${time})`;

function bookingResult(verb: string, result: BookResult): ToolResult {
  if (result.ok) return { content: `${verb}: ${describe(result.date, result.time)}.` };
  return { content: `Not ${verb.toLowerCase()}. ${PROBLEMS[result.problem]} Call get_free_times for the options.`, isError: true };
}

const DateTimeInput = z.object({ date: z.string(), time: z.string() });

export async function runTool(context: ToolContext, name: string, input: unknown, effects: ToolEffects): Promise<ToolResult> {
  const { companyId, customerId, today } = context;
  return withCompany(companyId, async (tx): Promise<ToolResult> => {
    const company = await getCompany(tx, companyId);
    switch (name) {
      case 'get_free_times': {
        const { from_date } = z.object({ from_date: z.string().optional() }).parse(input);
        if (from_date && !isIsoDate(from_date)) return { content: 'from_date must be YYYY-MM-DD.', isError: true };
        const slots = await freeSlotsFor(tx, company, { from: from_date, days: 4, limit: 10 }, today);
        if (!slots.length) return { content: 'No free times in the next 30 days. Use ask_owner.' };
        const days = new Map<string, string[]>();
        for (const slot of slots) days.set(slot.date, [...(days.get(slot.date) ?? []), `${timeLabel(slot.time)} (${slot.time})`]);
        return { content: [...days].map(([date, times]) => `${longDay(date)} (${date}): ${times.join('، ')}`).join('\n') };
      }
      case 'book_visit': {
        const { date, time } = DateTimeInput.parse(input);
        const result = await bookVisit(tx, company, customerId, date, time, 'ai', today);
        if (result.ok && !result.unchanged) effects.booked = { date, time };
        return bookingResult('Booked', result);
      }
      case 'move_visit': {
        const { date, time } = DateTimeInput.parse(input);
        const result = await moveVisit(tx, company, customerId, date, time, 'ai', today);
        if (result.ok && !result.unchanged) effects.moved = { date, time };
        return bookingResult('Moved', result);
      }
      case 'cancel_visit': {
        if (!(await cancelVisit(tx, companyId, customerId))) return { content: 'They have no booked visit.', isError: true };
        effects.cancelled = true;
        delete effects.booked;
        delete effects.moved;
        return { content: 'Cancelled.' };
      }
      case 'remind_later': {
        const { date } = z.object({ date: z.string() }).parse(input);
        if (!isIsoDate(date) || date <= today || date > addDays(today, 365)) {
          return { content: 'Give a date from tomorrow up to a year ahead, as YYYY-MM-DD.', isError: true };
        }
        const { rowCount } = await tx.query(
          "UPDATE customers SET status = 'later', remind_on = $3, updated_at = now() WHERE company_id = $1 AND id = $2 AND status NOT IN ('booked', 'stopped')",
          [companyId, customerId, date],
        );
        if (!rowCount) return { content: 'They have a visit booked; move or cancel it instead.', isError: true };
        effects.remindOn = date;
        return { content: `Noted: contact them again on ${longDay(date)} (${date}).` };
      }
      case 'stop_messages': {
        await markStopped(tx, companyId, customerId);
        await cancelQueued(tx, companyId, customerId, ['ai', 'system']);
        effects.stopped = true;
        return { content: 'Stopped. No more messages will be sent. Say goodbye politely.' };
      }
      case 'ask_owner': {
        const { reason, note } = z
          .object({ reason: z.enum(['unsure', 'complaint', 'price', 'other']), note: z.string().max(1000) })
          .parse(input);
        await openQuestion(tx, await cipherFor(tx, companyId), companyId, customerId, reason, note);
        effects.asked = true;
        return { content: 'A colleague has been told and will reply.' };
      }
      default:
        return { content: 'Unknown tool.', isError: true };
    }
  }).catch((error: unknown) => {
    if (error instanceof z.ZodError) return { content: 'The tool input was not valid.', isError: true };
    throw error;
  });
}
