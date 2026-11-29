// Test helpers: an isolated app instance, a cookie-aware client, and scripted
// mock providers. No test talks to a real AI provider or the internet.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { loadConfig } from '../server/src/config.ts';
import type { Config } from '../server/src/config.ts';
import { buildApp } from '../server/src/app.ts';
import type { AppDeps, RbrApp } from '../server/src/app.ts';
import { defaultAdapters } from '../server/src/providers/registry.ts';
import type { ProviderAdapter, ChatRequest, ChatResult } from '../server/src/providers/types.ts';
import type { ProviderId } from '../shared/types.ts';

export const PORT = 8484;

export function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'rbr-test-'));
}

export function testConfig(env: Record<string, string> = {}): Config {
  return loadConfig({ RBR_DATA_DIR: tempDir(), RBR_LOCAL_OCR: 'false', RBR_PORT: String(PORT), RBR_LOG_LEVEL: 'info', ...env });
}

export interface Captured {
  calls: ChatRequest[];
}

export type Script = (req: ChatRequest, n: number) => string | Error | Promise<string | Error>;

/** A provider adapter whose answers come from a script. Records every request. */
export function scripted(id: ProviderId, script: Script, opts: { needsKey?: boolean; vision?: boolean } = {}): ProviderAdapter & Captured {
  const calls: ChatRequest[] = [];
  return {
    id,
    label: `Mock ${id}`,
    needsKey: opts.needsKey ?? true,
    supportsVision: opts.vision ?? true,
    supportsReasoning: true,
    modelHint: 'mock',
    privacyNote: 'Mock provider for tests.',
    calls,
    async listModels() {
      return ['mock-model'];
    },
    async chat(_ctx, req): Promise<ChatResult> {
      calls.push(req);
      const out = await script(req, calls.length);
      if (out instanceof Error) throw out;
      return { text: out, model: 'mock-model', inputTokens: 100, outputTokens: 50 };
    },
  };
}

export interface TestApp extends RbrApp {
  config: Config;
  logs: string[];
  close: () => Promise<void>;
}

export async function makeApp(opts: { env?: Record<string, string>; adapters?: Partial<Record<ProviderId, ProviderAdapter>>; deps?: Partial<AppDeps> } = {}): Promise<TestApp> {
  const config = testConfig(opts.env);
  const logs: string[] = [];
  const logStream = new Writable({
    write(chunk, _enc, cb) {
      logs.push(String(chunk));
      cb();
    },
  });
  const adapters = { ...defaultAdapters(), ...opts.adapters } as Record<ProviderId, ProviderAdapter>;
  const built = await buildApp(config, { adapters, logStream, ocr: async () => 'OCR TEXT FROM IMAGE', ...opts.deps });
  return {
    ...built,
    config,
    logs,
    close: async () => {
      await built.app.close();
      rmSync(config.dataDir, { recursive: true, force: true });
    },
  };
}

export interface Res {
  status: number;
  json: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  body: string;
  raw: Buffer;
  headers: Record<string, string | string[] | number | undefined>;
}

/** A browser-like client: keeps the session cookie and sends the CSRF header. */
export class Client {
  cookie = '';
  csrf = '';
  host = `localhost:${PORT}`;
  private t: TestApp;
  constructor(t: TestApp) {
    this.t = t;
  }

  async init(): Promise<this> {
    const r = await this.req('GET', '/api/session');
    this.csrf = r.json.csrfToken;
    return this;
  }

  async req(method: string, url: string, payload?: unknown, headers: Record<string, string> = {}): Promise<Res> {
    const h: Record<string, string> = { host: this.host, ...headers };
    if (this.cookie) h.cookie = this.cookie;
    if (method !== 'GET' && this.csrf && !('x-rbr-csrf' in headers)) h['x-rbr-csrf'] = this.csrf;
    let body: string | Buffer | undefined;
    if (Buffer.isBuffer(payload)) {
      body = payload;
      h['content-type'] ??= 'application/octet-stream';
    } else if (payload !== undefined) {
      body = JSON.stringify(payload);
      h['content-type'] = 'application/json';
    }
    const res = await this.t.app.inject({ method: method as 'GET', url, headers: h, payload: body });
    const set = res.headers['set-cookie'];
    const cookies = Array.isArray(set) ? set : set ? [String(set)] : [];
    for (const c of cookies) {
      const m = /^rbr_sid=([^;]*)/.exec(c);
      if (m) this.cookie = m[1] ? `rbr_sid=${m[1]}` : '';
    }
    let json: unknown = null;
    try {
      json = JSON.parse(res.body);
    } catch {
      json = null;
    }
    return { status: res.statusCode, json, body: res.body, raw: res.rawPayload, headers: res.headers };
  }

  get = (url: string, headers?: Record<string, string>) => this.req('GET', url, undefined, headers);
  post = (url: string, payload: unknown = {}, headers?: Record<string, string>) => this.req('POST', url, payload, headers);
  patch = (url: string, payload: unknown) => this.req('PATCH', url, payload);
  put = (url: string, payload: unknown) => this.req('PUT', url, payload);
  del = (url: string) => this.req('DELETE', url);

  upload(filename: string, bytes: Buffer, purpose: 'candidate' | 'job' = 'candidate') {
    return this.req('POST', '/api/sources', bytes, { 'content-type': 'application/octet-stream', 'x-rbr-filename': encodeURIComponent(filename), 'x-rbr-purpose': purpose });
  }
}

export const SYNTHETIC_NOTES = `I'm Jordan Testperson. Email jordan.testperson@example.com, phone +65 0000 1111.
Warehouse associate at Harbourline Logistics since March 2022.
- picked and packed around 180 orders a shift
- trained 4 new hires on the scanners
Barista at Kopi Corner Cafe from 2019 to 2021.
Diploma in Supply Chain Management, Northbridge Polytechnic, 2018 to 2021.
I use Excel and SAP.`;

export const SYNTHETIC_JOB = `Logistics Coordinator at Meridian Freight.
Requirements: diploma in logistics, 1 year warehouse experience, Excel.`;

/** A plausible refine answer that quotes the synthetic notes (and one fabricated item). */
export function refineAnswer(extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    headline: 'Warehouse associate with order picking and training experience.',
    entries: [
      {
        id: 'e1',
        section: 'experience',
        title: 'Warehouse Associate',
        organization: 'Harbourline Logistics',
        start: 'March 2022',
        end: 'Present',
        details: ['Picked and packed around 180 orders a shift', 'Trained 4 new hires on the scanners'],
        origin: 'stated',
        evidence: 'Warehouse associate at Harbourline Logistics since March 2022.',
      },
      { id: 'e2', section: 'experience', title: 'Barista', organization: 'Kopi Corner Cafe', start: '2019', end: '2021', details: [], origin: 'stated', evidence: 'Barista at Kopi Corner Cafe from 2019 to 2021.' },
      { id: 'e3', section: 'education', title: 'PhD in Statistics', organization: 'MIT', start: '', end: '2020', details: [], origin: 'stated', evidence: 'PhD in Statistics from MIT' },
      { id: 'e4', section: 'skills', title: 'Excel', category: 'tools', origin: 'stated', evidence: 'I use Excel and SAP.' },
      { id: 'e5', section: 'skills', title: 'Training', category: 'soft', origin: 'inferred', evidence: 'trained 4 new hires on the scanners' },
      { id: 'e6', section: 'education', title: 'Diploma in Supply Chain Management', organization: 'Northbridge Polytechnic', start: '2018', end: '2021', details: [], origin: 'stated', evidence: 'Diploma in Supply Chain Management, Northbridge Polytechnic, 2018 to 2021.' },
    ],
    requirements: [{ text: '1 year warehouse experience', importance: 'required', match: 'strong', matchedBy: ['e1'], note: 'Since 2022.' }],
    questions: [{ question: 'Which warehouse system do you use?', reason: 'The ad mentions systems.' }],
    flags: [],
    suggestions: [{ text: 'Lead with the warehouse role.' }],
    target: { title: 'Logistics Coordinator', company: 'Meridian Freight', industry: 'Logistics', summary: 'Coordinate shipments.' },
    ...extra,
  });
}

export function resumeAnswer(): string {
  return JSON.stringify({
    sections: [
      { kind: 'summary', heading: 'Professional Summary', content: 'Warehouse associate with experience picking around 180 orders a shift.' },
      {
        kind: 'experience',
        heading: 'Experience',
        content: '### Warehouse Associate, Harbourline Logistics\n*March 2022 to Present*\n- Picked and packed around 180 orders a shift\n- Trained 4 new hires on the scanners\n- Increased throughput by 45% at Globex Corporation',
      },
      { kind: 'skills', heading: 'Skills', content: '**Tools:** Excel' },
    ],
  });
}

export function letterAnswer(): string {
  return JSON.stringify({ greeting: 'Dear Hiring Manager,', paragraphs: ['I would like to apply for the Logistics Coordinator role at Meridian Freight.', 'At Harbourline Logistics I picked around 180 orders a shift.'], closing: 'Yours sincerely,' });
}

/** Route a mock answer by task name. */
export function byTask(overrides: Partial<Record<string, string | Error>> = {}): Script {
  return (req) => {
    const t = req.task?.name.replace(/:repair$/, '') ?? '';
    if (t in overrides) return overrides[t]!;
    if (t === 'refine') return refineAnswer();
    if (t === 'generate_resume') return resumeAnswer();
    if (t === 'generate_letter') return letterAnswer();
    if (t === 'regenerate_section') return JSON.stringify({ content: '- Rewritten bullet about 180 orders a shift' });
    if (t === 'vision_transcribe') return JSON.stringify({ text: 'Transcribed job advert' });
    return new Error(`unexpected task ${t}`);
  };
}

export const TEST_KEY = 'sk-ant-test-0000SECRETKEYVALUE9999';
