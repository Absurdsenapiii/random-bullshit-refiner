// "doclite": the tiny, predictable markup RBR uses for document sections.
// It is deliberately smaller than Markdown so that every exporter (preview, PDF,
// DOCX, Markdown, plain text) renders it the same way and nothing in it can
// execute or load anything.
//
//   # Name                     -> name line (header only)
//   ### Title, Organisation    -> entry title
//   *Mar 2021 to Present | Singapore*  -> meta line (whole line wrapped in single *)
//   - bullet                   -> bullet ("• " and "* " also accepted)
//   **bold**                   -> inline bold
//   blank line                 -> paragraph break

export type DocBlock =
  | { type: 'name'; text: string }
  | { type: 'entry'; text: string }
  | { type: 'meta'; text: string }
  | { type: 'bullets'; items: string[] }
  | { type: 'paragraph'; text: string };

export interface InlineSpan {
  text: string;
  bold: boolean;
}

const BULLET_RE = /^\s*(?:[-•*]|\d+[.)])\s+(.*)$/;
const META_RE = /^\*(?!\*)(.+?)\*$/;

export function parseDoclite(content: string): DocBlock[] {
  const blocks: DocBlock[] = [];
  const lines = String(content ?? '').replace(/\r\n?/g, '\n').split('\n');
  let para: string[] = [];
  let bullets: string[] = [];

  const flushPara = () => {
    if (para.length) blocks.push({ type: 'paragraph', text: para.join(' ').replace(/\s+/g, ' ').trim() });
    para = [];
  };
  const flushBullets = () => {
    if (bullets.length) blocks.push({ type: 'bullets', items: bullets });
    bullets = [];
  };

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      flushPara();
      flushBullets();
      continue;
    }
    if (line.startsWith('# ')) {
      flushPara();
      flushBullets();
      blocks.push({ type: 'name', text: line.slice(2).trim() });
      continue;
    }
    if (/^#{2,4}\s/.test(line)) {
      flushPara();
      flushBullets();
      blocks.push({ type: 'entry', text: line.replace(/^#{2,4}\s+/, '').trim() });
      continue;
    }
    const meta = META_RE.exec(line);
    if (meta && !line.startsWith('* ')) {
      flushPara();
      flushBullets();
      blocks.push({ type: 'meta', text: meta[1].trim() });
      continue;
    }
    const bullet = BULLET_RE.exec(line);
    if (bullet) {
      flushPara();
      bullets.push(bullet[1].trim());
      continue;
    }
    flushBullets();
    para.push(line);
  }
  flushPara();
  flushBullets();
  return blocks;
}

/** Split text into bold / regular spans. Unbalanced markers are kept as text. */
export function inlineSpans(text: string): InlineSpan[] {
  const spans: InlineSpan[] = [];
  const re = /\*\*(.+?)\*\*/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) spans.push({ text: text.slice(last, m.index), bold: false });
    spans.push({ text: m[1], bold: true });
    last = m.index + m[0].length;
  }
  if (last < text.length) spans.push({ text: text.slice(last), bold: false });
  return spans.length ? spans : [{ text: '', bold: false }];
}

export function stripInline(text: string): string {
  return text.replace(/\*\*(.+?)\*\*/g, '$1');
}

/** Plain text rendering of a section's content. */
export function docliteToText(content: string): string {
  const out: string[] = [];
  for (const b of parseDoclite(content)) {
    switch (b.type) {
      case 'name':
        out.push(stripInline(b.text).toUpperCase());
        break;
      case 'entry':
        out.push(stripInline(b.text));
        break;
      case 'meta':
        out.push(stripInline(b.text));
        break;
      case 'bullets':
        for (const i of b.items) out.push(`  - ${stripInline(i)}`);
        break;
      case 'paragraph':
        out.push(stripInline(b.text));
        break;
    }
    if (b.type === 'bullets' || b.type === 'paragraph') out.push('');
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Markdown rendering of a section's content (standard Markdown, safe to paste anywhere). */
export function docliteToMarkdown(content: string): string {
  const out: string[] = [];
  for (const b of parseDoclite(content)) {
    switch (b.type) {
      case 'name':
        out.push(`# ${escapeMd(b.text)}`, '');
        break;
      case 'entry':
        out.push(`### ${escapeMd(b.text)}`);
        break;
      case 'meta':
        out.push(`*${escapeMd(stripInline(b.text))}*`, '');
        break;
      case 'bullets':
        for (const i of b.items) out.push(`- ${escapeMd(i)}`);
        out.push('');
        break;
      case 'paragraph':
        out.push(escapeMd(b.text), '');
        break;
    }
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// Neutralise characters that would turn user text into links, images or HTML
// when the Markdown is rendered by another tool. Bold markers are preserved.
export function escapeMd(text: string): string {
  return text.replace(/[\\[\]<>]/g, (c) => (c === '<' ? '&lt;' : c === '>' ? '&gt;' : `\\${c}`));
}
