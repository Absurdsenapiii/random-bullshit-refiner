// Provider adapters against a local fake server that mimics each provider's
// documented HTTP API. Verifies request shape, key handling, response parsing
// and error mapping. Nothing leaves this machine and nothing is billed.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { anthropic } from '../server/src/providers/anthropic.ts';
import { openai, openaiCompatible } from '../server/src/providers/openai.ts';
import { gemini } from '../server/src/providers/gemini.ts';
import { ollama, contextWindowFor, isOllamaCloudModel } from '../server/src/providers/ollama.ts';
import { ProviderError } from '../server/src/providers/types.ts';
import type { ChatRequest } from '../server/src/providers/types.ts';

const KEY = 'sk-test-ABCDEFGHIJKLMNOPQRSTUVWX';
let server: http.Server;
let base = '';
let mode = 'ok';
const seen: { url: string; headers: http.IncomingHttpHeaders; body: any }[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any

before(async () => {
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : null;
      seen.push({ url: req.url ?? '', headers: req.headers, body });
      const send = (status: number, obj: unknown, headers: Record<string, string> = {}) => {
        res.writeHead(status, { 'content-type': 'application/json', ...headers });
        res.end(JSON.stringify(obj));
      };
      if (mode === '401') return send(401, { error: { message: `invalid x-api-key ${KEY}` } });
      if (mode === '429') return send(429, { error: { message: 'slow down' } }, { 'retry-after': '7' });
      if (mode === '529') return send(529, { error: { message: 'overloaded' } });
      if (mode === 'context') return send(400, { error: { message: 'prompt is too long: 300000 tokens > 200000 maximum' } });
      if (mode === 'slow') return void setTimeout(() => send(200, {}), 1500);
      if (mode === 'garbage') {
        res.writeHead(200, { 'content-type': 'text/html' });
        return res.end('<html>proxy error</html>');
      }
      const u = req.url ?? '';
      if (u === '/v1/messages') {
        return send(200, {
          model: body.model,
          stop_reason: mode === 'truncate' ? 'max_tokens' : 'end_turn',
          content: [
            { type: 'thinking', thinking: 'hidden reasoning' },
            { type: 'text', text: '{"ok":"anthropic"}' },
          ],
          usage: { input_tokens: 11, output_tokens: 7 },
        });
      }
      if (u.startsWith('/v1/models')) return send(200, { data: [{ id: 'claude-test-1' }, { id: 'text-embedding-3' }, { id: 'gpt-test' }] });
      if (u === '/v1/chat/completions') {
        return send(200, { model: body.model, choices: [{ message: { content: '{"ok":"openai"}' }, finish_reason: mode === 'truncate' ? 'length' : 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 3 } });
      }
      if (u.includes(':generateContent')) {
        return send(200, { modelVersion: 'gemini-test', candidates: [{ content: { parts: [{ text: 'thinking...', thought: true }, { text: '{"ok":"gemini"}' }] }, finishReason: mode === 'truncate' ? 'MAX_TOKENS' : 'STOP' }], usageMetadata: { promptTokenCount: 9, candidatesTokenCount: 4 } });
      }
      if (u.startsWith('/models')) return send(200, { models: [{ name: 'models/gemini-test', supportedGenerationMethods: ['generateContent'] }, { name: 'models/embed', supportedGenerationMethods: ['embedContent'] }] });
      if (u === '/api/chat') return send(200, { model: body.model, message: { role: 'assistant', content: '{"ok":"ollama"}' }, done_reason: mode === 'truncate' ? 'length' : 'stop', prompt_eval_count: 20, eval_count: 10 });
      if (u === '/api/tags') return send(200, { models: [{ name: 'qwen-test:4b' }] });
      send(404, { error: 'not found' });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => new Promise<void>((r) => server.close(() => r())));

const req = (over: Partial<ChatRequest> = {}): ChatRequest => ({ system: 'SYS', user: 'USER', maxOutputTokens: 1000, json: true, reasoning: 'default', signal: new AbortController().signal, ...over });
const last = () => seen[seen.length - 1];

test('Anthropic: documented headers, system prompt, thinking blocks ignored, usage reported', async () => {
  mode = 'ok';
  const r = await anthropic.chat({ baseUrl: base, model: 'claude-test-1', apiKey: KEY, timeoutMs: 5000 }, req({ reasoning: 'medium', images: [{ mime: 'image/png', base64: 'AAAA' }] }));
  assert.equal(r.text, '{"ok":"anthropic"}');
  assert.equal(r.inputTokens, 11);
  const s = last();
  assert.equal(s.headers['x-api-key'], KEY);
  assert.equal(s.headers['anthropic-version'], '2023-06-01');
  assert.equal(s.body.system, 'SYS');
  assert.equal(s.body.thinking.type, 'enabled');
  assert.ok(s.body.max_tokens > s.body.thinking.budget_tokens);
  assert.equal(s.body.messages[0].content[0].type, 'image');
  assert.ok(!s.url.includes(KEY), 'key never in the URL');
});

test('OpenAI: bearer auth, JSON mode, max_completion_tokens; compatible servers use max_tokens', async () => {
  mode = 'ok';
  const r = await openai.chat({ baseUrl: `${base}/v1`, model: 'gpt-test', apiKey: KEY, timeoutMs: 5000 }, req({ reasoning: 'low' }));
  assert.equal(r.text, '{"ok":"openai"}');
  assert.equal(last().headers.authorization, `Bearer ${KEY}`);
  assert.deepEqual(last().body.response_format, { type: 'json_object' });
  assert.equal(last().body.max_completion_tokens, 1000);
  assert.equal(last().body.reasoning_effort, 'low');
  assert.equal(last().body.messages[0].role, 'system');
  await openaiCompatible.chat({ baseUrl: `${base}/v1`, model: 'local', apiKey: null, timeoutMs: 5000 }, req());
  assert.equal(last().body.max_tokens, 1000);
  assert.equal(last().headers.authorization, undefined);
  const models = await openai.listModels({ baseUrl: `${base}/v1`, model: '', apiKey: KEY, timeoutMs: 5000 });
  assert.ok(models.includes('gpt-test') && !models.includes('text-embedding-3'));
});

test('Gemini: key in x-goog-api-key header (never the URL), thoughts dropped, model id validated', async () => {
  mode = 'ok';
  const r = await gemini.chat({ baseUrl: base, model: 'gemini-test', apiKey: KEY, timeoutMs: 5000 }, req({ reasoning: 'off' }));
  assert.equal(r.text, '{"ok":"gemini"}');
  assert.equal(last().headers['x-goog-api-key'], KEY);
  assert.ok(!last().url.includes(KEY));
  assert.equal(last().body.generationConfig.responseMimeType, 'application/json');
  assert.equal(last().body.generationConfig.thinkingConfig.thinkingBudget, 0);
  await assert.rejects(gemini.chat({ baseUrl: base, model: '../../evil', apiKey: KEY, timeoutMs: 5000 }, req()), (e: unknown) => e instanceof ProviderError && e.code === 'bad_request');
  assert.deepEqual(await gemini.listModels({ baseUrl: base, model: '', apiKey: KEY, timeoutMs: 5000 }), ['gemini-test']);
});

test('Ollama: no key, JSON format, sized context window, think switch', async () => {
  mode = 'ok';
  const r = await ollama.chat({ baseUrl: base, model: 'qwen-test:4b', apiKey: null, timeoutMs: 5000 }, req({ reasoning: 'off', user: 'x'.repeat(60_000) }));
  assert.equal(r.text, '{"ok":"ollama"}');
  assert.equal(last().body.format, 'json');
  assert.equal(last().body.think, false);
  assert.equal(last().body.stream, false);
  assert.ok(last().body.options.num_ctx >= 16384, 'context grows with the prompt');
  assert.equal(contextWindowFor(req()), 8192);
  assert.equal(isOllamaCloudModel('gpt-oss:120b-cloud'), true);
  assert.equal(isOllamaCloudModel('qwen3.5:4b'), false);
});

test('errors map to clear codes and never echo the API key', async () => {
  const ctx = { baseUrl: base, model: 'm', apiKey: KEY, timeoutMs: 5000 };
  const expect = async (m: string, code: string, extra?: (e: ProviderError) => void) => {
    mode = m;
    await assert.rejects(anthropic.chat(ctx, req()), (e: unknown) => {
      assert.ok(e instanceof ProviderError, String(e));
      assert.equal(e.code, code);
      assert.ok(!e.message.includes(KEY), 'key scrubbed from message');
      extra?.(e);
      return true;
    });
  };
  await expect('401', 'auth');
  await expect('429', 'rate_limit', (e) => assert.equal(e.retryAfterSeconds, 7));
  await expect('529', 'overloaded');
  await expect('context', 'context_length');
  await expect('truncate', 'truncated');
  await expect('garbage', 'invalid_response');
  mode = 'slow';
  await assert.rejects(anthropic.chat({ ...ctx, timeoutMs: 300 }, req()), (e: unknown) => e instanceof ProviderError && e.code === 'timeout');
  mode = 'ok';
  await assert.rejects(ollama.chat({ baseUrl: 'http://127.0.0.1:9', model: 'x', apiKey: null, timeoutMs: 2000 }, req()), (e: unknown) => e instanceof ProviderError && e.code === 'network');
  await assert.rejects(anthropic.chat({ ...ctx, apiKey: null }, req()), (e: unknown) => e instanceof ProviderError && e.code === 'not_configured');
});

test('truncation is detected for every provider', async () => {
  mode = 'truncate';
  const t = (e: unknown) => e instanceof ProviderError && e.code === 'truncated';
  await assert.rejects(openai.chat({ baseUrl: `${base}/v1`, model: 'g', apiKey: KEY, timeoutMs: 5000 }, req()), t);
  await assert.rejects(gemini.chat({ baseUrl: base, model: 'g', apiKey: KEY, timeoutMs: 5000 }, req()), t);
  await assert.rejects(ollama.chat({ baseUrl: base, model: 'g', apiKey: null, timeoutMs: 5000 }, req()), t);
  mode = 'ok';
});
