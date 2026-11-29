# S$1 watermark removal (hosted demo only)

The hosted demo at https://absurdsenapiii.github.io/random-bullshit-refiner/
can add a small grey line, **"Refined by Buni Industries"**, to exported
documents. Visitors remove it for **S$1** by card or **GrabPay**, paid through
**Stripe Checkout** in a new tab. Their work stays in the original tab, which
unlocks by itself once Stripe confirms the payment.

Self-hosted copies of RBR never show the watermark.

Until you finish the steps below, the live site has **no watermark at all**.

## How it works

```
Browser tab (demo)              Cloudflare Worker (payments/worker.js)       Stripe
──────────────────              ──────────────────────────────────────       ──────
"Remove it for S$1"  ──POST /checkout──▶  creates Checkout Session  ──────▶  S$1, card + GrabPay
opens new tab  ◀──────── { id, url } ─────                                  customer pays on Stripe
polls every 3 s ──GET /status?id=──────▶  retrieves the session  ─────────▶  payment_status
unlocks exports ◀──────── { paid } ───────
```

- The worker holds your Stripe **secret key**; the browser never sees it.
- The worker never receives résumé text, names or contact details. Card and
  GrabPay details are entered on Stripe's own pages.
- A paid unlock lasts for that browser tab (it survives a reload; the tab keeps
  only the Stripe session id in `sessionStorage`).
- This is a fair-play paywall, not DRM. RBR is open source, so a determined
  person can remove the line in their own copy. That's fine: the price is for
  convenience and support.

## One-time setup (about 20 minutes)

You need a Stripe account registered in Singapore (GrabPay through Stripe is
available to Singapore and Malaysia accounts) and a free Cloudflare account.

### 1. Stripe

1. Sign in to the [Stripe Dashboard](https://dashboard.stripe.com/) and stay in
   **Test mode** for now.
2. **Settings → Payment methods**: turn on **Cards** and **GrabPay**.
3. **Developers → API keys**: copy the **Secret key** (`sk_test_…`). Keep it
   private; you will paste it straight into Cloudflare in step 2.

### 2. Cloudflare Worker

From this `payments/` folder:

```sh
npx wrangler login                     # opens Cloudflare in your browser
npx wrangler deploy                    # prints your worker URL, e.g. https://rbr-payments.<you>.workers.dev
npx wrangler secret put STRIPE_SECRET_KEY   # paste the sk_test_… key when asked
```

`wrangler.toml` already sets:

| Variable | Value |
| --- | --- |
| `ALLOWED_ORIGINS` | `https://absurdsenapiii.github.io` (only the demo site may call the worker) |
| `SITE_URL` | `https://absurdsenapiii.github.io/random-bullshit-refiner/` |
| `PAYMENT_METHODS` | `card,grabpay` |
| `PRICE_CENTS` | `100` (S$1.00) |

### 3. Turn it on for the website

In the GitHub repository: **Settings → Secrets and variables → Actions →
Variables → New repository variable**:

- Name: `RBR_PAY_URL`
- Value: your worker URL from step 2

Then re-run the **Demo site** workflow (Actions → Demo site → Run workflow),
or push any change. The site now shows the watermark and the S$1 button.

### 4. Test it (test mode, no real money)

On the live site: generate a résumé, press **Remove it for S$1**, and in the
Stripe tab pay with test card `4242 4242 4242 4242` (any future date, any CVC),
or choose GrabPay and approve the test payment. Return to the RBR tab: the
watermark disappears within a few seconds.

### 5. Go live

1. Complete Stripe account activation (business details, bank account).
2. In live mode, check Cards and GrabPay are enabled.
3. Run `npx wrangler secret put STRIPE_SECRET_KEY` again with the **live**
   `sk_live_…` key.

Nothing in the site needs to change.

## Costs and notes

- Stripe keeps a fee on every payment, including a fixed part, so on S$1 a
  large share goes to fees. Check current rates at
  https://stripe.com/sg/pricing.
- Refunds, receipts and disputes are handled in your Stripe Dashboard.
- Cloudflare Workers' free plan covers far more requests than a small site needs.
- To change the price, set `PRICE_CENTS` in `wrangler.toml`, redeploy, and
  update `PRICE_LABEL` in `client/src/browser/backend.ts`.
- To turn payments off, delete the `RBR_PAY_URL` repository variable and
  re-run the Demo site workflow.

## Development

`tests/payments.test.ts` runs the worker against a fake Stripe API and checks
the whole flow (checkout parameters, confirmation, watermark on and off) with
no network and no money.
