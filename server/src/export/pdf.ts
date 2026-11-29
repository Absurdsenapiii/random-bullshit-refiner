// Server-side PDF export: Node PDFKit with TrueType fonts found on this machine
// (falls back to the PDF standard fonts). Layout lives in pdf-render.ts.

import PDFDocument from 'pdfkit';
import type { GeneratedDocument, FormatStyle } from '../../../shared/types.ts';
import { findFonts } from './fonts.ts';
import { renderPdfWith, themeFamily } from './pdf-render.ts';
import type { Config } from '../config.ts';

export interface PdfResult {
  buffer: Buffer;
  lostCharacters: number;
}

export async function renderPdf(doc: GeneratedDocument, style: FormatStyle, paper: 'a4' | 'letter', config: Pick<Config, 'pdfFonts'>): Promise<PdfResult> {
  const r = await renderPdfWith(PDFDocument, findFonts(themeFamily(style), config), doc, style, paper);
  return { buffer: Buffer.from(r.bytes), lostCharacters: r.lostCharacters };
}
