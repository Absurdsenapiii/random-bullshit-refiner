// Google Gemini API: https://ai.google.dev/api/generate-content
// The API key travels in the x-goog-api-key header, never in the URL.

import type { ProviderAdapter, ProviderContext, ChatRequest, ChatResult } from './types.ts';
import { ProviderError } from './types.ts';
import { postJson, invalid, truncated } from './http.ts';

const LABEL = 'Google Gemini';
const BUDGET = { off: 0, low: 1024, medium: 4096, high: 12288 } as const;

function headers(ctx: ProviderContext): Record<string, string> {
  if (!ctx.apiKey) throw new ProviderError('gemini', 'not_configured', 'Add a Gemini API key in provider settings first.');
  return { 'x-goog-api-key': ctx.apiKey };
}

function modelPath(model: string): string {
  const m = model.replace(/^models\//, '');
  if (!/^[A-Za-z0-9._-]+$/.test(m)) throw new ProviderError('gemini', 'bad_request', 'That Gemini model identifier contains unexpected characters.');
  return encodeURIComponent(m);
}

export const gemini: ProviderAdapter = {
  id: 'gemini',
  label: LABEL,
  needsKey: true,
  supportsVision: true,
  supportsReasoning: true,
  modelHint: 'Use "Load models" or type a Gemini model id',
  privacyNote: 'Sent to Google over HTTPS under your own API key. Free-tier Gemini keys may allow Google to use content to improve its products; check Google\'s terms.',

  async listModels(ctx) {
    const res = await postJson('gemini', LABEL, `${ctx.baseUrl}/models?pageSize=200`, headers(ctx), null, ctx.timeoutMs, undefined, ctx.apiKey, 'GET');
    const models = (res.body as { models?: { name?: unknown; supportedGenerationMethods?: unknown }[] })?.models;
    if (!Array.isArray(models)) throw invalid('gemini', LABEL, 'model list');
    return models
      .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
      .map((m) => String(m.name ?? '').replace(/^models\//, ''))
      .filter(Boolean);
  },

  async chat(ctx, req: ChatRequest): Promise<ChatResult> {
    const parts: unknown[] = (req.images ?? []).map((i) => ({ inlineData: { mimeType: i.mime, data: i.base64 } }));
    parts.push({ text: req.user });
    const generationConfig: Record<string, unknown> = { maxOutputTokens: req.maxOutputTokens };
    if (req.json) generationConfig.responseMimeType = 'application/json';
    if (req.reasoning !== 'default') generationConfig.thinkingConfig = { thinkingBudget: BUDGET[req.reasoning] };
    const payload = {
      systemInstruction: { parts: [{ text: req.system }] },
      contents: [{ role: 'user', parts }],
      generationConfig,
    };
    const res = await postJson('gemini', LABEL, `${ctx.baseUrl}/models/${modelPath(ctx.model)}:generateContent`, headers(ctx), payload, ctx.timeoutMs, req.signal, ctx.apiKey);
    const body = res.body as {
      candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[];
      promptFeedback?: { blockReason?: string };
      modelVersion?: string;
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
    };
    if (body?.promptFeedback?.blockReason) throw new ProviderError('gemini', 'refused', `Gemini blocked the request (${body.promptFeedback.blockReason}).`);
    const cand = body?.candidates?.[0];
    if (!cand) throw invalid('gemini', LABEL, 'no candidates');
    if (cand.finishReason === 'MAX_TOKENS') throw truncated('gemini', LABEL);
    if (cand.finishReason && /SAFETY|RECITATION|PROHIBITED|BLOCKLIST|SPII/.test(cand.finishReason)) {
      throw new ProviderError('gemini', 'refused', `Gemini stopped the answer (${cand.finishReason}).`);
    }
    const text = (cand.content?.parts ?? []).filter((p) => !p.thought && typeof p.text === 'string').map((p) => p.text).join('');
    if (!text.trim()) throw invalid('gemini', LABEL, 'empty answer');
    return {
      text,
      model: String(body.modelVersion ?? ctx.model),
      inputTokens: body.usageMetadata?.promptTokenCount ?? null,
      outputTokens: body.usageMetadata?.candidatesTokenCount ?? null,
    };
  },
};
