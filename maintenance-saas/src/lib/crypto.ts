// AES-256-GCM field encryption with one key per company. The company key is stored in the database only
// encrypted by the master key, which lives outside the database. Each ciphertext is bound to its company,
// column and row, so a value copied to another place fails to decrypt.
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

const VERSION = 1;

export function seal(key: Buffer, plaintext: Buffer | string, aad: string): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const body = Buffer.concat([cipher.update(typeof plaintext === 'string' ? Buffer.from(plaintext, 'utf8') : plaintext), cipher.final()]);
  return Buffer.concat([Buffer.from([VERSION]), iv, cipher.getAuthTag(), body]);
}

export function open(key: Buffer, blob: Buffer, aad: string): Buffer {
  if (blob.length < 29 || blob[0] !== VERSION) throw new Error('unknown ciphertext format');
  const decipher = createDecipheriv('aes-256-gcm', key, blob.subarray(1, 13), { authTagLength: 16 });
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(blob.subarray(13, 29));
  return Buffer.concat([decipher.update(blob.subarray(29)), decipher.final()]);
}

export const newCompanyKey = (): Buffer => randomBytes(32);
export const wrapCompanyKey = (master: Buffer, companyId: string, key: Buffer): Buffer =>
  seal(master, key, `company-key:${companyId}`);
export const unwrapCompanyKey = (master: Buffer, companyId: string, wrapped: Buffer): Buffer =>
  open(master, wrapped, `company-key:${companyId}`);

/** Encrypts and decrypts one company's fields, and hashes its mobile numbers for lookup. */
export class CompanyCipher {
  private readonly hashKey: Buffer;

  constructor(
    readonly companyId: string,
    private readonly key: Buffer,
  ) {
    this.hashKey = Buffer.from(hkdfSync('sha256', key, Buffer.alloc(0), 'phone-hash-v1', 32));
  }

  encrypt(column: string, rowId: string, value: string): Buffer {
    return seal(this.key, value, `${this.companyId}:${column}:${rowId}`);
  }

  decrypt(column: string, rowId: string, blob: Buffer): string {
    return open(this.key, blob, `${this.companyId}:${column}:${rowId}`).toString('utf8');
  }

  phoneHash(phone: string): Buffer {
    return createHmac('sha256', this.hashKey).update(phone).digest();
  }
}

export const sha256 = (value: string): Buffer => createHash('sha256').update(value).digest();
export const randomToken = (): string => randomBytes(32).toString('base64url');

// Passwords: scrypt (OWASP parameters for 32 MB of memory).
const SCRYPT = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };

const derive = (password: string, salt: Buffer, options: typeof SCRYPT): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    scrypt(password.normalize('NFKC'), salt, 32, options, (error, key) => (error ? reject(error) : resolve(key)));
  });

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, N, r, p, salt, key] = stored.split('$');
  if (scheme !== 'scrypt' || !N || !r || !p || !salt || !key) return false;
  const expected = Buffer.from(key, 'base64');
  const actual = await derive(password, Buffer.from(salt, 'base64'), { ...SCRYPT, N: Number(N), r: Number(r), p: Number(p) });
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
