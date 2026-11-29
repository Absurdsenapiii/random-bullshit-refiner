// Identify uploads by their actual bytes, not by what they claim to be.
// Only an allowlist of document and image types is accepted, and the file
// extension must agree with the detected content.

import type { SourceKind } from '../../../shared/types.ts';

export class UploadRejected extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status = 415) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const EXT_KIND: Record<string, SourceKind> = {
  pdf: 'pdf',
  docx: 'docx',
  txt: 'text',
  text: 'text',
  md: 'markdown',
  markdown: 'markdown',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  webp: 'image',
};

export interface Detected {
  kind: SourceKind;
  mime: string;
}

function startsWith(buf: Buffer, sig: number[], offset = 0): boolean {
  if (buf.length < offset + sig.length) return false;
  return sig.every((b, i) => buf[offset + i] === b);
}

/** Sanitise a client-supplied filename for display only. It is never used as a path. */
export function cleanFilename(raw: string): string {
  let name = String(raw ?? '');
  try {
    name = decodeURIComponent(name);
  } catch {
    /* keep raw */
  }
  name = name.split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  name = name.replace(/[\u0000-\u001F\u007F<>:"|?*‪-‮⁦-⁩]/g, '').trim();
  if (name.length > 120) name = name.slice(0, 120);
  return name || 'upload';
}

export function detectUpload(filename: string, bytes: Buffer): Detected {
  if (bytes.length === 0) throw new UploadRejected('empty_file', 'That file is empty.', 400);
  const ext = (filename.split('.').pop() ?? '').toLowerCase();

  // Executables and archives are refused outright, whatever they are called.
  if (startsWith(bytes, [0x4d, 0x5a]) || startsWith(bytes, [0x7f, 0x45, 0x4c, 0x46]) || startsWith(bytes, [0xcf, 0xfa, 0xed, 0xfe]) || startsWith(bytes, [0xca, 0xfe, 0xba, 0xbe])) {
    throw new UploadRejected('executable_rejected', 'Executable files are not accepted.');
  }

  const expected = EXT_KIND[ext];
  if (!expected) {
    throw new UploadRejected('unsupported_type', 'Supported files: PDF, DOCX, TXT, Markdown, PNG, JPEG and WebP.');
  }

  let detected: Detected | null = null;
  const head = bytes.subarray(0, 1024).toString('latin1');
  if (head.includes('%PDF-')) detected = { kind: 'pdf', mime: 'application/pdf' };
  else if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) detected = { kind: 'docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
  else if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) detected = { kind: 'image', mime: 'image/png' };
  else if (startsWith(bytes, [0xff, 0xd8, 0xff])) detected = { kind: 'image', mime: 'image/jpeg' };
  else if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) detected = { kind: 'image', mime: 'image/webp' };
  else if (expected === 'text' || expected === 'markdown') {
    if (looksBinary(bytes)) throw new UploadRejected('binary_text', 'That file is not plain text.');
    detected = { kind: expected, mime: expected === 'markdown' ? 'text/markdown' : 'text/plain' };
  }

  if (!detected) throw new UploadRejected('unrecognised_content', 'RBR could not recognise the contents of that file.');
  if (detected.kind !== expected) {
    throw new UploadRejected('extension_mismatch', `That file is named .${ext} but its contents are ${detected.kind.toUpperCase()}. Rename it or export it again.`);
  }
  if (detected.mime === 'image/png' && ext !== 'png') throw new UploadRejected('extension_mismatch', 'That image is a PNG but is named differently.');
  if (detected.mime === 'image/jpeg' && ext !== 'jpg' && ext !== 'jpeg') throw new UploadRejected('extension_mismatch', 'That image is a JPEG but is named differently.');
  if (detected.mime === 'image/webp' && ext !== 'webp') throw new UploadRejected('extension_mismatch', 'That image is a WebP but is named differently.');
  return detected;
}

function looksBinary(bytes: Buffer): boolean {
  const sample = bytes.subarray(0, 8192);
  // UTF-16 with BOM is text even though it contains NULs.
  if (startsWith(sample, [0xff, 0xfe]) || startsWith(sample, [0xfe, 0xff])) return false;
  let control = 0;
  for (const b of sample) {
    if (b === 0) return true;
    if (b < 9 || (b > 13 && b < 32)) control++;
  }
  return control > sample.length * 0.05;
}

/** Decode a text upload: UTF-8 (with or without BOM), UTF-16 with BOM, else Windows-1252. */
export function decodeText(bytes: Buffer): string {
  if (startsWith(bytes, [0xef, 0xbb, 0xbf])) return new TextDecoder('utf-8').decode(bytes.subarray(3));
  if (startsWith(bytes, [0xff, 0xfe])) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (startsWith(bytes, [0xfe, 0xff])) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}
