// Data model shared by the RBR server and the browser client.
// Everything here is plain JSON so it can be validated, exported and saved.

export type ReviewStatus = 'approved' | 'pending' | 'rejected';

/**
 * Where a profile fact came from.
 * - stated:   the candidate's own material says it (with a verbatim quote as evidence)
 * - inferred: the AI suggests it is reasonably implied by a stated fact (e.g. a transferable skill)
 * - user:     typed or corrected by the user inside RBR
 */
export type FactOrigin = 'stated' | 'inferred' | 'user';

export const PROFILE_SECTIONS = [
  'experience',
  'volunteering',
  'projects',
  'education',
  'certifications',
  'achievements',
  'skills',
  'languages',
  'interests',
] as const;
export type ProfileSection = (typeof PROFILE_SECTIONS)[number];

export interface ProfileEntry {
  id: string;
  section: ProfileSection;
  /** Job title, qualification, project name, skill, certification or achievement text. */
  title: string;
  /** Employer, institution, issuer or client. */
  organization: string;
  location: string;
  /** Dates exactly as the candidate wrote them ("Mar 2021", "2019", "Present"). */
  start: string;
  end: string;
  /** Individual facts (bullet points) about this entry. */
  details: string[];
  /** Skills only: technical | tools | soft | domain | language. */
  category: string;
  origin: FactOrigin;
  /** Verbatim quote from the candidate's material supporting this entry. */
  evidence: string;
  /** True when RBR found the evidence in the candidate's material (checked locally). */
  verified: boolean;
  status: ReviewStatus;
  /** Problems found by RBR's local checks, e.g. a date that does not appear in the material. */
  issues: string[];
}

export interface JobRequirement {
  id: string;
  text: string;
  importance: 'required' | 'preferred' | 'unknown';
  match: 'strong' | 'partial' | 'gap';
  /** Profile entry ids that satisfy this requirement. */
  matchedBy: string[];
  note: string;
}

export interface ClarifyingQuestion {
  id: string;
  question: string;
  reason: string;
  /** The user's answer. Answers are treated as user-stated facts during generation. */
  answer: string;
}

export interface ProfileFlag {
  id: string;
  text: string;
  kind: 'ambiguous' | 'unsupported' | 'inconsistent' | 'sensitive' | 'injection';
  suggestion: string;
  dismissed: boolean;
}

export interface FramingSuggestion {
  id: string;
  text: string;
  status: ReviewStatus;
}

export interface TargetSummary {
  title: string;
  company: string;
  industry: string;
  summary: string;
}

export interface CandidateProfile {
  headline: string;
  entries: ProfileEntry[];
  requirements: JobRequirement[];
  questions: ClarifyingQuestion[];
  flags: ProfileFlag[];
  suggestions: FramingSuggestion[];
  target: TargetSummary;
  createdAt: string;
  provider: string;
  model: string;
}

export type SectionKind =
  | 'header'
  | 'summary'
  | 'experience'
  | 'volunteering'
  | 'projects'
  | 'education'
  | 'certifications'
  | 'achievements'
  | 'skills'
  | 'languages'
  | 'interests'
  | 'custom'
  | 'greeting'
  | 'paragraph'
  | 'closing';

export interface DocSection {
  id: string;
  kind: SectionKind;
  /** Visible heading ("Experience"). Empty for header and cover-letter paragraphs. */
  heading: string;
  /** Content in RBR's small markup ("doclite"): ### entry, *meta line*, - bullet, **bold**. */
  content: string;
  /** Built locally (contact header, sign-off), never written by the AI. */
  local: boolean;
}

export interface ClaimCheck {
  id: string;
  sectionId: string;
  text: string;
  reason: string;
  dismissed: boolean;
}

export type DocumentKind = 'resume' | 'cover_letter';

export interface GeneratedDocument {
  kind: DocumentKind;
  title: string;
  sections: DocSection[];
  checks: ClaimCheck[];
  generatedAt: string;
  provider: string;
  model: string;
}

export type Tone = 'professional' | 'warm' | 'confident' | 'straightforward' | 'enthusiastic';
export type FormatStyle = 'classic' | 'modern' | 'compact';

export interface GenerationOptions {
  documents: 'resume' | 'cover_letter' | 'both';
  includeSummary: boolean;
  tone: Tone;
  resumeLength: 'one_page' | 'two_pages';
  letterLength: 'short' | 'standard' | 'detailed';
  style: FormatStyle;
  paper: 'a4' | 'letter';
  spelling: 'us' | 'uk';
  instructions: string;
}

export interface ContactDetails {
  name: string;
  email: string;
  phone: string;
  location: string;
  /** One link per line (portfolio, LinkedIn, GitHub...). */
  links: string;
}

export type SourcePurpose = 'candidate' | 'job';
export type SourceKind = 'pdf' | 'docx' | 'text' | 'markdown' | 'image';
export type SourceStatus = 'ready' | 'needs_ocr' | 'empty' | 'error';

export interface SourceDoc {
  id: string;
  filename: string;
  purpose: SourcePurpose;
  kind: SourceKind;
  bytes: number;
  text: string;
  included: boolean;
  status: SourceStatus;
  ocrMethod: '' | 'local' | 'vision';
  warnings: string[];
  addedAt: string;
}

export interface FetchedListing {
  url: string;
  finalUrl: string;
  title: string;
  company: string;
  text: string;
  method: 'jsonld' | 'html' | 'text';
  fetchedAt: string;
}

export interface TargetInput {
  text: string;
  url: string;
  fetched: FetchedListing | null;
}

export interface Workspace {
  version: 1;
  dumpText: string;
  contact: ContactDetails;
  sources: SourceDoc[];
  target: TargetInput;
  profile: CandidateProfile | null;
  documents: { resume: GeneratedDocument | null; cover_letter: GeneratedDocument | null };
  options: GenerationOptions;
  updatedAt: string;
}

export const DEFAULT_OPTIONS: GenerationOptions = {
  documents: 'both',
  includeSummary: true,
  tone: 'professional',
  resumeLength: 'one_page',
  letterLength: 'standard',
  style: 'classic',
  paper: 'a4',
  spelling: 'uk',
  instructions: '',
};

export function emptyWorkspace(): Workspace {
  return {
    version: 1,
    dumpText: '',
    contact: { name: '', email: '', phone: '', location: '', links: '' },
    sources: [],
    target: { text: '', url: '', fetched: null },
    profile: null,
    documents: { resume: null, cover_letter: null },
    options: { ...DEFAULT_OPTIONS },
    updatedAt: new Date().toISOString(),
  };
}

// ---------- Provider settings (no secrets ever travel to the browser) ----------

export type ProviderId = 'anthropic' | 'openai' | 'gemini' | 'ollama' | 'openai_compatible' | 'demo';
export type ReasoningLevel = 'default' | 'off' | 'low' | 'medium' | 'high';
export type RedactionMode = 'cloud' | 'always' | 'off';

export interface ProviderSettings {
  provider: ProviderId;
  model: string;
  baseUrl: string;
  maxOutputTokens: number;
  reasoning: ReasoningLevel;
  timeoutSeconds: number;
}

export interface CredentialStatus {
  provider: ProviderId;
  source: 'session' | 'stored' | 'environment' | 'none' | 'not_needed';
  /** e.g. "••••a1B2". Never the full key. */
  masked: string;
}

export interface ProviderInfo {
  id: ProviderId;
  label: string;
  locality: 'cloud' | 'local' | 'offline';
  needsKey: boolean;
  supportsVision: boolean;
  supportsReasoning: boolean;
  fixedBaseUrl: string;
  allowedBaseUrls: string[];
  modelHint: string;
  privacyNote: string;
  credential: CredentialStatus;
}

export interface Destination {
  provider: ProviderId;
  label: string;
  host: string;
  /** device = this machine; network = another machine you configured; cloud = third-party service. */
  scope: 'device' | 'network' | 'cloud' | 'none';
  model: string;
}

export interface UsageRecord {
  at: string;
  task: string;
  provider: ProviderId;
  model: string;
  host: string;
  scope: Destination['scope'];
  inputTokens: number | null;
  outputTokens: number | null;
  redacted: boolean;
  /** Categories of data sent, never the data itself. */
  sent: string[];
}

export interface SessionInfo {
  csrfToken: string;
  authRequired: boolean;
  authenticated: boolean;
  version: string;
  features: {
    localOcr: boolean;
    encryptedKeyStorage: boolean;
    projectStorage: boolean;
    demoProvider: boolean;
    maxUploadMb: number;
    /** True on the static GitHub Pages demo, where everything runs inside the browser tab. */
    browserDemo?: boolean;
    /** Hosted demo with payments configured: exports carry a removable watermark. */
    watermark?: boolean;
  };
}

export interface ApiErrorBody {
  error: { code: string; message: string; detail?: unknown; retryAfterSeconds?: number };
}
