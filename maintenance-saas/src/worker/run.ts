// Runs one job: an AI answer or a send. Failures are retried a few times, then given to the owner.
import { runTurn, type TurnDeps } from '../ai/turn';
import { claimJobs, failJob, finishJob, retryJob, type Job } from '../data/jobs';
import { openQuestion } from '../data/questions';
import { cipherFor, withCompany } from '../lib/db';
import { log } from '../lib/log';
import type { Transport } from '../transport';
import { processSend } from './send';

export interface WorkerDeps extends TurnDeps {
  transport?: Transport;
}

const MAX_ATTEMPTS = 3;

export async function runJob(job: Job, deps: WorkerDeps): Promise<void> {
  try {
    if (job.kind === 'send') {
      await processSend(job, deps.transport);
      return;
    }
    const outcome = await runTurn(job.companyId, job.refId, deps);
    await withCompany(job.companyId, (tx) =>
      outcome === 'busy' ? retryJob(tx, job.companyId, job.id, 2000, 'busy') : finishJob(tx, job.companyId, job.id),
    );
    log.info('turn.done', { companyId: job.companyId, customerId: job.refId, outcome });
  } catch (error) {
    log.error('job.failed', error, { companyId: job.companyId, jobId: job.id, kind: job.kind, attempt: job.attempts });
    await withCompany(job.companyId, async (tx) => {
      if (job.attempts < MAX_ATTEMPTS) return retryJob(tx, job.companyId, job.id, job.attempts * 10_000, 'error');
      await failJob(tx, job.companyId, job.id, 'error');
      if (job.kind === 'inbound') await openQuestion(tx, await cipherFor(tx, job.companyId), job.companyId, job.refId, 'api_down');
    }).catch((again: unknown) => log.error('job.cleanup_failed', again, { jobId: job.id }));
  }
}

/** Claims and runs everything that is due now. Returns how many jobs ran. */
export async function runDueJobs(worker: string, deps: WorkerDeps, limit = 10): Promise<number> {
  const jobs = await claimJobs(worker, limit);
  for (const job of jobs) await runJob(job, deps);
  return jobs.length;
}
