// Request body schemas. Everything the browser sends is validated and size-capped.

import { z } from 'zod';
import { PROFILE_SECTIONS } from '../../shared/types.ts';

const str = (max: number) => z.string().max(max);
const status = z.enum(['approved', 'pending', 'rejected']);

export const ContactZ = z.object({
  name: str(200),
  email: str(200),
  phone: str(60),
  location: str(200),
  links: str(2000),
});

export const OptionsZ = z.object({
  documents: z.enum(['resume', 'cover_letter', 'both']),
  includeSummary: z.boolean(),
  tone: z.enum(['professional', 'warm', 'confident', 'straightforward', 'enthusiastic']),
  resumeLength: z.enum(['one_page', 'two_pages']),
  letterLength: z.enum(['short', 'standard', 'detailed']),
  style: z.enum(['classic', 'modern', 'compact']),
  paper: z.enum(['a4', 'letter']),
  spelling: z.enum(['us', 'uk']),
  instructions: str(4000),
});

export const FetchedZ = z.object({
  url: str(2000),
  finalUrl: str(2000),
  title: str(300),
  company: str(200),
  text: str(60_000),
  method: z.enum(['jsonld', 'html', 'text']),
  fetchedAt: str(40),
});

export const EntryZ = z.object({
  id: str(40),
  section: z.enum(PROFILE_SECTIONS),
  title: str(400),
  organization: str(300),
  location: str(200),
  start: str(60),
  end: str(60),
  details: z.array(str(1000)).max(30),
  category: str(60),
  origin: z.enum(['stated', 'inferred', 'user']),
  evidence: str(600),
  verified: z.boolean(),
  status,
  issues: z.array(str(600)).max(20),
});

export const ProfileZ = z.object({
  headline: str(600),
  entries: z.array(EntryZ).max(300),
  requirements: z
    .array(
      z.object({
        id: str(40),
        text: str(600),
        importance: z.enum(['required', 'preferred', 'unknown']),
        match: z.enum(['strong', 'partial', 'gap']),
        matchedBy: z.array(str(40)).max(30),
        note: str(600),
      }),
    )
    .max(40),
  questions: z.array(z.object({ id: str(40), question: str(600), reason: str(600), answer: str(3000) })).max(30),
  flags: z
    .array(
      z.object({
        id: str(40),
        text: str(600),
        kind: z.enum(['ambiguous', 'unsupported', 'inconsistent', 'sensitive', 'injection']),
        suggestion: str(600),
        dismissed: z.boolean(),
      }),
    )
    .max(40),
  suggestions: z.array(z.object({ id: str(40), text: str(800), status })).max(30),
  target: z.object({ title: str(300), company: str(300), industry: str(200), summary: str(1200) }),
  createdAt: str(40),
  provider: str(40),
  model: str(200),
});

export const SectionZ = z.object({
  id: str(40),
  kind: z.enum(['header', 'summary', 'experience', 'volunteering', 'projects', 'education', 'certifications', 'achievements', 'skills', 'languages', 'interests', 'custom', 'greeting', 'paragraph', 'closing']),
  heading: str(120),
  content: str(12_000),
  local: z.boolean(),
});

export const DocumentZ = z.object({
  kind: z.enum(['resume', 'cover_letter']),
  title: str(200),
  sections: z.array(SectionZ).max(40),
  checks: z.array(z.object({ id: str(40), sectionId: str(40), text: str(400), reason: str(600), dismissed: z.boolean() })).max(80),
  generatedAt: str(40),
  provider: str(40),
  model: str(200),
});

export const WorkspacePatchZ = z
  .object({
    dumpText: str(200_000).optional(),
    contact: ContactZ.optional(),
    target: z.object({ text: str(100_000).optional(), url: str(2000).optional(), fetched: FetchedZ.nullable().optional() }).strict().optional(),
    options: OptionsZ.partial().optional(),
    profile: ProfileZ.nullable().optional(),
    documents: z.object({ resume: DocumentZ.nullable().optional(), cover_letter: DocumentZ.nullable().optional() }).strict().optional(),
  })
  .strict();

export const SourcePatchZ = z.object({ text: str(200_000).optional(), included: z.boolean().optional() }).strict();

export const ProviderSettingsZ = z
  .object({
    settings: z
      .object({
        provider: z.enum(['anthropic', 'openai', 'gemini', 'ollama', 'openai_compatible', 'demo']),
        model: str(200),
        baseUrl: str(300),
        maxOutputTokens: z.number().int().min(256).max(64_000),
        reasoning: z.enum(['default', 'off', 'low', 'medium', 'high']),
        timeoutSeconds: z.number().int().min(10).max(1800),
      })
      .strict()
      .optional(),
    redaction: z.enum(['cloud', 'always', 'off']).optional(),
    customRedactions: z.array(str(200)).max(50).optional(),
  })
  .strict();

export const ApiKeyZ = z
  .object({
    apiKey: z.string().min(8).max(500).regex(/^[\x21-\x7e]+$/, 'API keys contain only printable characters without spaces'),
    persist: z.boolean().default(false),
  })
  .strict();

export const ProviderIdZ = z.enum(['anthropic', 'openai', 'gemini', 'ollama', 'openai_compatible', 'demo']);
export const ExportZ = z
  .object({
    kind: z.enum(['resume', 'cover_letter']),
    format: z.enum(['pdf', 'docx', 'md', 'txt', 'json']),
    style: z.enum(['classic', 'modern', 'compact']).optional(),
    paper: z.enum(['a4', 'letter']).optional(),
  })
  .strict();
export const GenerateZ = z.object({ documents: z.enum(['resume', 'cover_letter', 'both']) }).strict();
export const RegenerateZ = z.object({ instruction: str(1000).default('') }).strict();
export const FetchZ = z.object({ url: str(2000) }).strict();
export const OcrZ = z.object({ method: z.enum(['local', 'vision']) }).strict();
export const ConsentZ = z.object({ task: z.enum(['refine', 'generate', 'vision']).default('refine') }).strict();
export const LoginZ = z.object({ token: z.string().min(1).max(500) }).strict();
export const ProjectSaveZ = z.object({ name: str(120).min(1), id: str(40).optional() }).strict();
export const PurgeZ = z.object({ scope: z.enum(['session', 'everything']) }).strict();
