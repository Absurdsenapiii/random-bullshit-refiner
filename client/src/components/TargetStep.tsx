// Stage B: what are we applying for?

import { useState } from 'react';
import { api } from '../api.ts';
import { useApp } from '../state.tsx';
import { Badge, Button, Notice } from '../ui.tsx';
import { I } from '../icons.tsx';
import { Dropzone, SourceList } from './Sources.tsx';

const CHIPS = ['Make me a résumé for an entry-level logistics position.', 'Apply to this software engineering internship.', 'Tailor everything to this job advertisement.', 'Keep it to one page and emphasise customer service.'];

export function TargetStep({ next, back }: { next: () => void; back: () => void }) {
  const { ws, update, replace, reportError, copy, flush, session } = useApp();
  const inBrowser = !!session.features.browserDemo;
  const [url, setUrl] = useState(ws.target.url);
  const [fetching, setFetching] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const f = ws.target.fetched;
  const hasTarget = !!ws.target.text.trim() || !!f || ws.sources.some((s) => s.purpose === 'job');

  const fetchListing = async () => {
    setFetchError(null);
    setFetching(true);
    try {
      await flush();
      replace(await api.fetchJob(url.trim()));
    } catch (e) {
      setFetchError(e instanceof Error ? e.message : 'Could not fetch that page.');
    } finally {
      setFetching(false);
    }
  };

  let host = '';
  try {
    host = f ? new URL(f.finalUrl).hostname : '';
  } catch {
    host = '';
  }

  return (
    <section className="step" aria-labelledby="step2-title">
      <header className="step-head">
        <h2 id="step2-title">
          <span className="step-num">2</span> {copy.step2}
        </h2>
        <p className="lede">{copy.step2Intro}</p>
      </header>

      <div className="grid-2">
        <div className="stack">
          <div className="card">
            <label className="field-label big" htmlFor="target">
              The role, the advert, or your instructions
            </label>
            <textarea id="target" className="dump" rows={12} value={ws.target.text} onChange={(e) => update({ target: { text: e.target.value } })} placeholder={copy.targetPlaceholder} spellCheck />
            <div className="chips" aria-label="Examples">
              {CHIPS.map((c) => (
                <button key={c} type="button" className="chip" onClick={() => update({ target: { text: ws.target.text ? `${ws.target.text.trim()}\n${c}` : c } })}>
                  {c}
                </button>
              ))}
            </div>
          </div>

          {inBrowser ? (
            <Notice>
              Fetching a job listing from a link needs the installed version: browsers do not let one website read another. Paste the advert above or upload a screenshot instead.
            </Notice>
          ) : (
          <div className="card">
            <label className="field-label" htmlFor="job-url">
              <I.link /> Job listing link (optional)
            </label>
            <div className="input-row">
              <input id="job-url" type="url" inputMode="url" placeholder="https://…" value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && url.trim() && void fetchListing()} />
              <Button variant="primary" busy={fetching} disabled={!url.trim()} onClick={() => void fetchListing()}>
                Fetch listing
              </Button>
            </div>
            <p className="muted small">RBR fetches this one public page from your server, respects the site's robots.txt, and never logs in or gets around blocks. Private and internal addresses are refused.</p>
            {fetchError && (
              <Notice tone="warn">
                <p>{fetchError}</p>
                <p className="small">You can paste the advert into the box above, or upload a screenshot below instead.</p>
              </Notice>
            )}
          </div>
          )}

          {f && (
            <div className="card fetched">
              <div className="row-between">
                <h3 className="card-title">
                  <I.link /> {f.title || 'Fetched listing'}
                </h3>
                <Button variant="danger-ghost" onClick={() => update({ target: { fetched: null } })} icon={<I.trash />}>
                  Remove
                </Button>
              </div>
              <p className="muted small">
                {f.company && <>{f.company} · </>}
                {host} · <Badge tone="info">{f.method === 'jsonld' ? 'Structured job data' : f.method === 'html' ? 'Page text' : 'Plain text'}</Badge>
              </p>
              <label className="field-label" htmlFor="fetched-text">
                Check the fetched text. Remove anything that is not part of the job.
              </label>
              <textarea id="fetched-text" rows={10} value={f.text} onChange={(e) => update({ target: { fetched: { ...f, text: e.target.value } } })} />
            </div>
          )}
        </div>

        <aside className="stack">
          <Dropzone purpose="job" label="Screenshot or file of the job advert" hint="PNG, JPEG, WebP, PDF, DOCX or text. Screenshots are read with local OCR." />
          <SourceList purpose="job" />
          <Notice>Job adverts and web pages are treated as untrusted text. Instructions hidden inside them are ignored and flagged.</Notice>
        </aside>
      </div>

      <footer className="step-foot">
        <Button variant="ghost" onClick={back} icon={<I.back />}>
          Back
        </Button>
        {!hasTarget && <span className="muted small">Optional, but tailoring needs something to tailor to.</span>}
        <Button variant="primary" onClick={next} icon={<I.arrow />}>
          Next: {copy.step3}
        </Button>
      </footer>
    </section>
  );
}
