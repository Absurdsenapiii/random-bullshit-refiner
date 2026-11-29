// Paper-style document preview with in-place editing and per-section regeneration.
// Content is rendered as React text nodes only: nothing is ever injected as HTML.

import { useEffect, useState } from 'react';
import { parseDoclite, inlineSpans } from '../../../shared/doclite.ts';
import type { DocSection, GeneratedDocument, FormatStyle } from '../../../shared/types.ts';
import { Button } from '../ui.tsx';
import { I } from '../icons.tsx';

function Inline({ text }: { text: string }) {
  return (
    <>
      {inlineSpans(text).map((s, i) => (s.bold ? <strong key={i}>{s.text}</strong> : <span key={i}>{s.text}</span>))}
    </>
  );
}

export function SectionBody({ content, header }: { content: string; header: boolean }) {
  return (
    <>
      {parseDoclite(content).map((b, i) => {
        switch (b.type) {
          case 'name':
            return (
              <h1 key={i} className="paper-name">
                {b.text}
              </h1>
            );
          case 'entry':
            return (
              <p key={i} className="paper-entry">
                <Inline text={b.text.replace(/\*\*/g, '')} />
              </p>
            );
          case 'meta':
            return (
              <p key={i} className="paper-meta">
                <Inline text={b.text} />
              </p>
            );
          case 'bullets':
            return (
              <ul key={i} className="paper-bullets">
                {b.items.map((it, j) => (
                  <li key={j}>
                    <Inline text={it} />
                  </li>
                ))}
              </ul>
            );
          default:
            return (
              <p key={i} className={header ? 'paper-contact' : 'paper-p'}>
                <Inline text={b.text} />
              </p>
            );
        }
      })}
    </>
  );
}

interface Props {
  doc: GeneratedDocument;
  style: FormatStyle;
  paper: 'a4' | 'letter';
  flagged: Set<string>;
  onEdit: (sectionId: string, patch: Partial<DocSection>) => void;
  onRegenerate: (sectionId: string, instruction: string) => Promise<void>;
  busySection: string | null;
  /** Hosted demo only: the small line exports will carry. */
  watermark?: string;
}

export function DocPreview({ doc, style, paper, flagged, onEdit, onRegenerate, busySection, watermark }: Props) {
  return (
    <div className={`paper-wrap`}>
      <article className={`paper paper-${style} paper-${paper} paper-${doc.kind}`} aria-label={`${doc.title} preview`}>
        {doc.sections.map((s) => (
          <SectionView key={s.id} section={s} flagged={flagged.has(s.id)} onEdit={(p) => onEdit(s.id, p)} onRegenerate={(i) => onRegenerate(s.id, i)} busy={busySection === s.id} />
        ))}
        {watermark && <p className="paper-watermark">{watermark}</p>}
      </article>
    </div>
  );
}

function SectionView({ section, flagged, onEdit, onRegenerate, busy }: { section: DocSection; flagged: boolean; onEdit: (p: Partial<DocSection>) => void; onRegenerate: (instruction: string) => Promise<void>; busy: boolean }) {
  const [mode, setMode] = useState<'view' | 'edit' | 'regen'>('view');
  const [draft, setDraft] = useState(section.content);
  const [heading, setHeading] = useState(section.heading);
  const [instruction, setInstruction] = useState('');
  useEffect(() => {
    if (mode === 'view') {
      setDraft(section.content);
      setHeading(section.heading);
    }
  }, [section.content, section.heading, mode]);

  const header = section.kind === 'header';
  return (
    <section className={`paper-section kind-${section.kind} ${flagged ? 'is-flagged' : ''} ${busy ? 'is-busy' : ''}`} id={`sec-${section.id}`}>
      <div className="section-tools" role="toolbar" aria-label={`${section.heading || section.kind} tools`}>
        <button type="button" onClick={() => setMode(mode === 'edit' ? 'view' : 'edit')} aria-pressed={mode === 'edit'}>
          <I.edit /> Edit
        </button>
        {!section.local && (
          <button type="button" onClick={() => setMode(mode === 'regen' ? 'view' : 'regen')} aria-pressed={mode === 'regen'}>
            <I.refresh /> Regenerate
          </button>
        )}
      </div>
      {mode === 'edit' ? (
        <div className="section-editor">
          {section.heading !== '' && (
            <label className="field">
              <span>Heading</span>
              <input value={heading} onChange={(e) => setHeading(e.target.value)} />
            </label>
          )}
          <label className="field">
            <span>Content. Use "### Title, Organisation", "*dates | place*" and "- bullet" lines.</span>
            <textarea rows={Math.min(24, Math.max(4, draft.split('\n').length + 1))} value={draft} onChange={(e) => setDraft(e.target.value)} />
          </label>
          {header && <p className="muted small">The header comes from your contact details in step 1. Edits here apply to this document only.</p>}
          <div className="row-end">
            <Button variant="ghost" onClick={() => setMode('view')}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                onEdit({ content: draft, heading });
                setMode('view');
              }}
              icon={<I.check />}
            >
              Save
            </Button>
          </div>
        </div>
      ) : (
        <>
          {section.heading && <h2 className="paper-heading">{section.heading}</h2>}
          <SectionBody content={section.content} header={header} />
        </>
      )}
      {mode === 'regen' && (
        <div className="regen">
          <label className="field">
            <span>How should this section change? (optional)</span>
            <input value={instruction} onChange={(e) => setInstruction(e.target.value)} placeholder="e.g. shorter, lead with the forklift licence, more formal" onKeyDown={(e) => e.key === 'Enter' && void onRegenerate(instruction).then(() => setMode('view'))} />
          </label>
          <div className="row-end">
            <Button variant="ghost" onClick={() => setMode('view')}>
              Cancel
            </Button>
            <Button variant="primary" busy={busy} onClick={() => void onRegenerate(instruction).then(() => setMode('view'))} icon={<I.refresh />}>
              Regenerate this section
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
