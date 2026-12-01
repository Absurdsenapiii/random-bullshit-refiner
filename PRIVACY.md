# Privacy

RBR exists to help people apply for work **without giving up control of their
personal information**. This document explains exactly what RBR does with
your data. The in-app **Privacy** dashboard shows the same information live.

## The short version

- RBR has **no telemetry**: no analytics, tracking pixels, crash reports,
  update checks, advertising or third-party fonts or assets. It never contacts
  BUNI Industries or anyone else on its own.
- There is **no account** and no central database. Your RBR instance is the
  only RBR involved.
- Your information is held **in the RBR server's memory** while you work. It
  is written to disk only if you press *Save* on a project.
- Nothing is sent to an AI provider until you start refinement or generation,
  and **for cloud or network providers RBR shows you the exact text and asks
  first**. Your permission lasts for the session and covers that provider,
  that kind of content (text or images) and that redaction setting; change any
  of them and RBR asks again. You can withdraw it at any time.
- **Purge My Bullshit** (or *Delete my data*) removes everything RBR manages.

## What RBR processes

| Data | Where it lives | How long |
| --- | --- | --- |
| Your notes, extracted file text, job details, profile, documents | Server memory (your session) | Until you purge, sign out, restart RBR, or the session is idle for `RBR_SESSION_TTL_MINUTES` (default 120) |
| Uploaded files | Read in memory and discarded immediately; never written to disk | Seconds |
| Uploaded images (metadata stripped) | Server memory, for OCR | Same as the session |
| Contact details (name, email, phone, location, links) | Server memory | Same as the session. **Never sent to AI providers**; RBR adds them to documents itself |
| Redaction mappings (placeholder ↔ original) | Server memory | Same as the session |
| API keys you paste | Server memory, or encrypted on disk if you choose *Store encrypted* | Until you remove them or purge |
| Saved projects | `RBR_DATA_DIR/rbr.sqlite`, encrypted with AES-256-GCM if `RBR_MASTER_KEY` is set | Deleted after `RBR_PROJECT_RETENTION_DAYS` (default 30) without changes, or when you delete or purge |
| Language-mode preference | Your browser's local storage | Until you clear it. Contains no personal data |
| Outbound log (time, provider, host, categories sent, token counts) | Server memory | Same as the session. Records categories, never content |

Default `RBR_DATA_DIR` locations: `%LOCALAPPDATA%\RandomBullshitRefiner`
(Windows), `~/Library/Application Support/RandomBullshitRefiner` (macOS),
`~/.local/share/random-bullshit-refiner` (Linux), `/data` (Docker volume). RBR
warns you if this folder appears to be inside a cloud-synced folder.

## Who receives your information

That depends entirely on the provider **you** choose:

- **Offline demo:** nobody. Simple rules run on your RBR server.
- **Ollama / OpenAI-compatible on this machine:** nobody else. The data stays on
  your device. (Ollama models whose name ends in `cloud` run on ollama.com;
  RBR treats those as cloud and asks first.)
- **A model server on your network:** that machine. RBR asks first.
- **Anthropic, OpenAI or Google Gemini:** that company, under **your** API
  account and **their** data-use and retention policies. RBR asks first, shows
  the exact text, and can redact identifiers.

What is sent, when you allow it:

- **Refinement:** your notes and the text of files you ticked *Use*, plus the
  job details. Not your contact form.
- **Generation:** only the profile items you approved, your answers, accepted
  suggestions, the job details and your extra instructions. Not your contact
  details.
- **Reading an image with AI:** the image itself (metadata removed). Redaction
  cannot remove details visible inside an image.
- **Testing a connection:** only your API key, to list available models.

### Self-hosting is not local inference

Running RBR on your own hardware keeps the application, your files and your
saved projects under your control. It does **not** stop a cloud AI provider
from receiving what you send it. For information that never leaves your
device, use a local model (for example Ollama on the same machine) or the
offline demo.

## Redaction

With redaction on (the default for cloud and network providers), RBR replaces
these with placeholders such as `[[EMAIL_1]]` before sending, and restores
them on your server when the answer returns:

- the name, email, phone number and links from your contact details;
- email addresses, phone numbers and web links found anywhere;
- Singapore NRIC/FIN, US Social Security and UK National Insurance numbers;
- dates of birth, Singapore block/unit/postal addresses and common street addresses;
- any extra words you list (for example a former employer).

Only the placeholders a request itself created are filled back in, so text
in a job advert cannot trick RBR into revealing a hidden value. **ID numbers
and dates of birth are never filled into generated documents**; if a
placeholder for one appears, RBR flags it for you to remove.

Redaction is pattern-based and can miss unusual formats. The consent dialog
shows the exact redacted text so you can check before it is sent.

## The hosted demo website and optional payment

The demo at absurdsenapiii.github.io runs entirely in your browser tab:
nothing you type or upload is sent anywhere, and nothing is saved.

When payments are switched on for that site, the free download is a PDF with a
small "Refined by Buni Industries" line. For S$1 you can remove the line and
unlock the other formats (DOCX, Markdown, Text, JSON and Copy):

- **On a payment page:** you pay on **Stripe's** own checkout page (PayNow,
  GrabPay, card and similar) or, if offered, **Grab's** own page. Their privacy
  policies apply to what you enter there.
- **By QR (if offered):** you scan the site's GrabPay/PayNow QR code with your
  own Grab, PayLah! or banking app and pay there. The website is not involved
  in that payment at all and learns nothing about it; pressing *I've paid*
  removes the line (on trust), and the tab only remembers that you pressed it.
- RBR's payment service (a small Cloudflare Worker) only starts the payment
  and later asks Grab or Stripe whether it went through. It never receives
  your résumé, name or contact details, and it never sees wallet or card
  details.
- Your tab keeps the payment reference in `sessionStorage` so a reload does
  not lose what you paid for. It disappears when you close the tab.
- Self-hosted copies of RBR have no watermark and no payment code path.

## Your controls

- **Review before sending:** edit or untick any extracted file; see the exact
  outbound text in the consent dialog.
- **Withdraw consent:** Privacy dashboard → *Withdraw consent*.
- **Remove a key:** Provider → *Remove key*.
- **Delete a project:** Projects → delete.
- **Purge:** *This session* wipes everything in your session. *Everything this
  RBR instance stores* also deletes every saved project, every stored key, the
  database file and all other open sessions on the instance.

## What deletion cannot reach

- Files you downloaded or exported. Delete them yourself.
- Backups, snapshots or cloud-synced copies of the machine or data folder.
- Data already sent to a cloud AI provider. It follows that provider's
  retention policy; check your provider account's data settings.
- Your browser's history, downloads list or clipboard.
- Physical traces on storage media (SSD wear-levelling). Full-disk encryption
  protects against this.

## Logs

The server logs at `warn` level by default. Logs never include request bodies,
uploaded content, filenames, cookies, CSRF tokens or API keys. With
`RBR_ACCESS_LOG=true` RBR also logs method, path (without query string) and
status code.

## Generated documents

Exported files contain what you see in the preview, including the contact
details you entered. JSON exports also include the approved profile facts.
PDF and DOCX metadata name RBR as the creator, and the document title.

## Changes

Material changes to how RBR handles data will be described here and in the
release notes.
