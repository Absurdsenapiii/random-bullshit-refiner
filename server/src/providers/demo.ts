// Offline demo engine. NOT artificial intelligence: simple, transparent rules
// that let people try RBR with no API key, no model and no network. It only
// ever reuses text the user supplied, so it cannot fabricate anything, but its
// results are rough. It answers in exactly the JSON shapes real models must.

import type { ProviderAdapter, ChatRequest, ChatResult } from './types.ts';
import { ProviderError } from './types.ts';
import type { CandidateProfile, GenerationOptions, ProfileEntry, DocSection } from '../../../shared/types.ts';

const MONTH = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?';
const DATE = `(?:${MONTH}\\s+)?(?:19|20)\\d{2}`;
const RANGE_RE = new RegExp(`(${DATE})\\s*(?:-|–|—|to|until|till)\\s*(${DATE}|present|now|current|today)`, 'i');
const SINCE_RE = new RegExp(`\\b(?:since|from)\\s+(${DATE})`, 'i');
const YEAR_RE = new RegExp(DATE, 'i');

const EDU_RE = /\b(diploma|degree|bachelor|master'?s?|bsc|b\.sc|mba|phd|university|polytechnic|college|ite\b|nitec|o[- ]?levels?|a[- ]?levels?|gce|graduated|secondary school|high school|junior college)\b/i;
const CERT_RE = /\b(certified|certification|certificate|licen[cs]e|first aid|cpr|forklift|food hygiene|wsq)\b/i;
const ACHIEVE_RE = /\b(award|awarded|won|winner|achieved|recogni[sz]ed|employee of the|promoted|scholarship|dean'?s list|champion|top \d+|record)\b/i;
const VOLUNTEER_RE = /\b(volunteer|volunteered|volunteering|charity|community service|ngo|cca|befriender)\b/i;
const PROJECT_RE = /\b(built|created|made|developed|designed|coded|programmed|launched|project|app|website|game|bot|channel|portfolio)\b/i;
const JOB_RE = /\b(worked|work|working|employed|job|intern|interned|internship|part[- ]time|full[- ]time|crew|staff|assistant|associate|cashier|barista|driver|clerk|technician|engineer|manager|executive|officer|coordinator|supervisor)\b/i;
const ORG_RE = /\b(?:at|for|with|@)\s+((?:the\s+)?[A-Z0-9][\w&'.-]*(?:\s+(?:&\s+)?[A-Z0-9][\w&'.-]*){0,4})/;
const AS_RE = /\bas\s+(?:an?\s+)?([a-z][\w/&-]*(?:\s+[a-z][\w/&-]*){0,3}?)(?=\s+(?:at|for|with|from|in|since|during)\b|[,.;]|$)/i;
const TITLE_AT_RE = /^([A-Z][\w/&-]*(?:\s+[A-Za-z][\w/&-]*){0,4}?)(?:\s+(?:at|@|-|–)\s+|\s*[,|]\s+)([A-Z][\w&'.-]*(?:\s+[A-Z][\w&'.-]*){0,4})/;
const INSTITUTION_RE = /((?:[A-Z][\w&'.-]*\s+){0,5}(?:University|Polytechnic|College|School|Institute|Academy)(?:\s+of\s+[A-Z][\w&'.-]*(?:\s+[A-Z][\w&'.-]*){0,3})?)/;

const SKILLS: { name: string; category: string; re: RegExp }[] = [
  ...['Excel', 'Word', 'PowerPoint', 'Google Sheets', 'SAP', 'Salesforce', 'Figma', 'Photoshop', 'Illustrator', 'Premiere Pro', 'After Effects', 'Canva', 'Blender', 'Unity', 'Unreal', 'Jira', 'Notion', 'Shopify', 'WordPress', 'Tableau', 'Power BI', 'QuickBooks', 'Xero', 'POS'].map((n) => ({ name: n, category: 'tools', re: new RegExp(`\\b${n.replace(/ /g, '\\s+')}\\b`, 'i') })),
  ...['Python', 'JavaScript', 'TypeScript', 'Java', 'C\\+\\+', 'C#', 'SQL', 'HTML', 'CSS', 'React', 'Node.js', 'Git', 'Docker', 'Linux', 'AWS', 'machine learning', 'data analysis', 'video editing', 'graphic design', 'photography', '3D modelling', 'animation'].map((n) => ({ name: n.replace(/\\/g, ''), category: 'technical', re: new RegExp(`(?<![\\w])${n.replace(/ /g, '\\s+')}(?![\\w])`, 'i') })),
  ...['customer service', 'teamwork', 'leadership', 'communication', 'problem solving', 'time management', 'cash handling', 'stock taking', 'inventory', 'scheduling', 'training', 'sales', 'negotiation', 'public speaking', 'writing', 'mentoring', 'event planning', 'budgeting'].map((n) => ({ name: n, category: 'soft', re: new RegExp(`\\b${n.replace(/ /g, '\\s+')}\\b`, 'i') })),
  ...['logistics', 'warehouse', 'retail', 'food and beverage', 'F&B', 'hospitality', 'healthcare', 'social media', 'marketing', 'accounting', 'administration', 'forklift operation'].map((n) => ({ name: n, category: 'domain', re: new RegExp(`(?<![\\w])${n.replace(/ /g, '\\s+')}(?![\\w])`, 'i') })),
];
const LANGS = ['English', 'Mandarin', 'Chinese', 'Malay', 'Tamil', 'Hindi', 'Cantonese', 'Hokkien', 'Spanish', 'French', 'German', 'Japanese', 'Korean', 'Indonesian', 'Thai', 'Vietnamese', 'Tagalog', 'Arabic', 'Portuguese', 'Italian'];

interface RawOut {
  id: string;
  section: string;
  title: string;
  organization: string;
  location: string;
  start: string;
  end: string;
  details: string[];
  category: string;
  origin: 'stated' | 'inferred';
  evidence: string;
}

function sentencesOf(text: string): string[] {
  const body = text.replace(/^\[(?:Typed notes|Uploaded file \d+: \w+)\]$/gm, '');
  return body
    .split(/\n+/)
    .flatMap((l) => (l.length > 160 ? l.split(/(?<=[.!?;])\s+/) : [l]))
    .map((s) => s.trim().replace(/^[-•*]\s*/, '').replace(/^\d+[.)]\s+/, '').trim())
    .filter((s) => s.length > 2 && !/^\[.*\]$/.test(s));
}

const FILLER = /\s*\b(lol|lmao|haha+|tbh|idk|ngl|ok so|fucking|fuckin|fuck|shitty|shit|bullshit|damn|crap)\b/gi;

function tidy(s: string): string {
  const t = s.replace(FILLER, '').replace(/\s+/g, ' ').replace(/\s+([,.;])/g, '$1').replace(/^[\s,;:.-]+/, '').trim();
  return t ? t[0].toUpperCase() + t.slice(1) : t;
}

// Lines printed on certificates that are not facts about the person (often read by OCR).
const CERT_BOILERPLATE: RegExp[] = [
  /^(?:certificate|certification|diploma|award)s?\s+of\s+(?:completion|achievement|attendance|participation|merit|excellence|recognition|appreciation)\.?$/i,
  /^(?:this is to certify|awarded to|presented to|issued to|granted to|given to)\b/i,
  /\b(?:certificate|cert|licen[cs]e|serial|registration|credential|reference)\s*(?:no\.?|number|#|id)\b/i,
];

/** "First Aid and CPR Course, June 2024" -> "First Aid and CPR Course"; the date goes in the date field. */
function certTitle(s: string): string {
  return tidy(
    s
      .replace(/\s*\([^)]*\b(?:19|20)\d{2}\b[^)]*\)/g, '')
      .replace(new RegExp(`[,;-]?\\s*(?:(?:in|on|from)\\s+)?(?:${MONTH}\\s+)?(?:19|20)\\d{2}\\s*\\.?$`, 'i'), ''),
  );
}

const LEAD_STOP = new Set(['i', "i'm", 'im', 'was', 'am', 'is', 'a', 'an', 'the', 'that', 'before', 'after', 'then', 'worked', 'work', 'working', 'as', 'been', 'have', 'had', 'and', 'so', 'ok', 'also', 'currently', 'now', 'part', 'full', 'time', 'my', 'job', 'jobs', 'did', 'do', 'doing']);

/** The few words right before "at <Organisation>", minus leading filler: "before that i was a barista" -> "Barista". */
function titleBefore(s: string, orgIndex: number): string {
  const words = s
    .slice(0, orgIndex)
    .replace(/\b(at|for|with|@)\s*$/i, '')
    .replace(/[^\w\s/&-]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(-4);
  while (words.length && LEAD_STOP.has(words[0].toLowerCase())) words.shift();
  return words.length && words.length <= 4 ? titleCase(words.join(' ').toLowerCase()) : '';
}

interface Line {
  text: string;
  bullet: boolean;
  heading: boolean;
  label: string;
  meta: boolean;
  /** A "### Title, Organisation" line from a previous résumé. */
  entry: boolean;
}

/** Split notes into classified lines: bullets, headings, "label:" lines, meta lines. */
function linesOf(text: string): Line[] {
  const out: Line[] = [];
  for (const rawLine of text.split('\n')) {
    let raw = rawLine.trim();
    if (!raw) continue;
    if (/^\[(?:Typed notes|Uploaded file \d+: \w+)\]$/.test(raw)) {
      out.push({ text: '', bullet: false, heading: true, label: '', meta: false, entry: false });
      continue;
    }
    const heading = /^#{1,2}\s/.test(raw);
    const entry = /^#{3,6}\s/.test(raw);
    raw = raw.replace(/^#{1,6}\s+/, '');
    const meta = /^\*(?!\*)[^*]+\*$/.test(raw);
    if (meta) raw = raw.slice(1, -1);
    const bullet = /^([-•*]|\d+[.)])\s+/.test(raw);
    raw = raw.replace(/^([-•*]|\d+[.)])\s+/, '');
    const lab = /^([A-Za-z][\w &/'-]{1,30}):\s*(.*)$/.exec(raw);
    if (!heading && !entry && lab && !/https?$/i.test(lab[1]) && lab[1].split(/\s+/).length <= 4) {
      out.push({ text: lab[2].trim(), bullet, heading: !lab[2].trim(), label: lab[1].toLowerCase(), meta, entry: false });
    } else {
      out.push({ text: raw, bullet, heading, label: heading ? raw.toLowerCase() : '', meta, entry });
    }
  }
  return out;
}

function titleCase(s: string): string {
  return s.replace(/\b([a-z])/g, (m) => m.toUpperCase());
}

function dates(s: string): { start: string; end: string } {
  const r = RANGE_RE.exec(s);
  if (r) return { start: r[1], end: /present|now|current|today/i.test(r[2]) ? 'Present' : r[2] };
  const since = SINCE_RE.exec(s);
  if (since) return { start: since[1], end: 'Present' };
  const y = YEAR_RE.exec(s);
  return y ? { start: '', end: y[0] } : { start: '', end: '' };
}

function significant(s: string): string[] {
  const stop = new Set(['with', 'from', 'that', 'this', 'your', 'have', 'will', 'able', 'must', 'skills', 'experience', 'ability', 'knowledge', 'work', 'working', 'good', 'strong', 'years', 'year', 'least', 'preferred', 'required', 'and', 'the', 'for', 'are', 'you', 'our', 'who', 'job', 'role']);
  return (s.toLowerCase().match(/[a-z][a-z+#.-]{2,}/g) ?? []).filter((w) => !stop.has(w));
}

export function demoRefine(candidate: string, target: string): unknown {
  const sents = sentencesOf(candidate);
  const entries: RawOut[] = [];
  let n = 0;
  const mk = (section: string, title: string, evidence: string, extra: Partial<RawOut> = {}): RawOut => {
    const e: RawOut = { id: `e${++n}`, section, title: title.slice(0, 160), organization: '', location: '', start: '', end: '', details: [], category: '', origin: 'stated', evidence: evidence.slice(0, 200), ...extra };
    entries.push(e);
    return e;
  };
  let current: RawOut | null = null;
  const holders = () => entries.filter((e) => e.section === 'experience' || e.section === 'volunteering' || e.section === 'projects');
  const GENERIC_LABEL = new Set(['stuff', 'work', 'job', 'jobs', 'experience', 'other', 'random', 'things', 'misc', 'more', 'notes', 'also']);

  // Classify a free-standing sentence. Returns true when it created or extended an entry.
  const classify = (s: string): void => {
    const d = dates(s);
    if (/\b(speak|spoken|fluent|bilingual|native speaker)\b/i.test(s)) return; // languages are collected separately
    if (CERT_BOILERPLATE.some((re) => re.test(s.trim()))) return; // "Certificate of Completion", "Awarded to ...", "Certificate No. 123"
    if (EDU_RE.test(s)) {
      const inst = INSTITUTION_RE.exec(s)?.[1]?.trim() ?? '';
      const title = s.replace(RANGE_RE, '').split(',')[0].replace(/[,(]\s*$/, '');
      current = mk('education', tidy(title), s, { organization: inst && !title.includes(inst) ? inst : '', ...d });
      return;
    }
    if (CERT_RE.test(s)) {
      mk('certifications', certTitle(s), s, { end: d.end });
      return;
    }
    const titleAt = TITLE_AT_RE.exec(s);
    const orgMatch = ORG_RE.exec(s);
    const org = orgMatch?.[1]?.replace(/^the\s+/i, '').replace(/[.,;]$/, '') ?? '';
    if (titleAt || (JOB_RE.test(s) && org) || (org && (d.start || d.end) && !VOLUNTEER_RE.test(s))) {
      const title = titleAt?.[1] ?? (AS_RE.exec(s)?.[1] ? titleCase(AS_RE.exec(s)![1]) : orgMatch ? titleBefore(s, orgMatch.index) : '');
      const job = mk('experience', title || 'Role (title not stated)', s, { organization: titleAt?.[2] ?? org, ...d });
      current = job;
      // Keep what follows the employer in the same sentence ("..., did the till and opening shifts").
      if (orgMatch && !titleAt) {
        const rest = s
          .slice(orgMatch.index + orgMatch[0].length)
          .replace(RANGE_RE, '')
          .replace(SINCE_RE, '')
          .replace(/^\s*(?:from|since|between|in|for)\b/i, '')
          .replace(/^[\s,;:.()-]+/, '')
          .replace(/[\s.)]+$/, '')
          .trim();
        if (rest.length > 12) job.details.push(tidy(rest));
      }
      return;
    }
    if (VOLUNTEER_RE.test(s)) {
      current = mk('volunteering', AS_RE.exec(s)?.[1] ? titleCase(AS_RE.exec(s)![1]) : 'Volunteer', s, { organization: org, ...d, details: [tidy(s)] });
      return;
    }
    if (ACHIEVE_RE.test(s)) {
      if (current && current.section !== 'projects') current.details.push(tidy(s));
      mk('achievements', tidy(s), s);
      return;
    }
    if (PROJECT_RE.test(s)) {
      current = mk('projects', tidy(s.split(/[,.;:]/)[0]).slice(0, 80), s, { details: [tidy(s)] });
      return;
    }
    if (current && holders().includes(current) && s.length < 300) current.details.push(tidy(s));
  };

  let docSection = 'experience'; // from "## Volunteering" style headings in uploaded résumés
  for (const line of linesOf(candidate)) {
    if (line.heading) {
      // A heading or "label:" switches context: bullets that follow belong to the entry the label names.
      const words = line.label.split(/\W+/).filter((w) => w.length > 2 && !GENERIC_LABEL.has(w));
      current = words.length ? (holders().find((e) => words.some((w) => `${e.title} ${e.organization}`.toLowerCase().includes(w))) ?? null) : null;
      if (/school|education|study|studies|qualification/.test(line.label)) current = null;
      if (!line.text) docSection = 'experience';
      else if (/volunteer/.test(line.label)) docSection = 'volunteering';
      else if (/project/.test(line.label)) docSection = 'projects';
      else if (/experience|employment|work|career/.test(line.label)) docSection = 'experience';
      if (line.text && !/^#/.test(line.text) && line.label === '') for (const s of line.text.split(/(?<=[.!?;])\s+/)) classify(s);
      else if (line.text && line.label && !line.heading) for (const s of line.text.split(/(?<=[.!?;])\s+/)) classify(s);
      continue;
    }
    if (line.entry) {
      const m = TITLE_AT_RE.exec(line.text);
      const d = dates(line.text);
      current = mk(docSection, m ? m[1] : line.text.replace(RANGE_RE, '').trim(), line.text, { organization: m ? m[2] : '', ...d });
      continue;
    }
    if (line.meta) {
      const d = dates(line.text);
      if (current && !current.start && !current.end) Object.assign(current, d);
      continue;
    }
    if (line.label) current = null;
    if (line.bullet && current && holders().includes(current)) {
      // Keep a bullet whole: it is one fact as the person wrote it.
      const s = line.text;
      if (CERT_BOILERPLATE.some((re) => re.test(s.trim()))) continue;
      if (CERT_RE.test(s)) mk('certifications', certTitle(s), s, { end: dates(s).end });
      else if (ACHIEVE_RE.test(s)) {
        current.details.push(tidy(s));
        mk('achievements', tidy(s), s);
      } else current.details.push(tidy(s));
      continue;
    }
    for (const s of line.text.split(/(?<=[.!?;])\s+/).map((x) => x.trim()).filter((x) => x.length > 2)) classify(s);
  }
  for (const e of entries) e.details = [...new Set(e.details.filter(Boolean))].slice(0, 8);

  const full = sents.join('\n');
  for (const sk of SKILLS) {
    // Industry words count only in ordinary prose, not inside a company name ("Harbourline Logistics").
    const hit = sents.find((s) => {
      const m = sk.re.exec(s);
      return !!m && !(sk.category === 'domain' && /^[A-Z]/.test(m[0]));
    });
    if (hit) mk('skills', sk.name, hit, { category: sk.category });
  }
  for (const lang of LANGS) {
    const hit = sents.find((s) => new RegExp(`\\b${lang}\\b`).test(s) && /\b(speak|spoken|fluent|language|native|conversational|bilingual|written)\b/i.test(s));
    if (hit) mk('languages', lang, hit, { category: 'language' });
  }

  // Requirements: bullet-like or requirement-like lines from the target.
  const tLines = sentencesOf(target).filter((l) => l.length > 12 && l.length < 260);
  const reqLines = tLines.filter((l) => /\b(experience|skills?|ability|able to|knowledge|proficien|degree|diploma|licen[cs]e|must|required|preferred|familiar|years?)\b/i.test(l)).slice(0, 10);
  const candWords = new Set(significant(full));
  const requirements = reqLines.map((text) => {
    const words = significant(text);
    const hits = words.filter((w) => candWords.has(w));
    const ratio = words.length ? hits.length / words.length : 0;
    const matchedBy = entries.filter((e) => hits.some((h) => `${e.title} ${e.details.join(' ')} ${e.evidence}`.toLowerCase().includes(h))).map((e) => e.id).slice(0, 4);
    return {
      text,
      importance: /\b(preferred|bonus|nice to have|advantage)\b/i.test(text) ? 'preferred' : /\b(must|required|essential)\b/i.test(text) ? 'required' : 'unknown',
      match: ratio >= 0.5 && matchedBy.length ? 'strong' : ratio >= 0.2 && matchedBy.length ? 'partial' : 'gap',
      matchedBy,
      note: hits.length ? `Shared words: ${hits.slice(0, 5).join(', ')}` : 'No matching words found in your material.',
    };
  });

  const questions: { question: string; reason: string }[] = [];
  for (const e of entries.filter((x) => x.section === 'experience')) {
    if (!e.start && !e.end) questions.push({ question: `When did you start and finish ${e.organization ? `at ${e.organization}` : `as ${e.title}`}?`, reason: 'Employers expect dates for each role.' });
    if (e.title === 'Role (title not stated)') questions.push({ question: `What was your job title${e.organization ? ` at ${e.organization}` : ''}?`, reason: 'A clear job title helps both people and ATS software.' });
  }
  for (const e of entries.filter((x) => x.section === 'volunteering' && !x.organization)) {
    questions.push({ question: 'What is the name of the organisation you volunteer with, and since when?', reason: 'Named organisations and dates make volunteering count as experience.' });
    void e;
  }
  if (!entries.some((e) => e.section === 'education')) questions.push({ question: 'What is your highest qualification, and where did you get it?', reason: 'Most applications ask for education.' });
  if (!/\d/.test(full.replace(new RegExp(DATE, 'gi'), ''))) questions.push({ question: 'Can you put numbers on any of your work (customers per shift, orders handled, people trained)?', reason: 'Specific numbers make achievements believable. Only use real ones.' });

  const tFirst = sentencesOf(target)[0] ?? '';
  const company = /company:\s*(.+)/i.exec(target)?.[1]?.trim() ?? ORG_RE.exec(tFirst)?.[1] ?? '';
  const role = /job title:\s*(.+)/i.exec(target)?.[1]?.trim() ?? tFirst.replace(/^(?:make me a r[ée]sum[ée] for|apply(?:ing)? (?:to|for)|tailor (?:everything )?to)\s*/i, '').replace(ORG_RE, '').slice(0, 90);
  const exp = entries.filter((e) => e.section === 'experience');
  const headline = exp.length
    ? `Candidate with experience as ${exp.slice(0, 2).map((e) => (e.organization ? `${e.title} at ${e.organization}` : e.title)).join(' and ')}.`
    : 'Candidate with the background described in the notes.';
  const strong = requirements.filter((r) => r.match === 'strong').slice(0, 2);
  return {
    headline,
    entries,
    requirements,
    questions: questions.slice(0, 8),
    flags: [{ text: 'These results came from RBR\'s offline demo rules, not an AI model. They are rough: check every item.', kind: 'ambiguous', suggestion: 'Connect a real provider in settings for better results.' }],
    suggestions: strong.map((r) => ({ text: `Put the experience that matches "${r.text.slice(0, 80)}" near the top.` })),
    target: { title: role.trim(), company: company.replace(/[.,;]$/, ''), industry: '', summary: tLines.slice(0, 2).join(' ').slice(0, 300) },
  };
}

function entryBlock(e: ProfileEntry): string {
  const head = `### ${e.title}${e.organization ? `, ${e.organization}` : ''}`;
  const when = [e.start, e.end].filter(Boolean).join(' to ');
  const meta = [when, e.location].filter(Boolean).join(' | ');
  const bullets = e.details.map((d) => `- ${d}`);
  return [head, meta ? `*${meta}*` : '', ...bullets].filter(Boolean).join('\n');
}

export function demoResume(profile: CandidateProfile, options: GenerationOptions): unknown {
  const ok = profile.entries.filter((e) => e.status === 'approved');
  const by = (s: string) => ok.filter((e) => e.section === s);
  const sections: { kind: string; heading: string; content: string }[] = [];
  const skillName = (s: ProfileEntry) => (s.category === 'soft' || s.category === 'domain' ? s.title.toLowerCase() : s.title);
  if (options.includeSummary && profile.headline) {
    const skills = by('skills').slice(0, 4).map(skillName);
    sections.push({ kind: 'summary', heading: 'Professional Summary', content: `${profile.headline}${skills.length ? ` Skills include ${skills.join(', ')}.` : ''}` });
  }
  for (const [kind, heading] of [
    ['experience', 'Experience'],
    ['projects', 'Projects'],
    ['volunteering', 'Volunteering'],
    ['education', 'Education'],
    ['certifications', 'Certifications'],
  ] as const) {
    const items = by(kind);
    if (items.length) sections.push({ kind, heading, content: items.map(entryBlock).join('\n\n') });
  }
  const ach = by('achievements');
  if (ach.length) sections.push({ kind: 'achievements', heading: 'Achievements', content: ach.map((a) => `- ${a.title}`).join('\n') });
  const skills = by('skills');
  if (skills.length) {
    const groups = new Map<string, string[]>();
    for (const s of skills) groups.set(s.category || 'other', [...(groups.get(s.category || 'other') ?? []), s.title]);
    const label: Record<string, string> = { tools: 'Tools', technical: 'Technical', soft: 'Strengths', domain: 'Industry', other: 'Other' };
    sections.push({ kind: 'skills', heading: 'Skills', content: [...groups].map(([k, v]) => `**${label[k] ?? titleCase(k)}:** ${v.join(', ')}`).join('\n\n') });
  }
  const langs = by('languages');
  if (langs.length) sections.push({ kind: 'languages', heading: 'Languages', content: langs.map((l) => l.title).join(', ') });
  return { sections };
}

function lowerFirst(s: string): string {
  return s ? s[0].toLowerCase() + s.slice(1) : s;
}

export function demoLetter(profile: CandidateProfile, options: GenerationOptions): unknown {
  const ok = profile.entries.filter((e) => e.status === 'approved');
  const t = profile.target;
  const role = t.title || 'this role';
  const exp = ok.filter((e) => e.section === 'experience' || e.section === 'volunteering' || e.section === 'projects').slice(0, 2);
  const skills = ok
    .filter((e) => e.section === 'skills')
    .slice(0, 4)
    .map((s) => (s.category === 'soft' || s.category === 'domain' ? s.title.toLowerCase() : s.title));
  const edu = ok.find((e) => e.section === 'education');
  const paragraphs = [
    `I would like to apply for the ${role} position${t.company ? ` at ${t.company}` : ''}.${edu ? ` My qualifications include the ${edu.title}${edu.organization ? ` from ${edu.organization}` : ''}.` : ''}`,
  ];
  for (const e of exp) {
    const intro = e.section === 'projects' ? `In my own project, ${lowerFirst(e.title)}` : `In my role as ${/^[aeiou]/i.test(e.title) ? 'an' : 'a'} ${e.title}${e.organization ? ` at ${e.organization}` : ''}`;
    const facts = e.details.slice(0, 2).map((d) => lowerFirst(d.replace(/\.$/, '')));
    paragraphs.push(facts.length ? `${intro}, my work included: ${facts.join('; ')}.` : `${intro}, I gained experience relevant to this position.`);
  }
  if (skills.length) paragraphs.push(`Skills I would bring to the team include ${skills.slice(0, -1).join(', ')}${skills.length > 1 ? ' and ' : ''}${skills[skills.length - 1]}.`);
  paragraphs.push(options.tone === 'warm' ? 'Thank you for reading my application. I would be glad to talk about how I could help.' : 'Thank you for considering my application. I would welcome the opportunity to discuss how I can contribute.');
  return { greeting: 'Dear Hiring Manager,', paragraphs, closing: options.spelling === 'us' ? 'Sincerely,' : 'Yours sincerely,' };
}

export function demoSection(section: DocSection, instruction: string): unknown {
  const shorter = /short|concise|trim|brief|cut/i.test(instruction);
  const isBullet = (l: string) => /^\s*[-•*]\s/.test(l);
  if (section.content.split('\n').filter(isBullet).length > 1) {
    // Work entry by entry so a bullet never moves under a different job.
    const blocks: string[][] = [[]];
    for (const l of section.content.split('\n')) {
      if (/^#{2,4}\s/.test(l.trim()) && blocks[blocks.length - 1].length) blocks.push([]);
      blocks[blocks.length - 1].push(l);
    }
    const rebuilt = blocks.map((b) => {
      const bullets = b.filter(isBullet);
      const keep = shorter ? Math.max(1, Math.ceil(bullets.length / 2)) : bullets.length;
      return [...b.filter((l) => !isBullet(l) && l.trim()), ...[...bullets].sort((x, y) => y.length - x.length).slice(0, keep)].join('\n');
    });
    return { content: rebuilt.join('\n\n').replace(/\n{3,}/g, '\n\n') };
  }
  const text = section.content.replace(/\b(really|very|just|basically|actually)\s+/gi, '');
  if (shorter) return { content: text.split(/(?<=[.!?])\s+/).slice(0, 2).join(' ') };
  return { content: text };
}

export const demo: ProviderAdapter = {
  id: 'demo',
  label: 'Offline demo (rules, no AI)',
  needsKey: false,
  supportsVision: false,
  supportsReasoning: false,
  modelHint: 'rbr-demo-rules',
  privacyNote: 'Nothing leaves this RBR server. Simple rules reuse your own wording; no AI model is involved.',

  async listModels() {
    return ['rbr-demo-rules'];
  },

  async chat(_ctx, req: ChatRequest): Promise<ChatResult> {
    const task = req.task;
    if (!task) throw new ProviderError('demo', 'bad_request', 'The demo engine needs a task description.');
    const name = task.name.replace(/:repair$/, '');
    const input = task.input as Record<string, unknown>;
    let out: unknown;
    if (name === 'refine') out = demoRefine(String(input.candidate ?? ''), String(input.target ?? ''));
    else if (name === 'generate_resume') out = demoResume(input.profile as CandidateProfile, input.options as GenerationOptions);
    else if (name === 'generate_letter') out = demoLetter(input.profile as CandidateProfile, input.options as GenerationOptions);
    else if (name === 'regenerate_section') out = demoSection(input.section as DocSection, String(input.instruction ?? ''));
    else throw new ProviderError('demo', 'bad_request', 'The offline demo cannot do that. Choose an AI provider in settings.');
    return { text: JSON.stringify(out), model: 'rbr-demo-rules', inputTokens: null, outputTokens: null };
  },
};
