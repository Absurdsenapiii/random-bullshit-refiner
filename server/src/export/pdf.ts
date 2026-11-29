// PDF export with PDFKit. Real, selectable text in a single column so that
// applicant tracking systems can parse it. No images, no tables, no columns.

import PDFDocument from 'pdfkit';
import { parseDoclite, inlineSpans } from '../../../shared/doclite.ts';
import type { GeneratedDocument, FormatStyle } from '../../../shared/types.ts';
import { findFonts, toWinAnsi } from './fonts.ts';
import type { FontSet } from './fonts.ts';
import type { Config } from '../config.ts';
import { APP_VERSION } from '../config.ts';

interface Theme {
  family: 'sans' | 'serif';
  body: number;
  small: number;
  heading: number;
  name: number;
  margin: number;
  gap: number;
  accent: string;
  text: string;
  muted: string;
  rule: string;
  centerHeader: boolean;
  upperHeadings: boolean;
}

const THEMES: Record<FormatStyle, Theme> = {
  classic: { family: 'serif', body: 10.5, small: 9.5, heading: 11.5, name: 20, margin: 54, gap: 1, accent: '#111111', text: '#111111', muted: '#444444', rule: '#888888', centerHeader: true, upperHeadings: true },
  modern: { family: 'sans', body: 10, small: 9, heading: 11, name: 22, margin: 50, gap: 1, accent: '#5b3aa8', text: '#1a1a1a', muted: '#555555', rule: '#5b3aa8', centerHeader: false, upperHeadings: false },
  compact: { family: 'sans', body: 9.5, small: 8.5, heading: 10.5, name: 17, margin: 40, gap: 0.6, accent: '#111111', text: '#111111', muted: '#444444', rule: '#999999', centerHeader: false, upperHeadings: true },
};

export interface PdfResult {
  buffer: Buffer;
  lostCharacters: number;
}

export function renderPdf(doc: GeneratedDocument, style: FormatStyle, paper: 'a4' | 'letter', config: Pick<Config, 'pdfFonts'>): Promise<PdfResult> {
  const theme = THEMES[style];
  const fonts: FontSet = findFonts(theme.family, config);
  let lost = 0;
  const T = (s: string) => {
    if (fonts.embedded) return s;
    const r = toWinAnsi(s);
    lost += r.lost;
    return r.text;
  };

  const pdf = new PDFDocument({
    size: paper === 'letter' ? 'LETTER' : 'A4',
    margins: { top: theme.margin, bottom: theme.margin, left: theme.margin, right: theme.margin },
    info: { Title: doc.title, Creator: `Random Bullshit Refiner ${APP_VERSION}`, Producer: 'Random Bullshit Refiner' },
    autoFirstPage: true,
    bufferPages: false,
  });
  pdf.registerFont('R', fonts.regular);
  pdf.registerFont('B', fonts.bold);
  pdf.registerFont('I', fonts.italic);

  const left = pdf.page.margins.left;
  const width = pdf.page.width - pdf.page.margins.left - pdf.page.margins.right;
  const bottom = () => pdf.page.height - pdf.page.margins.bottom;
  const ensure = (h: number) => {
    if (pdf.y + h > bottom()) pdf.addPage();
  };

  const rich = (text: string, x: number, w: number, size: number, color: string, align: 'left' | 'center' | 'justify' = 'left', baseFont: 'R' | 'I' = 'R') => {
    const spans = inlineSpans(T(text));
    pdf.fillColor(color).fontSize(size);
    spans.forEach((sp, i) => {
      pdf.font(sp.bold ? 'B' : baseFont);
      const opts = { width: w, align, continued: i < spans.length - 1, lineGap: 1.5 };
      if (i === 0) pdf.text(sp.text, x, pdf.y, opts);
      else pdf.text(sp.text, opts);
    });
  };

  const done = new Promise<PdfResult>((resolve, reject) => {
    const chunks: Buffer[] = [];
    pdf.on('data', (c: Buffer) => chunks.push(c));
    pdf.on('end', () => resolve({ buffer: Buffer.concat(chunks), lostCharacters: lost }));
    pdf.on('error', reject);
  });

  const isLetter = doc.kind === 'cover_letter';
  for (const section of doc.sections) {
    const header = section.kind === 'header';
    if (section.heading) {
      ensure(40);
      pdf.moveDown(0.6 * theme.gap + 0.3);
      const heading = theme.upperHeadings ? section.heading.toUpperCase() : section.heading;
      pdf.font('B').fontSize(theme.heading).fillColor(theme.accent).text(T(heading), left, pdf.y, { width, characterSpacing: theme.upperHeadings ? 0.6 : 0 });
      const y = pdf.y + 1.5;
      pdf.moveTo(left, y).lineTo(left + width, y).lineWidth(0.6).strokeColor(theme.rule).stroke();
      pdf.y = y + 4;
    }
    for (const block of parseDoclite(section.content)) {
      switch (block.type) {
        case 'name':
          pdf.font('B').fontSize(theme.name).fillColor(theme.accent).text(T(block.text), left, pdf.y, { width, align: theme.centerHeader && !isLetter ? 'center' : 'left' });
          pdf.moveDown(0.15);
          break;
        case 'entry':
          ensure(36);
          pdf.moveDown(0.35 * theme.gap);
          rich(`**${block.text.replace(/\*\*/g, '')}**`, left, width, theme.body + 0.5, theme.text);
          break;
        case 'meta':
          rich(block.text, left, width, theme.small, theme.muted, 'left', 'I');
          pdf.moveDown(0.15);
          break;
        case 'bullets':
          for (const item of block.items) {
            ensure(16);
            const y = pdf.y;
            pdf.font('R').fontSize(theme.body).fillColor(theme.text).text('•', left + 4, y, { width: 10, lineBreak: false });
            pdf.y = y;
            rich(item, left + 16, width - 16, theme.body, theme.text);
            pdf.moveDown(0.12 * theme.gap);
          }
          pdf.moveDown(0.15);
          break;
        case 'paragraph':
          ensure(16);
          if (header) {
            rich(block.text, left, width, theme.small, theme.muted, theme.centerHeader && !isLetter ? 'center' : 'left');
            pdf.moveDown(0.2);
          } else {
            rich(block.text, left, width, theme.body, theme.text, isLetter ? 'left' : 'left');
            pdf.moveDown(isLetter ? 0.8 : 0.35 * theme.gap);
          }
          break;
      }
    }
    if (header && isLetter) pdf.moveDown(0.8);
  }
  pdf.end();
  return done;
}
