// Stage A: dump everything.

import { useApp } from '../state.tsx';
import { Button, Notice } from '../ui.tsx';
import { I } from '../icons.tsx';
import { Dropzone, SourceList } from './Sources.tsx';
import exampleNotes from '../../../examples/candidate-riley-notes.txt?raw';
import exampleJob from '../../../examples/job-logistics-coordinator.txt?raw';

export function DumpStep({ next }: { next: () => void }) {
  const { ws, update, copy, session } = useApp();
  const inBrowser = !!session.features.browserDemo;
  const c = ws.contact;
  const hasMaterial = !!ws.dumpText.trim() || ws.sources.some((s) => s.purpose === 'candidate');

  const loadExample = () => {
    update({
      dumpText: exampleNotes,
      contact: { name: 'Riley Morgan', email: 'riley.morgan@example.com', phone: '', location: 'Singapore', links: '' },
      target: { text: exampleJob },
    });
  };

  return (
    <section className="step" aria-labelledby="step1-title">
      <header className="step-head">
        <h2 id="step1-title">
          <span className="step-num">1</span> {copy.step1}
        </h2>
        <p className="lede">{copy.step1Intro}</p>
      </header>

      <div className="grid-2">
        <div className="stack">
          <div className="card">
            <div className="row-between">
              <label className="field-label big" htmlFor="dump">
                {copy.dumpLabel}
              </label>
              {!ws.dumpText && (
                <Button variant="ghost" onClick={loadExample} icon={<I.sparkle />}>
                  Load fictional example
                </Button>
              )}
            </div>
            <textarea id="dump" className="dump" value={ws.dumpText} onChange={(e) => update({ dumpText: e.target.value })} placeholder={copy.dumpPlaceholder} rows={16} spellCheck />
            <p className="muted small row-between">
              <span>Incomplete sentences, typos and swearing are all fine. RBR cleans it up.</span>
              <span>{ws.dumpText.length.toLocaleString()} characters</span>
            </p>
          </div>
          <Dropzone
            purpose="candidate"
            label="Add files: old résumés, certificates, transcripts, screenshots"
            hint={`PDF, DOCX, TXT, Markdown, PNG, JPEG or WebP. Text is extracted ${inBrowser ? 'inside this browser tab' : 'on this RBR server'}; images are read with local OCR.`}
          />
          <SourceList purpose="candidate" />
        </div>

        <aside className="stack">
          <div className="card">
            <h3 className="card-title">
              <I.lock /> Contact details
            </h3>
            <p className="muted small">Never sent to any AI provider. RBR adds them to your documents itself, and can hide them from the AI if they appear in your notes.</p>
            <div className="fields">
              {(
                [
                  ['name', 'Full name', 'name', 'text'],
                  ['email', 'Email', 'email', 'email'],
                  ['phone', 'Phone', 'tel', 'tel'],
                  ['location', 'Location (city, country)', 'address-level2', 'text'],
                ] as const
              ).map(([key, label, auto, type]) => (
                <label key={key} className="field">
                  <span>{label}</span>
                  <input type={type} autoComplete={auto} value={c[key]} onChange={(e) => update({ contact: { ...c, [key]: e.target.value } })} />
                </label>
              ))}
              <label className="field">
                <span>Links (one per line)</span>
                <textarea rows={3} value={c.links} onChange={(e) => update({ contact: { ...c, links: e.target.value } })} placeholder="Portfolio, LinkedIn, GitHub…" />
              </label>
            </div>
          </div>
          <Notice>
            {inBrowser
              ? 'Everything on this page stays inside this browser tab. Nothing is uploaded anywhere.'
              : "Everything on this page stays in this RBR server's memory. Nothing is sent to an AI provider until step 3, and RBR asks first for cloud providers."}
          </Notice>
        </aside>
      </div>

      <footer className="step-foot">
        {!hasMaterial && <span className="muted small">{copy.emptyDump}</span>}
        <Button variant="primary" onClick={next} disabled={!hasMaterial} icon={<I.arrow />}>
          Next: {copy.step2}
        </Button>
      </footer>
    </section>
  );
}
