// Privacy rule 6: logs and error reports never contain names, numbers or message text.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { describeError, installConsoleScrubber, log, scrub } from '../src/lib/log';

const NUMBERS = ['01012345678', '+20 101 234 5678', '0101-234-5678', '٠١٠١٢٣٤٥٦٧٨', '۰۱۰۱۲۳۴۵۶۷۸'];

afterEach(() => vi.restoreAllMocks());

function captured(fn: () => void): string {
  let out = '';
  const keep = (chunk: unknown) => {
    out += String(chunk);
    return true;
  };
  vi.spyOn(process.stdout, 'write').mockImplementation(keep);
  vi.spyOn(process.stderr, 'write').mockImplementation(keep);
  fn();
  return out;
}

describe('scrub', () => {
  it('removes mobile numbers in every form and Arabic text, but keeps ids', () => {
    for (const number of NUMBERS) expect(scrub(`call ${number} now`)).not.toMatch(/\d{5}|[٠-٩۰-۹]{3}/);
    expect(scrub('اسم العميل: أحمد سمير')).not.toContain('أحمد');
    const id = '3f8a2c1e-9b7d-4e6f-a1c2-5d8e9f0a1b2c';
    expect(scrub(`customer ${id}`)).toContain(id);
  });
});

describe('log', () => {
  it('writes only known fields, and only safe values', () => {
    const line = captured(() =>
      log.info('message.sent', { customerId: 'abc-1', name: 'أحمد', code: '01012345678 ok', count: 3, ...({ phone: '01012345678' } as object) }),
    );
    expect(line).toContain('"customerId":"abc-1"');
    expect(line).toContain('"count":3');
    expect(line).not.toContain('أحمد');
    expect(line).not.toContain('01012345678');
    expect(line).not.toContain('phone');
  });

  it('drops error messages, which can quote data', () => {
    const error = Object.assign(new Error('duplicate key (phone)=(01012345678) أحمد'), { code: '23505' });
    const line = captured(() => log.error('db.failed', error));
    expect(line).toContain('23505');
    expect(line).not.toContain('01012345678');
    expect(line).not.toContain('أحمد');
    expect(JSON.stringify(describeError('01012345678'))).not.toContain('010');
  });

  it('scrubs whatever libraries print with console', () => {
    const lines: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...args) => void lines.push(args.map(String).join(' ')));
    installConsoleScrubber();
    console.error('failed for 01012345678', new Error('أحمد'), { phone: '01012345678' });
    expect(lines.join(' ')).not.toMatch(/01012345678|أحمد/);
  });
});
