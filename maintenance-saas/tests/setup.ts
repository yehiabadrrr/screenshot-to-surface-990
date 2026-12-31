import { afterAll, inject } from 'vitest';
import { closePool } from '../src/lib/db';

process.env.DATABASE_URL = inject('appUrl');
process.env.DATABASE_ADMIN_URL = inject('adminUrl');
process.env.MASTER_KEY = inject('masterKey');
// Tests never call the real API (tests/live does, on purpose).
for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL']) delete process.env[name];
delete process.env.LIVE_SENDING;

afterAll(async () => {
  await closePool();
});
