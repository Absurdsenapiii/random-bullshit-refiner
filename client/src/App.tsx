import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from './api.ts';
import { AppProvider, useApp } from './state.tsx';
import type { Panel } from './state.tsx';
import { BunnyLogo, I } from './icons.tsx';
import { Button, Toggle } from './ui.tsx';
import { DumpStep } from './components/DumpStep.tsx';
import { TargetStep } from './components/TargetStep.tsx';
import { RefineStep } from './components/RefineStep.tsx';
import { ReviewStep } from './components/ReviewStep.tsx';
import { SettingsPanel } from './components/SettingsPanel.tsx';
import { PrivacyPanel, ConsentDialog, PurgeDialog, ProjectsPanel, Login } from './components/Panels.tsx';
import type { SessionInfo, Workspace } from '../../shared/types.ts';

export function App() {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [ws, setWs] = useState<Workspace | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [generation, setGeneration] = useState(0);

  const boot = useCallback(async () => {
    setError(null);
    try {
      const s = await api.session();
      setSession(s);
      if (!s.authRequired || s.authenticated) setWs(await api.workspace());
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not start RBR.');
    }
  }, []);

  const resetAll = useCallback(async () => {
    setWs(null);
    await boot();
    setGeneration((g) => g + 1);
  }, [boot]);

  useEffect(() => {
    void boot();
  }, [boot]);

  if (error) {
    return (
      <main className="splash">
        <BunnyLogo size={64} />
        <p>{error}</p>
        <Button variant="primary" onClick={() => void boot()}>
          Try again
        </Button>
      </main>
    );
  }
  if (session?.authRequired && !session.authenticated) return <Login onDone={() => void boot()} />;
  if (!session || !ws) {
    return (
      <main className="splash" aria-busy="true">
        <BunnyLogo size={64} />
        <p className="muted">Starting your refiner…</p>
      </main>
    );
  }
  return (
    <AppProvider key={generation} session={session} initial={ws} onPanel={setPanel} onReset={resetAll}>
      <Shell panel={panel} setPanel={setPanel} />
    </AppProvider>
  );
}

function initialStep(ws: Workspace): number {
  if (ws.documents.resume || ws.documents.cover_letter) return 4;
  if (ws.profile) return 3;
  return 1;
}

function Shell({ panel, setPanel }: { panel: Panel; setPanel: (p: Panel) => void }) {
  const { copy, ws, professional, setProfessional, providers, session, consentRequest } = useApp();
  const [step, setStepState] = useState(() => initialStep(ws));
  useEffect(() => {
    document.title = professional ? 'RBR Résumé Refiner' : 'Random Bullshit Refiner';
  }, [professional]);
  const setStep = (n: number) => {
    setStepState(n);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const steps = [copy.step1, copy.step2, copy.step3, copy.step4];
  const done = [
    !!ws.dumpText.trim() || ws.sources.some((s) => s.purpose === 'candidate'),
    !!ws.target.text.trim() || !!ws.target.fetched || ws.sources.some((s) => s.purpose === 'job'),
    !!ws.profile,
    !!(ws.documents.resume || ws.documents.cover_letter),
  ];
  const d = providers?.destination;

  return (
    <div className="app">
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="topbar">
        <div className="brand">
          <BunnyLogo size={40} />
          <div>
            <h1>{copy.appName}</h1>
            <p className="tagline">{copy.tagline}</p>
          </div>
        </div>
        <nav className="top-actions" aria-label="Tools">
          <button type="button" className={`provider-pill scope-${d?.scope ?? 'none'}`} onClick={() => setPanel('settings')} title="AI provider settings">
            {d?.scope === 'cloud' ? <I.cloud /> : <I.cpu />}
            <span>{d ? (d.provider === 'demo' ? 'Offline demo' : `${d.label}${d.model ? ` · ${d.model}` : ''}`) : 'Provider'}</span>
            <I.gear />
          </button>
          {session.features.projectStorage && (
            <Button variant="ghost" onClick={() => setPanel('projects')} icon={<I.folder />}>
              Projects
            </Button>
          )}
          <Button variant="ghost" onClick={() => setPanel('privacy')} icon={<I.shield />}>
            Privacy
          </Button>
          <Toggle id="pro-mode" checked={professional} onChange={setProfessional} label="Professional language" />
          <Button variant="danger" onClick={() => setPanel('purge')} icon={<I.trash />}>
            {copy.purge}
          </Button>
        </nav>
      </header>

      {session.features.browserDemo && (
        <div className="demo-banner" role="note">
          <BunnyLogo size={22} />
          <p>
            <strong>Browser demo.</strong> Everything runs inside this tab: nothing is uploaded, nothing is saved, and it all disappears when you close or reload the page. It uses the offline demo rules, not AI.{' '}
            <a href="https://github.com/Absurdsenapiii/random-bullshit-refiner#quick-start" target="_blank" rel="noopener noreferrer">
              Install RBR
            </a>{' '}
            for AI writing with your own keys or a local model.
          </p>
        </div>
      )}

      <nav aria-label="Steps">
        <ol className="stepper">
          {steps.map((label, i) => (
            <li key={label}>
              <button type="button" className={`${step === i + 1 ? 'is-current' : ''} ${done[i] ? 'is-done' : ''}`} aria-current={step === i + 1 ? 'step' : undefined} onClick={() => setStep(i + 1)}>
                <span className="stepper-num">{done[i] && step !== i + 1 ? <I.check /> : i + 1}</span>
                <span className="stepper-label">{label}</span>
              </button>
            </li>
          ))}
        </ol>
      </nav>

      <main id="main" className="main">
        {step === 1 && <DumpStep next={() => setStep(2)} />}
        {step === 2 && <TargetStep next={() => setStep(3)} back={() => setStep(1)} />}
        {step === 3 && <RefineStep next={() => setStep(4)} back={() => setStep(2)} />}
        {step === 4 && <ReviewStep back={() => setStep(3)} />}
      </main>

      <footer className="footer">
        <p>
          <strong>{copy.motto}</strong>
        </p>
        <p className="muted small">
          {professional ? 'RBR' : 'Random Bullshit Refiner'} {session.version} · Open source (MIT) · Developed by AbsurdSenapiii Labs, BUNI Industries · No telemetry, no tracking, no account.
        </p>
        {session.features.browserDemo && (
          <p className="muted small">
            <a href="https://github.com/Absurdsenapiii/random-bullshit-refiner" target="_blank" rel="noopener noreferrer">
              Source code
            </a>{' '}
            ·{' '}
            <a href={`${import.meta.env.BASE_URL}licenses/README.txt`} target="_blank" rel="noopener noreferrer">
              Third-party licences
            </a>
          </p>
        )}
      </footer>

      {panel === 'settings' && <SettingsPanel onClose={() => setPanel(null)} />}
      {panel === 'privacy' && <PrivacyPanel onClose={() => setPanel(null)} />}
      {panel === 'purge' && <PurgeDialog onClose={() => setPanel(null)} />}
      {panel === 'projects' && <ProjectsPanel onClose={() => setPanel(null)} />}
      {consentRequest && <ConsentDialog preview={consentRequest.preview} onAnswer={consentRequest.resolve} />}
    </div>
  );
}
