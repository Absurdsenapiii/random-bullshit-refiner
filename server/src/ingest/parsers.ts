// Text extraction for PDF and DOCX. These functions run inside a worker thread
// with a memory cap and a timeout (see sandbox.ts), because document parsers
// are the most exposed code in RBR.

import { unzipSync } from 'fflate';

export interface ParseLimits {
  maxChars: number;
  maxPages: number;
  maxZipEntries: number;
  maxUncompressedBytes: number;
}

export const DEFAULT_LIMITS: ParseLimits = {
  maxChars: 200_000,
  maxPages: 40,
  maxZipEntries: 2_000,
  maxUncompressedBytes: 60 * 1024 * 1024,
};

export interface ParseResult {
  text: string;
  warnings: string[];
}

export class ParseError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

// ---------------------------------------------------------------- DOCX

export function extractDocx(bytes: Uint8Array, limits: ParseLimits = DEFAULT_LIMITS): ParseResult {
  const warnings: string[] = [];
  let entries = 0;
  let declared = 0;
  let macro = false;
  let traversal = false;
  const wanted = (name: string) => name === 'word/document.xml' || /^word\/(header|footnotes|endnotes)\d*\.xml$/.test(name);

  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, {
      filter: (f) => {
        entries++;
        declared += f.originalSize;
        if (/vbaProject\.bin$|vbaData\.xml$/i.test(f.name)) macro = true;
        if (f.name.includes('..') || f.name.startsWith('/') || /^[a-zA-Z]:/.test(f.name) || f.name.includes('\\')) traversal = true;
        if (entries > limits.maxZipEntries) throw new ParseError('zip_entries', 'too many entries');
        if (declared > limits.maxUncompressedBytes) throw new ParseError('zip_bomb', 'uncompressed size too large');
        return wanted(f.name);
      },
    });
  } catch (e) {
    if (e instanceof ParseError) {
      throw new ParseError(e.code, 'That DOCX expands to an unreasonable size or contains too many parts, so RBR refused to open it.');
    }
    throw new ParseError('bad_docx', 'That DOCX file is damaged or is not a real Word document.');
  }
  if (macro) throw new ParseError('macro_rejected', 'Macro-enabled documents are not accepted. Save it as a normal .docx and try again.');
  if (traversal) throw new ParseError('bad_docx', 'That DOCX contains malformed internal paths, so RBR refused to open it.');
  let actual = 0;
  for (const v of Object.values(files)) actual += v.length;
  if (actual > limits.maxUncompressedBytes) throw new ParseError('zip_bomb', 'That DOCX expands to an unreasonable size.');

  const main = files['word/document.xml'];
  if (!main) throw new ParseError('bad_docx', 'That file is a ZIP archive but not a Word document.');

  const decoder = new TextDecoder('utf-8');
  const parts: string[] = [];
  const headers = Object.keys(files).filter((n) => /^word\/header\d*\.xml$/.test(n)).sort();
  for (const h of headers) {
    const t = wordXmlToText(decoder.decode(files[h])).trim();
    if (t) parts.push(t);
  }
  parts.push(wordXmlToText(decoder.decode(main)));
  for (const n of ['word/footnotes.xml', 'word/endnotes.xml']) {
    if (files[n]) {
      const t = wordXmlToText(decoder.decode(files[n])).trim();
      if (t) parts.push(t);
    }
  }
  let text = parts.join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
  if (text.length > limits.maxChars) {
    text = text.slice(0, limits.maxChars);
    warnings.push(`Only the first ${limits.maxChars.toLocaleString('en')} characters were kept.`);
  }
  return { text, warnings };
}

const XML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeXmlEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_m, e: string) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' ? Number.parseInt(e.slice(2), 16) : Number.parseInt(e.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    }
    return XML_ENTITIES[e] ?? '';
  });
}

/**
 * Extract text from WordprocessingML with a tokenizer rather than a full XML
 * parser: no DTDs, no external entities, no entity expansion (XXE-proof).
 */
export function wordXmlToText(xml: string): string {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new ParseError('xml_doctype', 'That document contains a DTD, which Word documents never need. RBR refused to open it.');
  const out: string[] = [];
  const tagRe = /<(\/?)([A-Za-z_][\w.-]*:)?([A-Za-z_][\w.-]*)([^>]*)>|([^<]+)/g;
  let inText = false;
  let listPara = false;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(xml))) {
    if (m[5] !== undefined) {
      if (inText) out.push(decodeXmlEntities(m[5]));
      continue;
    }
    const closing = m[1] === '/';
    const local = m[3];
    const selfClosing = m[4].endsWith('/');
    switch (local) {
      case 't':
        inText = !closing && !selfClosing;
        break;
      case 'p':
        if (closing) {
          out.push('\n');
          listPara = false;
        } else if (!selfClosing) {
          listPara = false;
        }
        break;
      case 'numPr':
        if (!closing && !listPara) {
          listPara = true;
          out.push('- ');
        }
        break;
      case 'tab':
        if (!closing) out.push('\t');
        break;
      case 'br':
      case 'cr':
        if (!closing) out.push('\n');
        break;
      case 'tc':
        if (closing) out.push('\t');
        break;
      default:
        break;
    }
  }
  return out
    .join('')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ---------------------------------------------------------------- PDF

interface PdfTextItem {
  str?: string;
  hasEOL?: boolean;
  transform?: number[];
}

export async function extractPdf(bytes: Uint8Array, limits: ParseLimits = DEFAULT_LIMITS): Promise<ParseResult> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const warnings: string[] = [];
  // pdf.js 6 no longer evaluates code from fonts at all (the old isEvalSupported
  // switch is gone); XFA forms and font loading stay disabled.
  const task = pdfjs.getDocument({
    data: bytes,
    disableFontFace: true,
    useSystemFonts: false,
    disableAutoFetch: true,
    disableStream: true,
    enableXfa: false,
    stopAtErrors: false,
    verbosity: 0,
  });
  let doc;
  try {
    doc = await task.promise;
  } catch (e) {
    await task.destroy().catch(() => undefined);
    const name = (e as { name?: string })?.name ?? '';
    if (name === 'PasswordException') throw new ParseError('pdf_encrypted', 'That PDF is password-protected. Remove the password and upload it again.');
    throw new ParseError('bad_pdf', 'That PDF is damaged or could not be read.');
  }
  try {
    const pages = Math.min(doc.numPages, limits.maxPages);
    if (doc.numPages > limits.maxPages) warnings.push(`Only the first ${limits.maxPages} of ${doc.numPages} pages were read.`);
    const chunks: string[] = [];
    let total = 0;
    for (let p = 1; p <= pages; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      let lastY: number | null = null;
      const line: string[] = [];
      for (const raw of content.items as PdfTextItem[]) {
        if (typeof raw.str !== 'string') continue;
        const y = raw.transform?.[5] ?? null;
        if (lastY !== null && y !== null && Math.abs(y - lastY) > 2 && line.length && !line[line.length - 1].endsWith('\n')) line.push('\n');
        line.push(raw.str);
        if (raw.hasEOL) line.push('\n');
        if (y !== null) lastY = y;
      }
      const pageText = line.join('').replace(/[ \t]+\n/g, '\n').trim();
      chunks.push(pageText);
      total += pageText.length;
      page.cleanup();
      if (total > limits.maxChars) {
        warnings.push(`Only the first ${limits.maxChars.toLocaleString('en')} characters were kept.`);
        break;
      }
    }
    const text = chunks.join('\n\n').slice(0, limits.maxChars).trim();
    if (!text) warnings.push('This PDF has no text layer (it is probably a scan). Export the pages as PNG or JPEG images and upload those for OCR.');
    return { text, warnings };
  } finally {
    await task.destroy().catch(() => undefined);
  }
}
