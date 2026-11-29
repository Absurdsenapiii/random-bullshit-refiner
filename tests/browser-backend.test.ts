// The static demo site's in-browser backend (client/src/browser/backend.ts),
// exercised through the same /api contract the interface uses. Image OCR and
// PDF reading/writing need a real browser and are checked on the live site.

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { unzipSync, strFromU8 } from 'fflate';
import { makeDocx, makePng } from './fixtures.ts';

(globalThis as { location?: unknown }).location ??= { protocol: 'https:', href: 'https://example.github.io/random-bullshit-refiner/', origin: 'https://example.github.io' };
const { handleApi } = await import('../client/src/browser/backend.ts');

const notes = readFileSync(fileURLToPath(new URL('../examples/candidate-riley-notes.txt', import.meta.url)), 'utf8');
const job = readFileSync(fileURLToPath(new URL('../examples/job-logistics-coordinator.txt', import.meta.url)), 'utf8');

async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const h = new Headers(headers);
  let raw: Uint8Array = new Uint8Array(0);
  if (body instanceof Uint8Array) raw = body;
  else if (body !== undefined) {
    raw = new TextEncoder().encode(JSON.stringify(body));
    h.set('content-type', 'application/json');
  }
  const res = await handleApi(method, path, h, raw);
  const bytes = new Uint8Array(await res.arrayBuffer());
  let json: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    json = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, bytes, json };
}

const upload = (name: string, bytes: Uint8Array, purpose = 'candidate') => call('POST', '/api/sources', bytes, { 'x-rbr-filename': encodeURIComponent(name), 'x-rbr-purpose': purpose });

beforeEach(async () => {
  await call('POST', '/api/purge', { scope: 'session' });
});

test('demo session: flagged as browser demo, offline engine only, nothing stored', async () => {
  const s = await call('GET', '/api/session');
  assert.equal(s.json.features.browserDemo, true);
  assert.equal(s.json.features.projectStorage, false);
  assert.equal(s.json.features.encryptedKeyStorage, false);
  const p = await call('GET', '/api/providers');
  assert.deepEqual(p.json.providers.map((x: { id: string }) => x.id), ['demo']);
  assert.equal(p.json.destination.scope, 'none');
  assert.equal((await call('GET', '/api/projects')).json.enabled, false);
  const priv = await call('GET', '/api/privacy');
  assert.equal(priv.json.storage.databaseExists, false);
  assert.match(priv.json.storage.dataDir, /never saves/);
});

test('demo refuses what a static site cannot do safely, with clear messages', async () => {
  const sw = await call('PUT', '/api/providers/settings', { settings: { provider: 'anthropic', model: 'x', baseUrl: '', maxOutputTokens: 2000, reasoning: 'default', timeoutSeconds: 60 } });
  assert.equal(sw.status, 400);
  assert.match(sw.json.error.message, /Install RBR/);
  assert.equal((await call('PUT', '/api/providers/anthropic/key', { apiKey: 'sk-ant-test-0000', persist: false })).status, 400);
  const f = await call('POST', '/api/target/fetch', { url: 'https://example.com/job' });
  assert.equal(f.status, 400);
  assert.equal(f.json.error.code, 'fetch_unavailable');
  assert.equal((await call('GET', '/api/nope')).status, 404);
  assert.equal((await call('PATCH', '/api/workspace', { dumpText: 42 })).status, 400);
});

test('uploads in the demo: text, Markdown and DOCX are read; bad files are refused', async () => {
  const md = await upload('old-cv.md', new TextEncoder().encode('# Old CV\n\n### Retail Assistant, Bluebird Books\n- Ran the till'));
  assert.equal(md.status, 200);
  assert.match(md.json.source.text, /Retail Assistant, Bluebird Books/);
  const docx = await upload('cv.docx', new Uint8Array(await makeDocx(['Forklift licence 2023', 'Warehouse associate at Harbourline Logistics'])));
  assert.equal(docx.status, 200);
  assert.match(docx.json.source.text, /Forklift licence 2023/);
  assert.equal((await upload('cv.pdf', new TextEncoder().encode('MZ executable'))).status, 415);
  assert.equal((await upload('photo.pdf', new Uint8Array(makePng(4, 4)))).status, 415);
  assert.equal((await upload('huge.png', new Uint8Array(makePng(20000, 20000)))).status, 413);
  const id = md.json.source.id;
  assert.equal((await call('PATCH', `/api/sources/${id}`, { included: false })).json.sources.find((x: { id: string }) => x.id === id).included, false);
  const after = await call('DELETE', `/api/sources/${id}`);
  assert.equal(after.json.sources.length, 1);
});

test('demo rules ignore certificate boilerplate and keep facts written in the job sentence', async () => {
  await call('PATCH', '/api/workspace', {
    dumpText: 'worked as a barista at Kopi Corner Cafe from 2019 to 2021, did the till and opening shifts.\nCertificate of Completion\nFirst Aid and CPR Course, June 2024\nAwarded to a fictional test candidate\nCertificate number 12345',
  });
  const p = (await call('POST', '/api/refine')).json.profile;
  const titles = p.entries.map((e: { title: string }) => e.title);
  assert.ok(!titles.includes('Certificate of Completion'));
  assert.ok(!titles.some((t: string) => /Awarded to|Certificate number/.test(t)));
  const cert = p.entries.find((e: { section: string }) => e.section === 'certifications');
  assert.equal(cert.title, 'First Aid and CPR Course');
  assert.equal(cert.end, 'June 2024');
  const barista = p.entries.find((e: { title: string }) => e.title === 'Barista');
  assert.deepEqual(barista.details, ['Did the till and opening shifts']);
});

test('the full flow runs in the demo: refine, generate, regenerate, export', async () => {
  await call('PATCH', '/api/workspace', { dumpText: notes, target: { text: job }, contact: { name: 'Riley Morgan', email: 'riley@example.com', phone: '', location: 'Singapore', links: '' } });
  const r = await call('POST', '/api/refine');
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.ok(r.json.profile.entries.some((e: { title: string; organization: string }) => e.title === 'Warehouse Associate' && e.organization === 'Harbourline Logistics'));
  const g = await call('POST', '/api/generate', { documents: 'both' });
  assert.equal(g.status, 200);
  const resume = g.json.documents.resume;
  assert.match(resume.sections[0].content, /# Riley Morgan/);
  const exp = resume.sections.find((x: { kind: string }) => x.kind === 'experience');
  const re = await call('POST', `/api/documents/resume/sections/${exp.id}/regenerate`, { instruction: 'shorter' });
  assert.equal(re.status, 200);
  for (const [format, type] of [
    ['md', 'text/markdown'],
    ['txt', 'text/plain'],
    ['json', 'application/json'],
    ['docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ] as const) {
    const e = await call('POST', '/api/export', { kind: 'resume', format });
    assert.equal(e.status, 200, format);
    assert.ok(e.headers.get('content-type')?.startsWith(type), format);
    assert.match(e.headers.get('content-disposition') ?? '', new RegExp(`Riley-Morgan-Resume\\.${format}`));
    if (format === 'docx') assert.match(strFromU8(unzipSync(e.bytes)['word/document.xml']), /Riley Morgan/);
  }
  const purged = await call('POST', '/api/purge', { scope: 'session' });
  assert.equal(purged.status, 200);
  const ws = await call('GET', '/api/workspace');
  assert.equal(ws.json.dumpText, '');
  assert.equal(ws.json.profile, null);
});
