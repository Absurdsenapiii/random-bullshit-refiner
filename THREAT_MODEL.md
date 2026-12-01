# Threat model

Scope: Random Bullshit Refiner 1.0.0 as shipped, run by one person (or a
trusting household) on their own computer or private server.

## Assets

1. **Applicant information:** employment history, education, contact details,
   identity numbers, certificates, screenshots, generated documents.
2. **AI provider credentials:** API keys that cost money and can expose
   account data.
3. **The instance itself:** a running server that can make outbound HTTP
   requests (job URLs, model APIs) and holds a master key.
4. **Integrity of documents:** a résumé must not contain fabricated claims
   that could cost the applicant a job or worse.

## Actors

| Actor | Capability |
| --- | --- |
| The user | Trusted. Controls the instance and its configuration. |
| Malicious website | Runs JavaScript in the user's browser while RBR is open; can send requests to `localhost`. |
| Malicious document author | Crafts files the user uploads (job adverts from strangers, "templates", PDFs). |
| Malicious job advert or web page | Contains hidden instructions aimed at the AI, or redirects aimed at internal services. |
| Compromised or misbehaving model | Returns hostile or fabricated output. |
| Network attacker | Observes or tampers with traffic when RBR is exposed beyond localhost. |
| Other local users or processes | Can reach `127.0.0.1` on the same machine. |
| Cloud AI provider | Receives what the user chooses to send. |

## Trust boundaries

```
 Browser (untrusted page context)  ──HTTP──▶  RBR server  ──HTTPS──▶  Cloud AI provider (third party)
                                               │    │
          uploads, job URLs, OCR text ─────────┘    ├──▶ Local model server (allowlisted)
          (untrusted content)                       ├──▶ Public web (job listing fetch, SSRF-guarded)
                                                    └──▶ Disk: SQLite (optional, encrypted)
```

## Threats and mitigations

| # | Threat | Mitigation | Test |
| --- | --- | --- | --- |
| T1 | A website the user visits calls RBR's API on `localhost` (CSRF) | Per-session CSRF token header on every state change; `SameSite=Strict` cookie; Origin and `Sec-Fetch-Site` checks; JSON bodies (preflighted cross-origin). Guards key off the matched route, so percent-encoded paths (`/%61pi/…`) cannot skip them; a pre-handler refuses any API handler without a guarded session | `api.test.ts` CSRF, encoded paths |
| T2 | DNS rebinding: a website re-points its domain to 127.0.0.1 to read RBR responses | Host-header allowlist on every request, static files included | `api.test.ts` Host |
| T3 | Clickjacking the purge or consent buttons | `frame-ancestors 'none'`, `X-Frame-Options: DENY` | `api.test.ts` headers |
| T4 | XSS through extracted text, job adverts or model output | React text rendering only (no HTML sinks, enforced by a static test); strict CSP with no inline scripts; Markdown export escapes link, image and HTML syntax in content and in model-written headings | `static.test.ts`, `units.test.ts` |
| T5 | SSRF via the job URL: reaching cloud metadata, routers, RBR itself, Ollama | Scheme/port/credential checks; DNS resolved by RBR with every answer vetted against private/reserved ranges (IPv4, IPv6, mapped, NAT64, 6to4); connection pinned to the vetted IP; redirects re-checked per hop; size and content-type limits; a 25-second overall deadline across robots.txt, redirects and the page | `network.test.ts` |
| T5b | A hostile page or robots.txt freezing the server (ReDoS) | Page text, JSON-LD, meta tags and robots wildcards are handled by linear-time scanners, not backtracking regexes; listing extraction runs in a time-limited worker | `units.test.ts` timing, `network.test.ts` |
| T6 | Pointing the model client at an attacker or internal endpoint | Base URLs for local/compatible servers come from an administrator allowlist; cloud base URLs are fixed; `redirect: 'error'` on provider calls | `api.test.ts` allowlist |
| T7 | Malicious uploads: executables, polyglots, ZIP bombs, XXE, macro documents, path traversal, decompression bombs, parser exploits | Magic-byte allowlist with extension match; executables refused; DOCX archive limits (entries, declared and actual size), macro and traversal checks; XML tokenizer without entity expansion, DTDs refused; image pixel limits from headers; PDF/DOCX parsing in workers (two at a time) with a heap cap, a timeout and a resident-memory watchdog that stops compression bombs decoding outside the heap; uploads never touch disk; the file cap is re-checked after parsing; filenames only displayed, never used as paths | `ingest.test.ts`, `api.test.ts` uploads |
| T8 | Prompt injection in documents or adverts trying to exfiltrate keys, change settings or add fake qualifications | Credentials are never in prompts; the model has no tools and its output is schema-validated data only (unknown fields dropped); settings change only through authenticated user requests; untrusted text fenced with per-request random boundaries and an explicit system rule; local injection heuristics warn the user; evidence for every fact must be found in the **candidate's** material (text from a job advert does not count); answers can only have the placeholders that request created restored, placeholder-shaped text in inputs is defused, and ID numbers and dates of birth are never filled into documents (a leftover placeholder is flagged) | `pipeline.test.ts` injection, `units.test.ts` restoration |
| T9 | Fabricated claims reaching the final document | Facts must quote evidence that RBR verifies locally; unverified and AI-inferred items start unapproved; generation uses approved items only; output names and numbers not found in the material are flagged; header and signature are built locally | `pipeline.test.ts` |
| T10 | Credential disclosure via API responses, logs, errors, URLs, exports or the browser | Keys never returned (masked tail only); scrubbed from error text; log redaction and no body logging; header-only key transport (Gemini key never in the URL); not stored in browser storage (static test); not in exports | `api.test.ts`, `providers.test.ts`, `static.test.ts` |
| T11 | Theft of the data directory | Projects and keys encrypted with AES-256-GCM under a master key kept outside the data directory; nothing written unless the user saves; retention auto-deletes | `api.test.ts` projects |
| T12 | Unintended disclosure to cloud providers | Server-enforced consent per destination, content type (text or image) and redaction setting, with exact outbound preview; changing redaction asks again; provider settings locked while a request runs; redaction on by default for cloud and network; contact details never sent; no silent fallback between providers; Ollama "cloud" models treated as cloud | `pipeline.test.ts` consent, `api.test.ts` settings lock |
| T13 | Session hijacking or cross-session access | 256-bit random session ids; `HttpOnly` cookie; server-side lookup; every object looked up within the caller's session; ids rotated on login and purge | `api.test.ts` isolation |
| T14 | Exposure beyond localhost without protection | Startup refuses non-loopback binding without an access token (or the explicit container opt-in); token compared in constant time; sign-in rate limited by client address, with proxy trust limited to a fixed number of hops so `X-Forwarded-For` cannot be forged to dodge it; HTTPS proxy documented | `api.test.ts` auth, `units.test.ts` proxy trust |
| T15 | Resource exhaustion (memory, CPU, cost) | Body limits, per-session upload and source caps, prompt size cap, OCR serialised with timeouts, rate limits on model calls, one model call per session at a time, session cap with eviction of empty unauthenticated sessions | `api.test.ts` limits |
| T16 | Supply-chain compromise | Few runtime dependencies, exact versions in `package-lock.json` (initially resolved with a two-week publication-age cut-off); RBR needs no install scripts (the only one in the tree is tesseract.js's donation banner); nothing is loaded from a CDN at runtime | Manual review |

## Hosted demo payments (watermark removal)

| # | Threat | Mitigation | Test |
| --- | --- | --- | --- |
| P1 | Grab or Stripe secret exposure | Secrets live only in the Cloudflare Worker as Worker secrets; the browser receives only a payment id and link; Grab and Stripe error bodies are not passed through | `payments.test.ts` |
| P2 | Unlocking without paying | The worker asks Grab (one-time-charge status, HMAC-signed) or Stripe (paid, SGD, this product) before reporting paid; made-up or foreign ids do not unlock | `payments.test.ts` |
| P3 | Other sites abusing the worker | CORS allowlist (`ALLOWED_ORIGINS`) on every route the site calls; preflight refused for other origins. The Grab return route accepts only a state signed by the worker within the last hour, and redirects only to the fixed `SITE_URL` | `payments.test.ts` |
| P4 | Phishing via a tampered payment link | The browser opens only Grab's consent page (`partner-api.grab.com` or its staging host) or `https://checkout.stripe.com/` | `payments.test.ts` |
| P4b | Stolen Grab consent code | PKCE (S256) with a verifier only the worker can derive; the code is single-use at Grab | `payments.test.ts` |
| P5 | Résumé data reaching the payment path | The payment calls carry no body data; the demo's CSP allows exactly one extra origin (the worker) | `static.test.ts` |
| P6 | Someone deletes the line from a downloaded file | Before paying, only PDF downloads; DOCX, Markdown, Text, JSON and Copy are refused until the S$1 unlock. Editing the PDF, retyping the preview or changing RBR's open-source code is accepted: the watermark is a fair-play paywall, not DRM | `payments.test.ts` |
| P7 | Pressing *I've paid* on the scan-to-pay QR without paying | Accepted: a static QR cannot report payments to a static site, so the QR option works on trust and says so | `payments.test.ts` |
| P8 | A contribution swaps the QR so payments go elsewhere | The QR files (`client/pay/`) and `QR_PAYEE` change only through reviewed commits; the payee name shown in the steps lets payers spot a mismatch in their app | Manual review |

## Residual risks and non-goals

- **Local attackers with the user's privileges** can read process memory, the
  data directory and environment variables. RBR does not defend against a
  compromised operating system.
- **Other local users** on a shared machine can reach `127.0.0.1:8484`. Without
  an access token they can use the instance, including any server-wide API key.
  Set `RBR_ACCESS_TOKEN` on shared machines.
- **Single tenant:** everyone with the access token shares server-wide keys and
  saved projects.
- **Language models are not secure parsers.** Injection may still distort a
  model's output (for example, poor wording). RBR's defence is that output
  cannot act, and facts need human approval.
- **Pattern-based redaction** can miss identifiers.
- **Cloud provider handling** of data is outside RBR's control.
- **Deletion** cannot reach backups, snapshots, downloaded files or provider copies.
- **Not independently audited.**
