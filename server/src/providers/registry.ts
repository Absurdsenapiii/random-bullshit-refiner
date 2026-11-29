// Provider registry: which adapters exist, where each one sends data, which
// credential it uses. Arbitrary endpoints are never accepted from the browser:
// local and OpenAI-compatible servers must be on the administrator's allowlist.

import { isIP } from 'node:net';
import type { Config } from '../config.ts';
import { isLoopbackHost } from '../config.ts';
import type { LocalStore } from '../store/database.ts';
import type { Session } from '../store/sessions.ts';
import type { ProviderAdapter, ProviderContext } from './types.ts';
import { ProviderError } from './types.ts';
import { anthropic } from './anthropic.ts';
import { openai, openaiCompatible } from './openai.ts';
import { gemini } from './gemini.ts';
import { ollama, isOllamaCloudModel } from './ollama.ts';
import { demo } from './demo.ts';
import { isPublicAddress } from '../security/netguard.ts';
import { maskSecret } from '../security/crypto.ts';
import type { ProviderId, ProviderInfo, ProviderSettings, Destination, CredentialStatus } from '../../../shared/types.ts';

export const PROVIDER_ORDER: ProviderId[] = ['anthropic', 'openai', 'gemini', 'ollama', 'openai_compatible', 'demo'];
const MODEL_RE = /^[A-Za-z0-9._:/@+-]{1,200}$/;

export function defaultAdapters(): Record<ProviderId, ProviderAdapter> {
  return { anthropic, openai, gemini, ollama, openai_compatible: openaiCompatible, demo };
}

export class ProviderRegistry {
  private config: Config;
  private store: LocalStore;
  private adapters: Record<ProviderId, ProviderAdapter>;

  constructor(config: Config, store: LocalStore, adapters: Record<ProviderId, ProviderAdapter> = defaultAdapters()) {
    this.config = config;
    this.store = store;
    this.adapters = adapters;
  }

  enabled(id: ProviderId): boolean {
    if (id === 'demo') return this.config.demoProvider;
    if (id === 'openai_compatible') return this.config.compatEndpoints.length > 0;
    return true;
  }

  adapter(id: ProviderId): ProviderAdapter {
    if (!this.enabled(id)) throw new ProviderError(id, 'not_configured', 'That provider is not enabled on this RBR instance.');
    return this.adapters[id];
  }

  allowedBaseUrls(id: ProviderId): string[] {
    switch (id) {
      case 'anthropic':
        return [this.config.baseUrls.anthropic];
      case 'openai':
        return [this.config.baseUrls.openai];
      case 'gemini':
        return [this.config.baseUrls.gemini];
      case 'ollama':
        return this.config.ollamaEndpoints;
      case 'openai_compatible':
        return this.config.compatEndpoints;
      case 'demo':
        return [];
    }
  }

  /** The base URL to use: the requested one if it is allowlisted, else the first allowed. */
  resolveBaseUrl(id: ProviderId, requested: string): string {
    const allowed = this.allowedBaseUrls(id);
    if (id === 'demo') return '';
    const norm = requested.trim().replace(/\/$/, '');
    if (norm && allowed.includes(norm)) return norm;
    if (norm && !allowed.includes(norm)) {
      throw new ProviderError(id, 'bad_request', 'That endpoint is not on this instance\'s allowlist. An administrator can add it with RBR_OLLAMA_ENDPOINTS or RBR_COMPAT_ENDPOINTS.');
    }
    if (!allowed.length) throw new ProviderError(id, 'not_configured', 'No endpoint is configured for this provider. See RBR_COMPAT_ENDPOINTS in .env.example.');
    return allowed[0];
  }

  validateSettings(input: ProviderSettings): ProviderSettings {
    if (!PROVIDER_ORDER.includes(input.provider)) throw new ProviderError(input.provider, 'bad_request', 'Unknown provider.');
    if (!this.enabled(input.provider)) throw new ProviderError(input.provider, 'not_configured', 'That provider is not enabled on this RBR instance.');
    const model = input.model.trim();
    if (model && !MODEL_RE.test(model)) throw new ProviderError(input.provider, 'bad_request', 'That model identifier contains unexpected characters.');
    const baseUrl = input.provider === 'demo' ? '' : this.resolveBaseUrl(input.provider, input.baseUrl);
    return {
      provider: input.provider,
      model: input.provider === 'demo' ? 'rbr-demo-rules' : model,
      baseUrl,
      maxOutputTokens: Math.min(32000, Math.max(512, Math.round(input.maxOutputTokens || 4096))),
      reasoning: input.reasoning,
      timeoutSeconds: Math.min(1800, Math.max(10, Math.round(input.timeoutSeconds || this.config.providerTimeoutSeconds))),
    };
  }

  defaultSettings(): ProviderSettings {
    const wanted = this.config.defaultProvider as ProviderId;
    const provider: ProviderId = PROVIDER_ORDER.includes(wanted) && this.enabled(wanted) ? wanted : this.config.demoProvider ? 'demo' : 'ollama';
    const allowed = this.allowedBaseUrls(provider);
    return {
      provider,
      model: provider === 'demo' ? 'rbr-demo-rules' : this.config.defaultModel,
      baseUrl: allowed[0] ?? '',
      maxOutputTokens: 6000,
      reasoning: 'default',
      timeoutSeconds: this.config.providerTimeoutSeconds,
    };
  }

  credential(session: Session, id: ProviderId): { key: string | null; status: CredentialStatus } {
    const adapter = this.adapters[id];
    const sessionKey = session.keys.get(id);
    if (sessionKey) return { key: sessionKey, status: { provider: id, source: 'session', masked: maskSecret(sessionKey) } };
    const stored = this.store.readKey(id);
    if (stored) return { key: stored, status: { provider: id, source: 'stored', masked: maskSecret(stored) } };
    const env = id === 'demo' || id === 'ollama' ? undefined : this.config.envKeys[id];
    if (env) return { key: env, status: { provider: id, source: 'environment', masked: maskSecret(env) } };
    return { key: null, status: { provider: id, source: adapter.needsKey ? 'none' : 'not_needed', masked: '' } };
  }

  destination(settings: ProviderSettings): Destination {
    const adapter = this.adapters[settings.provider];
    if (settings.provider === 'demo') return { provider: 'demo', label: adapter.label, host: 'this RBR server (no AI)', scope: 'none', model: settings.model };
    let host = '';
    try {
      host = new URL(settings.baseUrl).hostname.replace(/^\[|\]$/g, '').toLowerCase();
    } catch {
      host = '';
    }
    let scope: Destination['scope'];
    if (!host) scope = 'cloud';
    else if (isLoopbackHost(host) || host === 'host.docker.internal') scope = 'device';
    else if (isIP(host)) scope = isPublicAddress(host) ? 'cloud' : 'network';
    else if (!host.includes('.') || /\.(local|lan|internal|home\.arpa|localhost)$/.test(host)) scope = 'network';
    else scope = 'cloud';
    if (settings.provider === 'ollama' && isOllamaCloudModel(settings.model)) {
      scope = 'cloud';
      host = 'ollama.com (via your Ollama server)';
    }
    return { provider: settings.provider, label: adapter.label, host, scope, model: settings.model };
  }

  consentKey(d: Destination): string {
    return `${d.provider}|${d.host}|${d.scope}`;
  }

  context(session: Session): ProviderContext {
    const settings = session.provider;
    const { key } = this.credential(session, settings.provider);
    return { baseUrl: settings.baseUrl, model: settings.model, apiKey: key, timeoutMs: settings.timeoutSeconds * 1000 };
  }

  info(session: Session): ProviderInfo[] {
    return PROVIDER_ORDER.filter((id) => this.enabled(id)).map((id) => {
      const a = this.adapters[id];
      const locality: ProviderInfo['locality'] = id === 'demo' ? 'offline' : id === 'ollama' ? 'local' : id === 'openai_compatible' ? 'local' : 'cloud';
      return {
        id,
        label: a.label,
        locality,
        needsKey: a.needsKey,
        supportsVision: a.supportsVision,
        supportsReasoning: a.supportsReasoning,
        fixedBaseUrl: ['anthropic', 'openai', 'gemini'].includes(id) ? this.allowedBaseUrls(id)[0] : '',
        allowedBaseUrls: id === 'ollama' || id === 'openai_compatible' ? this.allowedBaseUrls(id) : [],
        modelHint: a.modelHint,
        privacyNote: a.privacyNote,
        credential: this.credential(session, id).status,
      };
    });
  }

  /** Every secret this instance might hold for the session, for scrubbing error text. */
  knownSecrets(session: Session): string[] {
    const out = [...session.keys.values(), ...Object.values(this.config.envKeys).filter((v): v is string => !!v)];
    if (this.config.accessToken) out.push(this.config.accessToken);
    return out;
  }
}
