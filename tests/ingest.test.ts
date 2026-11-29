// Document ingestion: type detection, DOCX/PDF extraction in the sandbox,
// archive bombs, image limits and metadata stripping.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { zipSync, strToU8 } from 'fflate';
import { detectUpload, decodeText, cleanFilename, UploadRejected } from '../server/src/ingest/detect.ts';
import { parseDocument } from '../server/src/ingest/sandbox.ts';
import { wordXmlToText, ParseError } from '../server/src/ingest/parsers.ts';
import { imageDimensions, stripImageMetadata } from '../server/src/ingest/image.ts';
import { makeDocx, makePdf, makePng, makeJpegWithExif } from './fixtures.ts';

test('upload detection checks real content, not the file name', () => {
  assert.equal(detectUpload('cv.pdf', Buffer.from('%PDF-1.7\n...')).kind, 'pdf');
  assert.equal(detectUpload('notes.md', Buffer.from('# hi')).kind, 'markdown');
  assert.equal(detectUpload('shot.png', makePng(4, 4)).mime, 'image/png');
  const reject = (name: string, bytes: Buffer, code: string) =>
    assert.throws(
      () => detectUpload(name, bytes),
      (e: unknown) => e instanceof UploadRejected && e.code === code,
    );
  reject('resume.pdf', Buffer.from('MZ\x90\x00 this is a windows executable'), 'executable_rejected');
  reject('resume.docx', Buffer.from([0x7f, 0x45, 0x4c, 0x46, 1, 2, 3]), 'executable_rejected');
  reject('photo.pdf', makePng(4, 4), 'extension_mismatch');
  reject('script.exe', Buffer.from('hello'), 'unsupported_type');
  reject('evil.html', Buffer.from('<script>alert(1)</script>'), 'unsupported_type');
  reject('notes.txt', Buffer.from([0x41, 0x00, 0x42, 0x00, 0x43]), 'binary_text');
  reject('empty.txt', Buffer.alloc(0), 'empty_file');
  reject('cv.docx', Buffer.from('%PDF-1.4'), 'extension_mismatch');
});

test('filenames are sanitised for display and never used as paths', () => {
  assert.equal(cleanFilename('..%2F..%2Fetc%2Fpasswd'), 'passwd');
  assert.equal(cleanFilename('C:\\Users\\x\\evil<script>.txt'), 'evilscript.txt');
  assert.equal(cleanFilename('a\u202Etxt.exe'), 'atxt.exe');
});

test('text decoding handles UTF-8, BOMs, UTF-16 and legacy encodings', () => {
  assert.equal(decodeText(Buffer.from('\ufeffCafé', 'utf8')), 'Café');
  assert.equal(decodeText(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Hi', 'utf16le')])), 'Hi');
  assert.equal(decodeText(Buffer.from([0x43, 0x61, 0x66, 0xe9])), 'Café');
});

test('DOCX text is extracted in the sandboxed worker', async () => {
  const docx = await makeDocx(['Warehouse associate at Harbourline Logistics', 'Forklift licence 2023']);
  const r = await parseDocument('docx', docx, { isolate: true });
  assert.match(r.text, /Warehouse associate at Harbourline Logistics/);
  assert.match(r.text, /Forklift licence 2023/);
});

test('PDF text is extracted in the sandboxed worker', async () => {
  const pdf = await makePdf(['Barista at Kopi Corner Cafe', 'Diploma in Supply Chain Management']);
  const r = await parseDocument('pdf', pdf, { isolate: true });
  assert.match(r.text, /Barista at Kopi Corner Cafe/);
  assert.match(r.text, /Diploma in Supply Chain Management/);
});

test('damaged PDFs fail cleanly', async () => {
  await assert.rejects(parseDocument('pdf', Buffer.from('%PDF-1.7\n garbage garbage'), { isolate: true }), (e: unknown) => e instanceof ParseError);
});

test('PDF compression bombs are stopped by the memory watchdog', async () => {
  // A content stream that inflates ~300 MB of spaces from a few hundred KB.
  const deflate = zlib.createDeflate({ level: 9 });
  const chunks: Buffer[] = [];
  deflate.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise((r) => deflate.on('end', r));
  const block = Buffer.alloc(1024 * 1024, 0x20);
  block.write('BT /F1 12 Tf (hello) Tj ET\n', 0, 'latin1');
  for (let i = 0; i < 300; i++) if (!deflate.write(block)) await new Promise((r) => deflate.once('drain', r));
  deflate.end();
  await done;
  const stream = Buffer.concat(chunks);
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << >> >>'];
  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n', 'latin1')];
  let len = parts[0].length;
  const offsets: number[] = [];
  const push = (b: Buffer) => {
    parts.push(b);
    len += b.length;
  };
  objs.forEach((o, i) => {
    offsets.push(len);
    push(Buffer.from(`${i + 1} 0 obj\n${o}\nendobj\n`, 'latin1'));
  });
  offsets.push(len);
  push(Buffer.from(`4 0 obj\n<< /Length ${stream.length} /Filter /FlateDecode >>\nstream\n`, 'latin1'));
  push(stream);
  push(Buffer.from('\nendstream\nendobj\n', 'latin1'));
  const xref = len;
  push(Buffer.from(`xref\n0 5\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Root 1 0 R /Size 5 >>\nstartxref\n${xref}\n%%EOF\n`, 'latin1'));
  const pdf = Buffer.concat(parts);
  assert.ok(pdf.length < 2 * 1024 * 1024, 'the bomb is small on the wire');
  await assert.rejects(parseDocument('pdf', pdf, { isolate: true, maxRssGrowthMb: 96 }), (e: unknown) => e instanceof ParseError && e.code === 'parse_memory');
});

test('ZIP bombs disguised as DOCX are refused', async () => {
  const bomb = zipSync({ '[Content_Types].xml': strToU8('<Types/>'), 'word/document.xml': new Uint8Array(70 * 1024 * 1024) }, { level: 9 });
  assert.ok(bomb.length < 1024 * 1024, 'the bomb is small on the wire');
  await assert.rejects(parseDocument('docx', Buffer.from(bomb), { isolate: true }), (e: unknown) => e instanceof ParseError && e.code === 'zip_bomb');
});

test('macro-enabled and path-traversal archives are refused', async () => {
  const macro = zipSync({ 'word/document.xml': strToU8('<w:document/>'), 'word/vbaProject.bin': strToU8('macro') });
  await assert.rejects(parseDocument('docx', Buffer.from(macro), { isolate: false }), (e: unknown) => e instanceof ParseError && e.code === 'macro_rejected');
  const trav = zipSync({ 'word/document.xml': strToU8('<w:document/>'), '../../evil.txt': strToU8('x') });
  await assert.rejects(parseDocument('docx', Buffer.from(trav), { isolate: false }), (e: unknown) => e instanceof ParseError && e.code === 'bad_docx');
});

test('XML with DTDs (XXE, billion laughs) is refused', () => {
  const xxe = '<?xml version="1.0"?><!DOCTYPE d [<!ENTITY x SYSTEM "file:///etc/passwd">]><w:document><w:t>&x;</w:t></w:document>';
  assert.throws(() => wordXmlToText(xxe), (e: unknown) => e instanceof ParseError && e.code === 'xml_doctype');
  assert.equal(wordXmlToText('<w:p><w:r><w:t>A &amp; B</w:t></w:r></w:p><w:p><w:t>Next</w:t></w:p>'), 'A & B\nNext');
});

test('image dimension limits stop decompression bombs', () => {
  assert.deepEqual(imageDimensions(makePng(64, 32), 'image/png'), { width: 64, height: 32 });
  assert.throws(
    () => imageDimensions(makePng(20000, 20000), 'image/png'),
    (e: unknown) => e instanceof UploadRejected && e.code === 'image_too_large',
  );
  assert.deepEqual(imageDimensions(makeJpegWithExif('x'), 'image/jpeg'), { width: 64, height: 32 });
});

test('image metadata (EXIF/GPS, comments) is stripped', () => {
  const png = makePng(8, 8, 'LAT 1.3521 LON 103.8198');
  const cleanPng = stripImageMetadata(png, 'image/png');
  assert.ok(png.includes('103.8198'));
  assert.ok(!cleanPng.includes('103.8198'));
  assert.ok(cleanPng.includes('IDAT'));
  const jpg = makeJpegWithExif('SERIAL-ABC-123');
  const cleanJpg = stripImageMetadata(jpg, 'image/jpeg');
  assert.ok(!cleanJpg.includes('SERIAL-ABC-123'));
  assert.equal(cleanJpg[0], 0xff);
  assert.ok(cleanJpg.includes(Buffer.from([0xff, 0xc0])), 'frame header is kept');
});
