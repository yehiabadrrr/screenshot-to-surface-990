// Creates a throwaway database for one test run, runs the real migrations on it, and drops it afterwards.
// Needs a PostgreSQL server that exists only for tests (`npm run test:db`): the run sets the app role's password.
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import type { TestProject } from 'vitest/node';
import { migrate } from '../src/lib/migrate';

declare module 'vitest' {
  export interface ProvidedContext {
    appUrl: string;
    adminUrl: string;
    masterKey: string;
  }
}

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const server = process.env.TEST_DATABASE_ADMIN_URL ?? 'postgres://postgres:postgres@127.0.0.1:55432/postgres';
  const admin = new pg.Client({ connectionString: server });
  try {
    await admin.connect();
  } catch {
    throw new Error('No test database. Start one with `npm run test:db`, or set TEST_DATABASE_ADMIN_URL.');
  }
  const name = `test_${randomBytes(6).toString('hex')}`;
  await admin.query(`CREATE DATABASE ${name}`);
  const adminUrl = new URL(server);
  adminUrl.pathname = `/${name}`;
  const appPassword = randomBytes(12).toString('hex');
  await migrate({
    connectionString: adminUrl.toString(),
    appPassword,
    dir: fileURLToPath(new URL('../db/migrations', import.meta.url)),
  });
  const appUrl = new URL(adminUrl);
  appUrl.username = 'app_web';
  appUrl.password = appPassword;

  project.provide('adminUrl', adminUrl.toString());
  project.provide('appUrl', appUrl.toString());
  project.provide('masterKey', randomBytes(32).toString('base64'));

  return async () => {
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.end();
  };
}
