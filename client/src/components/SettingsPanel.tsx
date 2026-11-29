// Provider settings. API keys are sent once to the RBR server, which keeps
// them; the browser only ever sees a masked tail ("••••a1B2").

import { useEffect, useState } from 'react';
import { api } from '../api.ts';
import { useApp } from '../state.tsx';
import { Badge, Button, Modal, Notice } from '../ui.tsx';
import { I } from '../icons.tsx';
import type { ProviderSettings, ProviderId, RedactionMode } from '../../../shared/types.ts';

export function SettingsPanel({ onClose }: { onClose: () => void }) {
  const { providers, setProviders, reportError, toast, session } = useApp();
  const [draft, setDraft] = useState<ProviderSettings | null>(providers?.settings ?? null);
  const [key, setKey] = useState('');
  const [models, setModels] = useState<string[]>([]);
  const [testMsg, setTestMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [terms, setTerms] = useState((providers?.customRedactions ?? []).join('\n'));

  useEffect(() => {
    if (providers && !draft) setDraft(providers.settings);
  }, [providers, draft]);

  if (!providers || !draft) {
    return (
      <Modal title="AI provider" onClose={onClose}>
        <p className="muted">Loading…</p>
      </Modal>
    );
  }

  const info = providers.providers.find((p) => p.id === draft.provider)!;
  const dirty = JSON.stringify(draft) !== JSON.stringify(providers.settings);

  const choose = (id: ProviderId) => {
    const p = providers.providers.find((x) => x.id === id)!;
    setDraft({ ...draft, provider: id, model: id === providers.settings.provider ? providers.settings.model : '', baseUrl: p.allowedBaseUrls[0] ?? p.fixedBaseUrl });
    setModels([]);
    setTestMsg(null);
    setKey('');
  };

  const act = async (what: string, fn: () => Promise<void>) => {
    setBusy(what);
    try {
      await fn();
    } catch (e) {
      reportError(e);
    } finally {
      setBusy(null);
    }
  };

  const save = () =>
    act('save', async () => {
      const v = await api.saveProviders({ settings: draft });
      setProviders(v);
      setDraft(v.settings);
      toast('ok', 'Provider settings saved for this session.');
    });

  const test = () =>
    act('test', async () => {
      setTestMsg(null);
      try {
        if (dirty) {
          const v = await api.saveProviders({ settings: draft });
          setProviders(v);
          setDraft(v.settings);
        }
        const r = await api.testProvider();
        setModels(r.models);
        setTestMsg({ ok: true, text: r.message });
      } catch (e) {
        setTestMsg({ ok: false, text: e instanceof Error ? e.message : 'Connection failed.' });
      }
    });

  const storeKey = (persist: boolean) =>
    act(persist ? 'persist' : 'session', async () => {
      const v = await api.setKey(draft.provider, key.trim(), persist);
      setProviders(v);
      setKey('');
      toast('ok', persist ? 'Key encrypted and stored on this server.' : 'Key kept in server memory for this session.');
    });

  const cred = info.credential;
  return (
    <Modal
      title="AI provider"
      onClose={onClose}
      wide
      footer={
        <>
          <span className="muted small">{dirty ? 'Unsaved changes.' : 'Settings apply to this browser session.'}</span>
          <Button variant="primary" busy={busy === 'save'} disabled={!dirty} onClick={() => void save()} icon={<I.check />}>
            Save settings
          </Button>
        </>
      }
    >
      {session.features.browserDemo && (
        <Notice>
          This browser demo includes only the offline demo engine, which uses simple rules and no AI. To use Anthropic, OpenAI, Google Gemini or a local Ollama model with your own keys,{' '}
          <a href="https://github.com/Absurdsenapiii/random-bullshit-refiner#quick-start" target="_blank" rel="noopener noreferrer">
            install RBR
          </a>
          . It is free and open source.
        </Notice>
      )}
      <div className="provider-grid" role="radiogroup" aria-label="Provider">
        {providers.providers.map((p) => (
          <button key={p.id} type="button" role="radio" aria-checked={draft.provider === p.id} className={`provider-card ${draft.provider === p.id ? 'is-on' : ''}`} onClick={() => choose(p.id)}>
            <span className="provider-name">{p.label}</span>
            <span className="row">
              {p.locality === 'cloud' ? <Badge tone="warn">Cloud</Badge> : p.locality === 'local' ? <Badge tone="ok">Your hardware</Badge> : <Badge tone="info">Offline, no AI</Badge>}
              {p.credential.source !== 'none' && p.credential.source !== 'not_needed' && <Badge tone="ok">Key ready</Badge>}
            </span>
          </button>
        ))}
      </div>

      <p className="muted small provider-note">{info.privacyNote}</p>

      {info.allowedBaseUrls.length > 0 && (
        <label className="field">
          <span>Endpoint (allowed by this instance's administrator)</span>
          <select value={draft.baseUrl} onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}>
            {info.allowedBaseUrls.map((u) => (
              <option key={u} value={u}>
                {u}
              </option>
            ))}
          </select>
          <small className="muted">Other endpoints must be added server-side with RBR_OLLAMA_ENDPOINTS or RBR_COMPAT_ENDPOINTS. This stops a web page or document from redirecting your data.</small>
        </label>
      )}
      {info.fixedBaseUrl && <p className="muted small">Endpoint: {info.fixedBaseUrl}</p>}

      {(info.needsKey || info.id === 'openai_compatible') && (
        <div className="card inset">
          <h3 className="card-title">
            <I.lock /> API key
          </h3>
          <p className="small">
            {cred.source === 'session' && (
              <>
                Using a key held in server memory for this session: <code>{cred.masked}</code>
              </>
            )}
            {cred.source === 'stored' && (
              <>
                Using an encrypted key stored on this server: <code>{cred.masked}</code>
              </>
            )}
            {cred.source === 'environment' && (
              <>
                Using a key from the server environment: <code>{cred.masked}</code>
              </>
            )}
            {(cred.source === 'none' || cred.source === 'not_needed') && <>No key set.</>}
          </p>
          <div className="input-row">
            <input type="password" autoComplete="off" spellCheck={false} placeholder={cred.source === 'none' ? 'Paste your API key' : 'Paste a new key to replace it'} value={key} onChange={(e) => setKey(e.target.value)} aria-label="API key" />
            <Button variant="primary" busy={busy === 'session'} disabled={key.trim().length < 8} onClick={() => void storeKey(false)}>
              Use for this session
            </Button>
            {session.features.encryptedKeyStorage && (
              <Button busy={busy === 'persist'} disabled={key.trim().length < 8} onClick={() => void storeKey(true)}>
                Store encrypted
              </Button>
            )}
          </div>
          {(cred.source === 'session' || cred.source === 'stored') && (
            <Button variant="danger-ghost" busy={busy === 'remove'} onClick={() => void act('remove', async () => setProviders(await api.deleteKey(draft.provider)))} icon={<I.trash />}>
              Remove key
            </Button>
          )}
          <p className="muted small">
            The key goes to your RBR server once and is never sent back to the browser, logged, or put in exports. {!session.features.encryptedKeyStorage && 'Encrypted storage is off on this instance (no RBR_MASTER_KEY), so keys last only until the session ends.'}
          </p>
        </div>
      )}

      {draft.provider !== 'demo' && (
        <div className="fields fields-2">
          <label className="field">
            <span>Model</span>
            <input list="model-list" value={draft.model} onChange={(e) => setDraft({ ...draft, model: e.target.value })} placeholder={info.modelHint} spellCheck={false} />
            <datalist id="model-list">
              {models.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          </label>
          <label className="field">
            <span>Max output tokens</span>
            <input type="number" min={512} max={32000} step={256} value={draft.maxOutputTokens} onChange={(e) => setDraft({ ...draft, maxOutputTokens: Number(e.target.value) || 4096 })} />
          </label>
          {info.supportsReasoning && (
            <label className="field">
              <span>Reasoning</span>
              <select value={draft.reasoning} onChange={(e) => setDraft({ ...draft, reasoning: e.target.value as ProviderSettings['reasoning'] })}>
                <option value="default">Provider default</option>
                <option value="off">Off (where supported)</option>
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
              </select>
              <small className="muted">Not every model accepts every setting. If a model rejects it, choose Provider default.</small>
            </label>
          )}
          <label className="field">
            <span>Timeout (seconds)</span>
            <input type="number" min={10} max={1800} value={draft.timeoutSeconds} onChange={(e) => setDraft({ ...draft, timeoutSeconds: Number(e.target.value) || 180 })} />
          </label>
        </div>
      )}

      <div className="row">
        <Button busy={busy === 'test'} onClick={() => void test()} icon={<I.refresh />}>
          {draft.provider === 'demo' ? 'Test' : 'Test connection and load models'}
        </Button>
        {testMsg && <span className={testMsg.ok ? 'ok-text' : 'danger-text'}>{testMsg.text}</span>}
      </div>
      {!session.features.browserDemo && <p className="muted small">Testing only lists models; it sends none of your information and costs nothing with the major providers.</p>}

      {!session.features.browserDemo && (
      <div className="card inset">
        <h3 className="card-title">
          <I.shield /> Redaction
        </h3>
        <label className="field">
          <span>Replace personal identifiers with placeholders before sending</span>
          <select
            value={providers.redaction}
            onChange={(e) => void act('redaction', async () => setProviders(await api.saveProviders({ redaction: e.target.value as RedactionMode })))}
          >
            <option value="cloud">For cloud and network providers (recommended)</option>
            <option value="always">Always, including local models</option>
            <option value="off">Off</option>
          </select>
        </label>
        <label className="field">
          <span>Extra words to hide (one per line), such as a former employer or a street name</span>
          <textarea rows={3} value={terms} onChange={(e) => setTerms(e.target.value)} />
        </label>
        <Button
          busy={busy === 'terms'}
          disabled={terms === providers.customRedactions.join('\n')}
          onClick={() =>
            void act('terms', async () => {
              setProviders(await api.saveProviders({ customRedactions: terms.split('\n').map((t) => t.trim()).filter(Boolean) }));
              toast('ok', 'Redaction words saved for this session.');
            })
          }
        >
          Save words
        </Button>
        <p className="muted small">Names you enter in Contact details, emails, phone numbers, links, ID numbers and addresses are swapped for placeholders like [[EMAIL_1]] and restored on this server when the answer returns. Images cannot be redacted.</p>
      </div>
      )}

      {providers.usage.length > 0 && (
        <div className="card inset">
          <h3 className="card-title">Usage this session</h3>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Task</th>
                  <th>Model</th>
                  <th>Tokens in / out</th>
                </tr>
              </thead>
              <tbody>
                {providers.usage
                  .slice()
                  .reverse()
                  .map((u, i) => (
                    <tr key={i}>
                      <td>{new Date(u.at).toLocaleTimeString()}</td>
                      <td>{u.task.replace(/_/g, ' ')}</td>
                      <td>{u.model}</td>
                      <td>
                        {u.inputTokens ?? 'n/a'} / {u.outputTokens ?? 'n/a'}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {draft.provider === 'demo' && <Notice>The offline demo uses simple rules on your own text. It needs no key and sends nothing anywhere, but results are rough. Connect a real model for proper writing.</Notice>}
    </Modal>
  );
}
