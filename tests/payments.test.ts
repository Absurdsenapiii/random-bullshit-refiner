// Watermark + S$1 payment flow, end to end without real money:
// demo backend -> payment worker (payments/worker.js) -> fake Grab and fake Stripe APIs.
//
// The fake Grab server checks every request the way Grab's documentation and
// official merchant SDK describe (HMAC request signatures, PKCE, the
// X-GID-AUX-POP proof of possession), so a signing mistake in the worker fails
// these tests rather than passing silently.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash, createHmac, randomBytes } from 'node:crypto';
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
const SITE_URL = 'https://example.github.io/random-bullshit-refiner/';
const STRIPE_SECRET = 'sk_test_fake_0000000000000000';
const GRAB = {
  partnerId: 'partner-0000-test',
  partnerSecret: 'partner-secret-test-value',
  clientId: 'client-0000-test',
  clientSecret: 'client-secret-test-value',
  merchantId: 'merchant-0000-test',
};
const STAGING_CONSENT = 'https://partner-api.stg-myteksi.com/grabid/v1/oauth2/authorize?';

const b64url = (s: string) => s.replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const sha256b64 = (s: string) => createHash('sha256').update(s, 'utf8').digest('base64');
const hmacB64 = (secret: string, s: string) => createHmac('sha256', secret).update(s, 'utf8').digest('base64');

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

// ---------------------------------------------------------------- fake Grab
interface FakeCharge {
  txId: string;
  init: Record<string, unknown>;
  status: 'pending' | 'authorised' | 'success';
  challenge?: string;
  redirectUri?: string;
  code?: string;
  token?: string;
  completeCalls: number;
}
const charges = new Map<string, FakeCharge>();
const grabProblems: string[] = [];
const grabCalls: string[] = [];
let grab: http.Server;
let grabBase = '';

function checkHmac(req: http.IncomingMessage, raw: string): boolean {
  const date = String(req.headers.date ?? '');
  if (!date || Math.abs(Date.parse(date) - Date.now()) > 5 * 60_000) return false;
  const contentType = String(req.headers['content-type'] ?? '');
  const digest = req.method !== 'GET' && raw ? sha256b64(raw) : '';
  const expected = hmacB64(GRAB.partnerSecret, [req.method, contentType, date, req.url, digest, ''].join('\n'));
  return req.headers.authorization === `${GRAB.partnerId}:${expected}`;
}

function checkPop(req: http.IncomingMessage, token: string): boolean {
  const pop = String(req.headers['x-gid-aux-pop'] ?? '');
  try {
    // Grab's SDK: base64URLEncode(btoa(JSON)) — the base64 of the JSON with URL-safe characters and no padding.
    const payload = JSON.parse(Buffer.from(pop, 'base64url').toString('utf8')) as { sig: string; time_since_epoch: number };
    const fresh = Math.abs(payload.time_since_epoch - Date.now() / 1000) < 300;
    return fresh && payload.sig === b64url(hmacB64(GRAB.clientSecret, `${payload.time_since_epoch}${token}`));
  } catch {
    return false;
  }
}

/** What Grab's consent page does when the customer taps Pay: returns the code and state the browser carries back. */
function approveOnGrab(consentUrl: string) {
  const u = new URL(consentUrl);
  const txId = String(u.searchParams.get('request')).replace(/^req\./, '');
  const c = charges.get(txId);
  if (!c) throw new Error('unknown charge');
  c.status = 'authorised';
  c.challenge = u.searchParams.get('code_challenge') ?? '';
  c.redirectUri = u.searchParams.get('redirect_uri') ?? '';
  c.code = `code${randomBytes(8).toString('hex')}`;
  return { txId, code: c.code, state: u.searchParams.get('state') ?? '', redirectUri: c.redirectUri };
}

// ---------------------------------------------------------------- worker served over HTTP (as Cloudflare would)
let workerServer: http.Server;
let workerUrl = '';
const grabEnv = () => ({
  GRAB_PARTNER_ID: GRAB.partnerId,
  GRAB_PARTNER_SECRET: GRAB.partnerSecret,
  GRAB_CLIENT_ID: GRAB.clientId,
  GRAB_CLIENT_SECRET: GRAB.clientSecret,
  GRAB_MERCHANT_ID: GRAB.merchantId,
  GRAB_ENV: 'staging',
  GRAB_API_BASE: grabBase,
});
const stripeEnv = () => ({ STRIPE_SECRET_KEY: STRIPE_SECRET, STRIPE_API_BASE: stripeBase });
const env = () => ({ ...grabEnv(), ...stripeEnv(), ALLOWED_ORIGINS: SITE_ORIGIN, SITE_URL });

const WORKER_ORIGIN = 'https://rbr-payments.example.workers.dev';
function callWorker(method: string, path: string, origin: string | null = SITE_ORIGIN, e: Record<string, string> = env()): Promise<Response> {
  return worker.fetch(new Request(`${WORKER_ORIGIN}${path}`, { method, headers: origin ? { Origin: origin } : {} }), e);
}

function listen(server: http.Server): Promise<string> {
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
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
  stripeBase = await listen(stripe);

  grab = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      const problem = (status: number, what: string) => {
        grabProblems.push(`${req.method} ${req.url}: ${what}`);
        send(status, { code: status, reason: what });
      };
      const path = (req.url ?? '').split('?')[0];
      grabCalls.push(`${req.method} ${path}`);

      if (req.method === 'POST' && path === '/grabpay/partner/v2/charge/init') {
        if (!checkHmac(req, raw)) return problem(401, 'bad HMAC signature');
        const body = JSON.parse(raw) as Record<string, unknown>;
        const txId = String(body.partnerTxID);
        if (!/^[A-Za-z0-9_-]{1,32}$/.test(txId) || body.merchantID !== GRAB.merchantId) return problem(400, 'bad init body');
        if (charges.has(txId)) return problem(409, 'transaction_already_exists');
        charges.set(txId, { txId, init: body, status: 'pending', completeCalls: 0 });
        return send(200, { partnerTxID: txId, request: `req.${txId}` });
      }

      const statusMatch = /^\/grabpay\/partner\/v2\/one-time-charge\/([^/]+)\/status$/.exec(path);
      if (req.method === 'GET' && statusMatch) {
        if (!checkHmac(req, '')) return problem(401, 'bad HMAC signature');
        if (new URL(req.url ?? '', 'http://x').searchParams.get('currency') !== 'SGD') return problem(400, 'currency missing');
        const c = charges.get(statusMatch[1]);
        if (!c) return send(404, { reason: 'no_record_found' });
        const txStatus = c.status === 'pending' ? 'processing' : c.status;
        return send(200, { txID: `tx${c.txId}`, oAuthCode: c.status === 'authorised' ? c.code : '', paymentMethod: 'GPWALLET', status: txStatus, txStatus, reason: '' });
      }

      if (req.method === 'POST' && path === '/grabid/v1/oauth2/token') {
        const b = JSON.parse(raw) as Record<string, string>;
        const c = [...charges.values()].find((x) => x.code && x.code === b.code);
        if (!c) return problem(400, 'invalid_grant');
        if (b.grant_type !== 'authorization_code' || b.client_id !== GRAB.clientId || b.client_secret !== GRAB.clientSecret) return problem(401, 'bad client');
        if (b.redirect_uri !== c.redirectUri) return problem(400, 'redirect_uri mismatch');
        if (b64url(sha256b64(b.code_verifier ?? '')) !== c.challenge) return problem(400, 'PKCE verifier does not match the challenge');
        c.code = undefined; // single use
        c.token = `at${randomBytes(12).toString('hex')}`;
        return send(200, { access_token: c.token, token_type: 'Bearer', expires_in: 3600, id_token: 'x.y.z' });
      }

      if (req.method === 'POST' && path === '/grabpay/partner/v2/charge/complete') {
        const token = String(req.headers.authorization ?? '').replace(/^Bearer /, '');
        const c = [...charges.values()].find((x) => x.token && x.token === token);
        if (!c) return problem(401, 'bad token');
        if (!checkPop(req, token)) return problem(401, 'bad X-GID-AUX-POP');
        if (!req.headers.date) return problem(400, 'Date header missing');
        if ((JSON.parse(raw) as { partnerTxID?: string }).partnerTxID !== c.txId) return problem(401, 'token is for another charge');
        c.status = 'success';
        c.completeCalls++;
        return send(200, { txID: `tx${c.txId}`, status: 'success', paymentMethod: 'GPWALLET', description: '', txStatus: 'success', reason: '' });
      }
      problem(404, 'unknown route');
    });
  });
  grabBase = await listen(grab);

  workerServer = http.createServer(async (req, res) => {
    // The browser would send Origin on these cross-origin requests; Node's fetch does not.
    const headers = new Headers({ Origin: SITE_ORIGIN });
    const r = await worker.fetch(new Request(`https://w.example${req.url}`, { method: req.method, headers }), env());
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  workerUrl = await listen(workerServer);
});

after(async () => {
  for (const s of [stripe, grab, workerServer]) await new Promise<void>((r) => s.close(() => r()));
});

// ---------------------------------------------------------------- worker: configuration and origins

test('worker lists only the ways to pay whose secrets are set', async () => {
  const methods = async (e: Record<string, string>) => ((await (await callWorker('GET', '/config', SITE_ORIGIN, e)).json()) as { methods: string[] }).methods;
  const base = { ALLOWED_ORIGINS: SITE_ORIGIN, SITE_URL };
  assert.deepEqual(await methods({ ...base, ...grabEnv(), ...stripeEnv() }), ['grab', 'stripe']);
  assert.deepEqual(await methods({ ...base, ...grabEnv() }), ['grab']);
  assert.deepEqual(await methods({ ...base, ...stripeEnv() }), ['stripe']);
  assert.deepEqual(await methods({ ...base, ...grabEnv(), GRAB_CLIENT_SECRET: '' }), [], 'half-configured Grab stays off');
  const r = await callWorker('POST', '/grab/checkout', SITE_ORIGIN, { ...base, ...stripeEnv() });
  assert.equal(r.status, 503);
  assert.equal((await callWorker('POST', '/checkout', SITE_ORIGIN, { ...base, ...grabEnv() })).status, 503);
});

test('worker refuses other websites and unknown routes', async () => {
  for (const [m, p] of [['POST', '/checkout'], ['POST', '/grab/checkout'], ['GET', '/grab/status?id=x'], ['GET', '/config']]) {
    assert.equal((await callWorker(m, p, 'https://evil.example')).status, 403, `${m} ${p}`);
  }
  assert.equal((await callWorker('OPTIONS', '/grab/checkout', 'https://evil.example')).status, 403);
  const pre = await callWorker('OPTIONS', '/grab/checkout');
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), SITE_ORIGIN);
  assert.equal((await callWorker('GET', '/checkout')).status, 404);
  assert.equal((await callWorker('GET', '/grab/checkout')).status, 404);
});

// ---------------------------------------------------------------- worker: Grab direct

test('Grab: checkout signs a S$1 charge and returns only an id and a Grab consent link with PKCE', async () => {
  grabProblems.length = 0;
  const r = await callWorker('POST', '/grab/checkout');
  assert.equal(r.status, 200, JSON.stringify(grabProblems));
  assert.equal(r.headers.get('access-control-allow-origin'), SITE_ORIGIN);
  const body = (await r.json()) as { id: string; url: string };
  assert.deepEqual(Object.keys(body).sort(), ['id', 'url'], 'only the id and link go back to the browser');
  assert.match(body.id, /^[A-Za-z0-9]{32}$/);
  assert.ok(body.url.startsWith(STAGING_CONSENT), body.url);

  const init = charges.get(body.id)!.init;
  assert.equal(init.amount, 100);
  assert.equal(init.currency, 'SGD');
  assert.equal(init.merchantID, GRAB.merchantId);
  assert.equal(init.partnerGroupTxID, body.id);
  assert.deepEqual(init.hidePaymentMethods, ['INSTALMENT', 'POSTPAID']);

  const q = new URL(body.url).searchParams;
  assert.equal(q.get('acr_values'), 'consent_ctx:countryCode=SG,currency=SGD');
  assert.equal(q.get('client_id'), GRAB.clientId);
  assert.equal(q.get('code_challenge_method'), 'S256');
  assert.match(q.get('code_challenge') ?? '', /^[A-Za-z0-9_-]{43}$/);
  assert.equal(q.get('response_type'), 'code');
  assert.equal(q.get('scope'), 'openid payment.one_time_charge');
  assert.equal(q.get('redirect_uri'), `${WORKER_ORIGIN}/grab/return`);
  assert.equal(q.get('request'), `req.${body.id}`);
  assert.ok((q.get('state') ?? '').startsWith(`${body.id}.`));
  for (const secret of Object.values(GRAB).filter((v) => v.includes('secret'))) assert.ok(!body.url.includes(secret), 'no secret in the link');
  assert.deepEqual(grabProblems, []);
});

test('Grab: customer pays, Grab sends them back, the worker captures the charge and status turns paid', async () => {
  grabProblems.length = 0;
  const { id, url } = (await (await callWorker('POST', '/grab/checkout')).json()) as { id: string; url: string };
  assert.deepEqual(await (await callWorker('GET', `/grab/status?id=${id}`)).json(), { paid: false }, 'not paid before consent');

  const back = approveOnGrab(url);
  // Grab redirects the customer's browser: a plain page visit, no Origin header.
  const ret = await callWorker('GET', `/grab/return?code=${back.code}&state=${encodeURIComponent(back.state)}`, null);
  assert.equal(ret.status, 303);
  assert.equal(ret.headers.get('location'), `${SITE_URL}paid.html?paid=1`, JSON.stringify(grabProblems));
  assert.equal(ret.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(charges.get(id)!.status, 'success');
  assert.equal(charges.get(id)!.completeCalls, 1);
  assert.deepEqual(grabProblems, [], 'token exchange (PKCE) and charge complete (POP) passed Grab-style checks');

  const s = await callWorker('GET', `/grab/status?id=${id}`);
  assert.deepEqual(await s.json(), { paid: true }, 'nothing but paid/unpaid is passed on');
});

test('Grab: if the return page never ran, the status check captures an approved charge itself', async () => {
  grabProblems.length = 0;
  const { id, url } = (await (await callWorker('POST', '/grab/checkout')).json()) as { id: string; url: string };
  approveOnGrab(url); // approved in the Grab app, but the browser never came back
  assert.deepEqual(await (await callWorker('GET', `/grab/status?id=${id}`)).json(), { paid: true });
  assert.equal(charges.get(id)!.completeCalls, 1);
  assert.deepEqual(grabProblems, []);
});

test('Grab: forged, stale or cancelled returns capture nothing, and made-up ids unlock nothing', async () => {
  const { id, url } = (await (await callWorker('POST', '/grab/checkout')).json()) as { id: string; url: string };
  const back = approveOnGrab(url);
  const [, ts] = back.state.split('.');
  const tries = [
    `code=${back.code}&state=${id}.${ts}.${'A'.repeat(32)}`, // forged signature
    `code=${back.code}&state=${id}.${Number(ts) - 7200}.${back.state.split('.')[2]}`, // too old (and signature no longer matches)
    `code=${back.code}`, // no state
    `error=access_denied&state=${encodeURIComponent(back.state)}`, // customer cancelled
  ];
  grabCalls.length = 0;
  for (const qs of tries) {
    const r = await callWorker('GET', `/grab/return?${qs}`, null);
    assert.equal(r.status, 303);
    assert.equal(r.headers.get('location'), `${SITE_URL}paid.html?cancelled=1`, qs);
  }
  assert.deepEqual(grabCalls, [], 'no call to Grab for any of them');
  assert.equal(charges.get(id)!.status, 'authorised');

  assert.equal((await callWorker('GET', '/grab/status?id=not-an-id')).status, 400);
  assert.equal((await callWorker('GET', `/grab/status?id=${'Z'.repeat(32)}`)).status, 404);
});

// ---------------------------------------------------------------- worker: Stripe (optional)

test('Stripe: by default Checkout offers whatever the Stripe Dashboard has switched on', async () => {
  const { id } = (await (await callWorker('POST', '/checkout')).json()) as { id: string };
  const f = sessions.get(id)!.form;
  assert.equal([...f.keys()].filter((k) => k.startsWith('payment_method_types')).length, 0);
  assert.equal(f.get('line_items[0][price_data][unit_amount]'), '100');
});

test('Stripe: worker creates a S$1 Checkout with the listed methods, using the secret key server-side', async () => {
  stripeAuth = [];
  const r = await callWorker('POST', '/checkout', SITE_ORIGIN, { ...env(), PAYMENT_METHODS: 'card, grabpay' });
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
  assert.equal(f.get('success_url'), `${SITE_URL}paid.html?session_id={CHECKOUT_SESSION_ID}`);
  assert.deepEqual(stripeAuth, [`Bearer ${STRIPE_SECRET}`]);
});

test('Stripe: worker reports paid only for its own, actually paid sessions, and reveals nothing else', async () => {
  const { id } = (await (await callWorker('POST', '/checkout')).json()) as { id: string };
  let s = await callWorker('GET', `/status?id=${id}`);
  assert.deepEqual(await s.json(), { paid: false });
  sessions.get(id)!.payment_status = 'paid';
  s = await callWorker('GET', `/status?id=${id}`);
  assert.deepEqual(await s.json(), { paid: true }, 'no customer email or other details are passed on');
  // A paid session for some other product on the same Stripe account does not count.
  sessions.get(id)!.metadata.product = 'something-else';
  assert.deepEqual(await (await callWorker('GET', `/status?id=${id}`)).json(), { paid: false });
  assert.equal((await callWorker('GET', '/status?id=not-a-session')).status, 400);
  assert.equal((await callWorker('GET', '/status?id=cs_test_doesnotexist000000')).status, 404);
});

// ---------------------------------------------------------------- the watermark itself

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

const exportText = async (format: string) => {
  const r = await api('POST', '/api/export', { kind: 'resume', format });
  assert.equal(r.status, 200, `${format} downloads`);
  if (format === 'pdf') return (await extractPdf(r.bytes)).text;
  return format === 'docx' ? strFromU8(unzipSync(r.bytes)['word/footer1.xml'] ?? new Uint8Array()) : new TextDecoder().decode(r.bytes);
};
/** Formats that only download after paying: a line in these takes one keystroke to delete. */
const PAID_FORMATS = ['md', 'txt', 'json', 'docx'];
const ALL_FORMATS = ['pdf', ...PAID_FORMATS];

async function assertFreeTierLocked() {
  assert.match(await exportText('pdf'), /Refined by Buni Industries/, 'the free PDF carries the line');
  for (const f of PAID_FORMATS) {
    const r = await api('POST', '/api/export', { kind: 'resume', format: f });
    assert.equal(r.status, 402, `${f} is locked before payment`);
    assert.equal(r.json.error.code, 'pay_to_unlock');
  }
}

test('demo: no payment endpoint means no watermark and no locked formats', async () => {
  backend.setPaymentEndpoint('');
  assert.equal((await api('GET', '/api/session')).json.features.watermark, false);
  assert.equal((await api('GET', '/api/watermark')).json.enabled, false);
  await api('PATCH', '/api/workspace', { dumpText: readFileSync(fileURLToPath(new URL('../examples/candidate-riley-notes.txt', import.meta.url)), 'utf8'), contact: { name: 'Riley Morgan', email: '', phone: '', location: '', links: '' } });
  await api('POST', '/api/refine');
  await api('POST', '/api/generate', { documents: 'resume' });
  for (const f of ALL_FORMATS) assert.doesNotMatch(await exportText(f), /Refined by Buni/, `${f} is clean and downloads`);
});

test('demo: GrabPay removes the watermark and unlocks every format once Grab confirms the S$1 charge', async () => {
  backend.setPaymentEndpoint(workerUrl);
  assert.equal((await api('GET', '/api/session')).json.features.watermark, true);
  assert.deepEqual((await api('GET', '/api/watermark')).json, { enabled: true, removed: false, text: 'Refined by Buni Industries', price: 'S$1', freeFormats: ['pdf'], methods: ['grab', 'stripe'] });
  await assertFreeTierLocked();

  const co = (await api('POST', '/api/watermark/checkout', { method: 'grab' })).json;
  assert.equal(co.method, 'grab');
  assert.ok(String(co.url).startsWith(STAGING_CONSENT), co.url);
  assert.equal((await api('POST', '/api/watermark/check', { id: co.id })).json.removed, false, 'not paid yet');
  await assertFreeTierLocked();
  assert.equal((await api('POST', '/api/watermark/check', { id: 'javascript:alert(1)' })).status, 400);
  assert.equal((await api('POST', '/api/watermark/check', { id: 'Q'.repeat(32) })).status, 502, 'a made-up reference unlocks nothing');

  const back = approveOnGrab(co.url);
  const ret = await worker.fetch(new Request(`https://w.example/grab/return?code=${back.code}&state=${encodeURIComponent(back.state)}`), env());
  assert.equal(ret.headers.get('location'), `${SITE_URL}paid.html?paid=1`);
  const after = (await api('POST', '/api/watermark/check', { id: co.id })).json;
  assert.equal(after.removed, true);
  assert.deepEqual(after.methods, [], 'no more pay buttons once paid');
  for (const f of ALL_FORMATS) assert.doesNotMatch(await exportText(f), /Refined by Buni/, `${f} downloads clean after payment`);
  // Purging your data does not take back what you paid for.
  await api('POST', '/api/purge', { scope: 'session' });
  assert.equal((await api('GET', '/api/watermark')).json.removed, true);
});

test('demo: card payments through Stripe still work when switched on', async () => {
  backend.setPaymentEndpoint(workerUrl);
  await api('PATCH', '/api/workspace', { dumpText: readFileSync(fileURLToPath(new URL('../examples/candidate-riley-notes.txt', import.meta.url)), 'utf8'), contact: { name: 'Riley Morgan', email: '', phone: '', location: '', links: '' } });
  await api('POST', '/api/refine');
  await api('POST', '/api/generate', { documents: 'resume' });
  const co = (await api('POST', '/api/watermark/checkout', { method: 'stripe' })).json;
  assert.match(co.url, /^https:\/\/checkout\.stripe\.com\//);
  assert.equal((await api('POST', '/api/watermark/check', { id: co.id })).json.removed, false);
  assert.equal((await api('POST', '/api/watermark/check', { id: 'cs_test_madeup0000000000000' })).status, 502);
  sessions.get(co.id)!.payment_status = 'paid';
  assert.equal((await api('POST', '/api/watermark/check', { id: co.id })).json.removed, true);
  assert.doesNotMatch(await exportText('md'), /Refined by Buni/);
  assert.equal((await api('POST', '/api/watermark/checkout', { method: 'paypal' })).json.url, null, 'already paid: nothing to start');
});

test('demo: scan-to-pay QR shows the watermark, unlocks on "I\'ve paid", and survives a reload', async () => {
  const store = new Map<string, string>();
  const g = globalThis as { sessionStorage?: unknown };
  const saved = g.sessionStorage;
  g.sessionStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, String(v)), removeItem: (k: string) => void store.delete(k) };
  try {
    backend.setPaymentEndpoint('');
    backend.setPaymentQr(true);
    assert.equal((await api('GET', '/api/session')).json.features.watermark, true);
    assert.deepEqual((await api('GET', '/api/watermark')).json, {
      enabled: true,
      removed: false,
      text: 'Refined by Buni Industries',
      price: 'S$1',
      freeFormats: ['pdf'],
      methods: ['qr'],
      qrPayee: 'Central Grading Bank Of Singapore - Suntec',
    });
    await api('PATCH', '/api/workspace', { dumpText: readFileSync(fileURLToPath(new URL('../examples/candidate-riley-notes.txt', import.meta.url)), 'utf8'), contact: { name: 'Riley Morgan', email: '', phone: '', location: '', links: '' } });
    await api('POST', '/api/refine');
    await api('POST', '/api/generate', { documents: 'resume' });
    await assertFreeTierLocked();
    // No automatic checkout exists in QR-only mode.
    assert.equal((await api('POST', '/api/watermark/checkout', { method: 'qr' })).status, 404);

    const v = (await api('POST', '/api/watermark/qr-paid')).json;
    assert.equal(v.removed, true);
    assert.deepEqual(v.methods, []);
    assert.equal(store.get('rbr.paid'), 'qr', 'only a marker is kept, nothing about the payment');
    for (const f of ALL_FORMATS) assert.doesNotMatch(await exportText(f), /Refined by Buni/, `${f} downloads clean after "I've paid"`);

    // A reload (fresh backend state) restores the unlock from this tab's session storage.
    backend.setPaymentQr(true);
    assert.equal((await api('GET', '/api/watermark')).json.removed, false);
    await backend.restorePaidState();
    assert.equal((await api('GET', '/api/watermark')).json.removed, true);

    // With the QR switched off there is nothing to confirm.
    backend.setPaymentQr(false);
    assert.equal((await api('POST', '/api/watermark/qr-paid')).status, 404);
  } finally {
    g.sessionStorage = saved;
    backend.setPaymentQr(false);
  }
});

test('demo: QR and automatic payments can be offered together', async () => {
  backend.setPaymentEndpoint(workerUrl);
  backend.setPaymentQr(true);
  try {
    assert.deepEqual((await api('GET', '/api/watermark')).json.methods, ['grab', 'stripe', 'qr']);
  } finally {
    backend.setPaymentQr(false);
    backend.setPaymentEndpoint('');
  }
});

test('demo: never opens a payment link that is not on Grab or Stripe', async () => {
  const rogue = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
    if (req.url === '/config') return res.end(JSON.stringify({ methods: ['grab', 'stripe'] }));
    if (req.url === '/grab/checkout') return res.end(JSON.stringify({ id: 'A'.repeat(32), url: 'https://evil.example/grabid/v1/oauth2/authorize?x=1' }));
    if (req.url === '/checkout') return res.end(JSON.stringify({ id: 'cs_test_aaaaaaaaaaaaaaaa', url: 'https://checkout.stripe.com.evil.example/pay' }));
    res.end('{}');
  });
  const rogueUrl = await listen(rogue);
  try {
    backend.setPaymentEndpoint(rogueUrl);
    assert.equal((await api('POST', '/api/watermark/checkout', { method: 'grab' })).status, 502);
    assert.equal((await api('POST', '/api/watermark/checkout', { method: 'stripe' })).status, 502);
    assert.equal((await api('POST', '/api/watermark/checkout', { method: 'paypal' })).status, 503, 'unknown ways to pay are refused');
  } finally {
    await new Promise<void>((r) => rogue.close(() => r()));
    backend.setPaymentEndpoint('');
  }
});
