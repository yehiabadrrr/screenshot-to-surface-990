// `node dist/migrate.js`: prepares the database. Runs once, before the web app and the worker start.
import path from 'node:path';
import { adminDatabaseUrl, appDbPassword } from '../lib/config';
import { log } from '../lib/log';
import { migrate } from '../lib/migrate';

async function main(): Promise<void> {
  const applied = await migrate({
    connectionString: adminDatabaseUrl(),
    appPassword: appDbPassword(),
    dir: process.env.MIGRATIONS_DIR ?? path.resolve(process.cwd(), 'db/migrations'),
  });
  log.info('db.migrated', { count: applied.length });
}

main().catch((error: unknown) => {
  log.error('db.migrate_failed', error);
  process.exitCode = 1;
});
