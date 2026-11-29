// Find TrueType fonts already installed on this machine so PDFs can contain
// any Unicode text. Nothing is downloaded. Falls back to the PDF standard
// fonts (Latin characters only) when no system font is found.

import { existsSync, statSync } from 'node:fs';
import { platform } from 'node:os';
import type { Config } from '../config.ts';
import { STANDARD } from './fonts-core.ts';
import type { FontSet } from './fonts-core.ts';

export type { FontSet } from './fonts-core.ts';
export { toWinAnsi } from './fonts-core.ts';

const CANDIDATES: Record<string, Record<'sans' | 'serif', [string, string, string][]>> = {
  win32: {
    sans: [['C:\\Windows\\Fonts\\arial.ttf', 'C:\\Windows\\Fonts\\arialbd.ttf', 'C:\\Windows\\Fonts\\ariali.ttf']],
    serif: [
      ['C:\\Windows\\Fonts\\georgia.ttf', 'C:\\Windows\\Fonts\\georgiab.ttf', 'C:\\Windows\\Fonts\\georgiai.ttf'],
      ['C:\\Windows\\Fonts\\times.ttf', 'C:\\Windows\\Fonts\\timesbd.ttf', 'C:\\Windows\\Fonts\\timesi.ttf'],
    ],
  },
  darwin: {
    sans: [['/System/Library/Fonts/Supplemental/Arial.ttf', '/System/Library/Fonts/Supplemental/Arial Bold.ttf', '/System/Library/Fonts/Supplemental/Arial Italic.ttf']],
    serif: [['/System/Library/Fonts/Supplemental/Georgia.ttf', '/System/Library/Fonts/Supplemental/Georgia Bold.ttf', '/System/Library/Fonts/Supplemental/Georgia Italic.ttf']],
  },
  linux: {
    sans: [
      ['/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Oblique.ttf'],
      ['/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf', '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf', '/usr/share/fonts/truetype/liberation/LiberationSans-Italic.ttf'],
      ['/usr/share/fonts/TTF/DejaVuSans.ttf', '/usr/share/fonts/TTF/DejaVuSans-Bold.ttf', '/usr/share/fonts/TTF/DejaVuSans-Oblique.ttf'],
    ],
    serif: [
      ['/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSerif-Italic.ttf'],
      ['/usr/share/fonts/truetype/liberation/LiberationSerif-Regular.ttf', '/usr/share/fonts/truetype/liberation/LiberationSerif-Bold.ttf', '/usr/share/fonts/truetype/liberation/LiberationSerif-Italic.ttf'],
    ],
  },
};

function usable(p: string | undefined): p is string {
  if (!p || !/\.(ttf|otf)$/i.test(p)) return false;
  try {
    const st = statSync(p);
    return st.isFile() && st.size > 1000 && st.size < 40 * 1024 * 1024;
  } catch {
    return false;
  }
}

const cache = new Map<string, FontSet>();

export function findFonts(family: 'sans' | 'serif', config: Pick<Config, 'pdfFonts'>): FontSet {
  const key = `${family}|${config.pdfFonts.regular ?? ''}`;
  const hit = cache.get(key);
  if (hit) return hit;
  let result: FontSet = STANDARD[family];
  const o = config.pdfFonts;
  if (usable(o.regular)) {
    result = { regular: o.regular, bold: usable(o.bold) ? o.bold : o.regular, italic: usable(o.italic) ? o.italic : o.regular, embedded: true };
  } else {
    const list = CANDIDATES[platform()]?.[family] ?? CANDIDATES.linux[family];
    for (const [r, b, i] of list) {
      if (usable(r) && existsSync(r)) {
        result = { regular: r, bold: usable(b) ? b : r, italic: usable(i) ? i : r, embedded: true };
        break;
      }
    }
  }
  cache.set(key, result);
  return result;
}
