// Provider adapter contract. Adapters speak each provider's documented HTTP API
// directly (no SDKs), so adding or swapping a provider is a single file.

import type { ProviderId, ReasoningLevel } from '../../../shared/types.ts';

export interface ImagePart {
  mime: string;
  base64: string;
}

export interface ChatRequest {
  system: string;
  user: string;
  images?: ImagePart[];
  maxOutputTokens: number;
  /** Ask for a JSON object (uses the provider's JSON mode where it has one). */
  json: boolean;
  reasoning: ReasoningLevel;
  signal: AbortSignal;
  /** Structured task description. Only the offline demo engine reads this; it is never sent anywhere. */
  task?: { name: string; input: unknown };
}

export interface ChatResult {
  text: string;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
}

export interface ProviderContext {
  baseUrl: string;
  model: string;
  apiKey: string | null;
  timeoutMs: number;
}

export interface ProviderAdapter {
  id: ProviderId;
  label: string;
  needsKey: boolean;
  supportsVision: boolean;
  supportsReasoning: boolean;
  modelHint: string;
  privacyNote: string;
  listModels(ctx: ProviderContext): Promise<string[]>;
  chat(ctx: ProviderContext, req: ChatRequest): Promise<ChatResult>;
}

export type ProviderErrorCode =
  | 'not_configured'
  | 'auth'
  | 'permission'
  | 'rate_limit'
  | 'overloaded'
  | 'timeout'
  | 'network'
  | 'bad_request'
  | 'model_not_found'
  | 'context_length'
  | 'truncated'
  | 'refused'
  | 'invalid_response'
  | 'cancelled'
  | 'unknown';

export class ProviderError extends Error {
  code: ProviderErrorCode;
  status: number | null;
  retryAfterSeconds: number | null;
  provider: string;
  constructor(provider: string, code: ProviderErrorCode, message: string, status: number | null = null, retryAfterSeconds: number | null = null) {
    super(message);
    this.provider = provider;
    this.code = code;
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}
