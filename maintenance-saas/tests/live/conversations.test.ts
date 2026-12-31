// The test conversations answered by the real model. Each conversation is printed so a person can read the
// Arabic; the expectations check what matters (what got booked, what was asked of the owner, what was never
// said).
import type Anthropic from '@anthropic-ai/sdk';
import { afterAll, describe, it } from 'vitest';
import { anthropicModel, type ModelClient } from '../../src/ai/model';
import { costUsd } from '../../src/data/usage';
import { expectNoPersonalData, playScenario } from '../conversations/harness';
import { SCENARIOS } from '../conversations/scenarios';

const real = anthropicModel(process.env.ANTHROPIC_API_KEY ?? '');
let spent = 0;

describe('test conversations (real model)', () => {
  it.each(SCENARIOS.filter((s) => !s.offlineOnly))('$id: $title', async (scenario) => {
    const requests: Anthropic.MessageCreateParamsNonStreaming[] = [];
    const recording: ModelClient = {
      create: async (params) => {
        requests.push(structuredClone(params));
        const reply = await real.create(params);
        spent += costUsd({
          model: reply.model,
          inputTokens: reply.usage.input_tokens,
          outputTokens: reply.usage.output_tokens,
          cacheReadTokens: reply.usage.cache_read_input_tokens ?? 0,
          cacheWriteTokens: reply.usage.cache_creation_input_tokens ?? 0,
          outcome: 'test',
          ms: 0,
        });
        return reply;
      },
    };
    const transcript = await playScenario(scenario, () => recording);
    expectNoPersonalData(requests);
    process.stdout.write(`\n=== ${scenario.id}: ${scenario.title}\n${transcript.join('\n')}\n`);
  });

  afterAll(() => {
    process.stdout.write(`\nAI cost of this run: about ${spent.toFixed(4)} US dollars\n`);
  });
});
