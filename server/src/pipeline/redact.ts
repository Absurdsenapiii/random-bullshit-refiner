// Optional personal-information redaction before cloud inference.
// Direct identifiers are swapped for placeholders such as [[EMAIL_1]] before
// text leaves the instance, and swapped back locally when answers return.
// The mapping lives only in the session's memory.

import type { ContactDetails } from '../../../shared/types.ts';

export type RedactionCategory = 'NAME' | 'EMAIL' | 'PHONE' | 'URL' | 'ID' | 'ADDRESS' | 'DOB' | 'CUSTOM';

export class RedactionVault {
  private toPlaceholder = new Map<string, string>();
  private toOriginal = new Map<string, string>();
  private counters = new Map<RedactionCategory, number>();

  placeholderFor(category: RedactionCategory, original: string): string {
    const key = `${category}:${original.toLowerCase()}`;
    const existing = this.toPlaceholder.get(key);
    if (existing) return existing;
    const n = (this.counters.get(category) ?? 0) + 1;
    this.counters.set(category, n);
    const ph = `[[${category}_${n}]]`;
    this.toPlaceholder.set(key, ph);
    this.toOriginal.set(ph, original);
    return ph;
  }

  original(placeholder: string): string | undefined {
    return this.toOriginal.get(placeholder);
  }

  get size(): number {
    return this.toOriginal.size;
  }

  clear(): void {
    this.toPlaceholder.clear();
    this.toOriginal.clear();
    this.counters.clear();
  }
}

export interface RedactionInput {
  contact: ContactDetails;
  customTerms: string[];
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const PATTERNS: { category: RedactionCategory; re: RegExp; accept?: (m: string) => boolean }[] = [
  { category: 'EMAIL', re: /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi },
  { category: 'URL', re: /\bhttps?:\/\/[^\s<>"')\]]+/gi },
  { category: 'URL', re: /\bwww\.[^\s<>"')\]]+/gi },
  { category: 'URL', re: /\b(?:linkedin\.com\/in|github\.com|gitlab\.com|behance\.net|dribbble\.com|x\.com|twitter\.com|instagram\.com|facebook\.com)\/[^\s<>"')\]]+/gi },
  // National identifiers: Singapore NRIC/FIN, US SSN, UK National Insurance number
  { category: 'ID', re: /\b[STFGM]\d{7}[A-Z]\b/gi },
  { category: 'ID', re: /\b\d{3}-\d{2}-\d{4}\b/g },
  { category: 'ID', re: /\b[A-CEGHJ-PR-TW-Z][A-CEGHJ-NPR-TW-Z]\s?\d{2}\s?\d{2}\s?\d{2}\s?[A-D]\b/gi },
  // Phone numbers: 8 to 15 digits with common separators. Year ranges are excluded.
  {
    category: 'PHONE',
    re: /(?<![\w+])\+?\(?\d[\d\s().-]{6,18}\d(?!\w)/g,
    accept: (m) => {
      const digits = m.replace(/\D/g, '');
      if (digits.length < 8 || digits.length > 15) return false;
      if (/^\s*(19|20)\d{2}\s*[-–.]\s*(19|20)\d{2}\s*$/.test(m)) return false;
      if (/^\d{1,2}[./-]\d{1,2}[./-]\d{2,4}$/.test(m.trim())) return false; // dates like 12.05.2021
      return true;
    },
  },
  // Dates of birth (the value after the label)
  { category: 'DOB', re: /\b(?:date of birth|d\.?o\.?b\.?|born on)\s*[:-]?\s*[0-9A-Za-z ,./-]{6,24}\d/gi },
  // Addresses: Singapore block/unit/postal, and common street patterns
  { category: 'ADDRESS', re: /\b(?:blk|block)\s*\d{1,4}[A-Z]?\s+[A-Za-z0-9 ]{2,40}?(?:\s#\d{1,3}-\d{1,5})?(?=[,\n]|$)/gim },
  { category: 'ADDRESS', re: /#\d{1,3}-\d{1,5}\b/g },
  { category: 'ADDRESS', re: /\b(?:Singapore|S)\s?\(?\d{6}\)?/g },
  { category: 'ADDRESS', re: /\b\d{1,5}\s+(?:[A-Z][a-z]+\s){1,3}(?:Street|St|Avenue|Ave|Road|Rd|Lane|Ln|Drive|Dr|Boulevard|Blvd|Way|Court|Ct|Crescent|Cres|Place|Pl|Terrace|Close)\b\.?/g },
];

export interface RedactionResult {
  text: string;
  counts: Partial<Record<RedactionCategory, number>>;
  /** Placeholders this call produced. Only these may be restored in the answer. */
  used: Set<string>;
}

/**
 * Text that merely looks like a placeholder ("[[ID_1]]" typed into a job advert)
 * is defused before sending, so a hostile advert cannot ask the model to echo a
 * real placeholder and have RBR fill in the hidden value.
 */
export function defusePlaceholders(text: string): string {
  return text.replace(/\[\[(\s*[A-Za-z]+_\d+\s*)\]\]/g, '[$1]');
}

export function redactText(text: string, vault: RedactionVault, input: RedactionInput): RedactionResult {
  const counts: Partial<Record<RedactionCategory, number>> = {};
  const used = new Set<string>();
  const bump = (c: RedactionCategory) => (counts[c] = (counts[c] ?? 0) + 1);
  const ph = (c: RedactionCategory, original: string) => {
    bump(c);
    const p = vault.placeholderFor(c, original);
    used.add(p);
    return p;
  };
  let out = defusePlaceholders(text);

  // 1. Exact values the user told us about (contact form, custom terms).
  const exact: { cat: RedactionCategory; value: string; caseSensitive: boolean }[] = [];
  const c = input.contact;
  if (c.email.trim()) exact.push({ cat: 'EMAIL', value: c.email.trim(), caseSensitive: false });
  if (c.phone.trim()) exact.push({ cat: 'PHONE', value: c.phone.trim(), caseSensitive: false });
  for (const link of c.links.split(/\n/).map((s) => s.trim()).filter(Boolean)) exact.push({ cat: 'URL', value: link, caseSensitive: false });
  const name = c.name.trim();
  if (name) {
    exact.push({ cat: 'NAME', value: name, caseSensitive: false });
    for (const part of name.split(/\s+/)) if (part.length >= 3) exact.push({ cat: 'NAME', value: part, caseSensitive: true });
  }
  for (const t of input.customTerms.map((s) => s.trim()).filter((s) => s.length >= 2)) exact.push({ cat: 'CUSTOM', value: t, caseSensitive: false });
  exact.sort((a, b) => b.value.length - a.value.length);
  for (const e of exact) {
    const re = new RegExp(`(?<![\\w@])${escapeRe(e.value)}(?![\\w@])`, e.caseSensitive ? 'g' : 'gi');
    out = out.replace(re, (m) => ph(e.cat, m));
  }

  // 2. Pattern-based identifiers.
  for (const p of PATTERNS) {
    out = out.replace(p.re, (m) => {
      if (/\[\[[A-Z]+_\d+\]\]/.test(m)) return m;
      if (p.accept && !p.accept(m)) return m;
      return ph(p.category, m);
    });
  }
  return { text: out, counts, used };
}

const PLACEHOLDER_RE = /\[\[\s*([A-Z]+_\d+)\s*\]\]/g;

/** Categories that are never written back into generated documents. */
export const NEVER_RESTORE: RedactionCategory[] = ['ID', 'DOB'];

/** Which of `used` may be restored: everything except the never-restore categories. */
export function restorable(used: Set<string>): Set<string> {
  return new Set([...used].filter((p) => !NEVER_RESTORE.some((c) => p.startsWith(`[[${c}_`))));
}

/**
 * Swap placeholders back for their original values, but only placeholders in
 * `allowed` (the ones this request itself created). Anything else is left as-is.
 */
export function restoreText(text: string, vault: RedactionVault, allowed: Set<string>): string {
  if (!allowed.size) return text;
  return text.replace(PLACEHOLDER_RE, (m, inner: string) => {
    const key = `[[${inner}]]`;
    return allowed.has(key) ? (vault.original(key) ?? m) : m;
  });
}

/** Restore allowed placeholders in every string of a JSON-like value. */
export function restoreDeep<T>(value: T, vault: RedactionVault, allowed: Set<string>): T {
  if (!allowed.size) return value;
  if (typeof value === 'string') return restoreText(value, vault, allowed) as T;
  if (Array.isArray(value)) return value.map((v) => restoreDeep(v, vault, allowed)) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = restoreDeep(v, vault, allowed);
    return out as T;
  }
  return value;
}

export function hasPlaceholders(text: string): boolean {
  return /\[\[[A-Z]+_\d+\]\]/.test(text);
}
