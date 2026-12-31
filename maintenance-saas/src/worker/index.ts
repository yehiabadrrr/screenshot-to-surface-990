// The background worker: answers customers and sends messages, a few at a time.
import { hostname } from 'node:os';
import { anthropicModel } from '../ai/model';
import { claimJobs } from '../data/jobs';
import { beat } from '../data/status';
import { anthropicApiKey } from '../lib/config';
import { closePool } from '../lib/db';
import { installConsoleScrubber, log } from '../lib/log';
import { runJob } from './run';

const CONCURRENCY = 4;
const IDLE_MS = 500;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function main(): Promise<void> {
  installConsoleScrubber();
  const key = anthropicApiKey();
  const model = key ? anthropicModel(key) : null;
  const worker = `${hostname()}-${process.pid}`;
  log.info('worker.start', { kind: model ? 'ai' : 'no_ai_key' });

  let stopping = false;
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => (stopping = true));

  const running = new Set<Promise<void>>();
  let lastBeat = 0;
  while (!stopping) {
    let claimed = 0;
    try {
      if (Date.now() - lastBeat > 20_000) {
        await beat(Boolean(model));
        lastBeat = Date.now();
      }
      const free = CONCURRENCY - running.size;
      const jobs = free > 0 ? await claimJobs(worker, free) : [];
      claimed = jobs.length;
      for (const job of jobs) {
        const run: Promise<void> = runJob(job, { model }).finally(() => running.delete(run));
        running.add(run);
      }
    } catch (error) {
      log.error('worker.claim_failed', error);
      await sleep(5000);
    }
    if (!claimed) await sleep(IDLE_MS);
  }
  await Promise.all(running);
  await closePool();
  log.info('worker.stopped');
}

main().catch((error: unknown) => {
  log.error('worker.crashed', error);
  process.exitCode = 1;
});
