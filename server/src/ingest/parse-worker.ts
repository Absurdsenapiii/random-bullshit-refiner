// Worker-thread entry point for parsing untrusted content. Receives bytes or
// text, returns extracted text. Runs with a V8 heap cap; the parent enforces a
// memory watchdog and a timeout and terminates this thread if either trips.

import { parentPort, workerData } from 'node:worker_threads';
import { extractDocx, extractPdf, ParseError } from './parsers.ts';
import type { ParseLimits } from './parsers.ts';
import { extractListing } from './html.ts';

type Job = { kind: 'pdf' | 'docx'; bytes: Uint8Array; limits: ParseLimits } | { kind: 'html'; html: string; contentType: string };

async function run() {
  const job = workerData as Job;
  try {
    let result: unknown;
    if (job.kind === 'html') result = extractListing(job.html, job.contentType);
    else result = job.kind === 'pdf' ? await extractPdf(job.bytes, job.limits) : extractDocx(job.bytes, job.limits);
    parentPort?.postMessage({ ok: true, result });
  } catch (e) {
    const code = e instanceof ParseError ? e.code : 'parse_failed';
    const message = e instanceof ParseError ? e.message : 'RBR could not read that content.';
    parentPort?.postMessage({ ok: false, code, message });
  }
}

void run();
