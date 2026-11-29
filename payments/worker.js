// RBR watermark-removal payments: a Cloudflare Worker.
//
// Two ways to pay S$1, each switched on by its own secrets:
//
//   GrabPay, direct with Grab (GrabPay One-time Charge API, your Grab merchant account)
//     POST /grab/checkout     start a S$1 charge, return Grab's consent page link
//     GET  /grab/return       Grab sends the customer back here; finish the charge
//     GET  /grab/status?id=   has that charge succeeded?
//
//   Stripe Checkout (optional: cards, PayNow, Apple Pay... whatever the Stripe Dashboard has on)
//     POST /checkout          create a S$1 Checkout Session
//     GET  /status?id=        has that Checkout Session been paid?
//
//   GET /config               which ways to pay are switched on
//
// The worker never receives résumé content, names or contact details. Wallet
// and card details are entered on Grab's or Stripe's own pages; the worker only
// sees a payment reference and whether it succeeded. It keeps no storage: the
// Grab PKCE verifier and OAuth state are derived from the secrets.
//
// Configuration (see payments/README.md):
//   ALLOWED_ORIGINS      comma-separated site origins allowed to call this worker
//   SITE_URL             where the demo lives, e.g. https://absurdsenapiii.github.io/random-bullshit-refiner/
//   PRICE_CENTS          optional, default 100 (S$1.00)
//   Grab (wrangler secret put ...): GRAB_PARTNER_ID, GRAB_PARTNER_SECRET,
//                        GRAB_CLIENT_ID, GRAB_CLIENT_SECRET, GRAB_MERCHANT_ID
//   GRAB_ENV             optional: "production" (default) or "staging"
//   GRAB_REDIRECT_URI    optional; default <this worker>/grab/return (register it with Grab)
//   Stripe: STRIPE_SECRET_KEY (secret); PAYMENT_METHODS optional, e.g. "card,paynow"
//                        (default: the methods switched on in the Stripe Dashboard)
//   GRAB_API_BASE, STRIPE_API_BASE   tests only

const PRODUCT = 'rbr-watermark-removal';
const DESCRIPTION = 'Random Bullshit Refiner watermark removal';
const STRIPE_SESSION_ID = /^cs_(test|live)_[A-Za-z0-9]{10,200}$/;
const GRAB_TX_ID = /^[A-Za-z0-9]{32}$/;
const GRAB_HOSTS = { production: 'https://partner-api.grab.com', staging: 'https://partner-api.stg-myteksi.com' };
const STATE_MAX_AGE_S = 3600;

// ---------------------------------------------------------------- small helpers

const enc = new TextEncoder();
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

function b64(bytes) {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s);
}
const b64url = (s) => s.replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

async function sha256b64(text) {
  return b64(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}

async function hmacB64(secret, message) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64(await crypto.subtle.sign('HMAC', key, enc.encode(message)));
}

function randomAlnum(n) {
  let out = '';
  while (out.length < n) {
    for (const b of crypto.getRandomValues(new Uint8Array(n * 2))) {
      if (b < 248 && out.length < n) out += ALNUM[b % 62]; // 248 = 4 * 62, so no modulo bias
    }
  }
  return out;
}

function sameString(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function corsHeaders(origin, allowed) {
  if (!allowed.includes(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'content-type',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}

const BASE_HEADERS = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };

function json(status, body, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...BASE_HEADERS, ...headers } });
}

function redirect(location) {
  return new Response(null, { status: 303, headers: { location, ...BASE_HEADERS } });
}

async function readJson(res) {
  const body = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, body: body && typeof body === 'object' ? body : {} };
}

const siteUrl = (env) => String(env.SITE_URL || '').replace(/\/?$/, '/');
const priceCents = (env) => Number.parseInt(env.PRICE_CENTS || '100', 10);

const stripeReady = (env) => Boolean(env.STRIPE_SECRET_KEY && env.SITE_URL);
const grabReady = (env) =>
  Boolean(env.GRAB_PARTNER_ID && env.GRAB_PARTNER_SECRET && env.GRAB_CLIENT_ID && env.GRAB_CLIENT_SECRET && env.GRAB_MERCHANT_ID && env.SITE_URL);

// ---------------------------------------------------------------- Grab (One-time Charge)
//
// Signing follows Grab's documentation and official merchant SDK:
//   HMAC:  base64(HMAC-SHA256(partner_secret, METHOD\nContent-Type\nDate\npath?query\nbase64(SHA256(body))\n))
//          sent as "Authorization: <partner_id>:<hmac>" (body hash empty for GET)
//   POP:   base64url(base64(JSON {sig: base64url(HMAC-SHA256(client_secret, unixSeconds + access_token)), time_since_epoch}))

/** Grab's host for the customer-facing consent page. */
const grabWebBase = (env) => (env.GRAB_ENV === 'staging' ? GRAB_HOSTS.staging : GRAB_HOSTS.production);
/** Grab's host for server-to-server calls (GRAB_API_BASE exists only so tests can use a fake Grab). */
const grabBase = (env) => String(env.GRAB_API_BASE || grabWebBase(env)).replace(/\/$/, '');

function grabRedirectUri(env, request) {
  return env.GRAB_REDIRECT_URI || new URL('/grab/return', request.url).href;
}

async function grabHmacCall(env, method, pathWithQuery, payload) {
  const body = payload ? JSON.stringify(payload) : '';
  const date = new Date().toUTCString();
  const contentType = 'application/json';
  const digest = method !== 'GET' && body ? await sha256b64(body) : '';
  const signature = await hmacB64(env.GRAB_PARTNER_SECRET, [method, contentType, date, pathWithQuery, digest, ''].join('\n'));
  const res = await fetch(`${grabBase(env)}${pathWithQuery}`, {
    method,
    headers: { accept: 'application/json', 'content-type': contentType, date, authorization: `${env.GRAB_PARTNER_ID}:${signature}` },
    body: method === 'GET' ? undefined : body,
  });
  return readJson(res);
}

async function grabPop(env, accessToken) {
  const ts = Math.round(Date.now() / 1000);
  const sig = b64url(await hmacB64(env.GRAB_CLIENT_SECRET, `${ts}${accessToken}`));
  return b64url(btoa(JSON.stringify({ sig, time_since_epoch: ts })));
}

/** PKCE verifier for one charge, derived from a secret so the worker needs no storage (43 URL-safe characters). */
const grabCodeVerifier = async (env, txId) => b64url(await hmacB64(env.GRAB_CLIENT_SECRET, `rbr-pkce:${txId}`));

async function grabStateMac(env, txId, ts) {
  return b64url(await hmacB64(env.GRAB_PARTNER_SECRET, `rbr-state:${txId}:${ts}`)).slice(0, 32);
}

async function grabMakeState(env, txId) {
  const ts = Math.floor(Date.now() / 1000);
  return `${txId}.${ts}.${await grabStateMac(env, txId, ts)}`;
}

/** Returns the charge id if the state is ours and recent, otherwise null. */
async function grabReadState(env, state) {
  const m = /^([A-Za-z0-9]{32})\.(\d{9,11})\.([A-Za-z0-9_-]{32})$/.exec(state);
  if (!m) return null;
  const [, txId, tsText, mac] = m;
  const ts = Number(tsText);
  const now = Math.floor(Date.now() / 1000);
  if (ts > now + 60 || now - ts > STATE_MAX_AGE_S) return null;
  return sameString(mac, await grabStateMac(env, txId, ts)) ? txId : null;
}

/** Exchange the customer's consent code for a one-charge token and capture the charge. */
async function grabFinish(env, request, txId, code) {
  const tokenRes = await fetch(`${grabBase(env)}/grabid/v1/oauth2/token`, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'authorization_code',
      client_id: env.GRAB_CLIENT_ID,
      client_secret: env.GRAB_CLIENT_SECRET,
      code_verifier: await grabCodeVerifier(env, txId),
      redirect_uri: grabRedirectUri(env, request),
      code,
    }),
  });
  const token = await readJson(tokenRes);
  const accessToken = token.body.access_token;
  if (!token.ok || typeof accessToken !== 'string' || !accessToken) return false;
  const completeRes = await fetch(`${grabBase(env)}/grabpay/partner/v2/charge/complete`, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      date: new Date().toUTCString(),
      'x-gid-aux-pop': await grabPop(env, accessToken),
      authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({ partnerTxID: txId }),
  });
  const complete = await readJson(completeRes);
  return complete.ok && (complete.body.txStatus ?? complete.body.status) === 'success';
}

async function grabCheckout(env, request, cors) {
  const txId = randomAlnum(32);
  const init = await grabHmacCall(env, 'POST', '/grabpay/partner/v2/charge/init', {
    partnerTxID: txId,
    partnerGroupTxID: txId,
    amount: priceCents(env),
    currency: 'SGD',
    merchantID: env.GRAB_MERCHANT_ID,
    description: DESCRIPTION,
    // S$1 is paid from the GrabPay wallet; instalments and PayLater make no sense here.
    hidePaymentMethods: ['INSTALMENT', 'POSTPAID'],
  });
  if (!init.ok || typeof init.body.request !== 'string' || !init.body.request) {
    // Never pass Grab's raw error (it can mention account details) to the browser.
    return json(502, { error: 'checkout_failed' }, cors);
  }
  const verifier = await grabCodeVerifier(env, txId);
  const params = new URLSearchParams({
    acr_values: 'consent_ctx:countryCode=SG,currency=SGD',
    client_id: env.GRAB_CLIENT_ID,
    code_challenge: b64url(await sha256b64(verifier)),
    code_challenge_method: 'S256',
    nonce: randomAlnum(16),
    redirect_uri: grabRedirectUri(env, request),
    request: init.body.request,
    response_type: 'code',
    scope: 'openid payment.one_time_charge',
    state: await grabMakeState(env, txId),
  });
  return json(200, { id: txId, url: `${grabWebBase(env)}/grabid/v1/oauth2/authorize?${params}` }, cors);
}

async function grabReturn(env, request, url) {
  const site = siteUrl(env);
  if (!grabReady(env)) return redirect(`${site}paid.html?cancelled=1`);
  const txId = await grabReadState(env, url.searchParams.get('state') || '');
  const code = url.searchParams.get('code') || '';
  if (!txId || !code || url.searchParams.get('error')) return redirect(`${site}paid.html?cancelled=1`);
  let ok = false;
  try {
    ok = await grabFinish(env, request, txId, code);
  } catch {
    ok = false;
  }
  // If finishing failed here, the RBR tab's status check can still finish it (see grabStatus).
  return redirect(`${site}paid.html?${ok ? 'paid=1' : 'pending=1'}`);
}

async function grabStatus(env, request, url, cors) {
  const id = url.searchParams.get('id') || '';
  if (!GRAB_TX_ID.test(id)) return json(400, { error: 'bad_id' }, cors);
  const s = await grabHmacCall(env, 'GET', `/grabpay/partner/v2/one-time-charge/${id}/status?currency=SGD`);
  if (s.status === 404) return json(404, { error: 'unknown_session' }, cors);
  if (!s.ok) return json(502, { error: 'status_failed' }, cors);
  let status = s.body.txStatus ?? s.body.status;
  // The customer approved, but the return page never captured the charge (tab closed, app switch): capture it now.
  if (status === 'authorised' && typeof s.body.oAuthCode === 'string' && s.body.oAuthCode) {
    if (await grabFinish(env, request, id, s.body.oAuthCode).catch(() => false)) status = 'success';
  }
  return json(200, { paid: status === 'success' }, cors);
}

// ---------------------------------------------------------------- Stripe Checkout

async function stripe(env, method, path, form) {
  const base = (env.STRIPE_API_BASE || 'https://api.stripe.com').replace(/\/$/, '');
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
      ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
    },
    body: form ? form.toString() : undefined,
  });
  return readJson(res);
}

function checkoutForm(env) {
  const site = siteUrl(env);
  // Empty (the default): Checkout offers whatever is switched on in the Stripe Dashboard
  // (Settings > Payments > Payment methods), e.g. cards, PayNow and Apple Pay.
  const methods = String(env.PAYMENT_METHODS || '')
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean);
  const f = new URLSearchParams();
  f.set('mode', 'payment');
  f.set('submit_type', 'pay');
  f.set('locale', 'auto');
  methods.forEach((m, i) => f.set(`payment_method_types[${i}]`, m));
  f.set('line_items[0][quantity]', '1');
  f.set('line_items[0][price_data][currency]', 'sgd');
  f.set('line_items[0][price_data][unit_amount]', String(priceCents(env)));
  f.set('line_items[0][price_data][product_data][name]', 'Remove the "Refined by Buni Industries" watermark');
  f.set('line_items[0][price_data][product_data][description]', 'Random Bullshit Refiner: clean exports for this browser session.');
  f.set('metadata[product]', PRODUCT);
  f.set('payment_intent_data[description]', DESCRIPTION);
  f.set('payment_intent_data[metadata][product]', PRODUCT);
  f.set('success_url', `${site}paid.html?session_id={CHECKOUT_SESSION_ID}`);
  f.set('cancel_url', `${site}paid.html?cancelled=1`);
  return f;
}

async function stripeCheckout(env, cors) {
  const r = await stripe(env, 'POST', '/v1/checkout/sessions', checkoutForm(env));
  if (!r.ok || typeof r.body.url !== 'string' || typeof r.body.id !== 'string') {
    // Never pass Stripe's raw error (it can mention account details) to the browser.
    return json(502, { error: 'checkout_failed' }, cors);
  }
  return json(200, { id: r.body.id, url: r.body.url }, cors);
}

async function stripeStatus(env, url, cors) {
  const id = url.searchParams.get('id') || '';
  if (!STRIPE_SESSION_ID.test(id)) return json(400, { error: 'bad_id' }, cors);
  const r = await stripe(env, 'GET', `/v1/checkout/sessions/${encodeURIComponent(id)}`);
  if (r.status === 404) return json(404, { error: 'unknown_session' }, cors);
  if (!r.ok) return json(502, { error: 'status_failed' }, cors);
  const s = r.body;
  const paid = s.payment_status === 'paid' && s.metadata?.product === PRODUCT && s.currency === 'sgd';
  return json(200, { paid }, cors);
}

// ---------------------------------------------------------------- routing

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Grab sends the customer's browser here (a normal page visit, not a call from the site).
    if (url.pathname === '/grab/return' && request.method === 'GET') return grabReturn(env, request, url);

    // Everything else is called by the demo site from the visitor's browser.
    const origin = request.headers.get('Origin') || '';
    const allowed = String(env.ALLOWED_ORIGINS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const cors = corsHeaders(origin, allowed);
    if (request.method === 'OPTIONS') return new Response(null, { status: allowed.includes(origin) ? 204 : 403, headers: cors });
    if (!allowed.includes(origin)) return json(403, { error: 'origin_not_allowed' });

    const route = `${request.method} ${url.pathname}`;
    try {
      if (route === 'GET /config') {
        const methods = [...(grabReady(env) ? ['grab'] : []), ...(stripeReady(env) ? ['stripe'] : [])];
        return json(200, { methods, priceCents: priceCents(env), currency: 'SGD' }, cors);
      }
      if (route === 'POST /grab/checkout' || route === 'GET /grab/status') {
        if (!grabReady(env)) return json(503, { error: 'not_configured' }, cors);
        return route === 'POST /grab/checkout' ? await grabCheckout(env, request, cors) : await grabStatus(env, request, url, cors);
      }
      if (route === 'POST /checkout' || route === 'GET /status') {
        if (!stripeReady(env)) return json(503, { error: 'not_configured' }, cors);
        return route === 'POST /checkout' ? await stripeCheckout(env, cors) : await stripeStatus(env, url, cors);
      }
    } catch {
      return json(502, { error: 'provider_unreachable' }, cors);
    }
    return json(404, { error: 'not_found' }, cors);
  },
};
