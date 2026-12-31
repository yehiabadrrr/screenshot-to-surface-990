import { afterAll, inject } from 'vitest';
import { closePool } from '../../src/lib/db';

process.env.DATABASE_URL = inject('appUrl');
process.env.DATABASE_ADMIN_URL = inject('adminUrl');
process.env.MASTER_KEY = inject('masterKey');
delete process.env.LIVE_SENDING;
// Without a key this run must fail, not skip: a skipped run would look like a passed one.
if (!process.env.ANTHROPIC_API_KEY) throw new Error('Set ANTHROPIC_API_KEY to run the real-model conversations.');

afterAll(async () => {
  await closePool();
});
