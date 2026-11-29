// HTTP-level tests: request guards, session isolation, credentials, uploads,
// purge, authentication, projects, exports and security headers.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { unzipSync, strFromU8 } from 'fflate';
import { randomBytes } from 'node:crypto';
import { makeApp, Client, scripted, byTask, TEST_KEY, SYNTHETIC_NOTES } from './helpers.ts';
import { loadConfig } from '../server/src/config.ts';
import { makeDocx, makePng } from './fixtures.ts';
import { extractPdf } from '../server/src/ingest/parsers.ts';

test('requests with a foreign Host header are refused (DNS rebinding)', async () => {
  const t = await makeApp();
  try {
    const c = new Client(t);
    c.host = 'evil.example:8484';
    const r = await c.get('/api/session');
    assert.equal(r.status, 421);
    c.host = 'localhost:8484';
    assert.equal((await c.get('/api/session')).status, 200);
  } finally {
    await t.close();
  }
});

test('state-changing requests need the CSRF token and a same-origin context', async () => {
  const t = await makeApp();
  try {
    const c = await new Client(t).init();
    assert.equal((await c.req('PATCH', '/api/workspace', { dumpText: 'x' }, { 'x-rbr-csrf': '' })).status, 403);
    assert.equal((await c.req('PATCH', '/api/workspace', { dumpText: 'x' }, { 'x-rbr-csrf': 'wrong' })).status, 403);
    assert.equal((await c.req('PATCH', '/api/workspace', { dumpText: 'x' }, { origin: 'https://evil.example' })).status, 403);
    assert.equal((await c.req('PATCH', '/api/workspace', { dumpText: 'x' }, { 'sec-fetch-site': 'cross-site' })).status, 403);
    assert.equal((await c.patch('/api/workspace', { dumpText: 'x' })).status, 200);
    assert.equal((await c.req('PATCH', '/api/workspace', { dumpText: 'y' }, { origin: 'http://localhost:8484' })).status, 200);
  } finally {
    await t.close();
  }
});

test('percent-encoded API paths get exactly the same guards', async () => {
  const t = await makeApp({ env: { RBR_HOST: '0.0.0.0', RBR_ACCESS_TOKEN: 'correct-horse-battery-staple-42' } });
  try {
    const p = t.store.saveProject('Fictional project', (await (await new Client(t).init()).get('/api/session')).json);
    const c = await new Client(t).init();
    for (const [method, url] of [
      ['GET', '/%61pi/projects'],
      ['DELETE', `/%61pi/projects/${p.id}`],
      ['GET', '/%61pi/workspace'],
      ['GET', '/api%2Fprojects'],
      ['GET', '/%41PI/projects'],
    ] as const) {
      const r = await c.req(method, url);
      assert.ok(r.status === 401 || r.status === 404, `${method} ${url} -> ${r.status}`);
      assert.ok(!r.body.includes('Fictional project'), `${method} ${url} leaked data`);
    }
    assert.equal(t.store.listProjects().length, 1, 'nothing was deleted');
  } finally {
    await t.close();
  }
  const open = await makeApp();
  try {
    const c = await new Client(open).init();
    const r = await c.req('PATCH', '/%61pi/workspace', { dumpText: 'x' }, { 'x-rbr-csrf': '' });
    assert.equal(r.status, 403, 'CSRF applies to encoded paths too');
  } finally {
    await open.close();
  }
});

test('provider settings cannot change while a model request is running', async () => {
  const t = await makeApp();
  try {
    const c = await new Client(t).init();
    const session = t.sessions.get(c.cookie.replace('rbr_sid=', ''))!;
    session.busy = true;
    const r = await c.put('/api/providers/settings', { redaction: 'off' });
    assert.equal(r.status, 409);
    session.busy = false;
    assert.equal((await c.put('/api/providers/settings', { redaction: 'off' })).status, 200);
  } finally {
    await t.close();
  }
});

test('security headers are set and API responses are not cached', async () => {
  const t = await makeApp();
  try {
    const c = new Client(t);
    const r = await c.get('/api/session');
    assert.match(String(r.headers['content-security-policy']), /default-src 'self'/);
    assert.match(String(r.headers['content-security-policy']), /frame-ancestors 'none'/);
    assert.equal(r.headers['x-content-type-options'], 'nosniff');
    assert.equal(r.headers['referrer-policy'], 'no-referrer');
    assert.equal(r.headers['x-frame-options'], 'DENY');
    assert.equal(r.headers['cache-control'], 'no-store');
    const cookie = String(r.headers['set-cookie']);
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Strict/i);
  } finally {
    await t.close();
  }
});

test('sessions are isolated from each other', async () => {
  const t = await makeApp();
  try {
    const a = await new Client(t).init();
    const b = await new Client(t).init();
    await a.patch('/api/workspace', { dumpText: 'ALICE PRIVATE NOTES', contact: { name: 'Alice Example', email: 'alice@example.com', phone: '', location: '', links: '' } });
    const up = await a.upload('notes.txt', Buffer.from('alice file'));
    const id = up.json.source.id;
    const bw = await b.get('/api/workspace');
    assert.equal(bw.json.dumpText, '');
    assert.ok(!bw.body.includes('ALICE'));
    assert.equal((await b.del(`/api/sources/${id}`)).status, 404);
    assert.equal((await b.patch(`/api/sources/${id}`, { text: 'hijack' })).status, 404);
    assert.equal((await a.get('/api/workspace')).json.sources[0].text, 'alice file');
    // A forged cookie gets a brand-new empty session, not someone else's.
    const forged = new Client(t);
    forged.cookie = 'rbr_sid=forged-value';
    assert.equal((await forged.get('/api/workspace')).json.dumpText, '');
  } finally {
    await t.close();
  }
});

test('API keys stay on the server: masked in responses, absent from logs and errors', async () => {
  const leaky = scripted('anthropic', () => new Error(`upstream said key ${TEST_KEY} is bad`));
  const t = await makeApp({ adapters: { anthropic: leaky } });
  try {
    const c = await new Client(t).init();
    await c.put('/api/providers/settings', { settings: { provider: 'anthropic', model: 'mock-model', baseUrl: '', maxOutputTokens: 2000, reasoning: 'default', timeoutSeconds: 60 } });
    const set = await c.put('/api/providers/anthropic/key', { apiKey: TEST_KEY, persist: false });
    assert.equal(set.status, 200);
    assert.ok(!set.body.includes(TEST_KEY));
    const cred = set.json.providers.find((p: { id: string }) => p.id === 'anthropic').credential;
    assert.equal(cred.source, 'session');
    assert.equal(cred.masked, `••••${TEST_KEY.slice(-4)}`);
    for (const path of ['/api/providers', '/api/privacy', '/api/workspace', '/api/session']) assert.ok(!(await c.get(path)).body.includes(TEST_KEY), path);
    await c.patch('/api/workspace', { dumpText: SYNTHETIC_NOTES });
    await c.post('/api/consent', { task: 'refine' });
    const r = await c.post('/api/refine');
    assert.equal(r.status, 500);
    assert.ok(!r.body.includes(TEST_KEY), 'error response scrubbed');
    assert.ok(!t.logs.join('\n').includes(TEST_KEY), 'logs scrubbed');
    // Key removal
    const del = await c.del('/api/providers/anthropic/key');
    assert.equal(del.json.providers.find((p: { id: string }) => p.id === 'anthropic').credential.source, 'none');
    // Persistent storage is refused without a master key
    assert.equal((await c.put('/api/providers/anthropic/key', { apiKey: TEST_KEY, persist: true })).status, 400);
  } finally {
    await t.close();
  }
});

test('stored keys are encrypted at rest and never returned', async () => {
  const masterKey = randomBytes(32).toString('base64');
  const t = await makeApp({ env: { RBR_MASTER_KEY: masterKey } });
  try {
    const c = await new Client(t).init();
    const r = await c.put('/api/providers/openai/key', { apiKey: TEST_KEY, persist: true });
    assert.equal(r.status, 200);
    assert.equal(r.json.providers.find((p: { id: string }) => p.id === 'openai').credential.source, 'stored');
    const raw = readFileSync(t.store.path);
    assert.ok(!raw.includes(Buffer.from(TEST_KEY)), 'database file does not contain the plaintext key');
    assert.ok(!raw.includes(Buffer.from(masterKey)), 'master key is not stored with the data');
    // A different session uses (but cannot read) the stored key.
    const other = await new Client(t).init();
    const v = await other.get('/api/providers');
    assert.equal(v.json.providers.find((p: { id: string }) => p.id === 'openai').credential.source, 'stored');
    assert.ok(!v.body.includes(TEST_KEY));
  } finally {
    await t.close();
  }
});

test('environment keys are reported as present but never exposed', async () => {
  const t = await makeApp({ env: { GEMINI_API_KEY: 'AIzaTESTKEY0000000000000000000000' } });
  try {
    const c = await new Client(t).init();
    const v = await c.get('/api/providers');
    const g = v.json.providers.find((p: { id: string }) => p.id === 'gemini');
    assert.equal(g.credential.source, 'environment');
    assert.ok(!v.body.includes('AIzaTESTKEY'));
    assert.ok(!(await c.get('/api/privacy')).body.includes('AIzaTESTKEY'));
  } finally {
    await t.close();
  }
});

test('only allowlisted model endpoints can be selected', async () => {
  const t = await makeApp({ env: { RBR_OLLAMA_ENDPOINTS: 'http://127.0.0.1:11434' } });
  try {
    const c = await new Client(t).init();
    const s = { provider: 'ollama', model: 'qwen3.5:4b', maxOutputTokens: 2000, reasoning: 'default', timeoutSeconds: 60 };
    assert.equal((await c.put('/api/providers/settings', { settings: { ...s, baseUrl: 'http://169.254.169.254' } })).status, 400);
    assert.equal((await c.put('/api/providers/settings', { settings: { ...s, baseUrl: 'http://attacker.example:11434' } })).status, 400);
    assert.equal((await c.put('/api/providers/settings', { settings: { ...s, provider: 'openai_compatible', baseUrl: '' } })).status, 400, 'compatible provider disabled without an allowlist');
    const ok = await c.put('/api/providers/settings', { settings: { ...s, baseUrl: 'http://127.0.0.1:11434' } });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.destination.scope, 'device');
    const cloud = await c.put('/api/providers/settings', { settings: { ...s, model: 'gpt-oss:120b-cloud', baseUrl: 'http://127.0.0.1:11434' } });
    assert.equal(cloud.json.destination.scope, 'cloud', 'Ollama cloud models count as cloud');
  } finally {
    await t.close();
  }
});

test('uploads: valid files are extracted; invalid, oversized and too many are refused', async () => {
  const t = await makeApp({ env: { RBR_MAX_UPLOAD_MB: '1' } });
  try {
    const c = await new Client(t).init();
    const docx = await c.upload('cv.docx', await makeDocx(['Forklift licence 2023']));
    assert.equal(docx.status, 200);
    assert.match(docx.json.source.text, /Forklift licence 2023/);
    const img = await c.upload('cert.png', makePng(8, 8, 'GPS SECRET'));
    assert.equal(img.status, 200);
    assert.equal(img.json.source.status, 'ready');
    assert.equal(img.json.source.ocrMethod, 'local');
    assert.equal(img.json.source.text, 'OCR TEXT FROM IMAGE');
    assert.equal((await c.upload('cv.pdf', Buffer.from('MZ fake exe'))).status, 415);
    assert.equal((await c.upload('photo.pdf', makePng(4, 4))).status, 415);
    assert.equal((await c.upload('big.txt', Buffer.alloc(2 * 1024 * 1024, 0x61))).status, 413);
    assert.equal((await c.upload('huge.png', makePng(20000, 20000))).status, 413);
    assert.equal((await c.req('POST', '/api/sources', { not: 'a file' })).status, 415);
    // JSON bodies are capped too.
    assert.equal((await c.patch('/api/workspace', { dumpText: 'x'.repeat(3 * 1024 * 1024) })).status, 413);
    for (let i = 0; i < 20; i++) await c.upload(`n${i}.txt`, Buffer.from(`note ${i}`));
    assert.equal((await c.upload('one-too-many.txt', Buffer.from('x'))).status, 409);
  } finally {
    await t.close();
  }
});

test('job URL ingestion refuses internal targets through the API', async () => {
  const t = await makeApp();
  try {
    const c = await new Client(t).init();
    for (const url of ['http://127.0.0.1:8484/api/session', 'http://169.254.169.254/latest/meta-data/', 'file:///etc/passwd', 'http://[::1]/', 'http://localhost/']) {
      const r = await c.post('/api/target/fetch', { url });
      assert.equal(r.status, 400, url);
    }
  } finally {
    await t.close();
  }
});

test('purge deletes the session; "everything" also deletes saved projects and stored keys', async () => {
  const t = await makeApp({ env: { RBR_MASTER_KEY: randomBytes(32).toString('base64') } });
  try {
    const c = await new Client(t).init();
    await c.patch('/api/workspace', { dumpText: 'SECRET NOTES' });
    await c.upload('a.png', makePng(4, 4));
    const oldCookie = c.cookie;
    const p = await c.post('/api/purge', { scope: 'session' });
    assert.equal(p.status, 200);
    c.csrf = p.json.csrfToken;
    assert.notEqual(c.cookie, oldCookie, 'session id rotated');
    assert.equal((await c.get('/api/workspace')).json.dumpText, '');
    const stale = new Client(t);
    stale.cookie = oldCookie;
    assert.equal((await stale.get('/api/workspace')).json.dumpText, '', 'old session is gone');

    await c.patch('/api/workspace', { dumpText: 'PROJECT NOTES' });
    assert.equal((await c.post('/api/projects', { name: 'Test project' })).status, 200);
    await c.put('/api/providers/openai/key', { apiKey: TEST_KEY, persist: true });
    assert.ok(existsSync(t.store.path));
    const all = await c.post('/api/purge', { scope: 'everything' });
    assert.equal(all.status, 200);
    c.csrf = all.json.csrfToken;
    assert.ok(!existsSync(t.store.path), 'database file removed');
    assert.deepEqual((await c.get('/api/projects')).json.projects, []);
    assert.equal((await c.get('/api/providers')).json.providers.find((x: { id: string }) => x.id === 'openai').credential.source, 'none');
  } finally {
    await t.close();
  }
});

test('projects: nothing is written until saved; saved projects are encrypted with a master key', async () => {
  const t = await makeApp({ env: { RBR_MASTER_KEY: randomBytes(32).toString('base64') } });
  try {
    const c = await new Client(t).init();
    await c.patch('/api/workspace', { dumpText: 'UNIQUE-PLAINTEXT-MARKER warehouse notes' });
    assert.equal(existsSync(t.store.path), false, 'no database file before saving');
    const saved = await c.post('/api/projects', { name: 'Logistics applications' });
    assert.equal(saved.json.encrypted, true);
    const raw = readFileSync(t.store.path);
    assert.ok(!raw.includes(Buffer.from('UNIQUE-PLAINTEXT-MARKER')));
    assert.ok(!raw.includes(Buffer.from('Logistics applications')), 'project names are encrypted too');
    const list = await c.get('/api/projects');
    assert.equal(list.json.projects[0].name, 'Logistics applications');
    await c.patch('/api/workspace', { dumpText: 'changed' });
    const loaded = await c.post(`/api/projects/${saved.json.id}/load`);
    assert.match(loaded.json.dumpText, /UNIQUE-PLAINTEXT-MARKER/);
    assert.equal((await c.del(`/api/projects/${saved.json.id}`)).status, 200);
    assert.deepEqual((await c.get('/api/projects')).json.projects, []);
  } finally {
    await t.close();
  }
});

test('project retention removes stale projects', async () => {
  const t = await makeApp({ env: { RBR_PROJECT_RETENTION_DAYS: '30' } });
  try {
    const ws = (await (await new Client(t).init()).get('/api/workspace')).json;
    const p = t.store.saveProject('old', ws);
    // Age the record directly in SQLite.
    const { DatabaseSync } = await import('node:sqlite');
    t.store.close();
    const db = new DatabaseSync(t.store.path);
    db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(new Date(Date.now() - 40 * 86_400_000).toISOString(), p.id);
    db.close();
    assert.equal(t.store.applyRetention(), 1);
    assert.deepEqual(t.store.listProjects(), []);
  } finally {
    await t.close();
  }
});

test('exposing RBR beyond localhost requires an access token; sign-in is rate limited', async () => {
  assert.throws(() => loadConfig({ RBR_HOST: '0.0.0.0' }), /RBR_ACCESS_TOKEN/);
  assert.throws(() => loadConfig({ RBR_HOST: '0.0.0.0', RBR_ACCESS_TOKEN: 'short' }), /16 characters/);
  const t = await makeApp({ env: { RBR_HOST: '0.0.0.0', RBR_ACCESS_TOKEN: 'correct-horse-battery-staple-42' } });
  try {
    const c = await new Client(t).init();
    assert.equal((await c.get('/api/workspace')).status, 401);
    assert.equal((await c.post('/api/auth/login', { token: 'wrong-token-value' })).status, 401);
    const before = c.cookie;
    const ok = await c.post('/api/auth/login', { token: 'correct-horse-battery-staple-42' });
    assert.equal(ok.status, 200);
    assert.notEqual(c.cookie, before, 'session id rotated on login');
    c.csrf = ok.json.csrfToken;
    assert.equal((await c.get('/api/workspace')).status, 200);
    const attacker = await new Client(t).init();
    let last = 0;
    for (let i = 0; i < 12; i++) last = (await attacker.post('/api/auth/login', { token: `guess-${i}` })).status;
    assert.equal(last, 429);
  } finally {
    await t.close();
  }
});

test('exports are produced locally in every format', async () => {
  const t = await makeApp();
  try {
    const c = await new Client(t).init();
    await c.patch('/api/workspace', { dumpText: SYNTHETIC_NOTES, contact: { name: 'Jordan Testperson', email: 'jordan@example.com', phone: '', location: 'Singapore', links: '' } });
    const ref = await c.post('/api/refine');
    assert.equal(ref.status, 200, ref.body);
    const gen = await c.post('/api/generate', { documents: 'both' });
    assert.equal(gen.status, 200, gen.body);
    for (const kind of ['resume', 'cover_letter']) {
      const pdf = await c.post('/api/export', { kind, format: 'pdf' });
      assert.equal(pdf.status, 200);
      assert.equal(pdf.headers['content-type'], 'application/pdf');
      assert.equal(pdf.raw.subarray(0, 5).toString(), '%PDF-');
      const text = (await extractPdf(new Uint8Array(pdf.raw))).text;
      assert.match(text, /Jordan Testperson/, 'PDF contains real, extractable text');
      const docx = await c.post('/api/export', { kind, format: 'docx', style: 'modern', paper: 'letter' });
      const files = unzipSync(new Uint8Array(docx.raw));
      assert.match(strFromU8(files['word/document.xml']), /Jordan Testperson/);
      assert.match(String(docx.headers['content-disposition']), /attachment; filename="Jordan-Testperson-/);
    }
    assert.match((await c.post('/api/export', { kind: 'resume', format: 'md' })).body, /^# Jordan Testperson/m);
    assert.match((await c.post('/api/export', { kind: 'resume', format: 'txt' })).body, /JORDAN TESTPERSON/);
    const json = (await c.post('/api/export', { kind: 'resume', format: 'json' })).json;
    assert.equal(json.format, 'rbr-document/1');
    assert.equal(json.jsonResume.basics.name, 'Jordan Testperson');
    assert.ok(Array.isArray(json.jsonResume.work));
    for (const style of ['classic', 'modern', 'compact']) assert.equal((await c.post('/api/export', { kind: 'resume', format: 'pdf', style })).status, 200);
  } finally {
    await t.close();
  }
});

test('the provider failure path never silently falls back to another provider', async () => {
  const cloud = scripted('anthropic', byTask());
  const t = await makeApp({ adapters: { anthropic: cloud }, env: { RBR_OLLAMA_ENDPOINTS: 'http://127.0.0.1:9' } });
  try {
    const c = await new Client(t).init();
    await c.put('/api/providers/anthropic/key', { apiKey: TEST_KEY, persist: false });
    await c.put('/api/providers/settings', { settings: { provider: 'ollama', model: 'qwen3.5:4b', baseUrl: 'http://127.0.0.1:9', maxOutputTokens: 2000, reasoning: 'default', timeoutSeconds: 10 } });
    await c.patch('/api/workspace', { dumpText: SYNTHETIC_NOTES });
    const r = await c.post('/api/refine');
    assert.equal(r.status, 502);
    assert.equal(r.json.error.code, 'provider_network');
    assert.equal(cloud.calls.length, 0, 'the configured cloud provider was not used as a fallback');
    assert.equal((await c.get('/api/workspace')).json.dumpText, SYNTHETIC_NOTES, 'work is kept after a failure');
  } finally {
    await t.close();
  }
});
