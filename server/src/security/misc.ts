// Small security helpers: rate limiting, secret scrubbing, text hygiene.

export class RateLimiter {
  private hits = new Map<string, { count: number; resetAt: number }>();
  private limit: number;
  private windowMs: number;
  constructor(limit: number, windowMs: number) {
    this.limit = limit;
    this.windowMs = windowMs;
  }

  /** Returns 0 when allowed, otherwise seconds until the window resets. */
  take(key: string): number {
    const now = Date.now();
    const rec = this.hits.get(key);
    if (!rec || rec.resetAt <= now) {
      this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
      if (this.hits.size > 10000) this.sweep(now);
      return 0;
    }
    rec.count += 1;
    if (rec.count > this.limit) return Math.ceil((rec.resetAt - now) / 1000);
    return 0;
  }

  private sweep(now: number) {
    for (const [k, v] of this.hits) if (v.resetAt <= now) this.hits.delete(k);
  }
}

const SECRET_PATTERNS: RegExp[] = [
  /sk-ant-[A-Za-z0-9_-]{8,}/g,
  /sk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{16,}/g,
  /AIza[0-9A-Za-z_-]{20,}/g,
  /(?:bearer|x-api-key|api[_-]?key|key)\s*[:=]\s*["']?[A-Za-z0-9._-]{12,}/gi,
];

/** Remove anything that looks like a credential from a message. Also removes known secrets verbatim. */
export function scrubSecrets(text: string, known: string[] = []): string {
  let out = String(text ?? '');
  for (const k of known) if (k && k.length >= 6) out = out.split(k).join('[redacted]');
  for (const re of SECRET_PATTERNS) out = out.replace(re, '[redacted]');
  return out;
}

/** Strip control characters (except tab/newline) and normalise newlines. */
export function cleanText(text: string, maxChars: number): string {
  let out = String(text ?? '')
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​-‏‪-‮⁠-⁤﻿]/g, '');
  if (out.length > maxChars) out = out.slice(0, maxChars);
  return out;
}
