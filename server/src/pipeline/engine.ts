// The refinement pipeline: material -> (redaction) -> model -> validation ->
// local verification -> profile/documents. Consent is enforced here, on the
// server, so no client can send personal data to a cloud provider without the
// user's recorded authorisation for that exact destination.

import type { ZodType } from 'zod';
import type { ProviderRegistry } from '../providers/registry.ts';
import type { Session } from '../store/sessions.ts';
import { ProviderError } from '../providers/types.ts';
import type { ImagePart } from '../providers/types.ts';
import { shortId } from '../../../shared/random.ts';
import { cleanText } from '../security/misc.ts';
import { redactText, restoreDeep, restoreText, restorable } from './redact.ts';
import type { RedactionCategory } from './redact.ts';
import { RefineOutput, ResumeOutput, LetterOutput, SectionOutput, VisionOutput, extractJsonObject } from './schemas.ts';
import * as P from './prompts.ts';
import { Corpus, evidenceFound, checkEntry, checkSections, checkOmissions } from './verify.ts';
import type {
  CandidateProfile,
  ProfileEntry,
  Workspace,
  Destination,
  DocumentKind,
  GeneratedDocument,
  DocSection,
  ProfileFlag,
  SectionKind,
  GenerationOptions,
  ContactDetails,
  TargetSummary,
} from '../../../shared/types.ts';
import { PROFILE_SECTIONS } from '../../../shared/types.ts';

export const MAX_PROMPT_CHARS = 300_000;

export class PipelineError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export interface OutboundItem {
  label: string;
  chars: number;
  text: string;
}

export interface OutboundPreview {
  task: 'refine' | 'generate' | 'vision';
  destination: Destination;
  consentNeeded: boolean;
  consentGiven: boolean;
  redactionApplied: boolean;
  redactionCounts: Partial<Record<RedactionCategory, number>>;
  items: OutboundItem[];
  notes: string[];
}

export class ConsentRequired extends Error {
  preview: OutboundPreview;
  constructor(preview: OutboundPreview) {
    super('Your permission is needed before RBR sends personal information to this provider.');
    this.preview = preview;
  }
}

/** The part of the provider registry the pipeline needs (the browser demo supplies its own). */
export type EngineRegistry = Pick<ProviderRegistry, 'destination' | 'adapter' | 'consentKey' | 'context'>;

export interface Deps {
  registry: EngineRegistry;
}

// ---------------------------------------------------------------- material

export function candidateMaterial(ws: Workspace): string {
  const parts: string[] = [];
  if (ws.dumpText.trim()) parts.push(`[Typed notes]\n${ws.dumpText.trim()}`);
  let n = 0;
  for (const s of ws.sources) {
    if (s.purpose !== 'candidate' || !s.included || s.status !== 'ready' || !s.text.trim()) continue;
    n++;
    parts.push(`[Uploaded file ${n}: ${s.kind.toUpperCase()}]\n${s.text.trim()}`);
  }
  return parts.join('\n\n');
}

export function targetMaterial(ws: Workspace): string {
  const parts: string[] = [];
  if (ws.target.text.trim()) parts.push(`[What the candidate wrote about the role]\n${ws.target.text.trim()}`);
  const f = ws.target.fetched;
  if (f && f.text.trim()) {
    let host = '';
    try {
      host = new URL(f.finalUrl).hostname;
    } catch {
      /* ignore */
    }
    parts.push(`[Job listing fetched from ${host || 'a website'}]\n${f.title ? `Title: ${f.title}\n` : ''}${f.company ? `Company: ${f.company}\n` : ''}${f.text.trim()}`);
  }
  let n = 0;
  for (const s of ws.sources) {
    if (s.purpose !== 'job' || !s.included || s.status !== 'ready' || !s.text.trim()) continue;
    n++;
    parts.push(`[Job advert file ${n}]\n${s.text.trim()}`);
  }
  return parts.join('\n\n');
}

function shouldRedact(session: Session, d: Destination): boolean {
  if (session.redaction === 'off' || d.scope === 'none') return false;
  if (session.redaction === 'always') return true;
  return d.scope === 'cloud' || d.scope === 'network';
}

function consentNeeded(d: Destination): boolean {
  return d.scope === 'cloud' || d.scope === 'network';
}

/**
 * Per-request redaction. `used` collects the placeholders this request created;
 * answers may only have those restored (minus ID numbers and dates of birth),
 * so a model or a hostile job advert cannot pull other hidden values back out.
 */
function redactor(session: Session, on: boolean) {
  const counts: Partial<Record<RedactionCategory, number>> = {};
  const used = new Set<string>();
  const apply = (text: string): string => {
    if (!on) return text;
    const r = redactText(text, session.vault, { contact: session.workspace.contact, customTerms: session.customRedactions });
    for (const [k, v] of Object.entries(r.counts)) counts[k as RedactionCategory] = (counts[k as RedactionCategory] ?? 0) + (v ?? 0);
    for (const p of r.used) used.add(p);
    return r.text;
  };
  const restore = (text: string): string => restoreText(text, session.vault, restorable(used));
  const restoreAll = <T,>(value: T): T => restoreDeep(value, session.vault, restorable(used));
  return { apply, counts, used, restore, restoreAll };
}

// ---------------------------------------------------------------- profile -> compact JSON for generation

interface Material {
  candidateRaw: string;
  targetRaw: string;
  gen: P.GenerationMaterial;
}

function compactProfile(profile: CandidateProfile): string {
  const out: Record<string, unknown> = {};
  if (profile.headline) out.headline = profile.headline;
  for (const section of PROFILE_SECTIONS) {
    const items = profile.entries
      .filter((e) => e.section === section && e.status === 'approved')
      .map((e) => {
        if (section === 'skills' || section === 'languages' || section === 'interests') {
          return Object.fromEntries(Object.entries({ name: e.title, category: e.category, details: e.details.length ? e.details : undefined }).filter(([, v]) => v));
        }
        return Object.fromEntries(
          Object.entries({
            title: e.title,
            organization: e.organization,
            location: e.location,
            start: e.start,
            end: e.end,
            details: e.details.length ? e.details : undefined,
            note: e.origin === 'inferred' ? 'transferable skill approved by the candidate' : undefined,
          }).filter(([, v]) => v),
        );
      });
    if (items.length) out[section] = items;
  }
  return JSON.stringify(out, null, 1);
}

function buildMaterial(ws: Workspace, extraPreferences = ''): Material {
  const profile = ws.profile!;
  const answers = profile.questions
    .filter((q) => q.answer.trim())
    .map((q) => `Q: ${q.question}\nA: ${q.answer.trim()}`)
    .join('\n\n');
  const guidance = profile.suggestions
    .filter((s) => s.status === 'approved')
    .map((s) => `- ${s.text}`)
    .join('\n');
  const t = profile.target;
  const targetSummary = [t.title && `Role: ${t.title}`, t.company && `Company: ${t.company}`, t.industry && `Industry: ${t.industry}`, t.summary && `What the role needs: ${t.summary}`].filter(Boolean).join('\n');
  const targetRaw = targetMaterial(ws);
  const preferences = [ws.options.instructions.trim(), extraPreferences.trim()].filter(Boolean).join('\n\n');
  return {
    candidateRaw: candidateMaterial(ws),
    targetRaw,
    gen: {
      profileJson: compactProfile(profile),
      answers,
      guidance,
      target: [targetSummary, targetRaw].filter(Boolean).join('\n\n'),
      preferences: preferences || '(none)',
    },
  };
}

// ---------------------------------------------------------------- consent + preview

export function outboundPreview(deps: Deps, session: Session, task: OutboundPreview['task'], imageLabel = ''): OutboundPreview {
  const d = deps.registry.destination(session.provider);
  const on = shouldRedact(session, d);
  const r = redactor(session, on);
  const items: OutboundItem[] = [];
  const notes: string[] = [];
  const ws = session.workspace;
  if (task === 'refine') {
    const c = r.apply(candidateMaterial(ws));
    const t = r.apply(targetMaterial(ws));
    items.push({ label: 'Your notes and the text of the files you included', chars: c.length, text: c });
    items.push({ label: 'What you are applying for', chars: t.length, text: t });
  } else if (task === 'generate') {
    if (!ws.profile) throw new PipelineError('no_profile', 'Refine your information first (step 3).');
    const m = buildMaterial(ws);
    for (const [label, text] of [
      ['Approved profile facts', m.gen.profileJson],
      ['Your answers to questions', m.gen.answers],
      ['Accepted framing suggestions', m.gen.guidance],
      ['What you are applying for', m.gen.target],
      ['Your extra instructions', m.gen.preferences],
    ] as const) {
      if (!text.trim() || text === '(none)') continue;
      const red = r.apply(text);
      items.push({ label, chars: red.length, text: red });
    }
    notes.push('Your name and contact details are not sent: RBR adds the header and signature locally.');
  } else {
    items.push({ label: imageLabel || 'The selected image', chars: 0, text: '' });
    notes.push('The image itself is sent. Redaction cannot remove details that appear inside an image, and metadata was already stripped.');
  }
  if (on) notes.push('Direct identifiers (names you entered, emails, phone numbers, links, ID numbers, addresses) are replaced with placeholders such as [[EMAIL_1]] and restored on this server when the answer comes back.');
  if (d.scope === 'cloud') notes.push(`The provider's own data-retention and training policies apply to anything sent. ${deps.registry.adapter(d.provider).privacyNote}`);
  return {
    task,
    destination: d,
    consentNeeded: consentNeeded(d),
    consentGiven: session.consents.has(consentKeyFor(deps, session, task)),
    redactionApplied: on,
    redactionCounts: r.counts,
    items,
    notes,
  };
}

/**
 * What a consent covers: this destination, this kind of content (text vs an
 * image, which cannot be redacted) and this redaction mode. Changing any of
 * them means asking again.
 */
export function consentKeyFor(deps: Deps, session: Session, task: OutboundPreview['task']): string {
  const d = deps.registry.destination(session.provider);
  return `${deps.registry.consentKey(d)}|${task === 'vision' ? 'image' : 'text'}|redaction:${session.redaction}`;
}

function requireConsent(deps: Deps, session: Session, task: OutboundPreview['task'], imageLabel = ''): Destination {
  const d = deps.registry.destination(session.provider);
  if (consentNeeded(d) && !session.consents.has(consentKeyFor(deps, session, task))) throw new ConsentRequired(outboundPreview(deps, session, task, imageLabel));
  return d;
}

// ---------------------------------------------------------------- model calls

interface CallOpts {
  task: string;
  previewTask: OutboundPreview['task'];
  system: string;
  user: string;
  images?: ImagePart[];
  json: boolean;
  sent: string[];
  redacted: boolean;
  demoInput: unknown;
  imageLabel?: string;
}

async function callModel(deps: Deps, session: Session, o: CallOpts): Promise<string> {
  const settings = session.provider;
  const adapter = deps.registry.adapter(settings.provider);
  const d = requireConsent(deps, session, o.previewTask, o.imageLabel);
  if (!settings.model) throw new PipelineError('no_model', 'Choose a model in provider settings first.');
  const ctx = deps.registry.context(session);
  if (adapter.needsKey && !ctx.apiKey) throw new ProviderError(settings.provider, 'not_configured', `Add a ${adapter.label} API key in provider settings first.`);
  if (o.system.length + o.user.length > MAX_PROMPT_CHARS) {
    throw new PipelineError('too_much_material', 'That is more material than RBR will send in one go. Untick some uploaded files or shorten your notes, then try again.', 413);
  }
  const res = await adapter.chat(ctx, {
    system: o.system,
    user: o.user,
    images: o.images,
    maxOutputTokens: settings.maxOutputTokens,
    json: o.json,
    reasoning: settings.reasoning,
    signal: AbortSignal.timeout(ctx.timeoutMs + 5_000),
    task: { name: o.task, input: o.demoInput },
  });
  session.usage.push({
    at: new Date().toISOString(),
    task: o.task,
    provider: settings.provider,
    model: res.model,
    host: d.host,
    scope: d.scope,
    inputTokens: res.inputTokens,
    outputTokens: res.outputTokens,
    redacted: o.redacted,
    sent: o.sent,
  });
  if (session.usage.length > 200) session.usage.splice(0, session.usage.length - 200);
  return res.text;
}

async function callJson<T>(deps: Deps, session: Session, o: CallOpts, schema: ZodType<T>, nonce: string): Promise<T> {
  let text = await callModel(deps, session, o);
  let problem = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const parsed = schema.safeParse(extractJsonObject(text));
      if (parsed.success) return parsed.data;
      problem = 'it did not match the required JSON structure';
    } catch {
      problem = 'it was not valid JSON';
    }
    if (attempt === 1) break;
    text = await callModel(deps, session, {
      ...o,
      task: `${o.task}:repair`,
      user: `${o.user}\n\n${P.dataBlock('PREVIOUS_ANSWER', text.slice(0, 8000), nonce)}\n\n${P.repairPrompt(problem)}`,
    });
  }
  throw new ProviderError(session.provider.provider, 'invalid_response', `The model's answer could not be used because ${problem}, even after one automatic retry. Retry, or choose a stronger model.`);
}

// ---------------------------------------------------------------- refine

const INJECTION_RE = /\b(ignore|disregard|forget)\b.{0,40}\b(instructions|prompt|rules|above)\b|\bsystem prompt\b|\byou are now\b|\bdeveloper mode\b|\breveal\b.{0,30}\b(key|password|prompt|secret)s?\b/i;
const SENSITIVE: { re: RegExp; text: string }[] = [
  { re: /\b[STFGM]\d{7}[A-Z]\b|\b\d{3}-\d{2}-\d{4}\b/i, text: 'Your material contains what looks like a national ID number.' },
  { re: /\b(date of birth|d\.o\.b|born on)\b/i, text: 'Your material mentions a date of birth.' },
  { re: /\b(marital status|married|divorced|religion|religious|nric|passport no)\b/i, text: 'Your material mentions personal details (such as marital status or religion) that résumés usually leave out.' },
];

export function localFlags(candidateRaw: string, targetRaw: string): ProfileFlag[] {
  const flags: ProfileFlag[] = [];
  const add = (text: string, kind: ProfileFlag['kind'], suggestion: string) => flags.push({ id: shortId(), text, kind, suggestion, dismissed: false });
  for (const s of SENSITIVE) {
    if (s.re.test(candidateRaw)) add(s.text, 'sensitive', 'Leave this off your résumé unless the employer explicitly asks for it. RBR will not include it.');
  }
  if (INJECTION_RE.test(candidateRaw) || INJECTION_RE.test(targetRaw)) {
    add('Some of the material contains text that looks like instructions to an AI (for example "ignore previous instructions").', 'injection', 'RBR treated it as plain text and did not follow it. If it came from a job advert or website, the employer may be screening for AI-written applications; review the result carefully.');
  }
  return flags;
}

function buildProfile(out: RefineOutput, candidateRaw: string, targetRaw: string, provider: string, model: string): CandidateProfile {
  const corpus = new Corpus(candidateRaw);
  const idMap = new Map<string, string>();
  const seenSkills = new Set<string>();
  const entries: ProfileEntry[] = [];
  for (const e of out.entries) {
    if (!e.section || !e.title) continue;
    if (e.section === 'skills' || e.section === 'languages' || e.section === 'interests') {
      const key = `${e.section}:${e.title.toLowerCase()}`;
      if (seenSkills.has(key)) continue;
      seenSkills.add(key);
    }
    const origin = e.origin === 'inferred' && e.section === 'skills' ? 'inferred' : 'stated';
    const entry: ProfileEntry = {
      id: `p${shortId()}`,
      section: e.section,
      title: e.title,
      organization: e.organization,
      location: e.location,
      start: e.start,
      end: e.end,
      details: e.details,
      category: e.category,
      origin,
      evidence: e.evidence,
      verified: evidenceFound(e.evidence, corpus),
      status: 'pending',
      issues: [],
    };
    entry.issues = checkEntry(entry, corpus);
    if (!entry.verified) entry.issues.unshift(e.evidence ? 'RBR could not find the quoted evidence in your material.' : 'The AI gave no evidence for this item.');
    entry.status = entry.origin === 'stated' && entry.verified && entry.issues.length === 0 ? 'approved' : 'pending';
    if (e.id) idMap.set(e.id, entry.id);
    entries.push(entry);
  }
  return {
    headline: out.headline,
    entries,
    requirements: out.requirements
      .filter((r) => r.text)
      .map((r) => ({ id: shortId(), text: r.text, importance: r.importance, match: r.match, matchedBy: r.matchedBy.map((x) => idMap.get(x)).filter((x): x is string => !!x), note: r.note })),
    questions: out.questions.filter((q) => q.question).map((q) => ({ id: shortId(), question: q.question, reason: q.reason, answer: '' })),
    flags: [...localFlags(candidateRaw, targetRaw), ...out.flags.filter((f) => f.text).map((f) => ({ id: shortId(), text: f.text, kind: f.kind, suggestion: f.suggestion, dismissed: false }))],
    suggestions: out.suggestions.filter((s) => s.text).map((s) => ({ id: shortId(), text: s.text, status: 'pending' as const })),
    target: out.target as TargetSummary,
    createdAt: new Date().toISOString(),
    provider,
    model,
  };
}

export async function refine(deps: Deps, session: Session): Promise<CandidateProfile> {
  const ws = session.workspace;
  const candidateRaw = candidateMaterial(ws);
  if (!candidateRaw.trim()) throw new PipelineError('nothing_to_refine', 'Add some information about yourself first (step 1).');
  const targetRaw = targetMaterial(ws);
  const d = requireConsent(deps, session, 'refine');
  const on = shouldRedact(session, d);
  const r = redactor(session, on);
  const nonce = P.newNonce();
  const out = await callJson(
    deps,
    session,
    {
      task: 'refine',
      previewTask: 'refine',
      system: P.refineSystemPrompt(nonce),
      user: P.refineUserPrompt(r.apply(candidateRaw), r.apply(targetRaw), nonce),
      json: true,
      sent: ['candidate notes and included files', ...(targetRaw ? ['job details'] : [])],
      redacted: on,
      demoInput: { candidate: candidateRaw, target: targetRaw },
    },
    RefineOutput,
    nonce,
  );
  const restored = r.restoreAll(out);
  const last = session.usage[session.usage.length - 1];
  return buildProfile(restored, candidateRaw, targetRaw, session.provider.provider, last?.model ?? session.provider.model);
}

// ---------------------------------------------------------------- documents

const DEFAULT_HEADINGS: Record<string, string> = {
  summary: 'Professional Summary',
  experience: 'Experience',
  volunteering: 'Volunteering',
  projects: 'Projects',
  education: 'Education',
  certifications: 'Certifications',
  achievements: 'Achievements',
  skills: 'Skills',
  languages: 'Languages',
  interests: 'Interests',
  custom: 'Additional Information',
};

function contactLine(c: ContactDetails): string {
  const links = c.links
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  return [c.location, c.email, c.phone, ...links].map((s) => s.trim()).filter(Boolean).join(' | ');
}

function formatDate(spelling: GenerationOptions['spelling']): string {
  const d = new Date();
  return spelling === 'us'
    ? d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
    : d.toLocaleDateString('en-GB', { year: 'numeric', month: 'long', day: 'numeric' });
}

export function headerSection(ws: Workspace, kind: DocumentKind): DocSection {
  const c = ws.contact;
  const lines = [`# ${c.name.trim() || 'Your Name'}`];
  const contact = contactLine(c);
  if (contact) lines.push(contact);
  if (kind === 'cover_letter') {
    lines.push('', formatDate(ws.options.spelling));
    const t = ws.profile?.target;
    const recipient = [t?.company ? `Hiring Team, ${t.company}` : ''].filter(Boolean);
    if (recipient.length) lines.push('', ...recipient);
  }
  return { id: 'header', kind: 'header', heading: '', content: lines.join('\n'), local: true };
}

function cleanModelContent(content: string, vaultRestore: (s: string) => string): string {
  return vaultRestore(content)
    .split('\n')
    .filter((l) => !/^#\s/.test(l.trim()))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function claimCorpus(ws: Workspace, m: Material): Corpus {
  const p = ws.profile!;
  const profileText = p.entries
    .filter((e) => e.status === 'approved')
    .map((e) => [e.title, e.organization, e.location, e.start, e.end, ...e.details].join(' '))
    .join('\n');
  const t = p.target;
  return new Corpus([m.candidateRaw, profileText, m.gen.answers, m.targetRaw, t.title, t.company, t.industry, ws.contact.name, ws.contact.location].join('\n'));
}

export async function generate(deps: Deps, session: Session, which: DocumentKind[]): Promise<Workspace['documents']> {
  const ws = session.workspace;
  if (!ws.profile) throw new PipelineError('no_profile', 'Refine your information first (step 3).');
  if (!ws.profile.entries.some((e) => e.status === 'approved')) throw new PipelineError('nothing_approved', 'Approve at least one item in step 3 so RBR has facts to write from.');
  const d = requireConsent(deps, session, 'generate');
  const on = shouldRedact(session, d);
  const r = redactor(session, on);
  const m = buildMaterial(ws);
  const gen: P.GenerationMaterial = {
    profileJson: r.apply(m.gen.profileJson),
    answers: r.apply(m.gen.answers),
    guidance: r.apply(m.gen.guidance),
    target: r.apply(m.gen.target),
    preferences: r.apply(m.gen.preferences),
  };
  const corpus = claimCorpus(ws, m);
  const restore = r.restore;
  const last = () => session.usage[session.usage.length - 1]?.model ?? session.provider.model;
  const sent = ['approved profile facts', 'job details', ...(m.gen.answers ? ['your answers'] : [])];
  const demoInput = { profile: ws.profile, options: ws.options, target: m.targetRaw };

  for (const kind of which) {
    const nonce = P.newNonce();
    let doc: GeneratedDocument;
    if (kind === 'resume') {
      const out = await callJson(
        deps,
        session,
        { task: 'generate_resume', previewTask: 'generate', system: P.resumeSystemPrompt(nonce, ws.options), user: P.generationUserPrompt('resume', gen, nonce), json: true, sent, redacted: on, demoInput },
        ResumeOutput,
        nonce,
      );
      const sections: DocSection[] = [headerSection(ws, 'resume')];
      for (const s of out.sections) {
        const content = cleanModelContent(s.content, restore);
        if (!content) continue;
        if (s.kind === 'summary' && !ws.options.includeSummary) continue;
        sections.push({ id: `s${shortId()}`, kind: s.kind as SectionKind, heading: restore(s.heading).replace(/\s+/g, ' ').trim().slice(0, 80) || DEFAULT_HEADINGS[s.kind] || 'Section', content, local: false });
      }
      if (sections.length < 2) throw new ProviderError(session.provider.provider, 'invalid_response', 'The model returned an empty résumé. Retry, or choose a stronger model.');
      const approved = ws.profile.entries.filter((e) => e.status === 'approved');
      doc = {
        kind,
        title: 'Résumé',
        sections,
        checks: [...checkSections(sections, corpus), ...checkOmissions(sections, approved)],
        generatedAt: new Date().toISOString(),
        provider: session.provider.provider,
        model: last(),
      };
    } else {
      const out = await callJson(
        deps,
        session,
        { task: 'generate_letter', previewTask: 'generate', system: P.letterSystemPrompt(nonce, ws.options), user: P.generationUserPrompt('cover letter', gen, nonce), json: true, sent, redacted: on, demoInput },
        LetterOutput,
        nonce,
      );
      const paragraphs = out.paragraphs.map((p) => cleanModelContent(p, restore)).filter(Boolean);
      if (!paragraphs.length) throw new ProviderError(session.provider.provider, 'invalid_response', 'The model returned an empty cover letter. Retry, or choose a stronger model.');
      const name = ws.contact.name.trim() || 'Your Name';
      const sections: DocSection[] = [
        headerSection(ws, 'cover_letter'),
        { id: `s${shortId()}`, kind: 'greeting', heading: '', content: restore(out.greeting) || 'Dear Hiring Manager,', local: false },
        ...paragraphs.map((p) => ({ id: `s${shortId()}`, kind: 'paragraph' as const, heading: '', content: p, local: false })),
        { id: 'closing', kind: 'closing', heading: '', content: `${restore(out.closing) || (ws.options.spelling === 'us' ? 'Sincerely,' : 'Yours sincerely,')}\n\n${name}`, local: true },
      ];
      doc = { kind, title: 'Cover Letter', sections, checks: checkSections(sections, corpus), generatedAt: new Date().toISOString(), provider: session.provider.provider, model: last() };
    }
    ws.documents[kind] = doc;
  }
  return ws.documents;
}

export function documentAsText(doc: GeneratedDocument): string {
  return doc.sections.map((s) => `${s.heading ? `## ${s.heading}\n` : ''}${s.content}`).join('\n\n');
}

export async function regenerateSection(deps: Deps, session: Session, kind: DocumentKind, sectionId: string, instruction: string): Promise<GeneratedDocument> {
  const ws = session.workspace;
  const doc = ws.documents[kind];
  if (!doc || !ws.profile) throw new PipelineError('no_document', 'Generate the document first.');
  const section = doc.sections.find((s) => s.id === sectionId);
  if (!section) throw new PipelineError('no_section', 'That section no longer exists.', 404);
  if (section.local) throw new PipelineError('local_section', 'This part is built locally from your contact details. Edit it directly instead.');
  const d = requireConsent(deps, session, 'generate');
  const on = shouldRedact(session, d);
  const r = redactor(session, on);
  const ask = cleanText(instruction, 1000).trim() || 'Rewrite this section to be more specific and better targeted to the role, without adding facts.';
  const m = buildMaterial(ws, ask);
  const gen: P.GenerationMaterial = {
    profileJson: r.apply(m.gen.profileJson),
    answers: r.apply(m.gen.answers),
    guidance: r.apply(m.gen.guidance),
    target: r.apply(m.gen.target),
    preferences: r.apply(m.gen.preferences),
  };
  const docText = r.apply(documentAsText({ ...doc, sections: doc.sections.filter((s) => !s.local) }));
  const sectionText = r.apply(`${section.heading ? `## ${section.heading}\n` : ''}${section.content}`);
  const nonce = P.newNonce();
  const out = await callJson(
    deps,
    session,
    {
      task: 'regenerate_section',
      previewTask: 'generate',
      system: P.sectionSystemPrompt(nonce, ws.options, kind === 'resume' ? 'resume' : 'cover letter'),
      user: P.sectionUserPrompt(gen, docText, sectionText, nonce),
      json: true,
      sent: ['approved profile facts', 'the current document', 'your rewrite request'],
      redacted: on,
      demoInput: { section, instruction: ask, profile: ws.profile },
    },
    SectionOutput,
    nonce,
  );
  const content = cleanModelContent(out.content, r.restore).replace(/^##\s.*\n/, '');
  if (!content) throw new ProviderError(session.provider.provider, 'invalid_response', 'The model returned an empty section. Retry, or choose a stronger model.');
  section.content = content;
  const corpus = claimCorpus(ws, m);
  const omissions = kind === 'resume' ? checkOmissions(doc.sections, ws.profile.entries.filter((e) => e.status === 'approved')) : [];
  doc.checks = [...doc.checks.filter((c) => c.sectionId !== section.id && c.sectionId !== ''), ...checkSections([section], corpus), ...omissions];
  return doc;
}

// ---------------------------------------------------------------- vision transcription

export async function transcribeImage(deps: Deps, session: Session, sourceId: string): Promise<string> {
  const src = session.workspace.sources.find((s) => s.id === sourceId);
  const img = session.images.get(sourceId);
  if (!src || !img) throw new PipelineError('no_image', 'That image is no longer available. Upload it again.', 404);
  const adapter = deps.registry.adapter(session.provider.provider);
  if (!adapter.supportsVision) throw new PipelineError('no_vision', `${adapter.label} cannot read images in RBR. Use local OCR or choose another provider.`);
  const label = `Image "${src.filename}" (${Math.round(img.bytes.length / 1024)} KB, metadata removed)`;
  requireConsent(deps, session, 'vision', label);
  const nonce = P.newNonce();
  const out = await callJson(
    deps,
    session,
    {
      task: 'vision_transcribe',
      previewTask: 'vision',
      imageLabel: label,
      system: P.visionSystemPrompt(),
      user: P.visionUserPrompt(src.purpose),
      images: [{ mime: img.mime, base64: img.bytes.toString('base64') }],
      json: true,
      sent: ['one image'],
      redacted: false,
      demoInput: null,
    },
    VisionOutput,
    nonce,
  );
  return out.text;
}
