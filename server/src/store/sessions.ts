// In-memory sessions. Applicant data lives here, in RAM only, until the user
// saves a project, purges, or the session expires. Nothing in this module
// touches the disk.

import { randomId } from '../security/crypto.ts';
import { RedactionVault } from '../pipeline/redact.ts';
import { emptyWorkspace } from '../../../shared/types.ts';
import type { Workspace, ProviderId, ProviderSettings, RedactionMode, UsageRecord } from '../../../shared/types.ts';

export interface StoredImage {
  bytes: Buffer;
  mime: string;
}

export interface Session {
  id: string;
  csrf: string;
  createdAt: number;
  lastSeen: number;
  authenticated: boolean;
  workspace: Workspace;
  images: Map<string, StoredImage>;
  keys: Map<ProviderId, string>;
  provider: ProviderSettings;
  redaction: RedactionMode;
  customRedactions: string[];
  vault: RedactionVault;
  consents: Set<string>;
  usage: UsageRecord[];
  busy: boolean;
}

export interface SessionStoreOptions {
  ttlMinutes: number;
  maxSessions: number;
  defaultProvider: () => ProviderSettings;
}

export class SessionStore {
  private sessions = new Map<string, Session>();
  private opts: SessionStoreOptions;
  private timer: NodeJS.Timeout;

  constructor(opts: SessionStoreOptions) {
    this.opts = opts;
    this.timer = setInterval(() => this.sweep(), 60_000);
    this.timer.unref();
  }

  create(authenticated: boolean): Session {
    if (this.sessions.size >= this.opts.maxSessions) this.evict();
    const now = Date.now();
    const s: Session = {
      id: randomId(32),
      csrf: randomId(24),
      createdAt: now,
      lastSeen: now,
      authenticated,
      workspace: emptyWorkspace(),
      images: new Map(),
      keys: new Map(),
      provider: this.opts.defaultProvider(),
      redaction: 'cloud',
      customRedactions: [],
      vault: new RedactionVault(),
      consents: new Set(),
      usage: [],
      busy: false,
    };
    this.sessions.set(s.id, s);
    return s;
  }

  get(id: string | undefined): Session | null {
    if (!id) return null;
    const s = this.sessions.get(id);
    if (!s) return null;
    if (Date.now() - s.lastSeen > this.opts.ttlMinutes * 60_000) {
      this.destroy(id);
      return null;
    }
    s.lastSeen = Date.now();
    return s;
  }

  /** Remove a session and wipe what it held. */
  destroy(id: string): void {
    const s = this.sessions.get(id);
    if (!s) return;
    wipeSession(s);
    this.sessions.delete(id);
  }

  destroyAll(): void {
    for (const id of [...this.sessions.keys()]) this.destroy(id);
  }

  get count(): number {
    return this.sessions.size;
  }

  private sweep(): void {
    const cutoff = Date.now() - this.opts.ttlMinutes * 60_000;
    for (const [id, s] of this.sessions) if (s.lastSeen < cutoff) this.destroy(id);
  }

  /** Make room: drop unauthenticated, empty sessions first, then the least recently used. */
  private evict(): void {
    const all = [...this.sessions.values()].sort((a, b) => a.lastSeen - b.lastSeen);
    const victim = all.find((s) => !s.authenticated && isEmpty(s)) ?? all.find((s) => !s.authenticated) ?? all[0];
    if (victim) this.destroy(victim.id);
  }

  stop(): void {
    clearInterval(this.timer);
  }
}

function isEmpty(s: Session): boolean {
  const w = s.workspace;
  return !w.dumpText && !w.sources.length && !w.profile && !w.target.text;
}

/** Clear everything personal in a session (keeps the session itself alive). */
export function wipeSession(s: Session): void {
  for (const img of s.images.values()) img.bytes.fill(0);
  s.images.clear();
  s.keys.clear();
  s.vault.clear();
  s.consents.clear();
  s.usage = [];
  s.customRedactions = [];
  s.workspace = emptyWorkspace();
}
