import { describe, expect, it } from 'vitest';
import {
  CompanyCipher,
  hashPassword,
  newCompanyKey,
  open,
  seal,
  unwrapCompanyKey,
  verifyPassword,
  wrapCompanyKey,
} from '../src/lib/crypto';

const companyId = '11111111-1111-4111-8111-111111111111';
const otherId = '22222222-2222-4222-8222-222222222222';

describe('field encryption (AES-256-GCM)', () => {
  const cipher = new CompanyCipher(companyId, newCompanyKey());
  const blob = cipher.encrypt('name', 'row1', 'منى حسن');

  it('gives the same text back, with a fresh nonce every time', () => {
    expect(cipher.decrypt('name', 'row1', blob)).toBe('منى حسن');
    expect(cipher.encrypt('name', 'row1', 'منى حسن').equals(blob)).toBe(false);
    expect(blob.includes(Buffer.from('منى', 'utf8'))).toBe(false);
  });

  it('refuses a value moved to another row, column or company, or changed', () => {
    expect(() => cipher.decrypt('name', 'row2', blob)).toThrow();
    expect(() => cipher.decrypt('body', 'row1', blob)).toThrow();
    expect(() => new CompanyCipher(otherId, newCompanyKey()).decrypt('name', 'row1', blob)).toThrow();
    const tampered = Buffer.from(blob);
    tampered[tampered.length - 1]! ^= 1;
    expect(() => cipher.decrypt('name', 'row1', tampered)).toThrow();
    expect(() => cipher.decrypt('name', 'row1', Buffer.from('plain'))).toThrow();
  });

  it('wraps company keys with the master key, bound to the company', () => {
    const master = newCompanyKey();
    const key = newCompanyKey();
    const wrapped = wrapCompanyKey(master, companyId, key);
    expect(unwrapCompanyKey(master, companyId, wrapped).equals(key)).toBe(true);
    expect(() => unwrapCompanyKey(newCompanyKey(), companyId, wrapped)).toThrow();
    expect(() => unwrapCompanyKey(master, otherId, wrapped)).toThrow();
    expect(open(master, seal(master, key, 'x'), 'x').equals(key)).toBe(true);
  });

  it('hashes a mobile the same way within a company and differently across companies', () => {
    const key = newCompanyKey();
    const one = new CompanyCipher(companyId, key).phoneHash('01012345678');
    expect(new CompanyCipher(companyId, key).phoneHash('01012345678').equals(one)).toBe(true);
    expect(cipher.phoneHash('01012345678').equals(one)).toBe(false);
  });
});

describe('passwords', () => {
  it('verifies only the right password, and stores no password', async () => {
    const stored = await hashPassword('سر-قوي-2026');
    expect(stored).not.toContain('سر');
    expect(await verifyPassword('سر-قوي-2026', stored)).toBe(true);
    expect(await verifyPassword('سر-قوي-2027', stored)).toBe(false);
    expect(await verifyPassword('anything', 'broken')).toBe(false);
  });
});
