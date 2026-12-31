// Creates the two database roles and applies db/migrations in order, as the database owner. Each file is
// applied once, inside a transaction. Runs before the web app and the worker start.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';

export interface MigrateOptions {
  /** The database owner (superuser). Only this step uses it. */
  connectionString: string;
  /** Password to set for app_web, the role the application connects as. */
  appPassword: string;
  dir: string;
}

export async function migrate({ connectionString, appPassword, dir }: MigrateOptions): Promise<string[]> {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query("SELECT pg_advisory_lock(hashtext('app-migrations'))");
    for (const role of ['app_web', 'app_definer']) {
      await client.query(`DO $$ BEGIN CREATE ROLE ${role}; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END $$`);
    }
    // app_web is bound by row-level security. app_definer can't log in; it only owns the few functions that
    // have to look across companies (sign-in and the job queue).
    await client.query(
      `ALTER ROLE app_web WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD ${client.escapeLiteral(appPassword)}`,
    );
    await client.query('ALTER ROLE app_definer WITH NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS');
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');

    const done = new Set((await client.query<{ name: string }>('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    const applied: string[] = [];
    for (const name of readdirSync(dir).filter((file) => file.endsWith('.sql')).sort()) {
      if (done.has(name)) continue;
      await client.query('BEGIN');
      try {
        await client.query(readFileSync(path.join(dir, name), 'utf8'));
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
      applied.push(name);
    }
    return applied;
  } finally {
    await client.end(); // also releases the advisory lock
  }
}
