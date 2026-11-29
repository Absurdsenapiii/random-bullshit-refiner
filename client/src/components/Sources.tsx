// File drop zone and the list of uploaded sources (with review/edit of extracted text).

import { useEffect, useRef, useState } from 'react';
import { api } from '../api.ts';
import { useApp } from '../state.tsx';
import { Badge, Button, formatBytes } from '../ui.tsx';
import { I } from '../icons.tsx';
import type { SourceDoc, SourcePurpose } from '../../../shared/types.ts';

const ACCEPT = '.pdf,.docx,.txt,.md,.markdown,.png,.jpg,.jpeg,.webp';

export function Dropzone({ purpose, label, hint }: { purpose: SourcePurpose; label: string; hint: string }) {
  const { replace, reportError, toast, flush, session } = useApp();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [uploading, setUploading] = useState<string[]>([]);

  const handle = async (files: FileList | File[]) => {
    const list = [...files];
    if (!list.length) return;
    await flush();
    for (const f of list) {
      if (f.size > session.features.maxUploadMb * 1048576) {
        toast('danger', `${f.name} is larger than ${session.features.maxUploadMb} MB.`);
        continue;
      }
      setUploading((u) => [...u, f.name]);
      try {
        const r = await api.upload(f, purpose);
        replace(r.workspace);
      } catch (e) {
        reportError(e, `Could not add ${f.name}.`);
      } finally {
        setUploading((u) => u.filter((n) => n !== f.name));
      }
    }
  };

  return (
    <div
      className={`dropzone ${over ? 'is-over' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        void handle(e.dataTransfer.files);
      }}
    >
      <input ref={input} type="file" multiple accept={ACCEPT} hidden onChange={(e) => e.target.files && void handle(e.target.files).finally(() => (e.target.value = ''))} />
      <div className="dropzone-inner">
        <span className="dropzone-icon">
          <I.upload />
        </span>
        <div>
          <p className="dropzone-label">{label}</p>
          <p className="muted small">{hint}</p>
        </div>
        <Button onClick={() => input.current?.click()} icon={<I.plus />}>
          Browse files
        </Button>
      </div>
      {uploading.length > 0 && (
        <ul className="uploading" aria-live="polite">
          {uploading.map((n) => (
            <li key={n}>
              <span className="spinner" aria-hidden="true" /> Reading {n} locally…
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function statusBadge(s: SourceDoc) {
  if (s.status === 'ready') return <Badge tone="ok">{s.ocrMethod === 'local' ? 'Read by local OCR' : s.ocrMethod === 'vision' ? 'Read by AI' : 'Text extracted'}</Badge>;
  if (s.status === 'needs_ocr') return <Badge tone="warn">Needs reading</Badge>;
  if (s.status === 'empty') return <Badge tone="warn">No text found</Badge>;
  return <Badge tone="danger">Error</Badge>;
}

export function SourceList({ purpose }: { purpose: SourcePurpose }) {
  const { ws } = useApp();
  const items = ws.sources.filter((s) => s.purpose === purpose);
  if (!items.length) return null;
  return (
    <ul className="source-list">
      {items.map((s) => (
        <SourceCard key={s.id} source={s} />
      ))}
    </ul>
  );
}

function SourceCard({ source }: { source: SourceDoc }) {
  const { replace, reportError, withConsent, providers, session } = useApp();
  const [open, setOpen] = useState(source.status !== 'ready' || source.kind === 'image');
  const [draft, setDraft] = useState(source.text);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => setDraft(source.text), [source.text]);
  const vision = providers?.providers.find((p) => p.id === providers.settings.provider)?.supportsVision ?? false;

  const run = async (what: string, fn: () => Promise<void>) => {
    setBusy(what);
    try {
      await fn();
    } catch (e) {
      reportError(e);
    } finally {
      setBusy(null);
    }
  };

  const saveText = () =>
    run('save', async () => {
      if (draft === source.text) return;
      replace(await api.patchSource(source.id, { text: draft }));
    });

  return (
    <li className={`source-card ${source.included ? '' : 'is-excluded'}`}>
      <div className="source-head">
        <span className="source-icon">{source.kind === 'image' ? <I.image /> : <I.file />}</span>
        <div className="source-meta">
          <strong title={source.filename}>{source.filename}</strong>
          <span className="muted small">
            {source.kind.toUpperCase()} · {formatBytes(source.bytes)} · {source.text.length.toLocaleString()} characters
          </span>
        </div>
        {statusBadge(source)}
        <label className="check">
          <input
            type="checkbox"
            checked={source.included}
            onChange={(e) => void run('include', async () => replace(await api.patchSource(source.id, { included: e.target.checked })))}
          />
          Use
        </label>
        <Button variant="ghost" onClick={() => setOpen(!open)} aria-expanded={open} icon={<I.eye />}>
          {open ? 'Hide text' : 'Review text'}
        </Button>
        <Button variant="danger-ghost" busy={busy === 'delete'} onClick={() => void run('delete', async () => replace(await api.deleteSource(source.id)))} aria-label={`Remove ${source.filename}`} icon={<I.trash />} />
      </div>
      {source.warnings.length > 0 && (
        <ul className="source-warnings">
          {source.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
      {source.kind === 'image' && (
        <div className="source-actions">
          {session.features.localOcr && (
            <Button busy={busy === 'local'} icon={<I.cpu />} onClick={() => void run('local', async () => replace(await api.ocr(source.id, 'local')))}>
              {source.ocrMethod === 'local' ? 'Run local OCR again' : 'Read with local OCR'}
            </Button>
          )}
          {vision && (
            <Button
              busy={busy === 'vision'}
              icon={<I.sparkle />}
              onClick={() =>
                void run('vision', async () => {
                  const r = await withConsent(() => api.ocr(source.id, 'vision'));
                  if (r) replace(r);
                })
              }
            >
              Read with AI provider (asks first)
            </Button>
          )}
        </div>
      )}
      {open && (
        <div className="source-text">
          <label className="field-label" htmlFor={`src-${source.id}`}>
            Extracted text: check and correct it before refining. This is exactly what RBR will use.
          </label>
          <textarea id={`src-${source.id}`} value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={saveText} rows={8} spellCheck />
          {draft !== source.text && (
            <div className="row-end">
              <Button variant="primary" busy={busy === 'save'} onClick={saveText}>
                Save text
              </Button>
            </div>
          )}
        </div>
      )}
    </li>
  );
}
