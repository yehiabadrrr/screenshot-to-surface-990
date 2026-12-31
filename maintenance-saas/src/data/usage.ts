// AI cost per company, as numbers only: the founder's admin screen (stage 2) adds them up.
import { withCompany } from '../lib/db';

// claude-haiku-5-5, US dollars per million tokens, prompts up to 100K (December 2026).
const PRICE = { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 };

export interface AiCall {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outcome: string;
  ms: number;
}

export const costUsd = (call: AiCall): number =>
  (call.inputTokens * PRICE.input +
    call.outputTokens * PRICE.output +
    call.cacheReadTokens * PRICE.cacheRead +
    call.cacheWriteTokens * PRICE.cacheWrite) /
  1_000_000;

export async function recordAiCall(companyId: string, call: AiCall): Promise<void> {
  await withCompany(companyId, (tx) =>
    tx.query(
      `INSERT INTO ai_calls (company_id, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, outcome, ms)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        companyId,
        call.model,
        call.inputTokens,
        call.outputTokens,
        call.cacheReadTokens,
        call.cacheWriteTokens,
        costUsd(call).toFixed(6),
        call.outcome,
        Math.round(call.ms),
      ],
    ),
  );
}
