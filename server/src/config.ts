// Runtime configuration. Everything comes from environment variables (or
// Docker-style *_FILE secrets). Nothing secret is ever logged.

import { readFileSync, existsSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export { APP_VERSION } from '../../shared/version.ts';
export const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

export interface Config {
  host: string;
  port: number;
  loopbackOnly: boolean;
  trustContainerNetwork: boolean;
  accessToken: string | null;
  allowedHosts: string[];
  publicOrigin: string | null;
  cookieSecure: boolean;
  /** false, a hop count, or trusted proxy addresses/CIDRs. Never "trust everything". */
  trustProxy: false | number | string;
  dataDir: string;
  masterKey: Buffer | null;
  projectStorage: boolean;
  projectRetentionDays: number;
  sessionTtlMinutes: number;
  maxSessions: number;
  maxUploadBytes: number;
  maxJsonBytes: number;
  ollamaEndpoints: string[];
  compatEndpoints: string[];
  envKeys: Partial<Record<'anthropic' | 'openai' | 'gemini' | 'openai_compatible', string>>;
  baseUrls: { anthropic: string; openai: string; gemini: string };
  defaultProvider: string;
  defaultModel: string;
  demoProvider: boolean;
  localOcr: boolean;
  ocrLangPath: string;
  urlFetch: boolean;
  logLevel: string;
  accessLog: boolean;
  providerTimeoutSeconds: number;
  pdfFonts: { regular?: string; bold?: string; italic?: string };
  isolateParsers: boolean;
}

type Env = Record<string, string | undefined>;

function readSecret(env: Env, name: string): string | undefined {
  const direct = env[name];
  if (direct && direct.trim()) return direct.trim();
  const file = env[`${name}_FILE`];
  if (file && file.trim()) {
    try {
      const v = readFileSync(file.trim(), 'utf8').trim();
      return v || undefined;
    } catch {
      throw new Error(`Could not read ${name}_FILE. Check that the secret file exists and is readable.`);
    }
  }
  return undefined;
}

function bool(v: string | undefined, dflt: boolean): boolean {
  if (v === undefined || v === '') return dflt;
  return /^(1|true|yes|on)$/i.test(v.trim());
}

function int(v: string | undefined, dflt: number, min: number, max: number): number {
  const n = v === undefined || v === '' ? dflt : Number.parseInt(v, 10);
  if (!Number.isFinite(n)) return dflt;
  return Math.min(max, Math.max(min, n));
}

function list(v: string | undefined, dflt: string[]): string[] {
  if (v === undefined) return dflt;
  return v
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function isLoopbackHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || h === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
}

export function defaultDataDir(env: Env = process.env): string {
  const p = platform();
  if (p === 'win32') return join(env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'RandomBullshitRefiner');
  if (p === 'darwin') return join(homedir(), 'Library', 'Application Support', 'RandomBullshitRefiner');
  return join(env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'random-bullshit-refiner');
}

function normaliseEndpoint(u: string): string {
  const url = new URL(u);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`Model endpoint must be http or https: ${u}`);
  if (url.username || url.password) throw new Error('Model endpoints must not contain credentials.');
  return url.toString().replace(/\/$/, '');
}

/**
 * "true" means exactly one reverse proxy in front of RBR (the client address is
 * the one that proxy appended). Trusting every hop would let any client forge
 * X-Forwarded-For and dodge rate limits. A number means that many hops; anything
 * else is a comma-separated list of trusted proxy addresses or CIDRs.
 */
function parseTrustProxy(v: string | undefined): false | number | string {
  const s = (v ?? '').trim();
  if (!s || /^(0|false|no|off)$/i.test(s)) return false;
  if (/^(1|true|yes|on)$/i.test(s)) return 1;
  if (/^\d+$/.test(s)) return Math.min(10, Number(s));
  return s;
}

function parseMasterKey(raw: string | undefined): Buffer | null {
  if (!raw) return null;
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) {
    throw new Error('RBR_MASTER_KEY must be 32 random bytes encoded as base64. Generate one with: npm run keygen');
  }
  return key;
}

export function loadConfig(env: Env = process.env): Config {
  const host = (env.RBR_HOST || '127.0.0.1').trim();
  const port = int(env.RBR_PORT, 8484, 1, 65535);
  const loopbackOnly = isLoopbackHost(host);
  const accessToken = readSecret(env, 'RBR_ACCESS_TOKEN') ?? null;
  // Containers must bind 0.0.0.0 internally. This opt-in is only safe when the
  // published port is bound to 127.0.0.1 on the host (see docker-compose.yml).
  const trustContainerNetwork = bool(env.RBR_TRUST_CONTAINER_NETWORK, false);
  if (!loopbackOnly && !accessToken && !trustContainerNetwork) {
    throw new Error(
      `RBR_HOST=${host} exposes RBR beyond this machine, so RBR_ACCESS_TOKEN (or RBR_ACCESS_TOKEN_FILE) is required. ` +
        'Use a long random value, put RBR behind HTTPS, and read SECURITY.md before exposing it.',
    );
  }
  if (accessToken && accessToken.length < 16) {
    throw new Error('RBR_ACCESS_TOKEN must be at least 16 characters long.');
  }
  const publicOrigin = env.RBR_PUBLIC_ORIGIN?.trim() ? new URL(env.RBR_PUBLIC_ORIGIN.trim()).origin : null;

  const defaultHosts = ['localhost', '127.0.0.1', '[::1]'].map((h) => `${h}:${port}`);
  const allowedHosts = [...defaultHosts, ...list(env.RBR_ALLOWED_HOSTS, []).map((h) => h.toLowerCase())];
  if (publicOrigin) allowedHosts.push(new URL(publicOrigin).host.toLowerCase());

  const envKeys: Config['envKeys'] = {};
  const anthropic = readSecret(env, 'ANTHROPIC_API_KEY');
  const openai = readSecret(env, 'OPENAI_API_KEY');
  const gemini = readSecret(env, 'GEMINI_API_KEY') ?? readSecret(env, 'GOOGLE_API_KEY');
  const compat = readSecret(env, 'RBR_COMPAT_API_KEY');
  if (anthropic) envKeys.anthropic = anthropic;
  if (openai) envKeys.openai = openai;
  if (gemini) envKeys.gemini = gemini;
  if (compat) envKeys.openai_compatible = compat;

  const pdfFonts: Config['pdfFonts'] = {};
  if (env.RBR_PDF_FONT_REGULAR) pdfFonts.regular = env.RBR_PDF_FONT_REGULAR;
  if (env.RBR_PDF_FONT_BOLD) pdfFonts.bold = env.RBR_PDF_FONT_BOLD;
  if (env.RBR_PDF_FONT_ITALIC) pdfFonts.italic = env.RBR_PDF_FONT_ITALIC;

  const ocrLangPath = env.RBR_OCR_LANG_PATH || join(ROOT_DIR, 'node_modules', '@tesseract.js-data', 'eng', '4.0.0_best_int');

  return {
    host,
    port,
    loopbackOnly,
    trustContainerNetwork,
    accessToken,
    allowedHosts: [...new Set(allowedHosts)],
    publicOrigin,
    cookieSecure: bool(env.RBR_COOKIE_SECURE, publicOrigin?.startsWith('https:') ?? false),
    trustProxy: parseTrustProxy(env.RBR_TRUST_PROXY),
    dataDir: resolve(env.RBR_DATA_DIR || defaultDataDir(env)),
    masterKey: parseMasterKey(readSecret(env, 'RBR_MASTER_KEY')),
    projectStorage: bool(env.RBR_PROJECT_STORAGE, true),
    projectRetentionDays: int(env.RBR_PROJECT_RETENTION_DAYS, 30, 0, 3650),
    sessionTtlMinutes: int(env.RBR_SESSION_TTL_MINUTES, 120, 5, 24 * 60),
    maxSessions: int(env.RBR_MAX_SESSIONS, 200, 1, 10000),
    maxUploadBytes: int(env.RBR_MAX_UPLOAD_MB, 10, 1, 50) * 1024 * 1024,
    maxJsonBytes: 2 * 1024 * 1024,
    ollamaEndpoints: list(env.RBR_OLLAMA_ENDPOINTS, ['http://127.0.0.1:11434', 'http://localhost:11434']).map(normaliseEndpoint),
    compatEndpoints: list(env.RBR_COMPAT_ENDPOINTS, []).map(normaliseEndpoint),
    envKeys,
    baseUrls: {
      anthropic: (env.RBR_ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/$/, ''),
      openai: (env.RBR_OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, ''),
      gemini: (env.RBR_GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, ''),
    },
    defaultProvider: env.RBR_DEFAULT_PROVIDER || '',
    defaultModel: env.RBR_DEFAULT_MODEL || '',
    demoProvider: bool(env.RBR_ENABLE_DEMO_PROVIDER, true),
    localOcr: bool(env.RBR_LOCAL_OCR, true) && existsSync(join(ocrLangPath, 'eng.traineddata.gz')),
    ocrLangPath,
    urlFetch: bool(env.RBR_URL_FETCH, true),
    logLevel: env.RBR_LOG_LEVEL || 'warn',
    accessLog: bool(env.RBR_ACCESS_LOG, false),
    providerTimeoutSeconds: int(env.RBR_PROVIDER_TIMEOUT_SECONDS, 180, 10, 1800),
    pdfFonts,
    isolateParsers: bool(env.RBR_ISOLATE_PARSERS, true),
  };
}

/** True when a path looks like it lives in a cloud-synced folder. */
export function looksCloudSynced(path: string): boolean {
  return /onedrive|dropbox|google drive|googledrive|icloud|mobile documents|box sync|pcloud|mega/i.test(path);
}
