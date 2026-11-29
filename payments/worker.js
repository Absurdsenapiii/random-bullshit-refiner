// RBR watermark-removal payments: a Cloudflare Worker.
//
// It does two things and nothing else:
//   POST /checkout   create a S$1 Stripe Checkout Session (cards + GrabPay)
//   GET  /status?id= say whether that Checkout Session has been paid
//
// It never receives résumé content, names or contact details. Card and GrabPay
// details are entered on Stripe's own pages; this worker only ever sees the
// Checkout Session id and whether it is paid.
//
// Configuration (see payments/README.md):
//   STRIPE_SECRET_KEY   secret (wrangler secret put STRIPE_SECRET_KEY)
//   ALLOWED_ORIGINS     comma-separated site origins allowed to call this worker
//   SITE_URL            where the demo lives, e.g. https://absurdsenapiii.github.io/random-bullshit-refiner/
//   PAYMENT_METHODS     optional, default "card,grabpay"
//   PRICE_CENTS         optional, default 100 (S$1.00)
//   STRIPE_API_BASE     optional, for tests only

const PRODUCT = 'rbr-watermark-removal';
const CURRENCY = 'sgd';
const SESSION_ID = /^cs_(test|live)_[A-Za-z0-9]{10,200}$/;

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

function json(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers },
  });
}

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
  const body = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, body };
}

function checkoutForm(env) {
  const site = String(env.SITE_URL || '').replace(/\/?$/, '/');
  const price = Number.parseInt(env.PRICE_CENTS || '100', 10);
  const methods = String(env.PAYMENT_METHODS || 'card,grabpay')
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean);
  const f = new URLSearchParams();
  f.set('mode', 'payment');
  f.set('submit_type', 'pay');
  f.set('locale', 'auto');
  methods.forEach((m, i) => f.set(`payment_method_types[${i}]`, m));
  f.set('line_items[0][quantity]', '1');
  f.set('line_items[0][price_data][currency]', CURRENCY);
  f.set('line_items[0][price_data][unit_amount]', String(price));
  f.set('line_items[0][price_data][product_data][name]', 'Remove the "Refined by Buni Industries" watermark');
  f.set('line_items[0][price_data][product_data][description]', 'Random Bullshit Refiner: clean exports for this browser session.');
  f.set('metadata[product]', PRODUCT);
  f.set('payment_intent_data[description]', 'Random Bullshit Refiner watermark removal');
  f.set('payment_intent_data[metadata][product]', PRODUCT);
  f.set('success_url', `${site}paid.html?session_id={CHECKOUT_SESSION_ID}`);
  f.set('cancel_url', `${site}paid.html?cancelled=1`);
  return f;
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const allowed = String(env.ALLOWED_ORIGINS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const cors = corsHeaders(origin, allowed);

    if (request.method === 'OPTIONS') return new Response(null, { status: allowed.includes(origin) ? 204 : 403, headers: cors });
    if (!allowed.includes(origin)) return json(403, { error: 'origin_not_allowed' });
    if (!env.STRIPE_SECRET_KEY || !env.SITE_URL) return json(503, { error: 'not_configured' }, cors);

    const url = new URL(request.url);

    if (url.pathname === '/checkout' && request.method === 'POST') {
      const r = await stripe(env, 'POST', '/v1/checkout/sessions', checkoutForm(env));
      if (!r.ok || typeof r.body.url !== 'string' || typeof r.body.id !== 'string') {
        // Never pass Stripe's raw error (it can mention account details) to the browser.
        return json(502, { error: 'checkout_failed' }, cors);
      }
      return json(200, { id: r.body.id, url: r.body.url }, cors);
    }

    if (url.pathname === '/status' && request.method === 'GET') {
      const id = url.searchParams.get('id') || '';
      if (!SESSION_ID.test(id)) return json(400, { error: 'bad_id' }, cors);
      const r = await stripe(env, 'GET', `/v1/checkout/sessions/${encodeURIComponent(id)}`);
      if (r.status === 404) return json(404, { error: 'unknown_session' }, cors);
      if (!r.ok) return json(502, { error: 'status_failed' }, cors);
      const s = r.body;
      const paid = s.payment_status === 'paid' && s.metadata?.product === PRODUCT && s.currency === CURRENCY;
      return json(200, { paid }, cors);
    }

    return json(404, { error: 'not_found' }, cors);
  },
};
