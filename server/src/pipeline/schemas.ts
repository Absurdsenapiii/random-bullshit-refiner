// Validation of model output. Model output is untrusted: it is parsed as data,
// clamped to sane sizes, and anything outside the schema is discarded. Nothing
// in a model answer can trigger an action, change a setting or reach a secret.

import { z } from 'zod';
import { PROFILE_SECTIONS } from '../../../shared/types.ts';
import { cleanText } from '../security/misc.ts';

// Every field is optional on input (models omit things) and always present on
// output, so later code never has to handle undefined.
const s = (max: number) =>
  z
    .unknown()
    .optional()
    .transform((v) => (typeof v === 'string' ? cleanText(v, max).trim() : typeof v === 'number' ? String(v) : ''));

const strList = (maxItems: number, maxLen: number) =>
  z.unknown().optional().transform((v) =>
    (Array.isArray(v) ? v : typeof v === 'string' && v ? [v] : [])
      .map((x) => (typeof x === 'string' ? cleanText(x, maxLen).trim() : ''))
      .filter(Boolean)
      .slice(0, maxItems),
  );

function oneOf<T extends string>(values: readonly T[], dflt: T) {
  return z.unknown().optional().transform((v) => {
    const lower = typeof v === 'string' ? v.trim().toLowerCase() : '';
    return (values as readonly string[]).includes(lower) ? (lower as T) : dflt;
  });
}

/** Parse each array item independently so one bad item does not discard the rest. */
function lenientArray<T>(item: z.ZodType<T>, maxItems: number) {
  return z.unknown().optional().transform((v) => {
    if (!Array.isArray(v)) return [] as T[];
    const out: T[] = [];
    for (const x of v.slice(0, maxItems * 2)) {
      const r = item.safeParse(x);
      if (r.success) out.push(r.data);
      if (out.length >= maxItems) break;
    }
    return out;
  });
}

const sectionNames = PROFILE_SECTIONS as readonly string[];

export const RawEntry = z.object({
  id: s(20),
  section: z.unknown().optional().transform((v) => {
    const t = typeof v === 'string' ? v.trim().toLowerCase() : '';
    const aliases: Record<string, string> = { work: 'experience', employment: 'experience', jobs: 'experience', volunteer: 'volunteering', project: 'projects', skill: 'skills', certification: 'certifications', achievement: 'achievements', language: 'languages', interest: 'interests', hobbies: 'interests', awards: 'achievements' };
    const n = aliases[t] ?? t;
    return sectionNames.includes(n) ? (n as (typeof PROFILE_SECTIONS)[number]) : null;
  }),
  title: s(300),
  organization: s(200),
  location: s(120),
  start: s(40),
  end: s(40),
  details: strList(12, 500),
  category: s(40),
  origin: oneOf(['stated', 'inferred'] as const, 'stated'),
  evidence: s(400),
});
export type RawEntry = z.infer<typeof RawEntry>;

export const RefineOutput = z.object({
  headline: s(400),
  entries: lenientArray(RawEntry, 150),
  requirements: lenientArray(
    z.object({
      text: s(400),
      importance: oneOf(['required', 'preferred', 'unknown'] as const, 'unknown'),
      match: oneOf(['strong', 'partial', 'gap'] as const, 'gap'),
      matchedBy: strList(20, 20),
      note: s(400),
    }),
    20,
  ),
  questions: lenientArray(z.object({ question: s(400), reason: s(400) }), 12),
  flags: lenientArray(
    z.object({ text: s(400), kind: oneOf(['ambiguous', 'unsupported', 'inconsistent', 'sensitive', 'injection'] as const, 'ambiguous'), suggestion: s(400) }),
    20,
  ),
  suggestions: lenientArray(z.object({ text: s(500) }), 12),
  target: z
    .object({ title: s(200), company: s(200), industry: s(120), summary: s(800) })
    .optional()
    .catch(undefined)
    .transform((t) => t ?? { title: '', company: '', industry: '', summary: '' }),
});
export type RefineOutput = z.infer<typeof RefineOutput>;

const RESUME_KINDS = ['summary', 'experience', 'volunteering', 'projects', 'education', 'certifications', 'achievements', 'skills', 'languages', 'interests', 'custom'] as const;

export const ResumeOutput = z.object({
  sections: lenientArray(
    z.object({
      kind: oneOf(RESUME_KINDS, 'custom'),
      heading: s(80),
      content: s(8000),
    }),
    16,
  ),
});
export type ResumeOutput = z.infer<typeof ResumeOutput>;

export const LetterOutput = z.object({
  greeting: s(200),
  paragraphs: strList(7, 2500),
  closing: s(100),
});
export type LetterOutput = z.infer<typeof LetterOutput>;

export const SectionOutput = z.object({ content: s(8000) });

export const VisionOutput = z.object({ text: s(30000) });

/** Find and parse the JSON object in a model answer (tolerates code fences and stray prose). */
export function extractJsonObject(text: string): unknown {
  const t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try {
    return JSON.parse(t);
  } catch {
    /* fall through */
  }
  const start = t.indexOf('{');
  if (start < 0) throw new Error('no JSON object found');
  // Scan for the matching closing brace, respecting strings.
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < t.length; i++) {
    const ch = t[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return JSON.parse(t.slice(start, i + 1));
    }
  }
  throw new Error('unterminated JSON object');
}
