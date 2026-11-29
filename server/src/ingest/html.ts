// Turn an untrusted web page into plain text. Prefers schema.org JobPosting
// data (which most job boards embed) and falls back to visible text.
// Output is plain text only; nothing from the page is ever rendered as HTML.

const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…',
  rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', bull: '•', middot: '·', copy: '©', reg: '®', trade: '™',
  euro: '€', pound: '£', yen: '¥', cent: '¢', deg: '°', times: '×', divide: '÷', laquo: '«', raquo: '»',
  eacute: 'é', egrave: 'è', ecirc: 'ê', aacute: 'á', agrave: 'à', acirc: 'â', auml: 'ä', ouml: 'ö', uuml: 'ü',
  szlig: 'ß', ccedil: 'ç', ntilde: 'ñ', oacute: 'ó', iacute: 'í', uacute: 'ú', Eacute: 'É', shy: '', zwj: '', zwnj: '',
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|[A-Za-z]{2,8});/g, (m, e: string) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' || e[1] === 'X' ? Number.parseInt(e.slice(2), 16) : Number.parseInt(e.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    }
    return NAMED[e] ?? m;
  });
}

// Everything below is written as forward-only indexOf scans, not backtracking
// regular expressions over the whole page, so hostile HTML (thousands of
// unclosed tags) costs linear time instead of minutes on the event loop.

const BLOCK_TAGS = new Set(['address', 'article', 'aside', 'blockquote', 'br', 'dd', 'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul']);
const DROP_TAGS = new Set(['script', 'style', 'noscript', 'template', 'svg', 'iframe', 'object', 'embed', 'head', 'canvas', 'select', 'button']);

function tagNameAt(lc: string, lt: number): { name: string; closing: boolean } | null {
  const m = /^<(\/?)([a-z][a-z0-9-]{0,30})/.exec(lc.slice(lt, lt + 34));
  return m ? { name: m[2], closing: m[1] === '/' } : null;
}

/** Remove comments and whole elements (with content) of the given tag names. An unclosed one drops the rest. */
export function removeElements(html: string, tags: Set<string>): string {
  const lc = html.toLowerCase();
  const out: string[] = [];
  let i = 0;
  while (i < html.length) {
    const lt = lc.indexOf('<', i);
    if (lt < 0) {
      out.push(html.slice(i));
      break;
    }
    out.push(html.slice(i, lt));
    if (lc.startsWith('<!--', lt)) {
      const end = lc.indexOf('-->', lt + 4);
      if (end < 0) break;
      out.push(' ');
      i = end + 3;
      continue;
    }
    const tag = tagNameAt(lc, lt);
    if (tag && !tag.closing && tags.has(tag.name)) {
      const close = lc.indexOf(`</${tag.name}`, lt + 1);
      if (close < 0) break;
      const gt = lc.indexOf('>', close);
      out.push(' ');
      i = gt < 0 ? html.length : gt + 1;
      continue;
    }
    out.push('<');
    i = lt + 1;
  }
  return out.join('');
}

/** Replace remaining tags with spacing: block tags become newlines, <li> becomes a bullet. */
function tagsToText(html: string): string {
  const lc = html.toLowerCase();
  const out: string[] = [];
  let i = 0;
  while (i < html.length) {
    const lt = lc.indexOf('<', i);
    if (lt < 0) {
      out.push(html.slice(i));
      break;
    }
    out.push(html.slice(i, lt));
    const gt = lc.indexOf('>', lt + 1);
    if (gt < 0) {
      // No closing ">" anywhere after this point: the rest is text, not markup.
      out.push(html.slice(lt + 1).replace(/</g, ' '));
      break;
    }
    const tag = tagNameAt(lc, lt);
    out.push(!tag ? ' ' : tag.name === 'li' ? (tag.closing ? ' ' : '\n- ') : BLOCK_TAGS.has(tag.name) ? '\n' : ' ');
    i = gt + 1;
  }
  return out.join('');
}

/** Next "<tag" at or after `from` whose name ends there (so "<main" does not match "<mainframe"). */
function findTag(lc: string, tag: string, from: number): number {
  let at = lc.indexOf(`<${tag}`, from);
  while (at >= 0 && /[a-z0-9-]/.test(lc.charAt(at + tag.length + 1))) at = lc.indexOf(`<${tag}`, at + 1);
  return at;
}

/** Content between the first <tag ...> and its closing tag (or the end), linear time. */
function elementContent(html: string, lc: string, tag: string): string | null {
  const open = findTag(lc, tag, 0);
  if (open < 0) return null;
  const gt = lc.indexOf('>', open);
  if (gt < 0) return null;
  const close = lc.indexOf(`</${tag}`, gt);
  return html.slice(gt + 1, close < 0 ? html.length : close);
}

export function htmlToText(html: string, maxChars = 40_000): string {
  let s = tagsToText(removeElements(html, DROP_TAGS));
  s = decodeEntities(s);
  s = s
    .replace(/ /g, ' ')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n- *\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return s.length > maxChars ? s.slice(0, maxChars) : s;
}

function attr(tagHtml: string, name: string): string {
  const m = new RegExp(`${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tagHtml);
  return m ? decodeEntities(m[2] ?? m[3] ?? m[4] ?? '') : '';
}

/** Opening tags of one element type, each cut at its ">" (or 600 characters), scanning forward only. */
function openingTags(html: string, lc: string, tag: string, limit: number): string[] {
  const out: string[] = [];
  let i = 0;
  while (out.length < limit) {
    const at = findTag(lc, tag, i);
    if (at < 0) break;
    const gt = lc.indexOf('>', at);
    const end = gt < 0 || gt - at > 600 ? at + 600 : gt + 1;
    out.push(html.slice(at, Math.min(end, html.length)));
    i = at + tag.length + 1;
  }
  return out;
}

function metaContent(head: string, lcHead: string, key: string): string {
  for (const tag of openingTags(head, lcHead, 'meta', 500)) {
    if (attr(tag, 'property').toLowerCase() === key || attr(tag, 'name').toLowerCase() === key) return attr(tag, 'content').trim();
  }
  return '';
}

export interface ExtractedListing {
  title: string;
  company: string;
  text: string;
  method: 'jsonld' | 'html' | 'text';
  loginWall: boolean;
}

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

function findJobPostings(node: Json, out: Record<string, Json>[], depth = 0) {
  if (depth > 6 || node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const n of node) findJobPostings(n, out, depth + 1);
    return;
  }
  const t = node['@type'];
  if (t === 'JobPosting' || (Array.isArray(t) && t.includes('JobPosting'))) out.push(node);
  for (const k of ['@graph', 'mainEntity', 'itemListElement']) if (k in node) findJobPostings(node[k], out, depth + 1);
}

function str(v: Json | undefined): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return v.map(str).filter(Boolean).join(', ');
  if (typeof v === 'object') return str(v.name ?? v['@value'] ?? '');
  return '';
}

function jobFromJsonLd(p: Record<string, Json>): { title: string; company: string; text: string } {
  const title = htmlToText(str(p.title));
  const org = p.hiringOrganization;
  const company = htmlToText(typeof org === 'object' && org !== null && !Array.isArray(org) ? str(org.name) : str(org));
  const lines: string[] = [];
  if (title) lines.push(`Job title: ${title}`);
  if (company) lines.push(`Company: ${company}`);
  const loc = p.jobLocation;
  const locs = (Array.isArray(loc) ? loc : loc ? [loc] : [])
    .map((l) => {
      if (typeof l !== 'object' || l === null || Array.isArray(l)) return str(l);
      const a = l.address;
      if (typeof a === 'object' && a !== null && !Array.isArray(a)) return [str(a.addressLocality), str(a.addressRegion), str(a.addressCountry)].filter(Boolean).join(', ');
      return str(a);
    })
    .filter(Boolean);
  if (locs.length) lines.push(`Location: ${locs.join('; ')}`);
  if (p.jobLocationType) lines.push(`Work arrangement: ${str(p.jobLocationType)}`);
  if (p.employmentType) lines.push(`Employment type: ${str(p.employmentType)}`);
  for (const [key, label] of [
    ['description', 'Description'],
    ['responsibilities', 'Responsibilities'],
    ['qualifications', 'Qualifications'],
    ['skills', 'Skills'],
    ['experienceRequirements', 'Experience requirements'],
    ['educationRequirements', 'Education requirements'],
  ] as const) {
    const v = p[key];
    const text = htmlToText(typeof v === 'object' && v !== null && !Array.isArray(v) ? str(v.description ?? v.name ?? '') : str(v));
    if (text) lines.push('', `${label}:`, text);
  }
  return { title, company, text: lines.join('\n').trim() };
}

export function extractListing(html: string, contentType: string): ExtractedListing {
  if (!/html|xml/i.test(contentType)) {
    return { title: '', company: '', text: html.slice(0, 40_000).trim(), method: 'text', loginWall: false };
  }
  const lc = html.toLowerCase();
  const postings: Record<string, Json>[] = [];
  // JSON-LD blocks: walk <script> tags forward, at most 50 of them, 500 KB each.
  let i = 0;
  for (let n = 0; n < 50; n++) {
    const at = lc.indexOf('<script', i);
    if (at < 0) break;
    const gt = lc.indexOf('>', at);
    if (gt < 0) break;
    const close = lc.indexOf('</script', gt);
    const end = close < 0 ? html.length : close;
    if (/type\s*=\s*["']?application\/ld\+json/.test(lc.slice(at, Math.min(gt, at + 600))) && end - gt < 500_000) {
      try {
        findJobPostings(JSON.parse(html.slice(gt + 1, end).trim()) as Json, postings);
      } catch {
        /* ignore malformed JSON-LD */
      }
    }
    if (close < 0) break;
    i = close + 8;
  }
  // Titles and meta tags live in the first part of a page.
  const head = html.slice(0, 200_000);
  const lcHead = lc.slice(0, 200_000);
  const titleText = elementContent(head, lcHead, 'title') ?? '';
  const pageTitle = decodeEntities(metaContent(head, lcHead, 'og:title') || titleText.slice(0, 500)).replace(/\s+/g, ' ').trim();
  const siteName = metaContent(head, lcHead, 'og:site_name');

  if (postings.length) {
    const job = jobFromJsonLd(postings[0]);
    if (job.text.length > 80) {
      return { title: job.title || pageTitle, company: job.company || siteName, text: job.text.slice(0, 40_000), method: 'jsonld', loginWall: false };
    }
  }

  const main = elementContent(html, lc, 'main') ?? elementContent(html, lc, 'article');
  let text = main ? htmlToText(main) : '';
  if (text.length < 400) text = htmlToText(removeElements(html, new Set(['nav', 'footer'])));
  const hasPassword = openingTags(html, lc, 'input', 2000).some((t) => /type\s*=\s*["']?password/i.test(t));
  const loginWall = hasPassword && text.length < 2500;
  return { title: pageTitle, company: siteName, text, method: 'html', loginWall };
}
