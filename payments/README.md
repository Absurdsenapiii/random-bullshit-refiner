# S$1 watermark removal (hosted demo only)

On the hosted demo at https://absurdsenapiii.github.io/random-bullshit-refiner/
the free download is a **PDF** with a small grey line, **"Refined by Buni
Industries"**. For **S$1** visitors remove the line and unlock **DOCX,
Markdown, Text, JSON and Copy**. Those formats stay locked before paying
because a line in an editable file takes one keystroke to delete. Self-hosted
copies of RBR never show the watermark or lock any format.

There are two ways to take the S$1. They can run side by side.

| | Automatic checkout (**on now: Stripe**) | Scan-to-pay QR (off) |
| --- | --- | --- |
| How visitors pay | On **Stripe Checkout**: scan a **PayNow** QR with PayLah! or any banking app, **GrabPay**, or a card (whatever the Stripe Dashboard has on). GrabPay direct with Grab can be added (One-time Charge API) | Scan your Grab merchant QR with **Grab, PayLah! or any banking app (PayNow)**, type S$1 |
| Unlock | Automatic, once Stripe (or Grab) confirms the payment | Visitor presses **I've paid** (on trust: a static QR cannot tell the site anything, so anyone could press it) |
| Setup | Cloudflare Worker + a Stripe key and/or Grab online-payment credentials (below) | None |

Live setup (2026-12-02): worker `https://rbr-payments.buni-industries.workers.dev`
with a Stripe restricted key; Stripe Dashboard has Cards, PayNow, GrabPay and
Apple Pay on; repository variables `RBR_PAY_URL` = the worker and
`RBR_PAY_QR` = `off`.

## Scan-to-pay QR (off)

Switched off because it can't verify payments. To bring it back (for example
alongside Stripe), set `RBR_PAY_QR` to `on`.

The site shows your **Grab merchant SGQR** (GrabPay + PayNow, payee *Central
Grading Bank Of Singapore - Suntec*). Payments go from the visitor's app
straight into your GrabMerchant account, exactly as at a shop counter. The
visitor then presses **I've paid S$1** and the line disappears for that tab.

- `client/pay/grab-paynow-qr.svg`: the on-screen QR, re-drawn crisply from your
  QR's exact payload (decoded and checked to be identical, payload unchanged:
  the payer types the amount).
- `client/pay/grab-paynow-card.jpg`: your Grab QR card, for visitors on a phone
  ("Save the QR", then scan it from the gallery in their app).
- The payee name shown in the steps is `QR_PAYEE` in `client/src/browser/backend.ts`.

To **replace** the QR, swap those two files (keep the names) and update
`QR_PAYEE`. To **turn it off**, set the repository variable `RBR_PAY_QR` to
`off` (Settings → Secrets and variables → Actions → Variables) and re-run the
Demo site workflow. Local builds only include it with `VITE_RBR_PAY_QR=on`.

Payments appear under **Finance → Transactions** in the GrabMerchant portal.
Add your bank account there (Store profile) so payouts can reach you.

## Automatic checkout (optional)

With the payment worker set up, visitors can also pay on Grab's or Stripe's
own page and the site unlocks by itself:

- **GrabPay**, paid directly to your **Grab merchant account** (Grab's
  One-time Charge API), and/or
- **Card, PayNow, Apple Pay…** through **Stripe Checkout** (whatever your
  Stripe Dashboard has switched on).

Each way to pay switches on by itself once its secrets are set, so you can run
Grab only, Stripe only, or both. Visitors pay in a new tab; their work stays in
the original tab, which unlocks by itself once Grab or Stripe confirms.

## How it works

```
Browser tab (demo)              Cloudflare Worker (payments/worker.js)            Grab / Stripe
──────────────────              ──────────────────────────────────────            ─────────────
"Pay S$1 with GrabPay" ──POST /grab/checkout──▶ signs a S$1 charge (charge/init) ──▶ Grab
opens new tab  ◀────────── { id, link } ───────  + consent link (OAuth, PKCE)
                customer approves on Grab's page ─────────────────────────────────▶ Grab
                Grab redirects to /grab/return ─▶ token + charge/complete ────────▶ Grab
polls every 5 s ──GET /grab/status?id=─────────▶ one-time-charge status ──────────▶ Grab
unlocks exports ◀────────── { paid } ───────────

"Card, PayNow and more" ──POST /checkout───────▶ Stripe Checkout Session ─────────▶ Stripe
polls ──GET /status?id=────────────────────────▶ retrieves the session ───────────▶ Stripe
```

- The worker holds your Grab and Stripe secrets; the browser never sees them.
- The worker never receives résumé text, names or contact details. Wallet and
  card details are entered on Grab's and Stripe's own pages.
- The worker keeps no database. Each Grab charge's PKCE verifier and OAuth
  state are derived from your secrets, so nothing needs storing.
- If a customer approves in the Grab app but never comes back to the return
  page (closed the tab, app switch), the RBR tab's status check finishes the
  charge itself.
- A paid unlock lasts for that browser tab (it survives a reload; the tab keeps
  only the payment reference in `sessionStorage`).
- This is a fair-play paywall, not DRM. RBR is open source, so a determined
  person can remove the line in their own copy. That's fine: the price is for
  convenience and support.

## 1. GrabPay (your Grab merchant account)

### Get your online-payment credentials from Grab

Your GrabMerchant portal account is for receiving GrabPay. Websites use Grab's
**online** payment API, which needs five credentials that Grab sends in an
**activation email** (the same ones Grab's WooCommerce and Shopify plugins ask
for):

| Credential | Secret? |
| --- | --- |
| Partner ID | keep private |
| Partner Secret | **secret** |
| Client ID | keep private |
| Client Secret | **secret** |
| Merchant ID | keep private |

If you don't have that email, ask Grab to enable **GrabPay online payments
(One-time Charge)** for your merchant account: through the GrabMerchant Help
Centre (Payment Services), your Grab account manager, or
https://developer.grab.com/. When they ask for your URLs, give them:

- **Redirect URL:** `https://rbr-payments.<your-subdomain>.workers.dev/grab/return`
  (you get the exact address in step 3 below; you can deploy first and send it after)
- **Website:** `https://absurdsenapiii.github.io/random-bullshit-refiner/`

Grab may first give you **staging** (test) credentials. Use them with
`GRAB_ENV = "staging"` in `wrangler.toml`, then switch to `"production"` with
the live credentials.

Also add your **bank account** in the GrabMerchant portal (Store profile) so
payouts can reach you.

## 2. Stripe (optional: card, PayNow, Apple Pay)

1. In the [Stripe Dashboard](https://dashboard.stripe.com/), **Settings →
   Payments → Payment methods** decides what visitors see. Cards, PayNow and
   Apple Pay are good for Singapore. (GrabPay can stay off in Stripe when Grab
   handles it directly.)
2. **Developers → API keys**: create a **restricted key** with *Checkout
   Sessions: Write* (or use the secret key). Use a test-mode key (`rk_test_…` /
   `sk_test_…`) first. Keep it private; you paste it straight into Cloudflare
   in step 3.

## 3. Deploy the worker (Cloudflare, free plan)

From this `payments/` folder:

```sh
npx wrangler login                     # opens Cloudflare in your browser
npx wrangler deploy                    # prints your worker URL, e.g. https://rbr-payments.<you>.workers.dev
```

Then set the secrets. Each command asks you to paste the value; it is stored
encrypted in Cloudflare and never written to a file.

```sh
npx wrangler secret put GRAB_PARTNER_ID
npx wrangler secret put GRAB_PARTNER_SECRET
npx wrangler secret put GRAB_CLIENT_ID
npx wrangler secret put GRAB_CLIENT_SECRET
npx wrangler secret put GRAB_MERCHANT_ID
npx wrangler secret put STRIPE_SECRET_KEY        # optional
```

`wrangler.toml` already sets:

| Variable | Value |
| --- | --- |
| `ALLOWED_ORIGINS` | `https://absurdsenapiii.github.io` (only the demo site may call the worker) |
| `SITE_URL` | `https://absurdsenapiii.github.io/random-bullshit-refiner/` |
| `PRICE_CENTS` | `100` (S$1.00) |
| `GRAB_ENV` | `production` (`staging` while testing with Grab's sandbox credentials) |

Check it: open `https://rbr-payments.<you>.workers.dev/config` in a browser.
It answers `origin_not_allowed` (correct: only the demo site may ask). The
demo itself shows the pay buttons once the next step is done.

## 4. Turn it on for the website

In the GitHub repository: **Settings → Secrets and variables → Actions →
Variables → New repository variable**:

- Name: `RBR_PAY_URL`
- Value: your worker URL from step 3

Then re-run the **Demo site** workflow (Actions → Demo site → Run workflow),
or push any change. The site now shows the watermark and a **Pay S$1 with
GrabPay** button (and **Card, PayNow and more** if Stripe is set).

## 5. Test it

- **Grab staging:** with staging credentials and `GRAB_ENV = "staging"`, pay
  with the test Grab account Grab gives you. Return to the RBR tab: the
  watermark disappears within a few seconds.
- **Stripe test mode:** with a test key, pay with card `4242 4242 4242 4242`
  (any future date, any CVC).

Then switch to live credentials (`wrangler secret put` again, and
`GRAB_ENV = "production"` + `npx wrangler deploy`). Nothing in the site needs
to change.

## Costs and notes

- Grab and Stripe each keep a fee on every payment. On S$1 a large share can
  go to fees, especially any fixed per-transaction part; check your Grab
  merchant agreement and https://stripe.com/sg/pricing.
- Refunds: GrabMerchant portal (Finance → Transactions, searchable by the
  32-character *Partner Transaction ID* the worker creates) or the Stripe
  Dashboard.
- Cloudflare Workers' free plan covers far more requests than a small site needs.
- To change the price, set `PRICE_CENTS` in `wrangler.toml`, redeploy, and
  update `PRICE_LABEL` in `client/src/browser/backend.ts`.
- To turn one way to pay off, delete its secrets
  (`npx wrangler secret delete GRAB_CLIENT_SECRET`, or `STRIPE_SECRET_KEY`).
  To turn the watermark off entirely, delete the `RBR_PAY_URL` repository
  variable, set `RBR_PAY_QR` to `off`, and re-run the Demo site workflow.

## Development

`tests/payments.test.ts` runs the worker against a fake Grab API and a fake
Stripe API and checks the whole flow with no network and no money. The fake
Grab server verifies requests the way Grab's documentation and official
merchant SDK describe (HMAC request signatures, PKCE, the `X-GID-AUX-POP`
proof of possession), so a signing mistake fails the tests.
