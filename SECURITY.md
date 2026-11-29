# Security policy

RBR handles employment histories, contact details, identity documents and AI
provider credentials. Treat every RBR instance as holding sensitive data.

**Status:** version 1.0.0 has automated security tests (see `tests/`), a
documented threat model, and one internal adversarial code review (whose eight
findings, including an encoded-path authentication bypass, are fixed with
regression tests). It has **not been independently audited** by a third party.
Do not describe a deployment as security-audited on the strength of this
project alone.

## Reporting a vulnerability

Please report privately. Do not open a public issue for security problems.

- Use the repository host's private vulnerability reporting (for example,
  GitHub: *Security → Report a vulnerability*), or contact the maintainers
  privately through the channel listed on the repository page.
- Include steps to reproduce, the affected version and configuration, and
  the impact. Use fictional data only. Never send real personal information
  or real API keys.
- We aim to acknowledge reports within 7 days and to agree a disclosure date
  with you.

## Supported versions

| Version | Supported |
| --- | --- |
| 1.0.x | Yes |

## Security model (summary)

See [THREAT_MODEL.md](THREAT_MODEL.md) for the full analysis.

- **Localhost by default.** RBR binds to `127.0.0.1`. Binding anywhere else
  refuses to start without `RBR_ACCESS_TOKEN` (minimum 16 characters).
- **Request guards on every API call**, decided from the route the server
  actually matched (so percent-encoded paths such as `/%61pi/…` get the same
  checks), with a second check before every handler: Host-header allowlist
  (defeats DNS rebinding), Origin and `Sec-Fetch-Site` checks, per-session CSRF token,
  `HttpOnly` + `SameSite=Strict` session cookie, body size limits, timeouts and
  rate limits (sign-in, model calls, uploads, URL fetches, session creation).
- **Security headers:** strict Content-Security-Policy (`default-src 'self'`,
  no inline scripts, `frame-ancestors 'none'`), `nosniff`, `no-referrer`,
  `X-Frame-Options: DENY`, COOP/CORP, restrictive Permissions-Policy, HSTS when
  served over HTTPS, `Cache-Control: no-store` on API responses.
- **Credentials** stay server-side: entered keys live in session memory, or are
  encrypted at rest with AES-256-GCM (Node's OpenSSL) under `RBR_MASTER_KEY`,
  which must be kept outside the data directory. Responses only ever contain a
  masked tail. Keys are scrubbed from provider error messages and are never
  logged, put in URLs, or included in exports. The browser never stores keys.
- **Uploads** are identified by content (magic bytes), must match an allowlist
  and their extension, and are processed in memory only. PDF and DOCX parsing
  runs in worker threads (at most two at a time) with a heap cap, a timeout,
  and a resident-memory watchdog that stops compression bombs whose decoded
  data lives outside the heap. DOCX archives are
  checked for size bombs, macro content and path traversal; XML with DTDs is
  refused. Images are size-checked against decompression bombs and stripped of
  metadata (EXIF/GPS, XMP, comments). Executables are refused.
- **URL ingestion** allows only `http(s)` on ports 80/443 without embedded
  credentials, resolves DNS itself, refuses private, loopback, link-local,
  CGNAT, multicast and reserved ranges (IPv4 and IPv6, including mapped and
  NAT64 forms), pins the connection to the vetted address, re-checks every
  redirect hop, honours `robots.txt`, caps size, and enforces a 25-second
  overall deadline across robots.txt, redirects and the page (so slow-drip
  servers are cut off). Page and robots parsing use linear-time scanners, and
  page extraction runs in a time-limited worker.
- **Redaction placeholders** are restored only if the same request created
  them; placeholder-like text in inputs is defused, and ID numbers and dates of
  birth are never written back into documents.
- **Consent** covers one destination, one kind of content (text or images) and
  one redaction setting; provider settings cannot change while a request runs.
- **Model endpoints** for Ollama and OpenAI-compatible servers must be on the
  administrator's allowlist (`RBR_OLLAMA_ENDPOINTS`, `RBR_COMPAT_ENDPOINTS`);
  the browser cannot point RBR at an arbitrary URL.
- **Untrusted content** (uploads, job adverts, web pages, OCR text and model
  output) is fenced in prompts with per-request random boundaries, never
  rendered as HTML, and model output is parsed only as schema-validated data.
  The model has no tools, cannot change settings and never sees credentials.

## Deploying beyond localhost

Only do this if you need RBR on another device. Then:

1. **Generate secrets:** `npm run keygen` gives `RBR_ACCESS_TOKEN` and
   `RBR_MASTER_KEY`. Store them as Docker secrets or in a protected `.env`
   (mode 600), never in the repository.
2. **Terminate HTTPS in front of RBR.** RBR itself speaks plain HTTP. Put it
   behind a reverse proxy and keep RBR bound to `127.0.0.1` on that machine:

   Caddy (automatic certificates):
   ```
   rbr.example.com {
     reverse_proxy 127.0.0.1:8484
   }
   ```
   nginx:
   ```
   server {
     listen 443 ssl http2;
     server_name rbr.example.com;
     ssl_certificate     /etc/letsencrypt/live/rbr.example.com/fullchain.pem;
     ssl_certificate_key /etc/letsencrypt/live/rbr.example.com/privkey.pem;
     client_max_body_size 12m;
     location / {
       proxy_pass http://127.0.0.1:8484;
       proxy_set_header Host $host;
       # Overwrite (do not append to) any client-supplied value:
       proxy_set_header X-Forwarded-For $remote_addr;
       proxy_set_header X-Forwarded-Proto https;
       proxy_read_timeout 300s;
     }
   }
   ```
   Then set `RBR_PUBLIC_ORIGIN=https://rbr.example.com` (Secure cookies, HSTS,
   host allowlist), `RBR_TRUST_PROXY=true` (trust exactly **one** proxy hop,
   so rate limits see the real client address; use a number for more hops, or
   the proxy's address/CIDR) and `RBR_ACCESS_TOKEN`.
3. **Firewall:** allow only 443 (and 80 for certificate issuance) from the
   networks that need it. Never expose port 8484 directly to the internet.
   Prefer a VPN or private network (WireGuard, Tailscale) over public exposure.
4. **Docker:** keep the `127.0.0.1:` prefix on the published port unless you
   have replaced `RBR_TRUST_CONTAINER_NETWORK` with an access token. Keep
   `read_only`, `cap_drop: ALL` and `no-new-privileges`.
5. **Single tenant.** One RBR instance is meant for one person or a household
   that trusts each other. Everyone with the access token can use the
   server-wide API keys and sees the same saved projects. Run separate
   instances for people who should not see each other's data.

## Operating safely

- Keep Node.js and dependencies updated (`npm outdated`, `npm audit`).
  Dependencies are pinned in `package-lock.json`; review updates before
  applying them.
- Rotate API keys at the provider if you suspect exposure, then replace them
  in RBR (Provider → paste new key; or update the environment and restart).
- Rotating `RBR_MASTER_KEY` makes existing encrypted projects and stored keys
  unreadable. Export what you need first, then purge everything.
- Logs default to `warn` and never contain request bodies, cookies, CSRF
  tokens, API keys or filenames. `RBR_ACCESS_LOG=true` adds method, path and
  status only.

### Hosted demo payment worker

The optional S$1 watermark removal on the hosted demo uses a Cloudflare
Worker (`payments/`). Its Grab credentials (partner and client secrets) and
Stripe key are stored only as Worker secrets (`wrangler secret put …`), never
in `wrangler.toml`, the repository, the website build or GitHub. Use a
restricted Stripe key if you prefer (Checkout Sessions: write). If a secret
may have leaked, ask Grab to rotate it or roll it in the Stripe Dashboard, then
run `wrangler secret put` again. The worker answers only the origins in
`ALLOWED_ORIGINS` (apart from Grab's return redirect, which needs a state the
worker signed) and returns no Grab or Stripe error details.

## Known limitations

- No built-in TLS; use a reverse proxy.
- Single shared access token; no per-user accounts or roles.
- Deleted SQLite rows are overwritten (`secure_delete`) and the file is removed
  on purge, but SSD wear-levelling, filesystem snapshots and backups may keep
  old copies. Use full-disk encryption on machines that hold saved projects.
- Prompt-injection defences reduce risk but cannot make a language model
  perfectly obedient. That is why model output can never take actions and why
  every fact needs your approval.
- Redaction is pattern-based and can miss identifiers written in unusual ways.
  Check the exact outbound text in the consent dialog.
