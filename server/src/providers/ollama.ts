// Ollama local inference: https://github.com/ollama/ollama/blob/main/docs/api.md
// Fully offline once Ollama and a model are installed.

import type { ProviderAdapter, ChatRequest, ChatResult } from './types.ts';
import { ProviderError } from './types.ts';
import { postJson, invalid, truncated } from './http.ts';

const LABEL = 'Ollama';

/** Ollama's default context window is small; size it to the prompt so nothing is silently cut off. */
export function contextWindowFor(req: ChatRequest): number {
  const promptTokens = Math.ceil((req.system.length + req.user.length) / 3.2) + (req.images?.length ?? 0) * 1200;
  const needed = promptTokens + req.maxOutputTokens + 512;
  let ctx = 8192;
  while (ctx < needed && ctx < 65536) ctx *= 2;
  return ctx;
}

/** Ollama can proxy "cloud" models that run on ollama.com rather than locally. */
export function isOllamaCloudModel(model: string): boolean {
  return /(?:^|[-:])cloud$/i.test(model.trim());
}

export const ollama: ProviderAdapter = {
  id: 'ollama',
  label: LABEL,
  needsKey: false,
  supportsVision: true,
  supportsReasoning: true,
  modelHint: 'A model you have pulled, e.g. qwen3.5:4b (use "Load models")',
  privacyNote: 'Runs on the Ollama server your administrator allowed (by default this machine). Models whose name ends in "cloud" run on ollama.com instead.',

  async listModels(ctx) {
    const res = await postJson('ollama', LABEL, `${ctx.baseUrl}/api/tags`, {}, null, ctx.timeoutMs, undefined, null, 'GET');
    const models = (res.body as { models?: { name?: unknown }[] })?.models;
    if (!Array.isArray(models)) throw invalid('ollama', LABEL, 'model list');
    return models.map((m) => String(m.name ?? '')).filter(Boolean).sort();
  },

  async chat(ctx, req: ChatRequest): Promise<ChatResult> {
    if (!ctx.model) throw new ProviderError('ollama', 'not_configured', 'Choose an Ollama model in provider settings first.');
    const user: Record<string, unknown> = { role: 'user', content: req.user };
    if (req.images?.length) user.images = req.images.map((i) => i.base64);
    const payload: Record<string, unknown> = {
      model: ctx.model,
      stream: false,
      messages: [{ role: 'system', content: req.system }, user],
      options: { num_predict: req.maxOutputTokens, num_ctx: contextWindowFor(req) },
    };
    if (req.json) payload.format = 'json';
    if (req.reasoning === 'off') payload.think = false;
    else if (req.reasoning !== 'default') payload.think = true;
    const res = await postJson('ollama', LABEL, `${ctx.baseUrl}/api/chat`, {}, payload, ctx.timeoutMs, req.signal, null);
    const body = res.body as {
      message?: { content?: string };
      done_reason?: string;
      model?: string;
      prompt_eval_count?: number;
      eval_count?: number;
    };
    if (body?.done_reason === 'length') throw truncated('ollama', LABEL);
    const text = body?.message?.content;
    if (typeof text !== 'string' || !text.trim()) throw invalid('ollama', LABEL, 'empty answer');
    return { text, model: String(body.model ?? ctx.model), inputTokens: body.prompt_eval_count ?? null, outputTokens: body.eval_count ?? null };
  },
};
