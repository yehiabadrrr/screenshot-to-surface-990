// Every setting the server reads from its environment. Secrets may come from files (Docker secrets).
import { readFileSync } from 'node:fs';

const env = (name: string): string | undefined => process.env[name]?.trim() || undefined;

function secret(name: string): string | undefined {
  const file = env(`${name}_FILE`);
  return file ? readFileSync(/*turbopackIgnore: true*/ file, 'utf8').trim() : env(name);
}

/** The product has no name yet: change it here (env PRODUCT_NAME) and nowhere else. */
export const productName = (): string => env('PRODUCT_NAME') ?? 'متابعة العملاء';

function urlFor(user: string, password: string): string {
  const host = env('DB_HOST') ?? '127.0.0.1';
  const port = env('DB_PORT') ?? '5432';
  const name = env('DB_NAME') ?? 'app';
  return `postgres://${user}:${encodeURIComponent(password)}@${host}:${port}/${name}`;
}

/** The application's own login (app_web), bound by row-level security. */
export function databaseUrl(): string {
  return env('DATABASE_URL') ?? urlFor(env('DB_USER') ?? 'app_web', appDbPassword());
}

export function appDbPassword(): string {
  const password = secret('DB_PASSWORD');
  if (!password) throw new Error('DB_PASSWORD or DB_PASSWORD_FILE is not set');
  return password;
}

/** The database owner: only the migration and the invite command use it, never the web app or the worker. */
export function adminDatabaseUrl(): string {
  const url = env('DATABASE_ADMIN_URL');
  if (url) return url;
  const password = secret('DB_OWNER_PASSWORD');
  if (!password) throw new Error('DB_OWNER_PASSWORD or DB_OWNER_PASSWORD_FILE is not set');
  return urlFor(env('DB_OWNER_USER') ?? 'postgres', password);
}

/** 32 random bytes, base64. Kept outside the database; losing it loses every encrypted field. */
export function masterKey(): Buffer {
  const value = secret('MASTER_KEY');
  if (!value) throw new Error('MASTER_KEY or MASTER_KEY_FILE is not set');
  const key = Buffer.from(value, 'base64');
  if (key.length !== 32) throw new Error('MASTER_KEY must be 32 bytes, base64 encoded');
  return key;
}

export const appUrl = (): string => (env('APP_URL') ?? 'http://localhost:3000').replace(/\/+$/, '');
export const cookieSecure = (): boolean => env('COOKIE_SECURE') === 'true';

/** Global switch, off by default. Each company also has its own switch, off by default. */
export const liveSendingAllowed = (): boolean => env('LIVE_SENDING') === 'true';

/** Only the worker gets the API key; the web app learns from the worker's heartbeat whether there is one. */
export const anthropicApiKey = (): string | undefined => secret('ANTHROPIC_API_KEY');
