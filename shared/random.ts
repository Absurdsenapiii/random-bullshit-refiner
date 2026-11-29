// Random identifiers from the Web Crypto API (globalThis.crypto), which exists
// in both Node.js (19+) and browsers, so pipeline code can run in either.

function randomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  globalThis.crypto.getRandomValues(out);
  return out;
}

const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function base64url(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    const chars = [(n >> 18) & 63, (n >> 12) & 63, (n >> 6) & 63, n & 63].map((c) => B64URL[c]);
    out += chars.slice(0, Math.min(4, Math.ceil(((bytes.length - i) * 8) / 6))).join('');
  }
  return out;
}

/** URL-safe random identifier with `bytes` bytes of entropy (default 256 bits). */
export function randomId(bytes = 32): string {
  return base64url(randomBytes(bytes));
}

/** Short random id for list items (48 bits). */
export function shortId(): string {
  return base64url(randomBytes(6));
}

/** Fresh boundary token for fencing untrusted data in prompts (72 bits, upper-case hex). */
export function newNonce(): string {
  return [...randomBytes(9)].map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
}
