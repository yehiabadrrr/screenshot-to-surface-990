// The only way the server writes logs. Logs never contain names, numbers or message text (privacy rule 6):
// log calls take a fixed set of keys holding ids, counts and codes, and console output from libraries is scrubbed.

const KEYS = [
  'companyId', 'customerId', 'userId', 'jobId', 'messageId', 'visitId', 'kind', 'reason', 'count', 'status',
  'code', 'name', 'ms', 'model', 'outcome', 'attempt', 'tool', 'inputTokens', 'outputTokens', 'port',
] as const;
type Key = (typeof KEYS)[number];
export type LogMeta = Partial<Record<Key, string | number | boolean | null | undefined>>;

const SAFE_VALUE = /^[A-Za-z0-9_\-.:]{0,80}$/;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const LONG_NUMBER = /\+?[0-9٠-٩۰-۹](?:[\s\-().]*[0-9٠-٩۰-۹]){6,}/g;
const ARABIC_TEXT = /[\u0621-\u064A\u0671-\u06D3][\u0621-\u065F\u0670-\u06D3\s]*/g;

/** Removes phone numbers and Arabic text from a string that is about to be written to a log. */
export function scrub(text: string): string {
  const ids: string[] = [];
  return text
    .replace(UUID, (id) => `\u0000${ids.push(id) - 1}\u0000`)
    .replace(LONG_NUMBER, '[number]')
    .replace(ARABIC_TEXT, '[text] ')
    .replace(/\u0000(\d+)\u0000/g, (_, i: string) => ids[Number(i)] ?? '');
}

function clean(meta: LogMeta): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(meta)) {
    if (value === undefined) continue;
    if (!(KEYS as readonly string[]).includes(key)) continue;
    if (typeof value === 'string' && !SAFE_VALUE.test(value)) out[key] = '[removed]';
    else out[key] = value;
  }
  return out;
}

/** An error reduced to its class, code and code locations. Messages are dropped: they can quote data. */
export function describeError(error: unknown): { name: string; code?: string; status?: number; at: string[] } {
  const e = error as { name?: unknown; code?: unknown; status?: unknown; stack?: unknown };
  const name = typeof e?.name === 'string' && SAFE_VALUE.test(e.name) ? e.name : 'Error';
  const code = typeof e?.code === 'string' && SAFE_VALUE.test(e.code) ? e.code : undefined;
  const status = typeof e?.status === 'number' ? e.status : undefined;
  const stack = typeof e?.stack === 'string' ? e.stack : '';
  const at = stack
    .split('\n')
    .filter((line) => /^\s+at /.test(line))
    .slice(0, 8)
    .map((line) => line.trim());
  return { name, ...(code ? { code } : {}), ...(status ? { status } : {}), at };
}

type Level = 'info' | 'warn' | 'error';

function write(level: Level, event: string, fields: Record<string, unknown>): void {
  const line = JSON.stringify({ time: new Date().toISOString(), level, event, ...fields });
  (level === 'error' ? process.stderr : process.stdout).write(line + '\n');
}

export const log = {
  info: (event: string, meta: LogMeta = {}) => write('info', event, clean(meta)),
  warn: (event: string, meta: LogMeta = {}) => write('warn', event, clean(meta)),
  error: (event: string, error?: unknown, meta: LogMeta = {}) =>
    write('error', event, { ...clean(meta), ...(error === undefined ? {} : { error: describeError(error) }) }),
};

let installed = false;
/** Scrubs everything printed with console.* (frameworks and libraries included). */
export function installConsoleScrubber(): void {
  if (installed) return;
  installed = true;
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    const original = console[method].bind(console);
    console[method] = (...args: unknown[]) => {
      original(
        ...args.map((arg) => {
          if (typeof arg === 'string') return scrub(arg);
          if (arg instanceof Error) return JSON.stringify(describeError(arg));
          if (arg !== null && typeof arg === 'object') {
            try {
              return scrub(JSON.stringify(arg));
            } catch {
              return '[object]';
            }
          }
          return arg;
        }),
      );
    };
  }
}
