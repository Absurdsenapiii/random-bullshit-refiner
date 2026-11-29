# Architecture

RBR is one small Node.js process that serves a prebuilt React interface and a
JSON API. No database server, no queue, no external services of its own.

```
┌──────────────────────── Browser (same origin only) ────────────────────────┐
│ React UI: steps 1–4, provider settings, privacy dashboard, consent, purge   │
│ Holds a mirror of the workspace; sends debounced PATCHes; never holds keys  │
└───────────────┬─────────────────────────────────────────────────────────────┘
                │ HTTP (cookie session + CSRF header)
┌───────────────▼──────────────────────── RBR server (Fastify) ───────────────┐
│ onRequest guard: Host allowlist · Origin/Sec-Fetch · session · auth · CSRF  │
│ onSend: CSP and security headers                                           │
│                                                                            │
│  ingest/            pipeline/                providers/        export/     │
│  detect (magic)     engine (orchestration)   registry          pdf (PDFKit)│
│  sandbox ─▶ worker  prompts (fenced data)    anthropic         docx (docx) │
│   pdf.js · DOCX     schemas (zod, lenient)   openai (+compat)  md/txt/json │
│  image (strip EXIF) redact (vault)           gemini            fonts       │
│  ocr (tesseract.js) verify (evidence/claims) ollama                        │
│  jobfetch + html    ▲                        demo (rules)                  │
│   (SSRF guard)      │ consent enforced here                                │
│                                                                            │
│  store/sessions (RAM only)      store/database (SQLite, optional, AES-GCM) │
└────────────────────────────────────────────────────────────────────────────┘
```

## Why TypeScript on Node.js only

The suggested baseline was a Python FastAPI backend. RBR uses one TypeScript
runtime for both halves instead:

- **One runtime to install** (Node.js 22.18+) on Windows, macOS and Linux.
  Node runs the server's TypeScript directly (type stripping), so there is no
  server build step.
- **Local OCR without system binaries:** tesseract.js is WebAssembly, so OCR
  works the same on every OS and in Docker without `apt install tesseract`.
- **Built-in SQLite** (`node:sqlite`) and **built-in crypto** (OpenSSL)
  mean no native add-ons to compile.
- Shared types and the document markup are used by both server and client.

## Request lifecycle

1. `onRequest` hook (`app.ts`): rejects unknown `Host` headers (421), foreign
   `Origin`/cross-site fetches (403), looks up or creates the session (cookie
   `rbr_sid`, `HttpOnly`, `SameSite=Strict`), enforces the access token if
   configured, and checks the CSRF header on state-changing methods.
2. Route handler validates the body with zod (`validation.ts`), works on the
   caller's session only, and returns the updated workspace.
3. `onSend` adds CSP and security headers; API responses are `no-store`.
4. The error handler maps known errors to `{ error: { code, message } }`,
   scrubbing secrets. Unknown errors become a generic 500.

## Data model (`shared/types.ts`)

- **Workspace** (per session, RAM): `dumpText`, `contact`, `sources[]`,
  `target` (text, URL, fetched listing), `profile`, `documents`, `options`.
- **CandidateProfile:** `entries[]` (one per job, qualification, skill...) with
  `origin` (`stated` | `inferred` | `user`), `evidence` (verbatim quote),
  `verified` (checked locally), `status` (`approved` | `pending` |
  `rejected`) and `issues[]`; plus `requirements`, `questions`, `flags`,
  `suggestions`, `target`.
- **GeneratedDocument:** `sections[]` of `{ kind, heading, content, local }`.
  `content` uses **doclite**, a tiny markup (`### entry`, `*meta*`, `- bullet`,
  `**bold**`) parsed identically by the preview and every exporter
  (`shared/doclite.ts`). `local` sections (contact header, signature) are built
  by RBR, never by the model. `checks[]` lists unverifiable claims.

## The pipeline (`server/src/pipeline/engine.ts`)

**Refine**

1. Assemble candidate material (typed notes plus included candidate files,
   labelled generically so filenames are not sent) and target material (typed
   role, fetched listing, included advert files).
2. Determine the destination (`device` | `network` | `cloud` | `none`) from the
   provider and base URL. For `network`/`cloud`, require a consent record for
   that exact destination, or throw `ConsentRequired` (HTTP 428) with an
   outbound preview containing the exact text.
3. Redact (default for `network`/`cloud`): contact values, custom terms, then
   patterns (emails, phones, URLs, IDs, DOB, addresses) become `[[CAT_n]]`
   placeholders in the session's vault.
4. Prompt: system rules (security, truthfulness, schema) plus user message with
   data blocks fenced by a fresh random nonce (`<<<CANDIDATE_NONCE>>>`).
5. Call the adapter; parse JSON leniently (zod per item; unknown fields
   dropped). On invalid JSON, one repair call; then a clear error.
6. Restore placeholders, re-id entries locally, **verify** each entry's
   evidence against the candidate material (not the job advert), check dates,
   numbers and organisations, add local sensitive-data and injection flags.
   Stated, verified, issue-free entries start approved; all others pending.

**Generate:** only approved entries (compact JSON), answers, accepted
suggestions, target and the user's instructions are sent, redacted. Résumé and
cover letter are separate calls. Output sections are cleaned, the local header
and signature added, and **claim checks** flag numbers, multi-word proper
names and acronyms that do not appear in the user's material, approved
profile or job advert.

**Regenerate section:** the whole document is context, but only the chosen
non-local section is replaced; its checks are recomputed.

## Providers (`server/src/providers/`)

Each adapter implements `listModels` and `chat` against the provider's
documented REST API with `fetch` (no SDKs): Anthropic Messages, OpenAI Chat
Completions (and compatible servers), Gemini `generateContent` (key in
`x-goog-api-key`), Ollama `/api/chat` (context window sized to the prompt,
`think` switch). Errors map to a small set of codes (`auth`, `rate_limit`,
`overloaded`, `timeout`, `network`, `truncated`, `context_length`,
`invalid_response`, …) with retry-after where given. The **demo** adapter is a
rule engine that receives the structured task instead of a prompt; it only
reuses the user's own sentences.

## Ingestion (`server/src/ingest/`)

- `detect.ts`: magic-byte identification, extension match, executable refusal,
  text decoding.
- `sandbox.ts` + `parse-worker.ts`: PDF (pdf.js, no XFA/fonts/eval) and DOCX
  (fflate + tokenizer) parsing in a `worker_thread` with heap limits and a
  timeout.
- `image.ts`: header-based dimension limits; metadata stripping for PNG, JPEG
  and WebP without re-encoding.
- `ocr.ts`: tesseract.js with local language data, no cache writes,
  serialised, time-limited.
- `jobfetch.ts` + `html.ts`: SSRF-guarded fetch with DNS pinning, manual
  redirects, robots.txt (RFC 9309), size and time caps; JSON-LD `JobPosting`
  first, visible text otherwise; login walls detected and refused.

## Storage (`server/src/store/`)

- `sessions.ts`: RAM only. TTL sweep, capacity eviction (empty unauthenticated
  sessions first), wipe on purge (image buffers zero-filled).
- `database.ts`: optional SQLite file created on first save. Tables `projects`
  and `credentials`. AES-256-GCM via `crypto.ts` with purpose-bound AAD.
  `secure_delete=ON`, retention sweep hourly, `purgeAll` vacuums and removes
  the file.

## Exports (`server/src/export/`)

PDF via PDFKit (real text, single column, system TrueType fonts when
available, WinAnsi fallback with a warning), DOCX via `docx` (Word Title,
Heading 1 and bullet numbering styles), Markdown (escaped), plain text, and
JSON (document plus approved profile mapped to JSON Resume).

## Front end (`client/src/`)

React 19 without a state library: `state.tsx` holds the workspace mirror,
debounced patching, toasts and the consent flow (`withConsent` retries an
action after the user allows). Components per step plus panels. All content is
rendered as text nodes; the preview renders doclite blocks to React elements.
Language mode (casual or professional) swaps every label via `copy.ts`.

## The in-browser demo site

`npm run build:pages` builds the same interface as a static site for GitHub
Pages (`.github/workflows/pages.yml` deploys it on every push to `main`). There
is no server: `client/src/browser/install.ts` intercepts the app's `/api/*`
requests and `client/src/browser/backend.ts` answers them inside the tab, reusing
the server's own pipeline, verification, parsing and export modules. Those
modules therefore avoid Node-only imports (random ids come from Web Crypto in
`shared/random.ts`; PDF layout lives in `export/pdf-render.ts`). The demo:

- offers only the offline demo engine (no API keys in browsers, no AI calls);
- reads PDF, DOCX, text and images in the tab, with OCR from self-hosted
  Tesseract WebAssembly files (no CDN);
- exports PDF (standard fonts), DOCX, Markdown, text and JSON in the tab;
- cannot fetch job links (browsers block cross-site reads) and never stores
  anything: closing or reloading the tab erases everything;
- carries a strict Content-Security-Policy meta tag (`default-src 'self'`,
  plus `'wasm-unsafe-eval'` for the OCR engine), since Pages cannot send headers.

The normal server build excludes all of this (the branch is removed at build time).

## Testing

`npm test` runs the `node:test` suites across units, ingestion, network safety,
provider adapters (against a local fake server), HTTP security, the pipeline
(scripted mock providers) and static privacy checks of the source tree. No
test uses the internet, a real provider, or real personal data.
