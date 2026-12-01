// In-browser backend for the static demo site (GitHub Pages).
//
// The interface normally talks to an RBR server over /api. On the demo site
// there is no server, so this module answers the same /api requests inside the
// browser tab, reusing the server's own pipeline, verification, parsing and
// export code. Everything stays in this tab's memory; nothing is uploaded or
// stored, and the only engine available is the offline demo rules (no AI).

import { ZodError } from 'zod';
import * as V from '../../../server/src/validation.ts';
import * as engine from '../../../server/src/pipeline/engine.ts';
import type { EngineRegistry } from '../../../server/src/pipeline/engine.ts';
import { PipelineError } from '../../../server/src/pipeline/engine.ts';
import { demo } from '../../../server/src/providers/demo.ts';
import { ProviderError } from '../../../server/src/providers/types.ts';
import { RedactionVault } from '../../../server/src/pipeline/redact.ts';
import { detectUpload, decodeText, cleanFilename, UploadRejected } from '../../../server/src/ingest/detect.ts';
import { imageDimensions, stripImageMetadata } from '../../../server/src/ingest/image.ts';
import { extractDocx, extractPdf, ParseError } from '../../../server/src/ingest/parsers.ts';
import { toMarkdown, toPlainText, toJson } from '../../../server/src/export/text.ts';
import { renderPdfWith, themeFamily } from '../../../server/src/export/pdf-render.ts';
import type { PdfCtor } from '../../../server/src/export/pdf-render.ts';
import { STANDARD } from '../../../server/src/export/fonts-core.ts';
import { cleanText } from '../../../server/src/security/misc.ts';
import type { Session } from '../../../server/src/store/sessions.ts';
import { shortId } from '../../../shared/random.ts';
import { APP_VERSION } from '../../../shared/version.ts';
import { emptyWorkspace, DEFAULT_OPTIONS } from '../../../shared/types.ts';
import type { DocumentKind, ProviderInfo, ProviderSettings, SessionInfo, SourceDoc } from '../../../shared/types.ts';

const MAX_SOURCES = 20;
const MAX_SOURCE_CHARS = 200_000;
const MAX_UPLOAD = 10 * 1024 * 1024;

const SETTINGS: ProviderSettings = { provider: 'demo', model: 'rbr-demo-rules', baseUrl: '', maxOutputTokens: 6000, reasoning: 'default', timeoutSeconds: 60 };

const registry: EngineRegistry = {
  destination: () => ({ provider: 'demo', label: demo.label, host: 'this browser tab (no AI)', scope: 'none', model: 'rbr-demo-rules' }),
  adapter: () => demo,
  consentKey: (d) => `${d.provider}|${d.host}|${d.scope}`,
  context: () => ({ baseUrl: '', model: 'rbr-demo-rules', apiKey: null, timeoutMs: 60_000 }),
};
const deps: engine.Deps = { registry };

function newSession(): Session {
  return {
    id: 'browser',
    csrf: 'browser',
    createdAt: Date.now(),
    lastSeen: Date.now(),
    authenticated: true,
    workspace: emptyWorkspace(),
    images: new Map(),
    keys: new Map(),
    provider: { ...SETTINGS },
    redaction: 'cloud',
    customRedactions: [],
    vault: new RedactionVault(),
    consents: new Set(),
    usage: [],
    busy: false,
  };
}

let s = newSession();

const DEMO_INFO: ProviderInfo = {
  id: 'demo',
  label: demo.label,
  locality: 'offline',
  needsKey: false,
  supportsVision: false,
  supportsReasoning: false,
  fixedBaseUrl: '',
  allowedBaseUrls: [],
  modelHint: demo.modelHint,
  privacyNote: 'Runs inside this browser tab. Nothing is sent anywhere and no AI model is involved.',
  credential: { provider: 'demo', source: 'not_needed', masked: '' },
};

class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const INSTALL_HINT = 'The browser demo only includes the offline demo rules. Install RBR (free, open source) to use Anthropic, OpenAI, Gemini or a local Ollama model with your own keys.';

// ---------------------------------------------------------------- watermark + payment (hosted demo only)
//
// When the site is built with VITE_RBR_PAY_URL (the payment worker) or the
// scan-to-pay QR, free exports are PDF only and carry a small "Refined by Buni
// Industries" line. A S$1 payment removes the line and unlocks every format for
// the rest of this tab's session. Without either setting there is no watermark
// and no lock at all. Removal happens in this tab, so it is a
// fair-play paywall, not DRM: RBR is open source and self-hosted copies are
// always clean.

export const WATERMARK = 'Refined by Buni Industries';
const PRICE_LABEL = 'S$1';
type PayMethod = 'grab' | 'stripe' | 'qr';
const GRAB_ID = /^[A-Za-z0-9]{32}$/;
const STRIPE_ID = /^cs_(test|live)_[A-Za-z0-9]{10,200}$/;
// Only ever send people to Grab's or Stripe's own pages.
const GRAB_CONSENT_PAGES = ['https://partner-api.grab.com/grabid/v1/oauth2/authorize?', 'https://partner-api.stg-myteksi.com/grabid/v1/oauth2/authorize?'];
const STRIPE_CHECKOUT_PAGES = ['https://checkout.stripe.com/'];

let payUrl = '';
try {
  // Replaced with a literal at build time (vite.config.ts); absent when the tests run in Node.
  payUrl = String(import.meta.env.VITE_RBR_PAY_URL ?? '').replace(/\/$/, '');
} catch {
  payUrl = '';
}
// Scan-to-pay QR: the merchant's own GrabPay/PayNow SGQR. Payments go from the
// visitor's Grab, PayLah! or banking app straight to Grab, so nothing can tell
// this page that a payment happened: the visitor's "I've paid" unlocks it, on trust.
export const QR_PAYEE = 'Central Grading Bank Of Singapore - Suntec';
let payQr = false;
try {
  payQr = String(import.meta.env.VITE_RBR_PAY_QR ?? '') === 'on';
} catch {
  payQr = false;
}
let watermarkRemoved = false;
let payMethods: PayMethod[] | null = null;

/** Tests (and nothing else) point the backend at a fake payment worker. */
export function setPaymentEndpoint(url: string) {
  payUrl = url.replace(/\/$/, '');
  watermarkRemoved = false;
  payMethods = null;
}

/** Tests (and nothing else) switch the scan-to-pay QR on or off. */
export function setPaymentQr(on: boolean) {
  payQr = on;
  watermarkRemoved = false;
}

const paymentsOn = () => Boolean(payUrl) || payQr;
const watermarkFor = () => (paymentsOn() && !watermarkRemoved ? WATERMARK : '');
// Before paying, exports are PDF only: a line in a DOCX, Markdown, text or JSON
// file takes one keystroke to delete. Paying unlocks every format, without the line.
const FREE_FORMATS: readonly string[] = ['pdf'];
const formatLocked = (format: string) => paymentsOn() && !watermarkRemoved && !FREE_FORMATS.includes(format);

function rememberPaid(id: string) {
  try {
    sessionStorage.setItem('rbr.paid', id);
  } catch {
    /* storage blocked: the unlock still lasts until the tab is reloaded */
  }
}

async function payWorker(path: string, init?: RequestInit): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetch(`${payUrl}${path}`, { ...init, credentials: 'omit', cache: 'no-store' });
  } catch {
    throw new HttpError(502, 'payment_unreachable', 'Could not reach the payment service. Check your connection and try again.');
  }
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new HttpError(502, 'payment_failed', 'The payment service could not start or check the payment. Nothing was charged by this step; try again in a moment.');
  return body;
}

async function checkPaid(id: string): Promise<boolean> {
  let path: string;
  if (GRAB_ID.test(id)) path = `/grab/status?id=${id}`;
  else if (STRIPE_ID.test(id)) path = `/status?id=${id}`;
  else throw new HttpError(400, 'bad_id', 'That payment reference is not valid.');
  const r = await payWorker(path);
  if (r.paid === true) {
    watermarkRemoved = true;
    rememberPaid(id);
    return true;
  }
  return false;
}

/** On load: a payment made earlier in this tab survives a reload (only the payment reference is kept). */
export async function restorePaidState(): Promise<void> {
  if (!paymentsOn()) return;
  let id: string | null = null;
  try {
    id = sessionStorage.getItem('rbr.paid');
  } catch {
    id = null;
  }
  if (id === 'qr') watermarkRemoved = payQr;
  else if (id && payUrl) await checkPaid(id).catch(() => false);
}

/** Which ways to pay the worker has switched on (asked once; retried later if the worker was unreachable). */
async function loadPayMethods(): Promise<PayMethod[]> {
  if (!payUrl) return [];
  if (payMethods) return payMethods;
  try {
    const r = await payWorker('/config');
    const list = Array.isArray(r.methods) ? r.methods : [];
    payMethods = (['grab', 'stripe'] as const).filter((m) => list.includes(m));
    return payMethods;
  } catch {
    return [];
  }
}

async function watermarkView() {
  const methods: PayMethod[] = watermarkRemoved ? [] : [...(await loadPayMethods()), ...(payQr ? (['qr'] as const) : [])];
  return { enabled: paymentsOn(), removed: watermarkRemoved, text: WATERMARK, price: PRICE_LABEL, freeFormats: [...FREE_FORMATS], methods, ...(payQr ? { qrPayee: QR_PAYEE } : {}) };
}

// ---------------------------------------------------------------- heavy features, loaded on demand

async function ocr(bytes: Uint8Array): Promise<string> {
  const { createWorker } = await import('tesseract.js');
  const base = new URL(import.meta.env.BASE_URL, location.href);
  const worker = await createWorker('eng', 1, {
    workerPath: new URL('tesseract/worker.min.js', base).href,
    corePath: new URL('tesseract/core', base).href,
    langPath: new URL('tesseract/lang', base).href,
    cacheMethod: 'none',
    gzip: true,
    logger: () => undefined,
    errorHandler: () => undefined,
  });
  try {
    const { data } = await worker.recognize(new Blob([bytes as BlobPart]));
    return (data.text ?? '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  } finally {
    await worker.terminate().catch(() => undefined);
  }
}

async function readPdf(bytes: Uint8Array) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const { default: workerUrl } = await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  return extractPdf(bytes);
}

let pdfkitReady: Promise<PdfCtor> | null = null;
function loadPdfKit(): Promise<PdfCtor> {
  pdfkitReady ??= (async () => {
    const mod = (await import('pdfkit')) as unknown as { PDFDocument?: PdfCtor; default?: PdfCtor; registerStdFonts?: (...fonts: unknown[]) => void };
    // The browser build needs the standard fonts handed over; under Node (tests) pdfkit reads them from disk itself.
    if (typeof mod.registerStdFonts !== 'function') return (mod.PDFDocument ?? mod.default)!;
    const fonts = await Promise.all([
      import('pdfkit/standard-fonts/Helvetica'),
      import('pdfkit/standard-fonts/HelveticaBold'),
      import('pdfkit/standard-fonts/HelveticaOblique'),
      import('pdfkit/standard-fonts/TimesRoman'),
      import('pdfkit/standard-fonts/TimesBold'),
      import('pdfkit/standard-fonts/TimesItalic'),
    ]);
    mod.registerStdFonts(...fonts.map((f) => f.default));
    return (mod.PDFDocument ?? mod.default)!;
  })();
  return pdfkitReady;
}

// ---------------------------------------------------------------- route handlers

function touch() {
  s.workspace.updatedAt = new Date().toISOString();
  return s.workspace;
}

function findSource(id: string): SourceDoc {
  const src = s.workspace.sources.find((x) => x.id === id);
  if (!src) throw new HttpError(404, 'not_found', 'That file is not in your session.');
  return src;
}

async function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  if (s.busy) throw new HttpError(409, 'busy', 'RBR is still working on your previous request.');
  s.busy = true;
  try {
    return await fn();
  } finally {
    s.busy = false;
  }
}

function providersView() {
  return {
    providers: [DEMO_INFO],
    settings: s.provider,
    redaction: s.redaction,
    customRedactions: s.customRedactions,
    destination: registry.destination(s.provider),
    consented: false,
    usage: s.usage.slice(-50),
    encryptedKeyStorage: false,
  };
}

async function upload(body: Uint8Array, headers: Headers) {
  if (body.length > MAX_UPLOAD) throw new HttpError(413, 'too_large', 'Files can be up to 10 MB in the demo.');
  if (s.workspace.sources.length >= MAX_SOURCES) throw new HttpError(409, 'too_many_files', `You can add up to ${MAX_SOURCES} files. Remove some first.`);
  const bytes = Buffer.from(body);
  const purpose = headers.get('x-rbr-purpose') === 'job' ? 'job' : 'candidate';
  const filename = cleanFilename(headers.get('x-rbr-filename') ?? 'upload');
  const detected = detectUpload(filename, bytes);
  const src: SourceDoc = { id: shortId(), filename, purpose, kind: detected.kind, bytes: bytes.length, text: '', included: true, status: 'ready', ocrMethod: '', warnings: [], addedAt: new Date().toISOString() };
  if (detected.kind === 'text' || detected.kind === 'markdown') {
    src.text = cleanText(decodeText(bytes), MAX_SOURCE_CHARS).trim();
  } else if (detected.kind === 'pdf' || detected.kind === 'docx') {
    const r = detected.kind === 'pdf' ? await readPdf(new Uint8Array(bytes)) : extractDocx(new Uint8Array(bytes));
    src.text = cleanText(r.text, MAX_SOURCE_CHARS).trim();
    src.warnings.push(...r.warnings);
  } else {
    imageDimensions(bytes, detected.mime);
    const clean = stripImageMetadata(bytes, detected.mime);
    s.images.set(src.id, { bytes: clean, mime: detected.mime });
    try {
      src.text = cleanText(await ocr(new Uint8Array(clean)), MAX_SOURCE_CHARS).trim();
      src.ocrMethod = 'local';
      if (!src.text) src.warnings.push('Local OCR found no text. Try a sharper image or type the text.');
    } catch {
      src.status = 'needs_ocr';
      src.warnings.push('Local OCR could not read that image in this browser. Type the text instead.');
    }
  }
  if (src.status === 'ready' && !src.text) src.status = 'empty';
  if (s.workspace.sources.length >= MAX_SOURCES) throw new HttpError(409, 'too_many_files', `You can add up to ${MAX_SOURCES} files. Remove some first.`);
  s.workspace.sources.push(src);
  return { source: src, workspace: touch() };
}

async function exportDoc(raw: unknown): Promise<Response> {
  const body = V.ExportZ.parse(raw);
  const doc = s.workspace.documents[body.kind];
  if (!doc) throw new HttpError(404, 'no_document', 'Generate that document first.');
  if (formatLocked(body.format)) throw new HttpError(402, 'pay_to_unlock', `The free download is PDF. Pay ${PRICE_LABEL} to unlock DOCX, Markdown, Text and JSON, without the watermark.`);
  const style = body.style ?? s.workspace.options.style;
  const paper = body.paper ?? s.workspace.options.paper;
  const base = `${(s.workspace.contact.name || 'RBR').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'RBR'}-${body.kind === 'resume' ? 'Resume' : 'Cover-Letter'}`;
  const headers = new Headers({ 'content-disposition': `attachment; filename="${base}.${body.format}"` });
  let data: BlobPart;
  const wm = watermarkFor();
  if (body.format === 'pdf') {
    const r = await renderPdfWith(await loadPdfKit(), STANDARD[themeFamily(style)], doc, style, paper, wm);
    data = r.bytes as BlobPart;
    headers.set('content-type', 'application/pdf');
    if (r.lostCharacters) headers.set('x-rbr-export-warning', `${r.lostCharacters} characters could not be shown with the built-in PDF fonts in the browser demo. The installed version embeds full Unicode fonts.`);
  } else if (body.format === 'docx') {
    const { renderDocx } = await import('../../../server/src/export/docx.ts');
    data = (await renderDocx(doc, style, paper, wm)) as BlobPart;
    headers.set('content-type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  } else if (body.format === 'md') {
    data = toMarkdown(doc, wm);
    headers.set('content-type', 'text/markdown; charset=utf-8');
  } else if (body.format === 'txt') {
    data = toPlainText(doc, wm);
    headers.set('content-type', 'text/plain; charset=utf-8');
  } else {
    data = toJson(doc, s.workspace.profile, s.workspace.contact, wm);
    headers.set('content-type', 'application/json; charset=utf-8');
  }
  return new Response(new Blob([data]), { status: 200, headers });
}

function privacyView() {
  const d = registry.destination(s.provider);
  return {
    instance: { host: 'your browser', port: 0, loopbackOnly: true, authRequired: false, https: location.protocol === 'https:', telemetry: 'none' },
    storage: {
      dataDir: '(nothing: the browser demo never saves anything)',
      databaseExists: false,
      projects: 0,
      storedCredentials: 0,
      projectStorageEnabled: false,
      encryptedAtRest: false,
      retentionDays: 0,
      cloudSyncedWarning: false,
    },
    session: {
      ttlMinutes: 0,
      hasWorkspaceData: !!(s.workspace.dumpText || s.workspace.sources.length || s.workspace.profile || s.workspace.target.text),
      sources: s.workspace.sources.length,
      imagesInMemory: s.images.size,
      redactionPlaceholders: s.vault.size,
      sessionKeys: [],
      consents: [],
    },
    provider: { destination: d, redaction: s.redaction, redactionApplies: false },
    environmentKeys: [],
    outbound: s.usage.slice(-50),
  };
}

type Handler = (body: unknown, m: RegExpMatchArray, raw: Uint8Array, headers: Headers) => Promise<unknown> | unknown;

const routes: [string, RegExp, Handler][] = [
  ['GET', /^\/api\/health$/, () => ({ ok: true, version: APP_VERSION })],
  [
    'GET',
    /^\/api\/session$/,
    (): SessionInfo => ({
      csrfToken: s.csrf,
      authRequired: false,
      authenticated: true,
      version: APP_VERSION,
      features: { localOcr: true, encryptedKeyStorage: false, projectStorage: false, demoProvider: true, maxUploadMb: 10, browserDemo: true, watermark: paymentsOn() },
    }),
  ],
  ['POST', /^\/api\/auth\/(login|logout)$/, () => ({ ok: true, csrfToken: s.csrf })],
  ['GET', /^\/api\/workspace$/, () => s.workspace],
  [
    'PATCH',
    /^\/api\/workspace$/,
    (body) => {
      const patch = V.WorkspacePatchZ.parse(body);
      const ws = s.workspace;
      if (patch.dumpText !== undefined) ws.dumpText = cleanText(patch.dumpText, 200_000);
      if (patch.contact) ws.contact = patch.contact;
      if (patch.target) {
        if (patch.target.text !== undefined) ws.target.text = cleanText(patch.target.text, 100_000);
        if (patch.target.url !== undefined) ws.target.url = patch.target.url;
        if (patch.target.fetched !== undefined) ws.target.fetched = patch.target.fetched;
      }
      if (patch.options) ws.options = { ...DEFAULT_OPTIONS, ...ws.options, ...patch.options };
      if (patch.profile !== undefined) ws.profile = patch.profile;
      if (patch.documents) {
        if (patch.documents.resume !== undefined) ws.documents.resume = patch.documents.resume;
        if (patch.documents.cover_letter !== undefined) ws.documents.cover_letter = patch.documents.cover_letter;
      }
      return touch();
    },
  ],
  ['POST', /^\/api\/sources$/, (_b, _m, raw, headers) => upload(raw, headers)],
  [
    'PATCH',
    /^\/api\/sources\/([^/]+)$/,
    (body, m) => {
      const src = findSource(decodeURIComponent(m[1]));
      const p = V.SourcePatchZ.parse(body);
      if (p.text !== undefined) {
        src.text = cleanText(p.text, MAX_SOURCE_CHARS);
        src.status = src.text.trim() ? 'ready' : src.kind === 'image' ? 'needs_ocr' : 'empty';
      }
      if (p.included !== undefined) src.included = p.included;
      return touch();
    },
  ],
  [
    'DELETE',
    /^\/api\/sources\/([^/]+)$/,
    (_b, m) => {
      const id = decodeURIComponent(m[1]);
      findSource(id);
      s.workspace.sources = s.workspace.sources.filter((x) => x.id !== id);
      s.images.delete(id);
      return touch();
    },
  ],
  [
    'POST',
    /^\/api\/sources\/([^/]+)\/ocr$/,
    async (body, m) => {
      const src = findSource(decodeURIComponent(m[1]));
      const { method } = V.OcrZ.parse(body);
      if (method !== 'local') throw new HttpError(400, 'no_vision', INSTALL_HINT);
      const img = s.images.get(src.id);
      if (!img) throw new HttpError(404, 'no_image', 'That image is no longer in memory. Upload it again.');
      src.text = cleanText(await ocr(new Uint8Array(img.bytes)), MAX_SOURCE_CHARS).trim();
      src.ocrMethod = 'local';
      src.status = src.text ? 'ready' : 'empty';
      src.warnings = src.text ? [] : ['No text was found in the image.'];
      return touch();
    },
  ],
  [
    'POST',
    /^\/api\/target\/fetch$/,
    () => {
      throw new HttpError(400, 'fetch_unavailable', 'Browsers do not let a web page read other websites, so the demo cannot fetch job links. Paste the advert or upload a screenshot instead. The installed version can fetch public listings.');
    },
  ],
  ['GET', /^\/api\/providers$/, () => providersView()],
  [
    'PUT',
    /^\/api\/providers\/settings$/,
    (body) => {
      if (s.busy) throw new HttpError(409, 'busy', 'Wait for the current request to finish.');
      const b = V.ProviderSettingsZ.parse(body);
      if (b.settings && b.settings.provider !== 'demo') throw new HttpError(400, 'not_available', INSTALL_HINT);
      if (b.redaction) s.redaction = b.redaction;
      if (b.customRedactions) s.customRedactions = b.customRedactions.map((t) => cleanText(t, 200).trim()).filter(Boolean);
      return providersView();
    },
  ],
  [
    /^(PUT|DELETE)$/.source,
    /^\/api\/providers\/[^/]+\/key$/,
    () => {
      throw new HttpError(400, 'not_available', INSTALL_HINT);
    },
  ],
  ['POST', /^\/api\/providers\/test$/, () => ({ ok: true, models: ['rbr-demo-rules'], message: 'The offline demo engine is ready. It runs in this browser tab and needs no key.' })],
  ['GET', /^\/api\/outbound$/, () => engine.outboundPreview(deps, s, 'refine')],
  ['POST', /^\/api\/consent$/, (body) => engine.outboundPreview(deps, s, V.ConsentZ.parse(body ?? {}).task)],
  ['DELETE', /^\/api\/consent$/, () => ({ ok: true })],
  [
    'POST',
    /^\/api\/refine$/,
    async () => {
      const profile = await exclusive(() => engine.refine(deps, s));
      s.workspace.profile = profile;
      s.workspace.documents = { resume: null, cover_letter: null };
      return touch();
    },
  ],
  [
    'POST',
    /^\/api\/generate$/,
    async (body) => {
      const { documents } = V.GenerateZ.parse(body);
      const which: DocumentKind[] = documents === 'both' ? ['resume', 'cover_letter'] : [documents];
      await exclusive(() => engine.generate(deps, s, which));
      return touch();
    },
  ],
  [
    'POST',
    /^\/api\/documents\/([^/]+)\/sections\/([^/]+)\/regenerate$/,
    async (body, m) => {
      const kind = V.ExportZ.shape.kind.parse(m[1]);
      const { instruction } = V.RegenerateZ.parse(body ?? {});
      await exclusive(() => engine.regenerateSection(deps, s, kind, decodeURIComponent(m[2]), instruction));
      return touch();
    },
  ],
  ['GET', /^\/api\/watermark$/, () => watermarkView()],
  [
    'POST',
    /^\/api\/watermark\/checkout$/,
    async (body) => {
      if (!payUrl) throw new HttpError(404, 'not_available', 'Payments are not set up on this site.');
      if (watermarkRemoved) return { ...(await watermarkView()), url: null, id: null };
      const methods = (await loadPayMethods()).filter((m) => m !== 'qr');
      const asked = (body as { method?: unknown })?.method;
      const method = asked === undefined ? methods[0] : methods.find((m) => m === asked);
      if (!method) throw new HttpError(503, 'payment_unavailable', 'That way of paying is not available right now. Try again later.');
      const r = await payWorker(method === 'grab' ? '/grab/checkout' : '/checkout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      const url = String(r.url ?? '');
      const id = String(r.id ?? '');
      const pages = method === 'grab' ? GRAB_CONSENT_PAGES : STRIPE_CHECKOUT_PAGES;
      const idOk = method === 'grab' ? GRAB_ID.test(id) : STRIPE_ID.test(id);
      if (!pages.some((p) => url.startsWith(p)) || !idOk) throw new HttpError(502, 'payment_failed', 'The payment service returned an unexpected payment link, so RBR did not open it.');
      return { ...(await watermarkView()), url, id, method };
    },
  ],
  [
    'POST',
    /^\/api\/watermark\/check$/,
    async (body) => {
      if (!payUrl) throw new HttpError(404, 'not_available', 'Payments are not set up on this site.');
      const id = String((body as { id?: unknown })?.id ?? '');
      await checkPaid(id);
      return watermarkView();
    },
  ],
  [
    'POST',
    /^\/api\/watermark\/qr-paid$/,
    () => {
      // Scan-to-pay QR: nobody can confirm the payment to this page, so the visitor's word unlocks it.
      if (!payQr) throw new HttpError(404, 'not_available', 'QR payments are not set up on this site.');
      watermarkRemoved = true;
      rememberPaid('qr');
      return watermarkView();
    },
  ],
  ['GET', /^\/api\/projects$/, () => ({ enabled: false, encrypted: false, retentionDays: 0, projects: [] })],
  ['GET', /^\/api\/privacy$/, () => privacyView()],
  [
    'POST',
    /^\/api\/purge$/,
    () => {
      for (const img of s.images.values()) img.bytes.fill(0);
      s = newSession();
      return { ok: true, removed: ['everything in this browser tab (text, files, images, profile, documents)'], csrfToken: s.csrf };
    },
  ],
];

function json(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
}

function errorResponse(e: unknown): Response {
  const err = (status: number, code: string, message: string, detail?: unknown) => json(status, { error: { code, message, detail } });
  if (e instanceof HttpError) return err(e.status, e.code, e.message);
  if (e instanceof ZodError) return err(400, 'validation_error', 'Some of the information sent was not valid.');
  if (e instanceof UploadRejected) return err(e.status, e.code, e.message);
  if (e instanceof ParseError) return err(422, e.code, e.message);
  if (e instanceof PipelineError) return err(e.status, e.code, e.message);
  if (e instanceof ProviderError) return err(502, `provider_${e.code}`, e.message);
  console.error('RBR demo backend error', e);
  return err(500, 'internal', 'Something went wrong in the demo. Your work is still here; try again.');
}

/** Answer one /api request inside the browser. */
export async function handleApi(method: string, path: string, headers: Headers, raw: Uint8Array): Promise<Response> {
  if (path === '/api/export' && method === 'POST') {
    try {
      return await exportDoc(JSON.parse(new TextDecoder().decode(raw)));
    } catch (e) {
      return errorResponse(e);
    }
  }
  for (const [m, re, handler] of routes) {
    if (!new RegExp(`^${m}$`).test(method)) continue;
    const match = path.match(re);
    if (!match) continue;
    try {
      let body: unknown;
      const type = headers.get('content-type') ?? '';
      if (raw.length && type.includes('json')) body = JSON.parse(new TextDecoder().decode(raw));
      return json(200, await handler(body, match, raw, headers));
    } catch (e) {
      return errorResponse(e);
    }
  }
  return json(404, { error: { code: 'not_found', message: 'No such API route.' } });
}
