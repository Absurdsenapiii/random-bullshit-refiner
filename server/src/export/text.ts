// Markdown, plain-text and JSON exports.

import { docliteToMarkdown, docliteToText, escapeMd } from '../../../shared/doclite.ts';
import type { GeneratedDocument, CandidateProfile, ContactDetails, ProfileEntry } from '../../../shared/types.ts';
import { APP_VERSION } from '../../../shared/version.ts';

// `watermark` is only ever passed by the hosted demo; self-hosted exports are clean.

export function toMarkdown(doc: GeneratedDocument, watermark = ''): string {
  const parts: string[] = [];
  for (const s of doc.sections) {
    // Headings can come from the model: one line, escaped like everything else.
    if (s.heading) parts.push(`## ${escapeMd(s.heading.replace(/\s+/g, ' ').trim())}`);
    parts.push(docliteToMarkdown(s.content));
  }
  if (watermark) parts.push(`*${escapeMd(watermark)}*`);
  return parts.join('\n\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

export function toPlainText(doc: GeneratedDocument, watermark = ''): string {
  const parts: string[] = [];
  for (const s of doc.sections) {
    if (s.heading) parts.push(`${s.heading.toUpperCase()}\n${'-'.repeat(Math.min(60, s.heading.length))}`);
    parts.push(docliteToText(s.content));
  }
  if (watermark) parts.push(watermark);
  return parts.join('\n\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

function work(e: ProfileEntry) {
  return {
    name: e.organization || undefined,
    position: e.title,
    location: e.location || undefined,
    startDate: e.start || undefined,
    endDate: e.end || undefined,
    highlights: e.details.length ? e.details : undefined,
  };
}

/** Map approved profile facts onto the JSON Resume schema (jsonresume.org). Dates are kept as written. */
export function toJsonResume(profile: CandidateProfile | null, contact: ContactDetails, summary: string): Record<string, unknown> {
  const ok = (profile?.entries ?? []).filter((e) => e.status === 'approved');
  const by = (s: string) => ok.filter((e) => e.section === s);
  const links = contact.links
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  return {
    $schema: 'https://raw.githubusercontent.com/jsonresume/resume-schema/v1.0.0/schema.json',
    basics: {
      name: contact.name || undefined,
      email: contact.email || undefined,
      phone: contact.phone || undefined,
      url: links[0] || undefined,
      summary: summary || profile?.headline || undefined,
      location: contact.location ? { address: contact.location } : undefined,
      profiles: links.slice(1).map((url) => ({ url })),
    },
    work: by('experience').map(work),
    volunteer: by('volunteering').map((e) => ({ organization: e.organization || undefined, position: e.title, startDate: e.start || undefined, endDate: e.end || undefined, highlights: e.details })),
    education: by('education').map((e) => ({ institution: e.organization || undefined, studyType: e.title, startDate: e.start || undefined, endDate: e.end || undefined, courses: e.details.length ? e.details : undefined })),
    certificates: by('certifications').map((e) => ({ name: e.title, issuer: e.organization || undefined, date: e.end || e.start || undefined })),
    awards: by('achievements').map((e) => ({ title: e.title, awarder: e.organization || undefined, date: e.end || undefined })),
    projects: by('projects').map((e) => ({ name: e.title, description: e.details[0], highlights: e.details.slice(1) })),
    skills: by('skills').map((e) => ({ name: e.title, keywords: e.category ? [e.category] : undefined })),
    languages: by('languages').map((e) => ({ language: e.title })),
    interests: by('interests').map((e) => ({ name: e.title })),
    meta: { generator: `Random Bullshit Refiner ${APP_VERSION}`, note: 'Dates are kept exactly as the candidate wrote them.' },
  };
}

export function toJson(doc: GeneratedDocument, profile: CandidateProfile | null, contact: ContactDetails, watermark = ''): string {
  const summary = doc.sections.find((s) => s.kind === 'summary')?.content ?? '';
  const payload = {
    format: 'rbr-document/1',
    ...(watermark ? { watermark } : {}),
    generator: `Random Bullshit Refiner ${APP_VERSION}`,
    exportedAt: new Date().toISOString(),
    document: {
      kind: doc.kind,
      title: doc.title,
      generatedAt: doc.generatedAt,
      sections: doc.sections.map((s) => ({ kind: s.kind, heading: s.heading, content: s.content, plainText: docliteToText(s.content) })),
      unresolvedChecks: doc.checks.filter((c) => !c.dismissed).map((c) => ({ text: c.text, reason: c.reason })),
    },
    jsonResume: doc.kind === 'resume' ? toJsonResume(profile, contact, summary) : undefined,
  };
  return JSON.stringify(payload, null, 2) + '\n';
}
