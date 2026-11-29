// Fastify application: security middleware and API routes.

import Fastify, { LogController } from 'fastify';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ZodError } from 'zod';
import type { Config } from './config.ts';
import { APP_VERSION, ROOT_DIR, looksCloudSynced } from './config.ts';
import { SessionStore, wipeSession } from './store/sessions.ts';
import type { Session } from './store/sessions.ts';
import { LocalStore } from './store/database.ts';
import { ProviderRegistry, defaultAdapters } from './providers/registry.ts';
import type { ProviderAdapter } from './providers/types.ts';
import { ProviderError } from './providers/types.ts';
import { RateLimiter, scrubSecrets, cleanText } from './security/misc.ts';
import { safeEqual, shortId } from './security/crypto.ts';
import { strictPolicy, UnsafeUrlError } from './security/netguard.ts';
import type { NetPolicy } from './security/netguard.ts';
import { detectUpload, decodeText, cleanFilename, UploadRejected } from './ingest/detect.ts';
import { imageDimensions, stripImageMetadata } from './ingest/image.ts';
import { parseDocument } from './ingest/sandbox.ts';
import { ParseError } from './ingest/parsers.ts';
import { ocrImage, OcrError } from './ingest/ocr.ts';
import { fetchJobListing, FetchFailed } from './ingest/jobfetch.ts';
import * as engine from './pipeline/engine.ts';
import { ConsentRequired, PipelineError } from './pipeline/engine.ts';
import { renderPdf } from './export/pdf.ts';
import { renderDocx } from './export/docx.ts';
import { toMarkdown, toPlainText, toJson } from './export/text.ts';
import * as V from './validation.ts';
import type { SessionInfo, SourceDoc, ProviderId, Workspace, DocumentKind } from '../../shared/types.ts';
import { DEFAULT_OPTIONS } from '../../shared/types.ts';

export const COOKIE = 'rbr_sid';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const PUBLIC_ROUTES = new Set(['GET /api/health', 'GET /api/session', 'POST /api/auth/login']);
const MAX_SOURCES = 20;
const MAX_SOURCE_CHARS = 200_000;

export interface AppDeps {
  adapters?: Record<ProviderId, ProviderAdapter>;
  netPolicy?: NetPolicy;
  /** Test hook: replaces local OCR. */
  ocr?: (bytes: Buffer) => Promise<string>;
  logStream?: NodeJS.WritableStream;
}

export interface RbrApp {
  app: FastifyInstance;
  sessions: SessionStore;
  store: LocalStore;
  registry: ProviderRegistry;
}

function apiError(reply: FastifyReply, status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
  return reply.code(status).send({ error: { code, message, ...extra } });
}

export async function buildApp(config: Config, deps: AppDeps = {}): Promise<RbrApp> {
  const app = Fastify({
    logger: {
      level: config.logLevel,
      stream: deps.logStream,
      redact: { paths: ['req.headers.cookie', 'req.headers.authorization', 'req.headers["x-rbr-csrf"]', 'req.headers["x-api-key"]', 'req.headers["x-rbr-filename"]'], censor: '[redacted]' },
      serializers: {
        req: (req) => ({ method: req.method, url: String(req.url).split('?')[0] }),
        res: (res) => ({ statusCode: res.statusCode }),
      },
    },
    logController: new LogController({ disableRequestLogging: !config.accessLog }),
    bodyLimit: config.maxJsonBytes,
    connectionTimeout: 0,
    requestTimeout: (config.providerTimeoutSeconds + 60) * 1000,
    keepAliveTimeout: 10_000,
    // A hop count becomes "trust only the nearest N proxies"; never trust every hop.
    trustProxy: typeof config.trustProxy === 'number' ? ((_addr: string, hop: number) => hop < (config.trustProxy as number)) : config.trustProxy,
    routerOptions: { maxParamLength: 200, caseSensitive: true },
  });

  const store = new LocalStore(config.dataDir, config.masterKey, config.projectRetentionDays);
  const registry = new ProviderRegistry(config, store, deps.adapters ?? defaultAdapters());
  const sessions = new SessionStore({ ttlMinutes: config.sessionTtlMinutes, maxSessions: config.maxSessions, defaultProvider: () => registry.defaultSettings() });
  const engineDeps: engine.Deps = { registry };
  const netPolicy = deps.netPolicy ?? strictPolicy;
  const runOcr = deps.ocr ?? ((bytes: Buffer) => ocrImage(bytes, config.ocrLangPath));

  const sessionOf = new WeakMap<FastifyRequest, Session>();
  const S = (req: FastifyRequest): Session => {
    const s = sessionOf.get(req);
    if (!s) throw new PipelineError('no_session', 'Session missing.', 401);
    return s;
  };

  const limits = {
    login: new RateLimiter(10, 5 * 60_000),
    sessionCreate: new RateLimiter(120, 60_000),
    model: new RateLimiter(30, 60_000),
    upload: new RateLimiter(60, 60_000),
    fetch: new RateLimiter(20, 60_000),
  };
  const limit = (lim: RateLimiter, key: string) => {
    const wait = lim.take(key);
    if (wait) throw Object.assign(new PipelineError('rate_limited', `Too many requests. Try again in ${wait} seconds.`, 429), { retryAfterSeconds: wait });
  };

  const allowedOrigins = new Set<string>();
  for (const h of config.allowedHosts) {
    allowedOrigins.add(`http://${h}`);
    allowedOrigins.add(`https://${h}`);
  }
  if (config.publicOrigin) allowedOrigins.add(config.publicOrigin);

  await app.register(cookie);

  const setSessionCookie = (reply: FastifyReply, s: Session) => {
    reply.setCookie(COOKIE, s.id, { httpOnly: true, sameSite: 'strict', secure: config.cookieSecure, path: '/', maxAge: config.sessionTtlMinutes * 60 });
  };

  // ------------------------------------------------------------ security middleware
  /** API if the matched route is an API route, or (for unmatched URLs) if the decoded path looks like one. */
  const isApiRequest = (req: FastifyRequest): boolean => {
    const pattern = req.routeOptions?.url;
    if (pattern) return pattern.startsWith('/api/');
    let decoded = req.url.split('?')[0];
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      return true; // malformed encoding: treat as API so every guard applies
    }
    return decoded.toLowerCase().startsWith('/api/');
  };

  app.addHook('onRequest', async (req, reply) => {
    const host = String(req.headers.host ?? '').toLowerCase();
    if (!config.allowedHosts.includes(host)) {
      return apiError(reply, 421, 'bad_host', 'This RBR instance does not answer to that host name. Add it to RBR_ALLOWED_HOSTS if it is yours.');
    }
    // Decide from the route Fastify actually matched, never from the raw URL:
    // "/%61pi/projects" is routed to "/api/projects" after percent-decoding.
    if (!isApiRequest(req)) return;
    if (req.headers['sec-fetch-site'] === 'cross-site') return apiError(reply, 403, 'cross_site', 'Cross-site requests are not allowed.');
    const origin = req.headers.origin;
    if (origin && !allowedOrigins.has(origin)) return apiError(reply, 403, 'bad_origin', 'Requests from other websites are not allowed.');

    let session = sessions.get(req.cookies[COOKIE]);
    if (!session) {
      const wait = limits.sessionCreate.take(req.ip);
      if (wait) return apiError(reply, 429, 'rate_limited', 'Too many new sessions from this address.', { retryAfterSeconds: wait });
      session = sessions.create(!config.accessToken);
      setSessionCookie(reply, session);
    }
    sessionOf.set(req, session);

    const routeKey = `${req.method} ${req.routeOptions.url ?? ''}`;
    if (config.accessToken && !session.authenticated && !PUBLIC_ROUTES.has(routeKey)) {
      return apiError(reply, 401, 'auth_required', 'Sign in with this instance\'s access token first.');
    }
    if (!SAFE_METHODS.has(req.method)) {
      const token = String(req.headers['x-rbr-csrf'] ?? '');
      if (!token || !safeEqual(token, session.csrf)) return apiError(reply, 403, 'csrf', 'Your session expired or the request was not made by RBR. Reload the page.');
    }
  });

  // Backstop: no API handler (other than health) may run unless the guard above attached a session.
  app.addHook('preHandler', async (req, reply) => {
    if (isApiRequest(req) && req.routeOptions.url !== '/api/health' && !sessionOf.has(req)) {
      return apiError(reply, 401, 'no_session', 'Session missing.');
    }
  });

  app.addHook('onSend', async (req, reply, payload) => {
    reply.header(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    );
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Cross-Origin-Opener-Policy', 'same-origin');
    reply.header('Cross-Origin-Resource-Policy', 'same-origin');
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()');
    if (config.cookieSecure) reply.header('Strict-Transport-Security', 'max-age=31536000');
    if (isApiRequest(req)) reply.header('Cache-Control', 'no-store');
    reply.removeHeader('X-Powered-By');
    return payload;
  });

  // ------------------------------------------------------------ errors
  app.setErrorHandler((err, req, reply) => {
    const session = sessionOf.get(req);
    const secrets = session ? registry.knownSecrets(session) : [];
    const msg = (m: string) => scrubSecrets(m, secrets);
    if (err instanceof ZodError) {
      return apiError(reply, 400, 'validation_error', 'Some of the information sent was not valid.', { detail: err.issues.slice(0, 5).map((i) => ({ path: i.path.join('.'), message: i.message })) });
    }
    if (err instanceof ConsentRequired) return apiError(reply, 428, 'consent_required', err.message, { detail: err.preview });
    if (err instanceof ProviderError) {
      const status = err.code === 'not_configured' || err.code === 'bad_request' ? 400 : err.code === 'rate_limit' ? 429 : err.code === 'timeout' ? 504 : 502;
      return apiError(reply, status, `provider_${err.code}`, msg(err.message), { retryAfterSeconds: err.retryAfterSeconds ?? undefined, detail: { provider: err.provider } });
    }
    if (err instanceof PipelineError) return apiError(reply, err.status, err.code, msg(err.message), { retryAfterSeconds: (err as { retryAfterSeconds?: number }).retryAfterSeconds });
    if (err instanceof UploadRejected) return apiError(reply, err.status, err.code, err.message);
    if (err instanceof ParseError || err instanceof OcrError) return apiError(reply, 422, err.code, err.message);
    if (err instanceof UnsafeUrlError) return apiError(reply, 400, err.code, err.message);
    if (err instanceof FetchFailed) return apiError(reply, 422, err.code, err.message);
    const code = (err as { code?: string }).code ?? '';
    if (code === 'FST_ERR_CTP_BODY_TOO_LARGE') return apiError(reply, 413, 'too_large', `That is too large. Files can be up to ${Math.round(config.maxUploadBytes / 1048576)} MB.`);
    if (code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE') return apiError(reply, 415, 'unsupported_media_type', 'Unsupported request type.');
    if (code === 'FST_ERR_CTP_EMPTY_JSON_BODY' || code === 'FST_ERR_CTP_INVALID_JSON_BODY' || (err as { statusCode?: number }).statusCode === 400) {
      return apiError(reply, 400, 'bad_request', 'The request could not be read.');
    }
    req.log.error({ code, name: (err as Error).name, message: msg(String((err as Error).message ?? '')).slice(0, 300) }, 'unhandled error');
    return apiError(reply, 500, 'internal', 'Something went wrong inside RBR. Your work is still here; try again.');
  });

  // ------------------------------------------------------------ helpers
  const exclusive = async <T>(s: Session, fn: () => Promise<T>): Promise<T> => {
    if (s.busy) throw new PipelineError('busy', 'RBR is still working on your previous request.', 409);
    s.busy = true;
    try {
      return await fn();
    } finally {
      s.busy = false;
    }
  };
  const touch = (s: Session) => {
    s.workspace.updatedAt = new Date().toISOString();
    return s.workspace;
  };
  const providersView = (s: Session) => ({
    providers: registry.info(s),
    settings: s.provider,
    redaction: s.redaction,
    customRedactions: s.customRedactions,
    destination: registry.destination(s.provider),
    consented: s.consents.has(engine.consentKeyFor(engineDeps, s, 'refine')),
    usage: s.usage.slice(-50),
    encryptedKeyStorage: config.masterKey !== null,
  });

  // ------------------------------------------------------------ session & auth
  app.get('/api/health', async () => ({ ok: true, version: APP_VERSION }));

  app.get('/api/session', async (req): Promise<SessionInfo> => {
    const s = S(req);
    return {
      csrfToken: s.csrf,
      authRequired: !!config.accessToken,
      authenticated: s.authenticated,
      version: APP_VERSION,
      features: {
        localOcr: config.localOcr || !!deps.ocr,
        encryptedKeyStorage: config.masterKey !== null,
        projectStorage: config.projectStorage,
        demoProvider: config.demoProvider,
        maxUploadMb: Math.round(config.maxUploadBytes / 1048576),
      },
    };
  });

  app.post('/api/auth/login', async (req, reply) => {
    limit(limits.login, req.ip);
    const { token } = V.LoginZ.parse(req.body);
    if (!config.accessToken || !safeEqual(token, config.accessToken)) return apiError(reply, 401, 'bad_token', 'That access token is not correct.');
    const old = S(req);
    sessions.destroy(old.id); // rotate the session id on login
    const fresh = sessions.create(true);
    setSessionCookie(reply, fresh);
    return { ok: true, csrfToken: fresh.csrf };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const s = S(req);
    sessions.destroy(s.id);
    reply.clearCookie(COOKIE, { path: '/' });
    return { ok: true };
  });

  // ------------------------------------------------------------ workspace
  app.get('/api/workspace', async (req) => S(req).workspace);

  app.patch('/api/workspace', async (req) => {
    const s = S(req);
    const patch = V.WorkspacePatchZ.parse(req.body);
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
    return touch(s);
  });

  // ------------------------------------------------------------ uploads
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: config.maxUploadBytes }, (_req, body, done) => done(null, body));

  app.post('/api/sources', { bodyLimit: config.maxUploadBytes }, async (req, reply) => {
    const s = S(req);
    limit(limits.upload, s.id);
    const body = req.body;
    if (!Buffer.isBuffer(body)) return apiError(reply, 415, 'unsupported_media_type', 'Upload files as application/octet-stream.');
    try {
      const purpose = req.headers['x-rbr-purpose'] === 'job' ? 'job' : 'candidate';
      const filename = cleanFilename(String(req.headers['x-rbr-filename'] ?? 'upload'));
      if (s.workspace.sources.length >= MAX_SOURCES) return apiError(reply, 409, 'too_many_files', `You can add up to ${MAX_SOURCES} files. Remove some first.`);
      const detected = detectUpload(filename, body);
      const src: SourceDoc = {
        id: shortId(),
        filename,
        purpose,
        kind: detected.kind,
        bytes: body.length,
        text: '',
        included: true,
        status: 'ready',
        ocrMethod: '',
        warnings: [],
        addedAt: new Date().toISOString(),
      };
      if (detected.kind === 'text' || detected.kind === 'markdown') {
        const raw = decodeText(body);
        src.text = cleanText(raw, MAX_SOURCE_CHARS).trim();
        if (raw.length > MAX_SOURCE_CHARS) src.warnings.push(`Only the first ${MAX_SOURCE_CHARS.toLocaleString('en')} characters were kept.`);
      } else if (detected.kind === 'pdf' || detected.kind === 'docx') {
        const r = await parseDocument(detected.kind, body, { isolate: config.isolateParsers });
        src.text = cleanText(r.text, MAX_SOURCE_CHARS).trim();
        src.warnings.push(...r.warnings);
      } else {
        imageDimensions(body, detected.mime);
        const clean = stripImageMetadata(body, detected.mime);
        s.images.set(src.id, { bytes: clean, mime: detected.mime });
        src.status = 'needs_ocr';
        if (config.localOcr || deps.ocr) {
          try {
            src.text = cleanText(await runOcr(clean), MAX_SOURCE_CHARS).trim();
            src.ocrMethod = 'local';
            src.status = 'ready';
            if (!src.text) src.warnings.push('Local OCR found no text. Try a sharper image, read it with your AI provider, or type the text.');
          } catch (e) {
            src.warnings.push(e instanceof OcrError ? e.message : 'Local OCR failed.');
          }
        } else {
          src.warnings.push('Local OCR is not available on this instance. Read it with your AI provider (with your permission) or type the text.');
        }
      }
      if (src.status === 'ready' && !src.text) src.status = 'empty';
      // Re-check after the asynchronous parse: parallel uploads must not exceed the cap.
      if (s.workspace.sources.length >= MAX_SOURCES) {
        s.images.get(src.id)?.bytes.fill(0);
        s.images.delete(src.id);
        return apiError(reply, 409, 'too_many_files', `You can add up to ${MAX_SOURCES} files. Remove some first.`);
      }
      s.workspace.sources.push(src);
      return { source: src, workspace: touch(s) };
    } finally {
      body.fill(0);
    }
  });

  const findSource = (s: Session, id: string) => {
    const src = s.workspace.sources.find((x) => x.id === id);
    if (!src) throw new PipelineError('not_found', 'That file is not in your session.', 404);
    return src;
  };

  app.patch<{ Params: { id: string } }>('/api/sources/:id', async (req) => {
    const s = S(req);
    const src = findSource(s, req.params.id);
    const p = V.SourcePatchZ.parse(req.body);
    if (p.text !== undefined) {
      src.text = cleanText(p.text, MAX_SOURCE_CHARS);
      src.status = src.text.trim() ? 'ready' : src.kind === 'image' ? 'needs_ocr' : 'empty';
    }
    if (p.included !== undefined) src.included = p.included;
    return touch(s);
  });

  app.delete<{ Params: { id: string } }>('/api/sources/:id', async (req) => {
    const s = S(req);
    findSource(s, req.params.id);
    s.workspace.sources = s.workspace.sources.filter((x) => x.id !== req.params.id);
    const img = s.images.get(req.params.id);
    if (img) img.bytes.fill(0);
    s.images.delete(req.params.id);
    return touch(s);
  });

  app.post<{ Params: { id: string } }>('/api/sources/:id/ocr', async (req) => {
    const s = S(req);
    const src = findSource(s, req.params.id);
    const { method } = V.OcrZ.parse(req.body);
    const img = s.images.get(src.id);
    if (!img) throw new PipelineError('no_image', 'That image is no longer in memory. Upload it again.', 404);
    if (method === 'local') {
      if (!config.localOcr && !deps.ocr) throw new PipelineError('no_local_ocr', 'Local OCR is not available on this instance.');
      src.text = cleanText(await runOcr(img.bytes), MAX_SOURCE_CHARS).trim();
      src.ocrMethod = 'local';
    } else {
      limit(limits.model, s.id);
      src.text = cleanText(await exclusive(s, () => engine.transcribeImage(engineDeps, s, src.id)), MAX_SOURCE_CHARS).trim();
      src.ocrMethod = 'vision';
    }
    src.status = src.text ? 'ready' : 'empty';
    src.warnings = src.text ? [] : ['No text was found in the image.'];
    return touch(s);
  });

  // ------------------------------------------------------------ job listing URL
  app.post('/api/target/fetch', async (req) => {
    const s = S(req);
    if (!config.urlFetch) throw new PipelineError('fetch_disabled', 'Fetching job listings by URL is disabled on this instance. Paste the job description instead.');
    limit(limits.fetch, s.id);
    const { url } = V.FetchZ.parse(req.body);
    const listing = await fetchJobListing(url, netPolicy, { isolate: config.isolateParsers });
    listing.text = cleanText(listing.text, 60_000);
    s.workspace.target.url = url;
    s.workspace.target.fetched = listing;
    return touch(s);
  });

  // ------------------------------------------------------------ providers & credentials
  app.get('/api/providers', async (req) => providersView(S(req)));

  app.put('/api/providers/settings', async (req) => {
    const s = S(req);
    // Never change where data goes (or how it is redacted) while a request is using these settings.
    if (s.busy) throw new PipelineError('busy', 'Wait for the current request to finish before changing provider settings.', 409);
    const body = V.ProviderSettingsZ.parse(req.body);
    if (body.settings) s.provider = registry.validateSettings(body.settings);
    if (body.redaction && body.redaction !== s.redaction) {
      s.redaction = body.redaction;
      s.consents.clear(); // permission was given for what the old redaction setting would send
    }
    if (body.customRedactions) {
      const terms = body.customRedactions.map((t) => cleanText(t, 200).trim()).filter(Boolean);
      if (terms.join('\n') !== s.customRedactions.join('\n')) s.consents.clear();
      s.customRedactions = terms;
    }
    return providersView(s);
  });

  app.put<{ Params: { id: string } }>('/api/providers/:id/key', async (req) => {
    const s = S(req);
    const id = V.ProviderIdZ.parse(req.params.id);
    if (!registry.adapter(id).needsKey && id !== 'openai_compatible') throw new PipelineError('no_key_needed', 'This provider does not use an API key.');
    const { apiKey, persist } = V.ApiKeyZ.parse(req.body);
    if (persist) {
      if (!config.masterKey) throw new PipelineError('no_master_key', 'Encrypted key storage is off because RBR_MASTER_KEY is not set. The key can be kept for this session only.');
      store.storeKey(id, apiKey);
      s.keys.delete(id);
    } else {
      s.keys.set(id, apiKey);
    }
    return providersView(s);
  });

  app.delete<{ Params: { id: string } }>('/api/providers/:id/key', async (req) => {
    const s = S(req);
    const id = V.ProviderIdZ.parse(req.params.id);
    s.keys.delete(id);
    store.deleteKey(id);
    return providersView(s);
  });

  app.post('/api/providers/test', async (req) => {
    const s = S(req);
    limit(limits.model, s.id);
    const adapter = registry.adapter(s.provider.provider);
    const ctx = registry.context(s);
    if (adapter.needsKey && !ctx.apiKey) throw new ProviderError(s.provider.provider, 'not_configured', `Add a ${adapter.label} API key first.`);
    const models = await adapter.listModels({ ...ctx, timeoutMs: 20_000 });
    const configured = s.provider.model;
    const found = !configured || models.includes(configured) || models.some((m) => m.replace(/^models\//, '') === configured);
    return {
      ok: true,
      models: models.slice(0, 300),
      message: `Connected to ${adapter.label}. ${models.length} model${models.length === 1 ? '' : 's'} available.${configured && !found ? ` "${configured}" was not in the list; check the identifier.` : ''}`,
    };
  });

  // ------------------------------------------------------------ consent & outbound preview
  app.get<{ Querystring: { task?: string } }>('/api/outbound', async (req) => {
    const task = V.ConsentZ.parse({ task: req.query.task ?? 'refine' }).task;
    return engine.outboundPreview(engineDeps, S(req), task);
  });

  app.post('/api/consent', async (req) => {
    const s = S(req);
    const { task } = V.ConsentZ.parse(req.body ?? {});
    s.consents.add(engine.consentKeyFor(engineDeps, s, task));
    return engine.outboundPreview(engineDeps, s, task);
  });

  app.delete('/api/consent', async (req) => {
    S(req).consents.clear();
    return { ok: true };
  });

  // ------------------------------------------------------------ refine & generate
  app.post('/api/refine', async (req) => {
    const s = S(req);
    limit(limits.model, s.id);
    const profile = await exclusive(s, () => engine.refine(engineDeps, s));
    s.workspace.profile = profile;
    s.workspace.documents = { resume: null, cover_letter: null };
    return touch(s);
  });

  app.post('/api/generate', async (req) => {
    const s = S(req);
    limit(limits.model, s.id);
    const { documents } = V.GenerateZ.parse(req.body);
    const which: DocumentKind[] = documents === 'both' ? ['resume', 'cover_letter'] : [documents];
    await exclusive(s, () => engine.generate(engineDeps, s, which));
    return touch(s);
  });

  app.post<{ Params: { kind: string; sectionId: string } }>('/api/documents/:kind/sections/:sectionId/regenerate', async (req) => {
    const s = S(req);
    limit(limits.model, s.id);
    const kind = V.ExportZ.shape.kind.parse(req.params.kind);
    const { instruction } = V.RegenerateZ.parse(req.body ?? {});
    await exclusive(s, () => engine.regenerateSection(engineDeps, s, kind, req.params.sectionId, instruction));
    return touch(s);
  });

  // ------------------------------------------------------------ export (generated on this instance)
  app.post('/api/export', async (req, reply) => {
    const s = S(req);
    const body = V.ExportZ.parse(req.body);
    const doc = s.workspace.documents[body.kind];
    if (!doc) throw new PipelineError('no_document', 'Generate that document first.', 404);
    const style = body.style ?? s.workspace.options.style;
    const paper = body.paper ?? s.workspace.options.paper;
    const base = `${(s.workspace.contact.name || 'RBR').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'RBR'}-${body.kind === 'resume' ? 'Resume' : 'Cover-Letter'}`;
    let data: Buffer;
    let type: string;
    switch (body.format) {
      case 'pdf': {
        const r = await renderPdf(doc, style, paper, config);
        data = r.buffer;
        type = 'application/pdf';
        if (r.lostCharacters) reply.header('X-RBR-Export-Warning', `${r.lostCharacters} characters could not be shown with the built-in PDF fonts. Set RBR_PDF_FONT_REGULAR to a TrueType font.`);
        break;
      }
      case 'docx':
        data = Buffer.from(await renderDocx(doc, style, paper));
        type = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
        break;
      case 'md':
        data = Buffer.from(toMarkdown(doc), 'utf8');
        type = 'text/markdown; charset=utf-8';
        break;
      case 'txt':
        data = Buffer.from(toPlainText(doc), 'utf8');
        type = 'text/plain; charset=utf-8';
        break;
      default:
        data = Buffer.from(toJson(doc, s.workspace.profile, s.workspace.contact), 'utf8');
        type = 'application/json; charset=utf-8';
    }
    reply.header('Content-Type', type);
    reply.header('Content-Disposition', `attachment; filename="${base}.${body.format}"`);
    return reply.send(data);
  });

  // ------------------------------------------------------------ optional local projects
  const requireProjects = () => {
    if (!config.projectStorage) throw new PipelineError('projects_disabled', 'Saving projects is disabled on this instance.');
  };

  app.get('/api/projects', async (req) => {
    S(req);
    return {
      enabled: config.projectStorage,
      encrypted: config.masterKey !== null,
      retentionDays: config.projectRetentionDays,
      projects: config.projectStorage ? store.listProjects() : [],
    };
  });

  app.post('/api/projects', async (req) => {
    requireProjects();
    const s = S(req);
    const { name, id } = V.ProjectSaveZ.parse(req.body);
    return store.saveProject(cleanText(name, 120).trim() || 'Untitled', s.workspace, id);
  });

  app.post<{ Params: { id: string } }>('/api/projects/:id/load', async (req) => {
    requireProjects();
    const s = S(req);
    const ws = store.loadProject(req.params.id);
    if (!ws) throw new PipelineError('not_found', 'That project no longer exists.', 404);
    wipeSession(s);
    s.workspace = { ...ws, options: { ...DEFAULT_OPTIONS, ...ws.options } } as Workspace;
    // Images are never saved; any image without text needs re-uploading.
    for (const src of s.workspace.sources) if (src.status === 'needs_ocr') src.warnings = ['Images are not saved with projects. Upload it again to read it.'];
    return touch(s);
  });

  app.delete<{ Params: { id: string } }>('/api/projects/:id', async (req) => {
    requireProjects();
    S(req);
    if (!store.deleteProject(req.params.id)) throw new PipelineError('not_found', 'That project no longer exists.', 404);
    return { ok: true };
  });

  // ------------------------------------------------------------ privacy dashboard & purge
  app.get('/api/privacy', async (req) => {
    const s = S(req);
    const counts = store.counts();
    const d = registry.destination(s.provider);
    return {
      instance: { host: config.host, port: config.port, loopbackOnly: config.loopbackOnly, authRequired: !!config.accessToken, https: config.cookieSecure, telemetry: 'none' },
      storage: {
        dataDir: config.dataDir,
        databaseExists: store.exists,
        projects: counts.projects,
        storedCredentials: counts.credentials,
        projectStorageEnabled: config.projectStorage,
        encryptedAtRest: config.masterKey !== null,
        retentionDays: config.projectRetentionDays,
        cloudSyncedWarning: looksCloudSynced(config.dataDir),
      },
      session: {
        ttlMinutes: config.sessionTtlMinutes,
        hasWorkspaceData: !!(s.workspace.dumpText || s.workspace.sources.length || s.workspace.profile || s.workspace.target.text),
        sources: s.workspace.sources.length,
        imagesInMemory: s.images.size,
        redactionPlaceholders: s.vault.size,
        sessionKeys: [...s.keys.keys()],
        consents: [...s.consents],
      },
      provider: { destination: d, redaction: s.redaction, redactionApplies: d.scope === 'cloud' || d.scope === 'network' ? s.redaction !== 'off' : s.redaction === 'always' },
      environmentKeys: Object.keys(config.envKeys),
      outbound: s.usage.slice(-50),
    };
  });

  app.post('/api/purge', async (req, reply) => {
    const s = S(req);
    const { scope } = V.PurgeZ.parse(req.body);
    const wasAuthenticated = s.authenticated;
    const removed: string[] = ['your current session (text, files, images, profile, documents, session API keys, consent records)'];
    if (scope === 'everything') {
      const counts = store.counts();
      store.purgeAll();
      sessions.destroyAll();
      removed.push(`${counts.projects} saved project(s)`, `${counts.credentials} stored API key(s)`, 'the local database file', 'every other open session on this instance');
    } else {
      sessions.destroy(s.id);
    }
    const fresh = sessions.create(wasAuthenticated);
    setSessionCookie(reply, fresh);
    return { ok: true, removed, csrfToken: fresh.csrf };
  });

  // ------------------------------------------------------------ static client
  const clientDir = join(ROOT_DIR, 'dist', 'client');
  if (existsSync(join(clientDir, 'index.html'))) {
    await app.register(fastifyStatic, {
      root: clientDir,
      index: ['index.html'],
      wildcard: false,
      setHeaders: (reply, path) => {
        reply.header('Cache-Control', /[\\/]assets[\\/]/.test(path) ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    });
    const indexHtml = readFileSync(join(clientDir, 'index.html'));
    app.setNotFoundHandler((req, reply) => {
      if (isApiRequest(req)) return apiError(reply, 404, 'not_found', 'No such API route.');
      return reply.type('text/html; charset=utf-8').header('Cache-Control', 'no-cache').send(indexHtml);
    });
  } else {
    app.setNotFoundHandler((req, reply) => {
      if (isApiRequest(req)) return apiError(reply, 404, 'not_found', 'No such API route.');
      return reply
        .type('text/plain; charset=utf-8')
        .code(503)
        .send('The RBR interface has not been built yet. Run "npm run build" (or "npm start", which builds it automatically), then reload.');
    });
  }

  app.addHook('onClose', async () => {
    sessions.destroyAll();
    sessions.stop();
    store.close();
  });

  return { app, sessions, store, registry };
}
