// Privacy dashboard, consent dialog, purge dialog, projects and login.

import { useEffect, useState } from 'react';
import { api } from '../api.ts';
import type { PrivacyView, ProjectSummary, OutboundPreview } from '../api.ts';
import { useApp } from '../state.tsx';
import { Badge, Button, Modal, Notice } from '../ui.tsx';
import { I, BunnyLogo } from '../icons.tsx';
import { destinationSummary } from '../destination.ts';

// ---------------------------------------------------------------- privacy dashboard

export function PrivacyPanel({ onClose }: { onClose: () => void }) {
  const { reportError, openPanel, refreshProviders, toast, session } = useApp();
  const inBrowser = !!session.features.browserDemo;
  const [v, setV] = useState<PrivacyView | null>(null);
  const load = () =>
    api
      .privacy()
      .then(setV)
      .catch((e) => reportError(e));
  useEffect(() => {
    void load();
  }, []);

  const d = v ? destinationSummary(v.provider.destination) : null;
  return (
    <Modal title="Privacy dashboard" onClose={onClose} wide>
      {!v ? (
        <p className="muted">Loading…</p>
      ) : (
        <div className="privacy">
          <section>
            <h3>
              <I.shield /> Telemetry
            </h3>
            <p>
              <strong>None.</strong> RBR has no analytics, tracking pixels, advertising, crash reporting or update checks. It never contacts BUNI Industries or anyone else on its own. The interface loads nothing from outside {inBrowser ? 'this website' : 'this server'}.
            </p>
          </section>

          {inBrowser ? (
            <section>
              <h3>
                <I.folder /> Where your information is
              </h3>
              <p>
                <strong>Only in this browser tab's memory.</strong> This demo website is static: it has no server that receives your text or files. Text extraction, OCR, refinement, generation and export all run inside your browser. Nothing is saved, not even in browser storage; reloading or closing the tab erases it. Only your language-mode preference is remembered.
              </p>
              <p className="small muted">The website itself is served by GitHub Pages, which, like any web host, sees that your browser requested the page. It never sees what you type or upload.</p>
              {session.features.watermark && (
                <p className="small muted">
                  If you pay S$1 to remove the watermark (and unlock the formats other than PDF) by scanning the QR code, the payment happens entirely in your Grab, PayLah! or banking app; this page never learns anything about it. If the site offers paying on Grab's or Stripe's own page instead, RBR's payment service only starts the payment and asks Grab or Stripe whether it went through; it never receives your résumé or your wallet or card details. This tab remembers that you paid until you close it, so a reload does not lose what you paid for.
                </p>
              )}
            </section>
          ) : (
          <section>
            <h3>
              <I.folder /> Where your information is
            </h3>
            <ul className="facts">
              <li>
                <strong>This session (server memory only):</strong> {v.session.hasWorkspaceData ? `your notes, ${v.session.sources} file(s), profile and documents` : 'nothing yet'}. {v.session.imagesInMemory > 0 && `${v.session.imagesInMemory} cleaned image(s) are held for OCR. `}It is wiped when you purge, sign out, restart RBR, or after {v.session.ttlMinutes} minutes of inactivity. Original uploads are never written to disk.
              </li>
              <li>
                <strong>Saved projects:</strong> {v.storage.projectStorageEnabled ? `${v.storage.projects} saved` : 'disabled on this instance'}
                {v.storage.projectStorageEnabled && (
                  <>
                    {' '}
                    in <code>{v.storage.dataDir}</code>, {v.storage.encryptedAtRest ? 'encrypted at rest (AES-256-GCM)' : <strong className="warn-text">not encrypted (no master key configured)</strong>}.{' '}
                    {v.storage.retentionDays > 0 ? `Deleted automatically after ${v.storage.retentionDays} days without changes.` : 'Kept until you delete them.'} Nothing is saved unless you press Save.
                  </>
                )}
              </li>
              <li>
                <strong>API keys:</strong> {v.session.sessionKeys.length ? `${v.session.sessionKeys.join(', ')} in session memory` : 'none in session memory'}; {v.storage.storedCredentials} stored encrypted on disk; {v.environmentKeys.length ? `${v.environmentKeys.join(', ')} provided by the server environment` : 'none from the environment'}. Keys are never sent to the browser.
              </li>
              <li>
                <strong>Your browser:</strong> only your language-mode preference (professional or casual) is kept in local storage. No personal information, no keys.
              </li>
            </ul>
            {v.storage.cloudSyncedWarning && <Notice tone="warn">The data folder looks like it is inside a cloud-synced folder (OneDrive, Dropbox, iCloud…). Saved projects there would be uploaded by that sync service. Set RBR_DATA_DIR to a local folder.</Notice>}
          </section>
          )}

          <section>
            <h3>{v.provider.destination.scope === 'cloud' ? <I.cloud /> : <I.cpu />} Who receives your information</h3>
            {d && <p className={`dest dest-${d.tone}`}>{d.text}</p>}
            {!inBrowser && (
            <>
            <p>
              Redaction is <strong>{v.provider.redactionApplies ? 'on' : 'off'}</strong> for this destination ({v.provider.redaction === 'cloud' ? 'cloud and network providers' : v.provider.redaction === 'always' ? 'always' : 'disabled'}).
            </p>
            <p className="small">
              Consent given this session: {v.session.consents.length ? v.session.consents.map((c) => c.split('|').slice(0, 2).join(' at ')).join('; ') : 'none'}.{' '}
              {v.session.consents.length > 0 && (
                <button
                  type="button"
                  className="linkish"
                  onClick={() =>
                    void api
                      .revokeConsent()
                      .then(() => (toast('ok', 'Consent withdrawn. RBR will ask again before sending anything.'), load(), refreshProviders()))
                      .catch(reportError)
                  }
                >
                  Withdraw consent
                </button>
              )}
            </p>
            </>
            )}
          </section>

          <section>
            <h3>Self-hosting is not the same as local inference</h3>
            <p>
              Running RBR yourself means the app, your files and your saved projects live on hardware you control. But if you choose a cloud provider (Anthropic, OpenAI or Google Gemini), the text RBR sends for refinement and writing goes to that company under your own API account and their data policies. For information that never leaves your device, use Ollama (or another local server) on this machine, or the offline demo.
            </p>
          </section>

          <section>
            <h3>Requests made with your information (this session)</h3>
            <p className="muted small">Scope "none" and "device" never left this machine; "network" went to another machine you allowed; "cloud" went to the provider shown.</p>
            {v.outbound.length === 0 ? (
              <p className="muted">None yet. No request with your information has been sent to any provider.</p>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>When</th>
                      <th>Where</th>
                      <th>What (categories)</th>
                      <th>Redacted</th>
                    </tr>
                  </thead>
                  <tbody>
                    {v.outbound
                      .slice()
                      .reverse()
                      .map((u, i) => (
                        <tr key={i}>
                          <td>{new Date(u.at).toLocaleTimeString()}</td>
                          <td>
                            {u.provider} · {u.host} <Badge tone={u.scope === 'cloud' ? 'warn' : 'ok'}>{u.scope}</Badge>
                          </td>
                          <td>{u.sent.join(', ')}</td>
                          <td>{u.redacted ? 'Yes' : 'No'}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section>
            <h3>How to remove it</h3>
            <p>Use Purge to delete everything RBR manages. Deletion cannot reach:</p>
            <ul className="facts">
              <li>files you downloaded or exported (delete them yourself);</li>
              <li>backups or snapshots of this computer or server, and cloud-synced copies of the data folder;</li>
              <li>anything already sent to a cloud AI provider, which keeps it according to its own retention policy (check your provider account's data settings);</li>
              <li>your browser's own history, downloads list or clipboard.</li>
            </ul>
            <Button variant="danger" onClick={() => openPanel('purge')} icon={<I.trash />}>
              Open purge
            </Button>
          </section>
        </div>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------- consent

export function ConsentDialog({ preview, onAnswer }: { preview: OutboundPreview; onAnswer: (ok: boolean) => void }) {
  const [open, setOpen] = useState<number | null>(null);
  const d = destinationSummary(preview.destination);
  const counts = Object.entries(preview.redactionCounts ?? {}).filter(([, n]) => n > 0);
  return (
    <Modal
      title="Send this to an AI provider?"
      onClose={() => onAnswer(false)}
      wide
      footer={
        <>
          <Button variant="ghost" onClick={() => onAnswer(false)}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => onAnswer(true)} icon={<I.check />} data-autofocus>
            Allow for this session and continue
          </Button>
        </>
      }
    >
      <p className={`dest dest-${d.tone}`}>
        <I.cloud /> {d.text}
      </p>
      <p>
        Model: <code>{preview.destination.model}</code>
      </p>
      <p>
        {preview.redactionApplied ? (
          <>
            <strong>Redaction is on.</strong> {counts.length ? `Hidden before sending: ${counts.map(([k, n]) => `${n} ${k.toLowerCase()}`).join(', ')}.` : 'No identifiers were found to hide.'}
          </>
        ) : (
          <strong className="warn-text">Redaction is off: the text is sent as it is.</strong>
        )}
      </p>
      <h3 className="small-heading">Exactly what will be sent</h3>
      <ul className="outbound">
        {preview.items.map((it, i) => (
          <li key={i}>
            <div className="row-between">
              <span>
                {it.label} {it.chars > 0 && <span className="muted small">({it.chars.toLocaleString()} characters)</span>}
              </span>
              {it.text && (
                <button type="button" className="linkish small" onClick={() => setOpen(open === i ? null : i)} aria-expanded={open === i}>
                  {open === i ? 'Hide' : 'Show exact text'}
                </button>
              )}
            </div>
            {open === i && <pre className="outbound-text">{it.text}</pre>}
          </li>
        ))}
      </ul>
      {preview.notes.map((n) => (
        <p key={n} className="muted small">
          {n}
        </p>
      ))}
      <p className="muted small">Your permission covers this provider and address for the rest of this session. You can withdraw it in the privacy dashboard.</p>
    </Modal>
  );
}

// ---------------------------------------------------------------- purge

export function PurgeDialog({ onClose }: { onClose: () => void }) {
  const { copy, resetAll, toast, reportError, session } = useApp();
  const inBrowser = !!session.features.browserDemo;
  const [scope, setScope] = useState<'session' | 'everything'>('session');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string[] | null>(null);
  const run = async () => {
    setBusy(true);
    try {
      const r = await api.purge(scope);
      setDone(r.removed);
      toast('ok', copy.purgeDone);
    } catch (e) {
      reportError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={copy.purgeTitle}
      onClose={done ? () => void resetAll().then(onClose) : onClose}
      footer={
        done ? (
          <Button variant="primary" onClick={() => void resetAll().then(onClose)}>
            Start fresh
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="danger" busy={busy} onClick={() => void run()} icon={<I.trash />}>
              {copy.purge}
            </Button>
          </>
        )
      }
    >
      {done ? (
        <>
          <p>Deleted:</p>
          <ul className="facts">
            {done.map((d) => (
              <li key={d}>{d}</li>
            ))}
          </ul>
          <p className="muted small">Downloaded files, backups, and anything a cloud provider already received are outside RBR's reach.</p>
        </>
      ) : inBrowser ? (
        <>
          <p>This deletes everything in this browser tab: your notes, uploaded files and images, contact details, profile and documents. Nothing else exists to delete: the demo never sends or saves anything.</p>
          <Notice tone="warn">This cannot be undone. It cannot delete files you already downloaded.</Notice>
        </>
      ) : (
        <>
          <fieldset className="radios">
            <legend className="sr-only">What to delete</legend>
            <label className={`radio-card ${scope === 'session' ? 'is-on' : ''}`}>
              <input type="radio" name="scope" checked={scope === 'session'} onChange={() => setScope('session')} />
              <span>
                <strong>This session</strong>
                <small>Your notes, uploaded files and images, contact details, profile, documents, session API keys, redaction mappings and consent records.</small>
              </span>
            </label>
            <label className={`radio-card ${scope === 'everything' ? 'is-on' : ''}`}>
              <input type="radio" name="scope" checked={scope === 'everything'} onChange={() => setScope('everything')} />
              <span>
                <strong>Everything this RBR instance stores</strong>
                <small>The above, plus every saved project, every stored encrypted API key, the local database file, and all other open sessions on this server.</small>
              </span>
            </label>
          </fieldset>
          <Notice tone="warn">
            This cannot be undone. It cannot delete files you downloaded, backups of this machine, or data a cloud AI provider already received (that follows the provider's own retention policy).
          </Notice>
        </>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------- projects

export function ProjectsPanel({ onClose }: { onClose: () => void }) {
  const { reportError, toast, flush, replace } = useApp();
  const [data, setData] = useState<{ enabled: boolean; encrypted: boolean; retentionDays: number; projects: ProjectSummary[] } | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const load = () =>
    api
      .projects()
      .then(setData)
      .catch((e) => reportError(e));
  useEffect(() => {
    void load();
  }, []);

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

  return (
    <Modal title="Local projects" onClose={onClose}>
      {!data ? (
        <p className="muted">Loading…</p>
      ) : !data.enabled ? (
        <p>Saving projects is disabled on this instance.</p>
      ) : (
        <div className="stack">
          <p className="muted small">
            Optional. Saves this session's workspace to this RBR server only, never to the cloud. Images are not saved. {data.retentionDays > 0 ? `Projects are deleted automatically after ${data.retentionDays} days without changes.` : ''}
          </p>
          {!data.encrypted && <Notice tone="warn">Projects are saved without encryption because no RBR_MASTER_KEY is configured. Anyone who can read this computer's files could read them.</Notice>}
          <div className="input-row">
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Project name, e.g. Logistics applications" aria-label="Project name" maxLength={120} />
            <Button
              variant="primary"
              busy={busy === 'save'}
              disabled={!name.trim()}
              onClick={() =>
                void act('save', async () => {
                  await flush();
                  await api.saveProject(name.trim());
                  setName('');
                  toast('ok', 'Project saved on this server.');
                  await load();
                })
              }
            >
              Save current work
            </Button>
          </div>
          {data.projects.length === 0 ? (
            <p className="muted">No saved projects.</p>
          ) : (
            <ul className="projects">
              {data.projects.map((p) => (
                <li key={p.id}>
                  <div>
                    <strong>{p.name}</strong>
                    <span className="muted small">
                      Updated {new Date(p.updatedAt).toLocaleString()} {p.encrypted ? <Badge tone="ok">Encrypted</Badge> : <Badge tone="warn">Not encrypted</Badge>}
                    </span>
                  </div>
                  <div className="row">
                    <Button
                      busy={busy === `load-${p.id}`}
                      onClick={() =>
                        void act(`load-${p.id}`, async () => {
                          if (!window.confirm('Load this project? It replaces the work in your current session.')) return;
                          replace(await api.loadProject(p.id));
                          toast('ok', `Loaded "${p.name}".`);
                          onClose();
                        })
                      }
                    >
                      Load
                    </Button>
                    <Button
                      variant="danger-ghost"
                      busy={busy === `del-${p.id}`}
                      aria-label={`Delete ${p.name}`}
                      icon={<I.trash />}
                      onClick={() =>
                        void act(`del-${p.id}`, async () => {
                          if (!window.confirm(`Delete "${p.name}" permanently?`)) return;
                          await api.deleteProject(p.id);
                          await load();
                        })
                      }
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------- login

export function Login({ onDone }: { onDone: () => void }) {
  const [token, setToken] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <main className="login">
      <form
        className="card login-card"
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          api
            .login(token)
            .then(onDone)
            .catch((err) => setError(err instanceof Error ? err.message : 'Sign-in failed.'))
            .finally(() => setBusy(false));
        }}
      >
        <BunnyLogo size={56} />
        <h1>Random Bullshit Refiner</h1>
        <p className="muted">This instance is reachable from other machines, so it needs its access token.</p>
        <label className="field">
          <span>Access token</span>
          <input type="password" autoComplete="current-password" value={token} onChange={(e) => setToken(e.target.value)} autoFocus />
        </label>
        {error && <p className="danger-text">{error}</p>}
        <Button variant="primary" busy={busy} disabled={!token} type="submit">
          Sign in
        </Button>
      </form>
    </main>
  );
}
