// Image hygiene without native dependencies:
//  - read dimensions from the file header and refuse decompression bombs
//  - strip metadata (EXIF GPS, camera serials, XMP, comments) before the image
//    is OCR'd locally or, with permission, sent to a vision model

import { UploadRejected } from './detect.ts';

export const MAX_PIXELS = 40_000_000;
export const MAX_SIDE = 12_000;

export interface ImageInfo {
  width: number;
  height: number;
}

export function imageDimensions(bytes: Buffer, mime: string): ImageInfo {
  let info: ImageInfo | null = null;
  if (mime === 'image/png') {
    if (bytes.length >= 24 && bytes.toString('latin1', 12, 16) === 'IHDR') {
      info = { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
    }
  } else if (mime === 'image/jpeg') {
    info = jpegDimensions(bytes);
  } else if (mime === 'image/webp') {
    info = webpDimensions(bytes);
  }
  if (!info || !info.width || !info.height) throw new UploadRejected('bad_image', 'That image appears to be damaged or truncated.', 400);
  if (info.width > MAX_SIDE || info.height > MAX_SIDE || info.width * info.height > MAX_PIXELS) {
    throw new UploadRejected('image_too_large', `That image is ${info.width}×${info.height}. The limit is ${MAX_PIXELS / 1_000_000} megapixels.`, 413);
  }
  return info;
}

function jpegDimensions(b: Buffer): ImageInfo | null {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = b[i + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    if (marker === 0xff) {
      i++;
      continue;
    }
    const len = b.readUInt16BE(i + 2);
    // SOF0..SOF15 except DHT (C4), JPG (C8), DAC (CC)
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
    }
    if (len < 2) return null;
    i += 2 + len;
  }
  return null;
}

function webpDimensions(b: Buffer): ImageInfo | null {
  const chunk = b.toString('latin1', 12, 16);
  if (chunk === 'VP8X' && b.length >= 30) {
    return { width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
  }
  if (chunk === 'VP8 ' && b.length >= 30) {
    return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
  }
  if (chunk === 'VP8L' && b.length >= 25) {
    const bits = b.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  return null;
}

const PNG_KEEP = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'sBIT', 'pHYs', 'bKGD']);

/** Remove metadata. Returns a new buffer; the pixel data is untouched. */
export function stripImageMetadata(bytes: Buffer, mime: string): Buffer {
  try {
    if (mime === 'image/png') return stripPng(bytes);
    if (mime === 'image/jpeg') return stripJpeg(bytes);
    if (mime === 'image/webp') return stripWebp(bytes);
  } catch {
    throw new UploadRejected('bad_image', 'That image appears to be damaged and could not be cleaned.', 400);
  }
  return bytes;
}

function stripPng(b: Buffer): Buffer {
  const parts: Buffer[] = [b.subarray(0, 8)];
  let i = 8;
  while (i + 12 <= b.length) {
    const len = b.readUInt32BE(i);
    const type = b.toString('latin1', i + 4, i + 8);
    const end = i + 12 + len;
    if (end > b.length) throw new Error('truncated');
    if (PNG_KEEP.has(type)) parts.push(b.subarray(i, end));
    i = end;
    if (type === 'IEND') break;
  }
  return Buffer.concat(parts);
}

function stripJpeg(b: Buffer): Buffer {
  const parts: Buffer[] = [b.subarray(0, 2)];
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) throw new Error('bad marker');
    const marker = b[i + 1];
    if (marker === 0xda) {
      parts.push(b.subarray(i)); // start of scan: copy the rest verbatim
      return Buffer.concat(parts);
    }
    if (marker === 0xff) {
      i++;
      continue;
    }
    const len = b.readUInt16BE(i + 2);
    const end = i + 2 + len;
    if (end > b.length) throw new Error('truncated');
    const drop = marker === 0xe1 /* EXIF, XMP */ || marker === 0xed /* IPTC */ || marker === 0xfe /* comment */ || (marker >= 0xe3 && marker <= 0xec) || marker === 0xef;
    if (!drop) parts.push(b.subarray(i, end));
    i = end;
  }
  throw new Error('no image data');
}

function stripWebp(b: Buffer): Buffer {
  const parts: Buffer[] = [];
  let i = 12;
  while (i + 8 <= b.length) {
    const type = b.toString('latin1', i, i + 4);
    const len = b.readUInt32LE(i + 4);
    const end = i + 8 + len + (len % 2);
    if (i + 8 + len > b.length) throw new Error('truncated');
    if (type !== 'EXIF' && type !== 'XMP ') {
      const chunk = Buffer.from(b.subarray(i, Math.min(end, b.length)));
      if (type === 'VP8X' && chunk.length > 8) chunk[8] &= ~0x0c; // clear EXIF + XMP flags
      parts.push(chunk);
    }
    i = end;
  }
  const body = Buffer.concat(parts);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(body.length + 4, 4);
  header.write('WEBP', 8, 'latin1');
  return Buffer.concat([header, body]);
}
