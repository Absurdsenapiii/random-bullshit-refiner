// Optional persistent storage (SQLite via Node's built-in node:sqlite).
// The database file is only created the first time the user saves a project
// or stores an encrypted API key. Projects are encrypted at rest when a master
// key is configured; API keys can only be stored when a master key exists.

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { seal, open, randomId } from '../security/crypto.ts';
import type { Workspace, ProviderId } from '../../../shared/types.ts';

export interface ProjectSummary {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  encrypted: boolean;
}

export class LocalStore {
  private db: DatabaseSync | null = null;
  readonly path: string;
  private dataDir: string;
  private masterKey: Buffer | null;
  private retentionDays: number;

  constructor(dataDir: string, masterKey: Buffer | null, retentionDays: number) {
    this.dataDir = dataDir;
    this.path = join(dataDir, 'rbr.sqlite');
    this.masterKey = masterKey;
    this.retentionDays = retentionDays;
  }

  get exists(): boolean {
    return existsSync(this.path);
  }

  get encrypted(): boolean {
    return this.masterKey !== null;
  }

  private conn(create: boolean): DatabaseSync | null {
    if (this.db) return this.db;
    if (!create && !this.exists) return null;
    mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(this.path);
    db.exec(`
      PRAGMA journal_mode = DELETE;
      PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        encrypted INTEGER NOT NULL,
        payload TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS credentials (
        provider TEXT PRIMARY KEY,
        sealed TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    this.db = db;
    return db;
  }

  // ---------------------------------------------------------------- projects

  saveProject(name: string, workspace: Workspace, id?: string): ProjectSummary {
    const db = this.conn(true)!;
    const now = new Date().toISOString();
    const pid = id ?? randomId(12);
    const payload = JSON.stringify(workspace);
    const enc = this.masterKey !== null;
    const storedName = enc ? seal(this.masterKey!, name, `project-name:${pid}`) : name;
    const storedPayload = enc ? seal(this.masterKey!, payload, `project:${pid}`) : payload;
    const existing = db.prepare('SELECT created_at FROM projects WHERE id = ?').get(pid) as { created_at: string } | undefined;
    db.prepare('INSERT OR REPLACE INTO projects (id, name, created_at, updated_at, encrypted, payload) VALUES (?, ?, ?, ?, ?, ?)').run(
      pid,
      storedName,
      existing?.created_at ?? now,
      now,
      enc ? 1 : 0,
      storedPayload,
    );
    return { id: pid, name, createdAt: existing?.created_at ?? now, updatedAt: now, encrypted: enc };
  }

  listProjects(): ProjectSummary[] {
    const db = this.conn(false);
    if (!db) return [];
    this.applyRetention();
    const rows = db.prepare('SELECT id, name, created_at, updated_at, encrypted FROM projects ORDER BY updated_at DESC').all() as {
      id: string;
      name: string;
      created_at: string;
      updated_at: string;
      encrypted: number;
    }[];
    return rows.map((r) => ({
      id: r.id,
      name: this.decryptName(r.id, r.name, r.encrypted === 1),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      encrypted: r.encrypted === 1,
    }));
  }

  private decryptName(id: string, name: string, enc: boolean): string {
    if (!enc) return name;
    if (!this.masterKey) return '(encrypted project: master key not configured)';
    try {
      return open(this.masterKey, name, `project-name:${id}`).toString('utf8');
    } catch {
      return '(cannot decrypt: wrong master key)';
    }
  }

  loadProject(id: string): Workspace | null {
    const db = this.conn(false);
    if (!db) return null;
    const row = db.prepare('SELECT payload, encrypted FROM projects WHERE id = ?').get(id) as { payload: string; encrypted: number } | undefined;
    if (!row) return null;
    if (row.encrypted === 1) {
      if (!this.masterKey) throw new Error('This project is encrypted and RBR_MASTER_KEY is not configured.');
      return JSON.parse(open(this.masterKey, row.payload, `project:${id}`).toString('utf8')) as Workspace;
    }
    return JSON.parse(row.payload) as Workspace;
  }

  deleteProject(id: string): boolean {
    const db = this.conn(false);
    if (!db) return false;
    const r = db.prepare('DELETE FROM projects WHERE id = ?').run(id);
    return Number(r.changes) > 0;
  }

  applyRetention(): number {
    if (this.retentionDays <= 0) return 0;
    const db = this.conn(false);
    if (!db) return 0;
    const cutoff = new Date(Date.now() - this.retentionDays * 86_400_000).toISOString();
    const r = db.prepare('DELETE FROM projects WHERE updated_at < ?').run(cutoff);
    return Number(r.changes);
  }

  // ---------------------------------------------------------------- credentials

  storeKey(provider: ProviderId, apiKey: string): void {
    if (!this.masterKey) throw new Error('Encrypted key storage needs RBR_MASTER_KEY.');
    const db = this.conn(true)!;
    db.prepare('INSERT OR REPLACE INTO credentials (provider, sealed, updated_at) VALUES (?, ?, ?)').run(provider, seal(this.masterKey, apiKey, `credential:${provider}`), new Date().toISOString());
  }

  readKey(provider: ProviderId): string | null {
    if (!this.masterKey) return null;
    const db = this.conn(false);
    if (!db) return null;
    const row = db.prepare('SELECT sealed FROM credentials WHERE provider = ?').get(provider) as { sealed: string } | undefined;
    if (!row) return null;
    try {
      return open(this.masterKey, row.sealed, `credential:${provider}`).toString('utf8');
    } catch {
      return null;
    }
  }

  hasStoredKey(provider: ProviderId): boolean {
    const db = this.conn(false);
    if (!db) return false;
    return !!db.prepare('SELECT 1 FROM credentials WHERE provider = ?').get(provider);
  }

  deleteKey(provider: ProviderId): void {
    const db = this.conn(false);
    if (!db) return;
    db.prepare('DELETE FROM credentials WHERE provider = ?').run(provider);
  }

  counts(): { projects: number; credentials: number } {
    const db = this.conn(false);
    if (!db) return { projects: 0, credentials: 0 };
    const p = db.prepare('SELECT COUNT(*) AS n FROM projects').get() as { n: number };
    const c = db.prepare('SELECT COUNT(*) AS n FROM credentials').get() as { n: number };
    return { projects: Number(p.n), credentials: Number(c.n) };
  }

  /** Delete everything RBR stored on disk: projects, stored keys, the database file. */
  purgeAll(): void {
    if (this.db) {
      try {
        this.db.exec('DELETE FROM projects; DELETE FROM credentials; VACUUM;');
      } catch {
        /* best effort before removal */
      }
      this.db.close();
      this.db = null;
    }
    for (const suffix of ['', '-journal', '-wal', '-shm']) rmSync(this.path + suffix, { force: true });
  }

  close(): void {
    this.db?.close();
    this.db = null;
  }
}
