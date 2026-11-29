// Thin wrappers over Node's built-in crypto (OpenSSL). RBR does not implement
// any cryptographic primitive itself: AES-256-GCM for encryption at rest,
// crypto.randomBytes for identifiers, timingSafeEqual for comparisons.

import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual, createHash } from 'node:crypto';

const VERSION = 1;

export interface Sealed {
  v: number;
  iv: string;
  tag: string;
  data: string;
}

/** Encrypt with AES-256-GCM. `aad` binds the ciphertext to its purpose (e.g. "credential:openai"). */
export function seal(key: Buffer, plaintext: string | Buffer, aad: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const data = Buffer.concat([cipher.update(typeof plaintext === 'string' ? Buffer.from(plaintext, 'utf8') : plaintext), cipher.final()]);
  const sealed: Sealed = { v: VERSION, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
  return JSON.stringify(sealed);
}

export function open(key: Buffer, sealedJson: string, aad: string): Buffer {
  const s = JSON.parse(sealedJson) as Sealed;
  if (s.v !== VERSION) throw new Error('Unsupported ciphertext version');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(s.iv, 'base64'));
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(Buffer.from(s.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(s.data, 'base64')), decipher.final()]);
}

export function randomId(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function shortId(): string {
  return randomBytes(6).toString('base64url');
}

/** Constant-time string comparison (hashes first so lengths do not leak). */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a, 'utf8').digest();
  const hb = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(ha, hb);
}

/** "••••a1B2" style mask. Never reveals more than the last four characters. */
export function maskSecret(secret: string): string {
  if (!secret) return '';
  const tail = secret.length >= 12 ? secret.slice(-4) : '';
  return `••••${tail}`;
}
