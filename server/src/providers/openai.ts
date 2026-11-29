// OpenAI Chat Completions API (https://platform.openai.com/docs/api-reference/chat)
// and OpenAI-compatible servers (llama.cpp, vLLM, LM Studio, LocalAI...).

import type { ProviderAdapter, ProviderContext, ChatRequest, ChatResult } from './types.ts';
import { ProviderError } from './types.ts';
import { postJson, invalid, truncated } from './http.ts';
import type { ProviderId } from '../../../shared/types.ts';

const NON_CHAT = /embed|whisper|tts|dall-e|moderation|transcribe|audio|realtime|image|search|davinci|babbage|computer-use/i;

function makeAdapter(id: ProviderId, label: string, official: boolean): ProviderAdapter {
  const headers = (ctx: ProviderContext): Record<string, string> => {
    if (official && !ctx.apiKey) throw new ProviderError(id, 'not_configured', 'Add an OpenAI API key in provider settings first.');
    return ctx.apiKey ? { authorization: `Bearer ${ctx.apiKey}` } : {};
  };
  return {
    id,
    label,
    needsKey: official,
    supportsVision: true,
    supportsReasoning: true,
    modelHint: official ? 'Use "Load models" or type a model id your key can use' : 'The model name your server exposes',
    privacyNote: official
      ? 'Sent to OpenAI over HTTPS under your own API account and its data-use terms.'
      : 'Sent to the OpenAI-compatible server your administrator allowed. Where that server runs decides who can see the data.',

    async listModels(ctx) {
      const res = await postJson(id, label, `${ctx.baseUrl}/models`, headers(ctx), null, ctx.timeoutMs, undefined, ctx.apiKey, 'GET');
      const data = (res.body as { data?: { id?: unknown }[] })?.data;
      if (!Array.isArray(data)) throw invalid(id, label, 'model list');
      const ids = data.map((m) => String(m.id ?? '')).filter(Boolean);
      return (official ? ids.filter((m) => !NON_CHAT.test(m)) : ids).sort();
    },

    async chat(ctx, req: ChatRequest): Promise<ChatResult> {
      const userContent: unknown =
        req.images && req.images.length
          ? [{ type: 'text', text: req.user }, ...req.images.map((i) => ({ type: 'image_url', image_url: { url: `data:${i.mime};base64,${i.base64}` } }))]
          : req.user;
      const payload: Record<string, unknown> = {
        model: ctx.model,
        messages: [
          { role: 'system', content: req.system },
          { role: 'user', content: userContent },
        ],
      };
      if (official) {
        payload.max_completion_tokens = req.maxOutputTokens;
        if (req.json) payload.response_format = { type: 'json_object' };
      } else {
        payload.max_tokens = req.maxOutputTokens;
      }
      if (req.reasoning === 'low' || req.reasoning === 'medium' || req.reasoning === 'high') payload.reasoning_effort = req.reasoning;
      const res = await postJson(id, label, `${ctx.baseUrl}/chat/completions`, headers(ctx), payload, ctx.timeoutMs, req.signal, ctx.apiKey);
      const body = res.body as {
        choices?: { message?: { content?: unknown; refusal?: unknown }; finish_reason?: string }[];
        model?: string;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const choice = body?.choices?.[0];
      if (!choice) throw invalid(id, label, 'no choices');
      if (typeof choice.message?.refusal === 'string' && choice.message.refusal) throw new ProviderError(id, 'refused', 'The model declined to process this request.');
      if (choice.finish_reason === 'length') throw truncated(id, label);
      const content = choice.message?.content;
      const text = typeof content === 'string' ? content : Array.isArray(content) ? content.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('') : '';
      if (!text.trim()) throw invalid(id, label, 'empty answer');
      return { text, model: String(body.model ?? ctx.model), inputTokens: body.usage?.prompt_tokens ?? null, outputTokens: body.usage?.completion_tokens ?? null };
    },
  };
}

export const openai = makeAdapter('openai', 'OpenAI', true);
export const openaiCompatible = makeAdapter('openai_compatible', 'OpenAI-compatible server', false);
