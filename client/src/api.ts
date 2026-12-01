// Browser-side API client. Talks only to this RBR server (same origin).
// API keys are sent once, to be held server-side, and are never stored here.

import type {
  SessionInfo,
  Workspace,
  ProviderInfo,
  ProviderSettings,
  RedactionMode,
  Destination,
  UsageRecord,
  ProviderId,
  DocumentKind,
  FormatStyle,
  SourcePurpose,
} from '../../shared/types.ts';

let csrf = '';

export class ApiError extends Error {
  code: string;
  status: number;
  detail: unknown;
  retryAfterSeconds?: number;
  constructor(status: number, code: string, message: string, detail?: unknown, retryAfterSeconds?: number) {
    super(message);
    this.status = status;
    this.code = code;
    this.detail = detail;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

async function parseError(res: Response): Promise<ApiError> {
  try {
    const body = (await res.json()) as { error?: { code?: string; message?: string; detail?: unknown; retryAfterSeconds?: number } };
    if (body?.error) return new ApiError(res.status, body.error.code ?? 'error', body.error.message ?? 'Request failed.', body.error.detail, body.error.retryAfterSeconds);
  } catch {
    /* not JSON */
  }
  return new ApiError(res.status, 'http_error', `Request failed (HTTP ${res.status}).`);
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (method !== 'GET') headers['x-rbr-csrf'] = csrf;
  if (body !== undefined) headers['content-type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin', cache: 'no-store' });
  } catch {
    throw new ApiError(0, 'offline', 'Could not reach your RBR server. Is it still running?');
  }
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as T;
}

export interface ProvidersView {
  providers: ProviderInfo[];
  settings: ProviderSettings;
  redaction: RedactionMode;
  customRedactions: string[];
  destination: Destination;
  consented: boolean;
  usage: UsageRecord[];
  encryptedKeyStorage: boolean;
}

export interface OutboundPreview {
  task: 'refine' | 'generate' | 'vision';
  destination: Destination;
  consentNeeded: boolean;
  consentGiven: boolean;
  redactionApplied: boolean;
  redactionCounts: Record<string, number>;
  items: { label: string; chars: number; text: string }[];
  notes: string[];
}

/** grab / stripe: automatic, through the payment worker. qr: scan-to-pay GrabPay/PayNow QR, unlocked on trust. */
export type PayMethod = 'grab' | 'stripe' | 'qr';

export interface WatermarkView {
  enabled: boolean;
  removed: boolean;
  text: string;
  price: string;
  /** Formats that download before paying (the rest unlock with the payment). */
  freeFormats: string[];
  /** Ways to pay that are switched on, preferred first. The worker's are missing while it is unreachable. */
  methods: PayMethod[];
  /** Payee name the visitor's app shows for the QR. */
  qrPayee?: string;
}

export interface ProjectSummary {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  encrypted: boolean;
}

export interface PrivacyView {
  instance: { host: string; port: number; loopbackOnly: boolean; authRequired: boolean; https: boolean; telemetry: string };
  storage: {
    dataDir: string;
    databaseExists: boolean;
    projects: number;
    storedCredentials: number;
    projectStorageEnabled: boolean;
    encryptedAtRest: boolean;
    retentionDays: number;
    cloudSyncedWarning: boolean;
  };
  session: { ttlMinutes: number; hasWorkspaceData: boolean; sources: number; imagesInMemory: number; redactionPlaceholders: number; sessionKeys: string[]; consents: string[] };
  provider: { destination: Destination; redaction: RedactionMode; redactionApplies: boolean };
  environmentKeys: string[];
  outbound: UsageRecord[];
}

export type WorkspacePatch = {
  dumpText?: string;
  contact?: Workspace['contact'];
  target?: Partial<Workspace['target']>;
  options?: Partial<Workspace['options']>;
  profile?: Workspace['profile'];
  documents?: Partial<Workspace['documents']>;
};

export const api = {
  async session(): Promise<SessionInfo> {
    const s = await call<SessionInfo>('GET', '/api/session');
    csrf = s.csrfToken;
    return s;
  },
  async login(token: string) {
    const r = await call<{ ok: boolean; csrfToken: string }>('POST', '/api/auth/login', { token });
    csrf = r.csrfToken;
    return r;
  },
  logout: () => call<{ ok: boolean }>('POST', '/api/auth/logout', {}),
  workspace: () => call<Workspace>('GET', '/api/workspace'),
  patchWorkspace: (patch: WorkspacePatch) => call<Workspace>('PATCH', '/api/workspace', patch),

  async upload(file: File, purpose: SourcePurpose): Promise<{ workspace: Workspace }> {
    let res: Response;
    try {
      res = await fetch('/api/sources', {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream', 'x-rbr-csrf': csrf, 'x-rbr-filename': encodeURIComponent(file.name), 'x-rbr-purpose': purpose },
        body: file,
        credentials: 'same-origin',
      });
    } catch {
      throw new ApiError(0, 'offline', 'Could not reach your RBR server.');
    }
    if (!res.ok) throw await parseError(res);
    return (await res.json()) as { workspace: Workspace };
  },
  patchSource: (id: string, patch: { text?: string; included?: boolean }) => call<Workspace>('PATCH', `/api/sources/${encodeURIComponent(id)}`, patch),
  deleteSource: (id: string) => call<Workspace>('DELETE', `/api/sources/${encodeURIComponent(id)}`),
  ocr: (id: string, method: 'local' | 'vision') => call<Workspace>('POST', `/api/sources/${encodeURIComponent(id)}/ocr`, { method }),
  fetchJob: (url: string) => call<Workspace>('POST', '/api/target/fetch', { url }),

  providers: () => call<ProvidersView>('GET', '/api/providers'),
  saveProviders: (body: { settings?: ProviderSettings; redaction?: RedactionMode; customRedactions?: string[] }) => call<ProvidersView>('PUT', '/api/providers/settings', body),
  setKey: (id: ProviderId, apiKey: string, persist: boolean) => call<ProvidersView>('PUT', `/api/providers/${id}/key`, { apiKey, persist }),
  deleteKey: (id: ProviderId) => call<ProvidersView>('DELETE', `/api/providers/${id}/key`),
  testProvider: () => call<{ ok: boolean; models: string[]; message: string }>('POST', '/api/providers/test', {}),

  outbound: (task: OutboundPreview['task']) => call<OutboundPreview>('GET', `/api/outbound?task=${task}`),
  consent: (task: OutboundPreview['task']) => call<OutboundPreview>('POST', '/api/consent', { task }),
  revokeConsent: () => call<{ ok: boolean }>('DELETE', '/api/consent'),

  refine: () => call<Workspace>('POST', '/api/refine', {}),
  generate: (documents: 'resume' | 'cover_letter' | 'both') => call<Workspace>('POST', '/api/generate', { documents }),
  regenerate: (kind: DocumentKind, sectionId: string, instruction: string) =>
    call<Workspace>('POST', `/api/documents/${kind}/sections/${encodeURIComponent(sectionId)}/regenerate`, { instruction }),

  async exportDoc(kind: DocumentKind, format: 'pdf' | 'docx' | 'md' | 'txt' | 'json', style: FormatStyle, paper: 'a4' | 'letter'): Promise<{ blob: Blob; filename: string; warning: string | null }> {
    let res: Response;
    try {
      res = await fetch('/api/export', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-rbr-csrf': csrf },
        body: JSON.stringify({ kind, format, style, paper }),
        credentials: 'same-origin',
      });
    } catch {
      throw new ApiError(0, 'offline', 'Could not reach your RBR server.');
    }
    if (!res.ok) throw await parseError(res);
    const disp = res.headers.get('content-disposition') ?? '';
    const filename = /filename="([^"]+)"/.exec(disp)?.[1] ?? `document.${format}`;
    return { blob: await res.blob(), filename, warning: res.headers.get('x-rbr-export-warning') };
  },

  watermark: () => call<WatermarkView>('GET', '/api/watermark'),
  watermarkCheckout: (method: PayMethod) => call<WatermarkView & { url: string | null; id: string | null; method?: PayMethod }>('POST', '/api/watermark/checkout', { method }),
  watermarkCheck: (id: string) => call<WatermarkView>('POST', '/api/watermark/check', { id }),
  watermarkQrPaid: () => call<WatermarkView>('POST', '/api/watermark/qr-paid', {}),

  projects: () => call<{ enabled: boolean; encrypted: boolean; retentionDays: number; projects: ProjectSummary[] }>('GET', '/api/projects'),
  saveProject: (name: string, id?: string) => call<ProjectSummary>('POST', '/api/projects', id ? { name, id } : { name }),
  loadProject: (id: string) => call<Workspace>('POST', `/api/projects/${encodeURIComponent(id)}/load`, {}),
  deleteProject: (id: string) => call<{ ok: boolean }>('DELETE', `/api/projects/${encodeURIComponent(id)}`),

  privacy: () => call<PrivacyView>('GET', '/api/privacy'),
  async purge(scope: 'session' | 'everything') {
    const r = await call<{ ok: boolean; removed: string[]; csrfToken: string }>('POST', '/api/purge', { scope });
    csrf = r.csrfToken;
    return r;
  },
};
