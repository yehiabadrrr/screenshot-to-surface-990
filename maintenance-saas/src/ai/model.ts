// The only call to the AI. Model and request shape were checked against the Claude API docs (December 2026):
// adaptive thinking is on by default, depth is set with output_config.effort, and sampling settings and
// assistant prefill are rejected by this model.
import Anthropic from '@anthropic-ai/sdk';

export const MODEL = 'claude-haiku-5-5';
export const MAX_TOKENS = 4096;
export const EFFORT = 'medium';

export interface ModelClient {
  create(params: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message>;
}

export function anthropicModel(apiKey: string): ModelClient {
  // The SDK reads ANTHROPIC_BASE_URL; only the end-to-end test sets it, to a local stand-in.
  const client = new Anthropic({ apiKey, timeout: 25_000, maxRetries: 1 });
  return { create: (params) => client.messages.create(params) };
}
