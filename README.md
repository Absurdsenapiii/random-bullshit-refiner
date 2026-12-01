# Random Bullshit Refiner™ (RBR)

**Your bullshit. Your hardware. Your keys. Your data.**
*We refine bullshit. We don't harvest it.*

**[▶ Try it in your browser](https://absurdsenapiii.github.io/random-bullshit-refiner/)**: no install, no account. The demo runs entirely inside your browser tab (nothing is uploaded or saved) using the offline demo rules. Install RBR for AI writing with your own keys or a local model.

On the hosted demo, the free download is a PDF with a small "Refined by Buni Industries" line. S$1 removes the line and unlocks DOCX, Markdown, Text, JSON and Copy; visitors pay on Stripe's checkout with PayNow (PayLah! or any banking app), GrabPay or a card, and the page unlocks by itself once Stripe confirms. Self-hosted copies never have the line or the lock. Details: [payments/README.md](payments/README.md).

RBR turns messy, unstructured information about your life and work into
truthful, tailored résumés and cover letters. Dump everything you have
(half-sentences, old CVs, certificates, screenshots), say what you're applying
for, review what RBR found, and export a clean document. No prompt
engineering, no writing skills, no account.

It is a self-hosted, open-source application (MIT). It runs on your own
computer or server, uses **your** AI provider keys (or a local model), and
keeps your information in memory unless you choose to save it.

> Developed by AbsurdSenapiii Labs, BUNI Industries. Programme: HUMANITY FIRST.
> RBR never contacts BUNI Industries or anyone else on its own.

---

## What it does

1. **Dump your bullshit.** A big text box plus file uploads: PDF, DOCX, TXT,
   Markdown, PNG, JPEG, WebP. Text is extracted on your instance; images are
   read with local OCR (or, with your permission, your AI provider's vision
   model). You review and correct every extracted text before it is used.
2. **Tell us what you're applying for.** Any mix of job title, company, job
   advert, free-form instructions, a job-listing link (fetched safely), or a
   screenshot of an advert.
3. **Refine my bullshit.** RBR builds a structured profile: experience,
   education, skills, transferable skills, achievements, a chronology, the
   job's requirements and how you match them, questions about missing details,
   and flags for ambiguous, unsupported or sensitive claims. Every item quotes
   where it came from, and RBR checks that quote against your material. Facts
   are kept apart from AI suggestions. You approve, edit or reject each one.
4. **Review and export.** Generate a résumé, a cover letter or both, choosing
   tone, length, format style (Classic, Modern, Compact), paper size and
   spelling. Edit any section in place, regenerate one section without
   touching the others, and check every flagged name or number. Export to
   **PDF, DOCX, Markdown, plain text or JSON** (including a JSON Resume
   mapping), or copy to the clipboard. Exports are generated on your instance.

RBR **never invents** qualifications, job titles, employers, dates,
certifications, achievements or numbers. Generation uses only items you
approved, and anything in the output that cannot be traced back to your
material is flagged for you to check.

## Quick start

### Option A: Node.js (Windows, macOS, Linux)

Requires **Node.js 22.18 or newer** ([nodejs.org](https://nodejs.org/), the
LTS installer is fine). Nothing else: no Python, no database, no OCR binaries.

```sh
git clone https://github.com/Absurdsenapiii/random-bullshit-refiner.git
cd random-bullshit-refiner
npm start
```

`npm start` installs dependencies on the first run, builds the interface, and
starts the server. Open **http://127.0.0.1:8484**.

To run with a configuration file:

```sh
cp .env.example .env        # Windows PowerShell: Copy-Item .env.example .env
node --env-file=.env scripts/start.mjs
```

### Option B: Docker

```sh
docker compose up -d --build
```

Open **http://localhost:8484**. Data lives in the `rbr-data` volume. The
compose file publishes the port on `127.0.0.1` only, runs as a non-root user
with a read-only filesystem and no Linux capabilities.

### Try it without any AI

The **Offline demo** provider (selected by default) uses simple, transparent
rules on your own text. There's no AI, no key and no network. Press **Load fictional example** in
step 1 to see the whole flow. Results are rough; connect a real model for
proper writing.

## Choosing an AI provider

Open **Provider** (top right). Keys go to your RBR server once and are never
sent back to the browser, written to logs, or put in exports.

| Provider | Where your data goes | Setup |
| --- | --- | --- |
| **Anthropic Claude** | Anthropic's API, under your account | Paste an API key, press *Test connection and load models*, pick a model |
| **OpenAI** | OpenAI's API, under your account | Same |
| **Google Gemini** | Google's API, under your key | Same. Free-tier keys may let Google use content; check their terms |
| **Ollama** | The Ollama server you allow (default: this machine) | [Install Ollama](https://ollama.com), `ollama pull qwen3.5:4b` (or any model), select it |
| **OpenAI-compatible** | A llama.cpp / vLLM / LM Studio / LocalAI server you allow | Add its URL to `RBR_COMPAT_ENDPOINTS`, then select it |
| **Offline demo** | Nowhere | Nothing to set up |

Keys can also come from the environment (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`,
`GEMINI_API_KEY`, `RBR_COMPAT_API_KEY`, or `*_FILE` Docker secrets). With
`RBR_MASTER_KEY` set, you can store keys encrypted on the server.

Model lists come from each provider's API, so new model generations work
without an RBR update. You can also type any model identifier.

**Before anything is sent to a cloud or network provider, RBR shows you
exactly what will be sent and asks.** It never falls back to another provider
if the one you chose fails.

### Fully offline

Install Ollama and pull a model while online, then RBR works with no network
at all: text extraction, OCR, refinement, generation and export all run on
your machine. Hardware needs depend on the model you choose: small models
(around 4B parameters) run on ordinary laptops but are slower and write less
well than large hosted models. As a reference point, a 4B model on a thin
laptop without a discrete GPU took about 5 minutes to refine the fictional
example and about 3 minutes to write both documents. Set **Reasoning** to
*Off* for thinking models to save time, and raise the timeout if needed.

## Privacy and security in one minute

- No telemetry, analytics, tracking, ads, accounts, external fonts or remote assets.
- Binds to `127.0.0.1` by default. Listening on other interfaces requires an access token.
- Applicant data lives in server memory only, until you save a project, purge, or the session expires (2 hours idle by default).
- Optional local projects, encrypted with AES-256-GCM when `RBR_MASTER_KEY` is set, auto-deleted after 30 days of inactivity.
- Optional redaction swaps names, emails, phone numbers, links, ID numbers and addresses for placeholders before cloud calls, and restores them locally.
- **Purge My Bullshit** deletes everything RBR manages, with an honest explanation of what deletion cannot reach.
- The **Privacy** dashboard shows where everything is, who receives it, and a log of what left your instance.

Read [PRIVACY.md](PRIVACY.md), [SECURITY.md](SECURITY.md) and
[THREAT_MODEL.md](THREAT_MODEL.md) for the details, and
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how it fits together.

## Configuration

Everything is optional; see [.env.example](.env.example) for the full list.
The most useful settings:

| Variable | Default | Meaning |
| --- | --- | --- |
| `RBR_HOST` / `RBR_PORT` | `127.0.0.1` / `8484` | Where to listen |
| `RBR_ACCESS_TOKEN` | none | Required when listening beyond localhost |
| `RBR_ALLOWED_HOSTS` | none | Extra host names you serve RBR under |
| `RBR_OLLAMA_ENDPOINTS` | `http://127.0.0.1:11434,http://localhost:11434` | Allowed Ollama servers |
| `RBR_COMPAT_ENDPOINTS` | none | Allowed OpenAI-compatible servers |
| `RBR_DATA_DIR` | your OS app-data folder | Saved projects and stored keys |
| `RBR_MASTER_KEY` | none | Enables encryption at rest (`npm run keygen`) |
| `RBR_PROJECT_RETENTION_DAYS` | `30` | Auto-delete saved projects (0 = keep) |
| `RBR_SESSION_TTL_MINUTES` | `120` | Idle time before a session is wiped |
| `RBR_MAX_UPLOAD_MB` | `10` | Per-file upload limit |
| `RBR_URL_FETCH` | `true` | Allow fetching job listings by URL |

## Exports and ATS

Documents use a single column, standard headings, real text (not images), and
Word's built-in heading and list styles. That is what applicant tracking
systems parse best, but no tool can guarantee that every ATS will read every
document perfectly, and RBR does not claim to.

## Development

```sh
npm install
npm run dev         # API on :8484 with auto-restart + Vite dev server on :5173
npm test            # automated tests (mock providers, synthetic data, no network)
npm run typecheck   # TypeScript, all of server, client and tests
npm run build       # production build of the interface into dist/client
npm run check       # all of the above
npm run build:pages # the static in-browser demo site into dist/pages
npm run preview:pages  # serve it at http://127.0.0.1:4173/random-bullshit-refiner/
```

The server is TypeScript run directly by Node's built-in type stripping (no
compile step). See [CONTRIBUTING.md](CONTRIBUTING.md).

```
client/        React + TypeScript interface (built to dist/client, served by the server)
client/src/browser/  In-browser backend used only by the static demo site (GitHub Pages)
server/src/    Fastify API: security, ingestion, providers, pipeline, exports, storage
shared/        Types and the "doclite" document markup used by both sides
tests/         node:test suites with mock providers and synthetic data
examples/      Entirely fictional inputs, including a prompt-injection sample
scripts/       start (one command), dev, keygen
docs/          Architecture
```

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `RBR needs Node.js 22.18 or newer` | Install the current Node.js LTS. |
| npm warns that `tesseract.js` has an install script | Harmless. It only prints a donation message; RBR does not need it to run. |
| `port 8484 is already in use` | Another program uses it. Set `RBR_PORT=8485` (and open that port). |
| Page says *does not answer to that host name* (421) | You opened RBR under a name it doesn't know (e.g. a LAN IP or a different Docker port). Add it to `RBR_ALLOWED_HOSTS`, e.g. `localhost:9000`. |
| *Your session expired* | Sessions end after 2 hours idle or when the server restarts. Reload. Save a project if you need to keep work. |
| *rejected the API key* (401) | Check the key, and that it belongs to the provider you selected. |
| *rate-limiting* (429) | Wait and retry, or check your provider quota or billing. |
| *stopped because it hit the output limit* | Raise **Max output tokens** in provider settings. |
| *Could not connect to Ollama* | Start Ollama (`ollama serve`), check the model is pulled (`ollama list`). In Docker, Ollama on the host is `http://host.docker.internal:11434`; on Linux make Ollama listen beyond localhost (`OLLAMA_HOST=0.0.0.0`) and firewall it. |
| Model answers are not valid JSON | RBR retries once automatically. Small local models sometimes struggle; try a larger model or set Reasoning to Off. |
| A PDF gives *no text layer* | It is a scan. Export its pages as PNG or JPEG and upload those for OCR. |
| A job link will not fetch | The site may block automated tools (robots.txt), need a login, or build the page with JavaScript. RBR will not work around that. Paste the advert or upload a screenshot. |
| Odd characters or `?` in PDFs | No suitable system font was found. Set `RBR_PDF_FONT_REGULAR` (and `_BOLD`, `_ITALIC`) to TrueType files. |
| Privacy dashboard warns about a synced folder | Your data folder is inside OneDrive, Dropbox or iCloud. Set `RBR_DATA_DIR` to a local folder. |
| Uploads say *Executable files are not accepted* / *contents don't match* | RBR checks the actual file contents. Re-export the document in a supported format. |

## Licence

MIT. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

*Artificial intelligence should make professional opportunities more
accessible without requiring people to surrender control of their personal
information.*
