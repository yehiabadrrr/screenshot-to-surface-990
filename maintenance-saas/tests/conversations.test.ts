// The test conversations, with a scripted stand-in for the model: they check the server (tools, booking,
// stop words, safety net, privacy), not the model's wording. `npm run test:ai-live` uses the real model.
import { describe, expect, it } from 'vitest';
import { playScenario, ScriptedModel } from './conversations/harness';
import { SCENARIOS } from './conversations/scenarios';

describe('test conversations (scripted assistant)', () => {
  it('has at least 30 conversations that can also run against the real model', () => {
    expect(SCENARIOS.filter((s) => !s.offlineOnly).length).toBeGreaterThanOrEqual(30);
    expect(new Set(SCENARIOS.map((s) => s.id)).size).toBe(SCENARIOS.length);
  });

  it.each(SCENARIOS)('$id: $title', async (scenario) => {
    await playScenario(scenario, (steps) => new ScriptedModel([...steps]));
  });
});
