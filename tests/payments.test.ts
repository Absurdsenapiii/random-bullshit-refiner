// Watermark + S$1 payment flow, end to end without real money:
// demo backend -> payment worker (payments/worker.js) -> fake Stripe API.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import { unzipSync, strFromU8 } from 'fflate';
import worker from '../payments/worker.js';
import { renderPdfWith } from '../server/src/export/pdf-render.ts';
import { STANDARD } from '../server/src/export/fonts-core.ts';
import { extractPdf } from '../server/src/ingest/parsers.ts';

(globalThis as { location?: unknown }).location ??= { protocol: 'https:', href: 'https://example.github.io/random-bullshit-refiner/' };
const backend = await import('../client/src/browser/backend.ts');

const SITE_ORIGIN = 'https://example.github.io';
const SECRET = 'sk_test_fake_0000000000000000';

// ---------------------------------------------------------------- fake Stripe
interface FakeSession {
  id: string;
  form: URLSearchParams;
  payment_status: 'paid' | 'unpaid';
  metadata: Record<string, string>;
  currency: string;
}
const sessions = new Map<string, FakeSession>();
let stripeAuth: string[] = [];
let stripe: http.Server;
let stripeBase = '';

// ---------------------------------------------------------------- worker served over HTTP (as Cloudflare would)
let workerServer: http.Server;
let workerUrl = '';
const env = () => ({ STRIPE_SECRET_KEY: SECRET, STRIPE_API_BASE: stripeBase, ALLOWED_ORIGINS: SITE_ORIGIN, SITE_URL: 'https://example.github.io/random-bullshit-refiner/' });

function callWorker(method: string, path: string, origin = SITE_ORIGIN): Promise<Response> {
  return worker.fetch(new Request(`https://rbr-payments.example.workers.dev${path}`, { method, headers: origin ? { Origin: origin } : {} }), env());
}

before(async () => {
  stripe = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      stripeAuth.push(String(req.headers.authorization));
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (req.method === 'POST' && req.url === '/v1/checkout/sessions') {
        const form = new URLSearchParams(raw);
        const id = `cs_test_${Math.random().toString(36).slice(2).padEnd(24, 'x')}`;
        sessions.set(id, { id, form, payment_status: 'unpaid', metadata: { product: form.get('metadata[product]') ?? '' }, currency: form.get('line_items[0][price_data][currency]') ?? '' });
        return send(200, { id, url: `https://checkout.stripe.com/c/pay/${id}`, payment_status: 'unpaid' });
      }
      const m = /^\/v1\/checkout\/sessions\/(cs_[A-Za-z0-9_]+)$/.exec(req.url ?? '');
      if (req.method === 'GET' && m) {
        const s = sessions.get(decodeURIComponent(m[1]));
        if (!s) return send(404, { error: { message: 'No such checkout.session' } });
        return send(200, { id: s.id, payment_status: s.payment_status, metadata: s.metadata, currency: s.currency, customer_details: { email: 'buyer@example.com' } });
      }
      send(404, { error: { message: 'unknown' } });
    });
  });
  await new Promise<void>((r) => stripe.listen(0, '127.0.0.1', () => r()));
  stripeBase = `http://127.0.0.1:${(stripe.address() as AddressInfo).port}`;

  workerServer = http.createServer(async (req, res) => {
    // The browser would send Origin on these cross-origin requests; Node's fetch does not.
    const headers = new Headers({ Origin: SITE_ORIGIN });
    const r = await worker.fetch(new Request(`https://w.example${req.url}`, { method: req.method, headers }), env());
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  await new Promise<void>((r) => workerServer.listen(0, '127.0.0.1', () => r()));
  workerUrl = `http://127.0.0.1:${(workerServer.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((r) => stripe.close(() => r()));
  await new Promise<void>((r) => workerServer.close(() => r()));
});

test('worker creates a S$1 Stripe Checkout with cards and GrabPay, using the secret key server-side', async () => {
  stripeAuth = [];
  const r = await callWorker('POST', '/checkout');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('access-control-allow-origin'), SITE_ORIGIN);
  const body = (await r.json()) as { id: string; url: string };
  assert.match(body.url, /^https:\/\/checkout\.stripe\.com\//);
  assert.deepEqual(Object.keys(body).sort(), ['id', 'url'], 'only the id and link go back to the browser');
  const f = sessions.get(body.id)!.form;
  assert.equal(f.get('mode'), 'payment');
  assert.equal(f.get('line_items[0][price_data][currency]'), 'sgd');
  assert.equal(f.get('line_items[0][price_data][unit_amount]'), '100');
  assert.equal(f.get('payment_method_types[0]'), 'card');
  assert.equal(f.get('payment_method_types[1]'), 'grabpay');
  assert.equal(f.get('metadata[product]'), 'rbr-watermark-removal');
  assert.equal(f.get('success_url'), 'https://example.github.io/random-bullshit-refiner/paid.html?session_id={CHECKOUT_SESSION_ID}');
  assert.deepEqual(stripeAuth, [`Bearer ${SECRET}`]);
});

test('worker reports paid only for its own, actually paid sessions, and reveals nothing else', async () => {
  const { id } = (await (await callWorker('POST', '/checkout')).json()) as { id: string };
  let s = await callWorker('GET', `/status?id=${id}`);
  assert.deepEqual(await s.json(), { paid: false });
  sessions.get(id)!.payment_status = 'paid';
  s = await callWorker('GET', `/status?id=${id}`);
  const body = await s.json();
  assert.deepEqual(body, { paid: true }, 'no customer email or other details are passed on');
  // A paid session for some other product on the same Stripe account does not count.
  sessions.get(id)!.metadata.product = 'something-else';
  assert.deepEqual(await (await callWorker('GET', `/status?id=${id}`)).json(), { paid: false });
  assert.equal((await callWorker('GET', '/status?id=not-a-session')).status, 400);
  assert.equal((await callWorker('GET', '/status?id=cs_test_doesnotexist000000')).status, 404);
});

test('worker refuses other websites and unknown routes', async () => {
  assert.equal((await callWorker('POST', '/checkout', 'https://evil.example')).status, 403);
  assert.equal((await callWorker('OPTIONS', '/checkout', 'https://evil.example')).status, 403);
  const pre = await callWorker('OPTIONS', '/checkout');
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), SITE_ORIGIN);
  assert.equal((await callWorker('GET', '/checkout')).status, 404);
  const unconfigured = await worker.fetch(new Request('https://w.example/checkout', { method: 'POST', headers: { Origin: SITE_ORIGIN } }), { ALLOWED_ORIGINS: SITE_ORIGIN });
  assert.equal(unconfigured.status, 503);
});

test('PDF watermark is one small line on the last page, and absent by default', async () => {
  const doc = { kind: 'resume' as const, title: 'R', sections: [{ id: 'h', kind: 'header' as const, heading: '', content: '# Riley Morgan', local: true }], checks: [], generatedAt: '', provider: 'demo', model: 'x' };
  const marked = await renderPdfWith(PDFDocument, STANDARD.sans, doc, 'modern', 'a4', 'Refined by Buni Industries');
  const clean = await renderPdfWith(PDFDocument, STANDARD.sans, doc, 'modern', 'a4');
  const markedText = (await extractPdf(marked.bytes)).text;
  assert.match(markedText, /Refined by Buni Industries/);
  assert.doesNotMatch((await extractPdf(clean.bytes)).text, /Refined by Buni/);
  assert.equal(markedText.match(/Refined by Buni Industries/g)?.length, 1);
});

// ---------------------------------------------------------------- the demo backend + worker together

async function api(method: string, path: string, body?: unknown) {
  const h = new Headers();
  let raw = new Uint8Array(0);
  if (body !== undefined) {
    raw = new TextEncoder().encode(JSON.stringify(body));
    h.set('content-type', 'application/json');
  }
  const res = await backend.handleApi(method, path, h, raw);
  const bytes = new Uint8Array(await res.arrayBuffer());
  let json: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    json = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    json = null;
  }
  return { status: res.status, json, bytes };
}

test('demo: no payment endpoint means no watermark at all', async () => {
  backend.setPaymentEndpoint('');
  assert.equal((await api('GET', '/api/session')).json.features.watermark, false);
  assert.equal((await api('GET', '/api/watermark')).json.enabled, false);
  await api('PATCH', '/api/workspace', { dumpText: readFileSync(fileURLToPath(new URL('../examples/candidate-riley-notes.txt', import.meta.url)), 'utf8'), contact: { name: 'Riley Morgan', email: '', phone: '', location: '', links: '' } });
  await api('POST', '/api/refine');
  await api('POST', '/api/generate', { documents: 'resume' });
  const md = new TextDecoder().decode((await api('POST', '/api/export', { kind: 'resume', format: 'md' })).bytes);
  assert.doesNotMatch(md, /Refined by Buni/);
});

test('demo: exports carry the watermark until a S$1 payment is confirmed, then are clean', async () => {
  backend.setPaymentEndpoint(workerUrl);
  assert.equal((await api('GET', '/api/session')).json.features.watermark, true);
  const view = (await api('GET', '/api/watermark')).json;
  assert.deepEqual(view, { enabled: true, removed: false, text: 'Refined by Buni Industries', price: 'S$1' });

  const exportText = async (format: string) => {
    const r = await api('POST', '/api/export', { kind: 'resume', format });
    return format === 'docx' ? strFromU8(unzipSync(r.bytes)['word/footer1.xml'] ?? new Uint8Array()) : new TextDecoder().decode(r.bytes);
  };
  for (const f of ['md', 'txt', 'json', 'docx']) assert.match(await exportText(f), /Refined by Buni Industries/, `${f} is watermarked before payment`);

  const co = (await api('POST', '/api/watermark/checkout')).json;
  assert.match(co.url, /^https:\/\/checkout\.stripe\.com\//);
  // Not paid yet: checking keeps the watermark.
  assert.equal((await api('POST', '/api/watermark/check', { id: co.id })).json.removed, false);
  assert.match(await exportText('md'), /Refined by Buni Industries/);
  // A made-up or foreign reference does not unlock anything.
  assert.equal((await api('POST', '/api/watermark/check', { id: 'cs_test_madeup0000000000000' })).status, 502);
  assert.equal((await api('POST', '/api/watermark/check', { id: 'javascript:alert(1)' })).status, 400);

  sessions.get(co.id)!.payment_status = 'paid';
  assert.equal((await api('POST', '/api/watermark/check', { id: co.id })).json.removed, true);
  for (const f of ['md', 'txt', 'json', 'docx']) assert.doesNotMatch(await exportText(f), /Refined by Buni/, `${f} is clean after payment`);
  // Purging your data does not take back what you paid for.
  await api('POST', '/api/purge', { scope: 'session' });
  assert.equal((await api('GET', '/api/watermark')).json.removed, true);
});
