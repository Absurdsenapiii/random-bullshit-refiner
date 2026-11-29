// Local fact checks. These run on the user's instance, not in the model, and
// they are deliberately suspicious: anything the model returns that cannot be
// traced back to the user's own material is marked for human review.

import type { ProfileEntry, ClaimCheck, DocSection } from '../../../shared/types.ts';
import { shortId } from '../../../shared/random.ts';
import { parseDoclite, stripInline } from '../../../shared/doclite.ts';

export function normalise(s: string): string {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[‘’‚‛′]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/[‐‑‒–—―−]/g, '-')
    .replace(/[•·▪●◦]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokens(s: string): string[] {
  return normalise(s).match(/[\p{L}\p{N}][\p{L}\p{N}'+#.]*/gu)?.map((t) => t.replace(/[.']+$/, '')) ?? [];
}

export class Corpus {
  readonly norm: string;
  readonly tokenSet: Set<string>;
  readonly numbers: Set<string>;
  constructor(text: string) {
    this.norm = normalise(text);
    this.tokenSet = new Set(tokens(text));
    this.numbers = new Set((text.match(/\d[\d,.]*/g) ?? []).map(normNumber));
  }
  has(phrase: string): boolean {
    const p = normalise(phrase);
    return p.length > 0 && this.norm.includes(p);
  }
  tokenCoverage(phrase: string): number {
    const t = tokens(phrase).filter((x) => x.length > 1);
    if (!t.length) return 1;
    return t.filter((x) => this.tokenSet.has(x)).length / t.length;
  }
}

function normNumber(n: string): string {
  return n.replace(/[,]/g, '').replace(/\.0+$/, '').replace(/\.$/, '');
}

export function numbersIn(text: string): string[] {
  return (text.match(/\d[\d,.]*/g) ?? []).map(normNumber).filter((n) => n && n !== '.');
}

export function evidenceFound(evidence: string, corpus: Corpus): boolean {
  if (!evidence.trim()) return false;
  if (corpus.has(evidence)) return true;
  const toks = tokens(evidence);
  return toks.length >= 3 && corpus.tokenCoverage(evidence) >= 0.85;
}

const CURRENT = /^(present|current|now|ongoing|today|to date|till date|currently)$/i;

/** Check one entry against the candidate's material. Returns issues; empty means it traces back cleanly. */
export function checkEntry(e: ProfileEntry, corpus: Corpus): string[] {
  const issues: string[] = [];
  if (e.origin === 'user') return issues;
  for (const [label, value] of [
    ['Start date', e.start],
    ['End date', e.end],
  ] as const) {
    if (!value || CURRENT.test(value.trim())) continue;
    for (const n of numbersIn(value)) if (!corpus.numbers.has(n)) issues.push(`${label} "${value}" does not appear in your material.`);
  }
  for (const d of [e.title, ...e.details]) {
    for (const n of numbersIn(d)) {
      if (!corpus.numbers.has(n)) {
        issues.push(`The number "${n}" does not appear in your material.`);
        break;
      }
    }
  }
  if (e.organization && !corpus.has(e.organization) && corpus.tokenCoverage(e.organization) < 0.75) {
    issues.push(`"${e.organization}" does not appear in your material.`);
  }
  if (['experience', 'volunteering', 'education', 'certifications'].includes(e.section) && e.title && corpus.tokenCoverage(e.title) < 0.5) {
    issues.push(`The title "${e.title}" is not worded like your material. Please confirm it.`);
  }
  return [...new Set(issues)];
}

const ACRONYM_OK = new Set(['I', 'A', 'UK', 'US', 'USA', 'EU', 'UAE', 'ATS', 'CV', 'AI', 'HR', 'IT', 'OK', 'ID', 'PM', 'AM', 'Q1', 'Q2', 'Q3', 'Q4', 'TBC', 'N/A', 'SG']);
const PHRASE_STOP = new Set(['dear', 'hiring', 'manager', 'yours', 'sincerely', 'faithfully', 'kind', 'regards', 'best', 'thank', 'professional', 'summary', 'experience', 'education', 'skills', 'projects', 'certifications', 'achievements', 'languages', 'interests', 'volunteering', 'present', 'tools', 'technical', 'soft', 'domain', 'core', 'key']);

/**
 * Flag numbers and proper names in generated text that cannot be found in the
 * user's material, the approved profile or the job advert.
 */
export function checkSections(sections: DocSection[], corpus: Corpus): ClaimCheck[] {
  const checks: ClaimCheck[] = [];
  const seen = new Set<string>();
  const add = (sectionId: string, text: string, reason: string) => {
    const key = `${sectionId}|${text.toLowerCase()}`;
    if (seen.has(key) || checks.length >= 40) return;
    seen.add(key);
    checks.push({ id: shortId(), sectionId, text, reason, dismissed: false });
  };
  for (const sec of sections) {
    if (sec.local) continue;
    const lines: string[] = [];
    for (const b of parseDoclite(sec.content)) {
      if (b.type === 'bullets') lines.push(...b.items.map(stripInline));
      else lines.push(stripInline(b.text));
    }
    for (const line of [sec.heading, ...lines]) {
      for (const m of line.matchAll(/\[\[?\s*[A-Z]+_\d+\s*\]?\]/g)) {
        add(sec.id, m[0], `"${m[0]}" stands for a personal detail RBR kept hidden (such as an ID number or date of birth). RBR never fills these in for you; remove it, or type the detail yourself only if the employer asked for it.`);
      }
      for (const n of numbersIn(line.replace(/\[\[?\s*[A-Z]+_\d+\s*\]?\]/g, ''))) {
        if (!corpus.numbers.has(n)) add(sec.id, n, `The number "${n}" is not in your material or the approved profile. Remove it or confirm it is true.`);
      }
      const phraseRe = /(?<=[^.!?:\n]\s)([A-Z][\p{L}&'.-]+(?:\s+(?:of|and|&|for|the|de|van|von)?\s*[A-Z][\p{L}&'.-]+)+)/gu;
      for (const m of line.matchAll(phraseRe)) {
        const phrase = m[1].replace(/['’]s$/i, '').replace(/[.'’-]+$/, '');
        const words = phrase.split(/\s+/);
        if (words.every((w) => PHRASE_STOP.has(w.toLowerCase()))) continue;
        if (!corpus.has(phrase) && corpus.tokenCoverage(phrase) < 0.6) add(sec.id, phrase, `"${phrase}" is not in your material, the approved profile or the job advert. Check that it is accurate.`);
      }
      for (const m of line.matchAll(/\b[A-Z][A-Z0-9]{1,6}\b/g)) {
        const a = m[0];
        if (ACRONYM_OK.has(a) || corpus.tokenSet.has(a.toLowerCase())) continue;
        add(sec.id, a, `"${a}" is not in your material, the approved profile or the job advert. Check that it is accurate.`);
      }
    }
  }
  return checks;
}

/**
 * The reverse check: approved jobs, qualifications and certifications that the
 * model left out of the résumé. Leaving things out is allowed, but the user
 * should decide that, not the model.
 */
export function checkOmissions(sections: DocSection[], approved: ProfileEntry[]): ClaimCheck[] {
  const text = normalise(sections.filter((s) => !s.local).map((s) => s.content).join('\n'));
  const out: ClaimCheck[] = [];
  for (const e of approved) {
    if (!['experience', 'education', 'certifications', 'volunteering'].includes(e.section)) continue;
    const anchors = [e.organization, e.title].map((x) => normalise(x)).filter((x) => x.length > 2);
    if (!anchors.length || anchors.some((a) => text.includes(a))) continue;
    const label = [e.title, e.organization].filter(Boolean).join(', ');
    out.push({ id: shortId(), sectionId: '', text: label, reason: `You approved "${label}" but it is not in this document. Add it, regenerate a section, or ignore this if leaving it out was intended.`, dismissed: false });
  }
  return out;
}
