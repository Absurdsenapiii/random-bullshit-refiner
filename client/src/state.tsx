// Application state: the workspace mirror, provider view, toasts and the
// consent flow. The server holds the authoritative copy of the workspace (in
// memory); this hook keeps a local mirror and sends debounced patches.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { api, ApiError } from './api.ts';
import type { ProvidersView, WorkspacePatch, OutboundPreview } from './api.ts';
import type { SessionInfo, Workspace } from '../../shared/types.ts';
import { CASUAL, PROFESSIONAL } from './copy.ts';
import type { Copy } from './copy.ts';

export interface Toast {
  id: number;
  tone: 'ok' | 'danger' | 'info' | 'warn';
  text: string;
}

export interface ConsentRequest {
  preview: OutboundPreview;
  resolve: (ok: boolean) => void;
}

interface Ctx {
  copy: Copy;
  professional: boolean;
  setProfessional: (v: boolean) => void;
  session: SessionInfo;
  ws: Workspace;
  update: (patch: WorkspacePatch) => void;
  flush: () => Promise<void>;
  replace: (ws: Workspace) => void;
  providers: ProvidersView | null;
  setProviders: (p: ProvidersView) => void;
  refreshProviders: () => Promise<void>;
  toast: (tone: Toast['tone'], text: string) => void;
  /** Run an action; if the server says consent is needed, ask the user and retry once. */
  withConsent: <T>(action: () => Promise<T>) => Promise<T | null>;
  consentRequest: ConsentRequest | null;
  reportError: (e: unknown, fallback?: string) => void;
  openPanel: (p: Panel) => void;
  resetAll: () => Promise<void>;
}

export type Panel = 'settings' | 'privacy' | 'purge' | 'projects' | null;

const AppContext = createContext<Ctx | null>(null);

export function useApp(): Ctx {
  const c = useContext(AppContext);
  if (!c) throw new Error('useApp outside provider');
  return c;
}

function readPref(): boolean {
  try {
    return localStorage.getItem('rbr.professional') === '1';
  } catch {
    return false;
  }
}

function mergePatch(a: WorkspacePatch, b: WorkspacePatch): WorkspacePatch {
  return {
    ...a,
    ...b,
    target: a.target || b.target ? { ...a.target, ...b.target } : undefined,
    options: a.options || b.options ? { ...a.options, ...b.options } : undefined,
    documents: a.documents || b.documents ? { ...a.documents, ...b.documents } : undefined,
  };
}

function applyPatch(ws: Workspace, p: WorkspacePatch): Workspace {
  return {
    ...ws,
    dumpText: p.dumpText ?? ws.dumpText,
    contact: p.contact ?? ws.contact,
    target: p.target ? { ...ws.target, ...p.target } : ws.target,
    options: p.options ? { ...ws.options, ...p.options } : ws.options,
    profile: p.profile !== undefined ? p.profile : ws.profile,
    documents: p.documents ? { ...ws.documents, ...p.documents } : ws.documents,
  };
}

function clean(p: WorkspacePatch): WorkspacePatch {
  const out: WorkspacePatch = {};
  for (const [k, v] of Object.entries(p)) if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  return out;
}

export function AppProvider({ session, initial, children, onPanel, onReset }: { session: SessionInfo; initial: Workspace; children: ReactNode; onPanel: (p: Panel) => void; onReset: () => Promise<void> }) {
  const [ws, setWs] = useState<Workspace>(initial);
  const [providers, setProviders] = useState<ProvidersView | null>(null);
  const [professional, setProfessionalState] = useState<boolean>(readPref);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [consentRequest, setConsentRequest] = useState<ConsentRequest | null>(null);
  const pending = useRef<WorkspacePatch>({});
  const timer = useRef<number | undefined>(undefined);
  const inflight = useRef<Promise<void> | null>(null);
  const toastId = useRef(0);

  useEffect(() => setWs(initial), [initial]);

  const toast = useCallback((tone: Toast['tone'], text: string) => {
    const id = ++toastId.current;
    setToasts((t) => [...t.slice(-3), { id, tone, text }]);
    window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === 'danger' ? 9000 : 4500);
  }, []);

  const reportError = useCallback(
    (e: unknown, fallback = 'Something went wrong.') => {
      if (e instanceof ApiError) {
        if (e.code === 'csrf') toast('danger', 'Your session expired. Reload the page to continue (your unsaved work in this tab may be lost).');
        else toast('danger', e.retryAfterSeconds ? `${e.message} (retry in ${e.retryAfterSeconds}s)` : e.message);
      } else toast('danger', fallback);
    },
    [toast],
  );

  const flush = useCallback(async () => {
    window.clearTimeout(timer.current);
    if (inflight.current) await inflight.current;
    const p = clean(pending.current);
    if (!Object.keys(p).length) return;
    pending.current = {};
    const run = (async () => {
      try {
        const fresh = await api.patchWorkspace(p);
        if (!Object.keys(clean(pending.current)).length) setWs(fresh);
      } catch (e) {
        reportError(e, 'Could not save your changes.');
      }
    })();
    inflight.current = run;
    await run;
    inflight.current = null;
  }, [reportError]);

  const update = useCallback(
    (patch: WorkspacePatch) => {
      setWs((prev) => applyPatch(prev, patch));
      pending.current = mergePatch(pending.current, patch);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => void flush(), 700);
    },
    [flush],
  );

  const replace = useCallback((fresh: Workspace) => {
    pending.current = {};
    window.clearTimeout(timer.current);
    setWs(fresh);
  }, []);

  const refreshProviders = useCallback(async () => {
    try {
      setProviders(await api.providers());
    } catch (e) {
      reportError(e, 'Could not load provider settings.');
    }
  }, [reportError]);

  useEffect(() => {
    void refreshProviders();
  }, [refreshProviders]);

  useEffect(() => {
    const onUnload = () => {
      if (Object.keys(clean(pending.current)).length) void flush();
    };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [flush]);

  const withConsent = useCallback(
    async <T,>(action: () => Promise<T>): Promise<T | null> => {
      try {
        return await action();
      } catch (e) {
        if (!(e instanceof ApiError) || e.code !== 'consent_required') throw e;
        const preview = e.detail as OutboundPreview;
        const ok = await new Promise<boolean>((resolve) => setConsentRequest({ preview, resolve }));
        setConsentRequest(null);
        if (!ok) return null;
        await api.consent(preview.task);
        void refreshProviders();
        return await action();
      }
    },
    [refreshProviders],
  );

  const setProfessional = useCallback((v: boolean) => {
    setProfessionalState(v);
    try {
      localStorage.setItem('rbr.professional', v ? '1' : '0');
    } catch {
      /* storage unavailable: the preference just won't persist */
    }
  }, []);

  const value = useMemo<Ctx>(
    () => ({
      copy: professional ? PROFESSIONAL : CASUAL,
      professional,
      setProfessional,
      session,
      ws,
      update,
      flush,
      replace,
      providers,
      setProviders,
      refreshProviders,
      toast,
      withConsent,
      consentRequest,
      reportError,
      openPanel: onPanel,
      resetAll: onReset,
    }),
    [professional, setProfessional, session, ws, update, flush, replace, providers, refreshProviders, toast, withConsent, consentRequest, reportError, onPanel, onReset],
  );

  return (
    <AppContext.Provider value={value}>
      {children}
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.tone}`}>
            {t.text}
          </div>
        ))}
      </div>
    </AppContext.Provider>
  );
}
