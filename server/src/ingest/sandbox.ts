// Run untrusted-content parsers (PDF, DOCX, fetched HTML) in worker threads.
// Three independent limits:
//  - a V8 heap cap (resourceLimits)
//  - a resident-memory watchdog: pdf.js keeps decoded streams in ArrayBuffers,
//    which the heap cap does not cover, so a tiny compression bomb could
//    otherwise expand to gigabytes. The worker is terminated when the process
//    grows too far beyond where it started.
//  - a wall-clock timeout
// At most MAX_PARALLEL workers run at once, so a burst of uploads cannot
// multiply any of these limits.

import { Worker } from 'node:worker_threads';
import { extractDocx, extractPdf, ParseError, DEFAULT_LIMITS } from './parsers.ts';
import type { ParseLimits, ParseResult } from './parsers.ts';
import { extractListing } from './html.ts';
import type { ExtractedListing } from './html.ts';

const WORKER_URL = new URL('./parse-worker.ts', import.meta.url);
const MAX_PARALLEL = 2;

export interface SandboxOptions {
  isolate: boolean;
  timeoutMs?: number;
  limits?: ParseLimits;
  /** Terminate the worker if resident memory grows by more than this (default 320 MB). */
  maxRssGrowthMb?: number;
}

// ---------------------------------------------------------------- concurrency gate

let running = 0;
const waiting: (() => void)[] = [];

async function acquire(): Promise<() => void> {
  if (running >= MAX_PARALLEL) await new Promise<void>((resolve) => waiting.push(resolve));
  running++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    running--;
    waiting.shift()?.();
  };
}

// ---------------------------------------------------------------- generic worker runner

interface WorkerReply<T> {
  ok: boolean;
  result?: T;
  code?: string;
  message?: string;
}

async function runInWorker<T>(workerData: unknown, transferList: ArrayBuffer[], opts: SandboxOptions, what: string): Promise<T> {
  const release = await acquire();
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const maxGrowth = (opts.maxRssGrowthMb ?? 320) * 1024 * 1024;
  const baseline = process.memoryUsage.rss();
  try {
    return await new Promise<T>((resolve, reject) => {
      const worker = new Worker(WORKER_URL, {
        workerData,
        transferList,
        resourceLimits: { maxOldGenerationSizeMb: 384, maxYoungGenerationSizeMb: 64, stackSizeMb: 4 },
        stdout: true,
        stderr: true,
      });
      // Parser chatter (font warnings etc.) is discarded; it can contain document text.
      worker.stdout?.resume();
      worker.stderr?.resume();
      let settled = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearInterval(watchdog);
        fn();
        void worker.terminate();
      };
      const timer = setTimeout(() => finish(() => reject(new ParseError('parse_timeout', `That ${what} took too long to read, so RBR stopped. Paste the text instead.`))), timeoutMs);
      const watchdog = setInterval(() => {
        if (process.memoryUsage.rss() - baseline > maxGrowth) {
          finish(() => reject(new ParseError('parse_memory', `That ${what} expands to far more data than a normal one, so RBR stopped reading it.`)));
        }
      }, 20);
      worker.once('message', (msg: WorkerReply<T>) => {
        finish(() => (msg.ok && msg.result !== undefined ? resolve(msg.result) : reject(new ParseError(msg.code ?? 'parse_failed', msg.message ?? `RBR could not read that ${what}.`))));
      });
      worker.once('error', (err: Error & { code?: string }) => {
        const oom = err?.code === 'ERR_WORKER_OUT_OF_MEMORY';
        finish(() => reject(new ParseError(oom ? 'parse_memory' : 'parse_failed', oom ? `That ${what} needed too much memory to read, so RBR stopped.` : `RBR could not read that ${what}.`)));
      });
      worker.once('exit', (code) => {
        finish(() => reject(new ParseError('parse_failed', `The ${what} reader stopped unexpectedly (${code}).`)));
      });
    });
  } finally {
    release();
  }
}

// ---------------------------------------------------------------- public API

export async function parseDocument(kind: 'pdf' | 'docx', bytes: Buffer, opts: SandboxOptions): Promise<ParseResult> {
  const limits = opts.limits ?? DEFAULT_LIMITS;
  if (!opts.isolate) {
    return kind === 'pdf' ? extractPdf(new Uint8Array(bytes), limits) : extractDocx(new Uint8Array(bytes), limits);
  }
  const copy = new Uint8Array(bytes); // transferable copy; the caller's buffer stays intact
  return runInWorker<ParseResult>({ kind, bytes: copy, limits }, [copy.buffer as ArrayBuffer], opts, 'document');
}

/** Extract a job listing from fetched HTML away from the main thread (backstop for pathological pages). */
export async function extractListingIsolated(html: string, contentType: string, opts: SandboxOptions): Promise<ExtractedListing> {
  if (!opts.isolate) return extractListing(html, contentType);
  return runInWorker<ExtractedListing>({ kind: 'html', html, contentType }, [], { timeoutMs: 10_000, ...opts }, 'web page');
}
