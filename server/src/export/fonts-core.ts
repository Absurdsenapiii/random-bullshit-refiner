// Font types and the WinAnsi fallback, shared by the server and the browser
// demo (no Node.js imports here).

export interface FontSet {
  regular: string;
  bold: string;
  italic: string;
  embedded: boolean;
}

/** The PDF standard fonts every reader has (Latin characters only). */
export const STANDARD: Record<'sans' | 'serif', FontSet> = {
  sans: { regular: 'Helvetica', bold: 'Helvetica-Bold', italic: 'Helvetica-Oblique', embedded: false },
  serif: { regular: 'Times-Roman', bold: 'Times-Bold', italic: 'Times-Italic', embedded: false },
};

// Characters the standard PDF fonts (WinAnsiEncoding) can show.
const WIN_ANSI_EXTRA = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ';

export function toWinAnsi(text: string): { text: string; lost: number } {
  let lost = 0;
  let out = '';
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if ((cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff) || WIN_ANSI_EXTRA.includes(ch) || ch === '\n') {
      out += ch;
      continue;
    }
    const stripped = ch.normalize('NFKD').replace(/[̀-ͯ]/g, '');
    if (stripped && [...stripped].every((c) => c.charCodeAt(0) < 0x7f)) out += stripped;
    else if (ch === '‐' || ch === '‑' || ch === '−') out += '-';
    else {
      out += '?';
      lost++;
    }
  }
  return { text: out, lost };
}
