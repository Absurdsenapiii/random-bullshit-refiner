// Anthropic Messages API: https://docs.anthropic.com/en/api/messages

import type { ProviderAdapter, ProviderContext, ChatRequest, ChatResult } from './types.ts';
import { ProviderError } from './types.ts';
import { postJson, invalid, truncated } from './http.ts';

const LABEL = 'Anthropic';
const VERSION = '2023-06-01';
const BUDGET = { low: 2048, medium: 6000, high: 16000 } as const;

function headers(ctx: ProviderContext): Record<string, string> {
  if (!ctx.apiKey) throw new ProviderError('anthropic', 'not_configured', 'Add an Anthropic API key in provider settings first.');
  return { 'x-api-key': ctx.apiKey, 'anthropic-version': VERSION };
}

export const anthropic: ProviderAdapter = {
  id: 'anthropic',
  label: LABEL,
  needsKey: true,
  supportsVision: true,
  supportsReasoning: true,
  modelHint: 'e.g. claude-sonnet-5-5 (use "Load models" to see what your key can use)',
  privacyNote: 'Sent to Anthropic over HTTPS under your own API account and its data-use terms.',

  async listModels(ctx) {
    const res = await postJson('anthropic', LABEL, `${ctx.baseUrl}/v1/models?limit=100`, headers(ctx), null, ctx.timeoutMs, undefined, ctx.apiKey, 'GET');
    const data = (res.body as { data?: { id?: unknown }[] })?.data;
    if (!Array.isArray(data)) throw invalid('anthropic', LABEL, 'model list');
    return data.map((m) => String(m.id ?? '')).filter(Boolean);
  },

  async chat(ctx, req: ChatRequest): Promise<ChatResult> {
    const content: unknown[] = [];
    for (const img of req.images ?? []) content.push({ type: 'image', source: { type: 'base64', media_type: img.mime, data: img.base64 } });
    content.push({ type: 'text', text: req.user });
    const payload: Record<string, unknown> = {
      model: ctx.model,
      max_tokens: req.maxOutputTokens,
      system: req.system,
      messages: [{ role: 'user', content }],
    };
    if (req.reasoning === 'low' || req.reasoning === 'medium' || req.reasoning === 'high') {
      const budget = BUDGET[req.reasoning];
      payload.thinking = { type: 'enabled', budget_tokens: budget };
      payload.max_tokens = req.maxOutputTokens + budget;
    }
    const res = await postJson('anthropic', LABEL, `${ctx.baseUrl}/v1/messages`, headers(ctx), payload, ctx.timeoutMs, req.signal, ctx.apiKey);
    const body = res.body as {
      content?: { type?: string; text?: string }[];
      stop_reason?: string;
      model?: string;
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    if (!Array.isArray(body?.content)) throw invalid('anthropic', LABEL, 'no content');
    if (body.stop_reason === 'max_tokens') throw truncated('anthropic', LABEL);
    if (body.stop_reason === 'refusal') throw new ProviderError('anthropic', 'refused', 'The model declined to process this request.');
    const text = body.content.filter((b) => b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('');
    if (!text.trim()) throw invalid('anthropic', LABEL, 'empty answer');
    return { text, model: String(body.model ?? ctx.model), inputTokens: body.usage?.input_tokens ?? null, outputTokens: body.usage?.output_tokens ?? null };
  },
};
