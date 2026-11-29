// Shared HTTP plumbing for provider adapters: timeouts, error mapping and
// scrubbing so that no API key or raw provider payload reaches logs or users.

import { ProviderError } from './types.ts';
import type { ProviderErrorCode } from './types.ts';
import { scrubSecrets } from '../security/misc.ts';

export interface JsonResponse {
  status: number;
  body: unknown;
  headers: Headers;
}

function retryAfter(headers: Headers): number | null {
  const v = headers.get('retry-after');
  if (!v) return null;
  const n = Number(v);
  if (Number.isFinite(n)) return Math.max(0, Math.round(n));
  const t = Date.parse(v);
  return Number.isFinite(t) ? Math.max(0, Math.round((t - Date.now()) / 1000)) : null;
}

function providerMessage(body: unknown): string {
  if (!body || typeof body !== 'object') return '';
  const b = body as Record<string, unknown>;
  const err = b.error;
  if (typeof err === 'string') return err;
  if (err && typeof err === 'object') {
    const e = err as Record<string, unknown>;
    if (typeof e.message === 'string') return e.message;
  }
  if (typeof b.message === 'string') return b.message;
  return '';
}

export function mapHttpError(provider: string, label: string, status: number, body: unknown, headers: Headers, apiKey: string | null): ProviderError {
  const raw = scrubSecrets(providerMessage(body), apiKey ? [apiKey] : []).slice(0, 300);
  const detail = raw ? ` Provider said: "${raw}"` : '';
  let code: ProviderErrorCode = 'unknown';
  let msg = `${label} returned an error (HTTP ${status}).${detail}`;
  if (status === 401) {
    code = 'auth';
    msg = `${label} rejected the API key. Check that it is correct and still active.${detail}`;
  } else if (status === 403) {
    code = 'permission';
    msg = `${label} refused access. The key may lack permission for this model, or your account may need billing set up.${detail}`;
  } else if (status === 404) {
    code = 'model_not_found';
    msg = `${label} could not find that model or endpoint. Check the model identifier.${detail}`;
  } else if (status === 429) {
    code = 'rate_limit';
    msg = `${label} is rate-limiting requests or your quota is used up. Wait a moment and retry.${detail}`;
  } else if (status === 529 || status === 503 || status === 502) {
    code = 'overloaded';
    msg = `${label} is overloaded or temporarily unavailable. Retry in a little while.${detail}`;
  } else if (status === 400 || status === 422) {
    code = /context|too long|maximum.*tokens|token limit|prompt is too long/i.test(raw) ? 'context_length' : 'bad_request';
    msg =
      code === 'context_length'
        ? `The material is too long for this model's context window. Remove some uploads or use a model with a larger context.${detail}`
        : `${label} rejected the request.${detail}`;
  } else if (status >= 500) {
    code = 'overloaded';
    msg = `${label} had a server error (HTTP ${status}). Retry in a little while.${detail}`;
  }
  return new ProviderError(provider, code, msg, status, retryAfter(headers));
}

export async function postJson(
  provider: string,
  label: string,
  url: string,
  headers: Record<string, string>,
  payload: unknown,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  apiKey: string | null,
  method: 'POST' | 'GET' = 'POST',
): Promise<JsonResponse> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: method === 'POST' ? { 'content-type': 'application/json', ...headers } : headers,
      body: method === 'POST' ? JSON.stringify(payload) : undefined,
      signal: combined,
      redirect: 'error',
    });
  } catch (e) {
    if (timeout.aborted) throw new ProviderError(provider, 'timeout', `${label} did not answer within ${Math.round(timeoutMs / 1000)} seconds. Retry, raise the timeout, or shorten the material.`);
    if (signal?.aborted) throw new ProviderError(provider, 'cancelled', 'The request was cancelled.');
    const cause = (e as { cause?: { code?: string } })?.cause?.code ?? '';
    const local = /ECONNREFUSED/.test(cause);
    throw new ProviderError(
      provider,
      'network',
      local ? `Could not connect to ${label}. Is it running at the configured address?` : `Could not reach ${label}. Check your network connection.`,
    );
  }
  let body: unknown = null;
  const text = await res.text().catch(() => '');
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { message: text.slice(0, 300) };
  }
  if (!res.ok) throw mapHttpError(provider, label, res.status, body, res.headers, apiKey);
  return { status: res.status, body, headers: res.headers };
}

export function invalid(provider: string, label: string, what: string): ProviderError {
  return new ProviderError(provider, 'invalid_response', `${label} sent a response RBR could not understand (${what}). Retry, or try a different model.`);
}

export function truncated(provider: string, label: string): ProviderError {
  return new ProviderError(provider, 'truncated', `${label} stopped before finishing because it hit the output limit. Raise "Max output tokens" in provider settings and retry.`);
}
