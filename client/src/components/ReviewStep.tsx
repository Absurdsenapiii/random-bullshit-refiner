// Stage D + E: generate, review, edit and export.

import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api.ts';
import type { PayMethod, WatermarkView } from '../api.ts';
import { useApp } from '../state.tsx';
import { Badge, Button, Empty, Notice, Segmented, Toggle } from '../ui.tsx';
import { I, BunnyLogo } from '../icons.tsx';
import { DocPreview } from './DocPreview.tsx';
import { docliteToText } from '../../../shared/doclite.ts';
import type { DocSection, DocumentKind, GeneratedDocument, GenerationOptions } from '../../../shared/types.ts';

const FORMATS = [
  ['pdf', 'PDF'],
  ['docx', 'DOCX'],
  ['md', 'Markdown'],
  ['txt', 'Text'],
  ['json', 'JSON'],
] as const;

export function ReviewStep({ back }: { back: () => void }) {
  const { ws, update, replace, withConsent, reportError, toast, flush, copy, session, openPanel } = useApp();
  const o = ws.options;
  const [generating, setGenerating] = useState(false);
  const [tab, setTab] = useState<DocumentKind>(ws.documents.resume ? 'resume' : 'cover_letter');
  const [busySection, setBusySection] = useState<string | null>(null);
  const [exporting, setExporting] = useState<string | null>(null);
  const setOpt = (patch: Partial<GenerationOptions>) => update({ options: patch });
  const docs = ws.documents;
  const hasDocs = !!(docs.resume || docs.cover_letter);
  const current: GeneratedDocument | null = docs[tab] ?? docs.resume ?? docs.cover_letter;
  const currentKind: DocumentKind = current?.kind ?? tab;

  const generate = async () => {
    setGenerating(true);
    try {
      await flush();
      const r = await withConsent(() => api.generate(o.documents));
      if (r) {
        replace(r);
        setTab(o.documents === 'cover_letter' ? 'cover_letter' : 'resume');
        toast('ok', 'Done. Read it through, fix anything, then export.');
      }
    } catch (e) {
      reportError(e);
    } finally {
      setGenerating(false);
    }
  };

  const editSection = (sectionId: string, patch: Partial<DocSection>) => {
    if (!current) return;
    const next: GeneratedDocument = {
      ...current,
      sections: current.sections.map((s) => (s.id === sectionId ? { ...s, ...patch } : s)),
      checks: current.checks.map((c) => (c.sectionId === sectionId ? { ...c, dismissed: true } : c)),
    };
    update({ documents: { [current.kind]: next } });
  };

  const regenerate = async (sectionId: string, instruction: string) => {
    if (!current) return;
    setBusySection(sectionId);
    try {
      await flush();
      const r = await withConsent(() => api.regenerate(current.kind, sectionId, instruction));
      if (r) replace(r);
    } catch (e) {
      reportError(e);
    } finally {
      setBusySection(null);
    }
  };

  const doExport = async (format: (typeof FORMATS)[number][0]) => {
    if (!current) return;
    setExporting(format);
    try {
      await flush();
      const { blob, filename, warning } = await api.exportDoc(current.kind, format, o.style, o.paper);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
      toast(warning ? 'warn' : 'ok', warning ?? `Saved ${filename}.`);
    } catch (e) {
      reportError(e);
    } finally {
      setExporting(null);
    }
  };

  // ---------------------------------------------------------------- watermark (hosted demo only)
  const [wm, setWm] = useState<WatermarkView | null>(null);
  const [paying, setPaying] = useState<{ id: string; url: string; method: PayMethod } | null>(null);
  const [showQr, setShowQr] = useState(false);
  const wmBox = useRef<HTMLDivElement>(null);
  // Before paying, the hosted demo downloads PDF only; the other formats unlock with the payment.
  const locked = session.features.watermark && !wm?.removed;
  const isFree = (format: string) => !locked || (wm?.freeFormats ?? ['pdf']).includes(format);
  const askToUnlock = (label: string) => {
    toast('info', `${label} unlocks with ${wm?.price ?? 'S$1'}. The free download is PDF.`);
    wmBox.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };
  useEffect(() => {
    if (session.features.watermark) api.watermark().then(setWm).catch(() => undefined);
  }, [session.features.watermark]);

  const confirmQrPaid = async () => {
    try {
      setWm(await api.watermarkQrPaid());
      setShowQr(false);
      toast('ok', 'Watermark removed and every format unlocked for this session. Thank you for supporting RBR!');
    } catch (e) {
      reportError(e);
    }
  };

  const checkPayment = useCallback(async () => {
    if (!paying) return;
    try {
      const v = await api.watermarkCheck(paying.id);
      setWm(v);
      if (v.removed) {
        setPaying(null);
        toast('ok', 'Watermark removed and every format unlocked for this session. Thank you for supporting RBR!');
      }
    } catch {
      /* keep waiting; a network blip should not cancel a payment in progress */
    }
  }, [paying, toast]);

  useEffect(() => {
    if (!paying) return;
    const started = Date.now();
    const timer = window.setInterval(() => {
      if (Date.now() - started > 30 * 60_000) setPaying(null);
      else void checkPayment();
    }, 5000);
    window.addEventListener('focus', checkPayment);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', checkPayment);
    };
  }, [paying, checkPayment]);

  const startPayment = async (method: PayMethod) => {
    // Open the tab synchronously so pop-up blockers allow it; point it at Grab or Stripe once the payment exists.
    const tab = window.open('about:blank', '_blank');
    try {
      const r = await api.watermarkCheckout(method);
      setWm(r);
      if (r.removed || !r.url || !r.id) {
        tab?.close();
        return;
      }
      if (tab && !tab.closed) {
        tab.opener = null;
        tab.location.href = r.url;
      }
      setPaying({ id: r.id, url: r.url, method });
    } catch (e) {
      tab?.close();
      reportError(e);
    }
  };

  const copyText = async () => {
    if (!current) return;
    const text = current.sections.map((s) => `${s.heading ? `${s.heading.toUpperCase()}\n` : ''}${docliteToText(s.content)}`).join('\n\n') + (wmText ? `\n\n${wmText}` : '');
    try {
      await navigator.clipboard.writeText(text);
      toast('ok', 'Copied as plain text.');
    } catch {
      toast('danger', 'Your browser blocked clipboard access. Use the Text export instead.');
    }
  };

  const openChecks = current?.checks.filter((c) => !c.dismissed) ?? [];
  const flagged = new Set(openChecks.map((c) => c.sectionId));
  const wmText = wm?.enabled && !wm.removed ? wm.text : '';

  return (
    <section className="step" aria-labelledby="step4-title">
      <header className="step-head">
        <h2 id="step4-title">
          <span className="step-num">4</span> {copy.step4}
        </h2>
        <p className="lede">{copy.step4Intro}</p>
      </header>

      <div className="card options">
        <div className="options-grid">
          <div className="opt">
            <span className="field-label">Documents</span>
            <Segmented
              label="Documents"
              value={o.documents}
              onChange={(v) => setOpt({ documents: v })}
              options={[
                { value: 'resume', label: 'Résumé' },
                { value: 'cover_letter', label: 'Cover letter' },
                { value: 'both', label: 'Both' },
              ]}
            />
          </div>
          <label className="opt field">
            <span>Tone</span>
            <select value={o.tone} onChange={(e) => setOpt({ tone: e.target.value as GenerationOptions['tone'] })}>
              <option value="professional">Professional</option>
              <option value="warm">Warm</option>
              <option value="confident">Confident</option>
              <option value="straightforward">Straightforward</option>
              <option value="enthusiastic">Enthusiastic</option>
            </select>
          </label>
          <label className="opt field">
            <span>Résumé length</span>
            <select value={o.resumeLength} onChange={(e) => setOpt({ resumeLength: e.target.value as GenerationOptions['resumeLength'] })}>
              <option value="one_page">One page</option>
              <option value="two_pages">Up to two pages</option>
            </select>
          </label>
          <label className="opt field">
            <span>Cover letter length</span>
            <select value={o.letterLength} onChange={(e) => setOpt({ letterLength: e.target.value as GenerationOptions['letterLength'] })}>
              <option value="short">Short (about 200 words)</option>
              <option value="standard">Standard (about 300 words)</option>
              <option value="detailed">Detailed (about 400 words)</option>
            </select>
          </label>
          <div className="opt">
            <span className="field-label">Format style</span>
            <Segmented
              label="Format style"
              value={o.style}
              onChange={(v) => setOpt({ style: v })}
              options={[
                { value: 'classic', label: 'Classic' },
                { value: 'modern', label: 'Modern' },
                { value: 'compact', label: 'Compact' },
              ]}
            />
          </div>
          <div className="opt">
            <span className="field-label">Paper and spelling</span>
            <div className="row">
              <Segmented label="Paper" value={o.paper} onChange={(v) => setOpt({ paper: v })} options={[{ value: 'a4', label: 'A4' }, { value: 'letter', label: 'Letter' }]} />
              <Segmented label="Spelling" value={o.spelling} onChange={(v) => setOpt({ spelling: v })} options={[{ value: 'uk', label: 'UK' }, { value: 'us', label: 'US' }]} />
            </div>
          </div>
        </div>
        <Toggle id="opt-summary" checked={o.includeSummary} onChange={(v) => setOpt({ includeSummary: v })} label="Include a professional summary" description="Two or three tailored sentences at the top of the résumé." />
        <label className="field">
          <span>Extra instructions (optional)</span>
          <textarea rows={2} value={o.instructions} onChange={(e) => setOpt({ instructions: e.target.value })} placeholder="e.g. lead with my forklift licence; keep the cover letter friendly" />
        </label>
        <div className="row-between">
          <p className="muted small">RBR writes only from the items you approved in step 3. It will not invent qualifications, employers, dates or numbers.</p>
          <Button variant="primary" className="btn-lg" busy={generating} onClick={() => void generate()} disabled={!ws.profile} icon={<I.sparkle />}>
            {hasDocs ? 'Generate again' : 'Generate'}
          </Button>
        </div>
      </div>

      {!ws.profile && <Notice tone="warn">Refine your information in step 3 first.</Notice>}

      {generating && (
        <div className="processing" role="status">
          <BunnyLogo size={48} />
          <div>
            <p>Writing your {o.documents === 'both' ? 'résumé and cover letter' : o.documents === 'resume' ? 'résumé' : 'cover letter'}…</p>
            <p className="muted small">Only approved facts are used. RBR checks the result against your material when it comes back.</p>
          </div>
        </div>
      )}

      {!generating && !hasDocs && ws.profile && (
        <Empty icon={<BunnyLogo size={56} />} title="No documents yet">
          <p>Choose your options above and press Generate.</p>
        </Empty>
      )}

      {!generating && current && (
        <div className="review">
          <div className="review-tabs" role="tablist" aria-label="Documents">
            {(['resume', 'cover_letter'] as const).map((k) =>
              docs[k] ? (
                <button key={k} type="button" role="tab" aria-selected={currentKind === k} className={currentKind === k ? 'is-on' : ''} onClick={() => setTab(k)}>
                  {k === 'resume' ? 'Résumé' : 'Cover letter'}
                  {docs[k]!.checks.some((c) => !c.dismissed) && <span className="tab-dot" aria-label="has items to check" />}
                </button>
              ) : null,
            )}
          </div>

          <div className="review-grid">
            <div className="review-doc">
              <DocPreview doc={current} style={o.style} paper={o.paper} flagged={flagged} onEdit={editSection} onRegenerate={regenerate} busySection={busySection} watermark={wmText} />
            </div>
            <aside className="review-side stack">
              <div className="card">
                <h3 className="card-title">
                  <I.download /> Export
                </h3>
                <div className="export-grid">
                  {FORMATS.map(([f, label]) =>
                    isFree(f) ? (
                      <Button key={f} busy={exporting === f} onClick={() => void doExport(f)}>
                        {label}
                      </Button>
                    ) : (
                      <Button key={f} className="is-locked" onClick={() => askToUnlock(label)} icon={<I.lock />} aria-label={`${label}, unlocks with ${wm?.price ?? 'S$1'}`}>
                        {label}
                      </Button>
                    ),
                  )}
                  {locked ? (
                    <Button className="is-locked" onClick={() => askToUnlock('Copy')} icon={<I.lock />} aria-label={`Copy, unlocks with ${wm?.price ?? 'S$1'}`}>
                      Copy
                    </Button>
                  ) : (
                    <Button onClick={() => void copyText()} icon={<I.copy />}>
                      Copy
                    </Button>
                  )}
                </div>
                <p className="muted small">
                  Files are generated {session.features.browserDemo ? 'inside this browser tab' : 'on your RBR server'}. ATS-friendly layout, but no software can guarantee every applicant tracking system will parse it perfectly.
                </p>
                {wm?.enabled && (
                  <div className="wm-box" ref={wmBox}>
                    {wm.removed ? (
                      <p className="ok-text small">
                        <I.check /> Watermark removed and every format unlocked for this session. Thank you for supporting RBR!
                      </p>
                    ) : paying ? (
                      <>
                        <p className="small">
                          <span className="spinner" aria-hidden="true" />{' '}
                          {paying.method === 'grab' ? 'Finish paying in the Grab tab.' : 'Finish paying in the Stripe tab.'} This page unlocks by itself when the payment goes through.
                        </p>
                        <p className="small">
                          <a href={paying.url} target="_blank" rel="noopener noreferrer">
                            Reopen the payment page
                          </a>{' '}
                          ·{' '}
                          <button type="button" className="linkish" onClick={() => void checkPayment()}>
                            I've paid, check now
                          </button>{' '}
                          ·{' '}
                          <button type="button" className="linkish" onClick={() => setPaying(null)}>
                            Cancel
                          </button>
                        </p>
                      </>
                    ) : showQr && wm.methods.includes('qr') ? (
                      <div className="qr-pay">
                        <img className="qr-img" src={`${import.meta.env.BASE_URL}pay/grab-paynow-qr.svg`} width={196} height={196} alt={`QR code to pay ${wm.price} with GrabPay or PayNow`} />
                        <div className="qr-steps">
                          <ol className="small">
                            <li>
                              Open <strong>Grab</strong>, <strong>PayLah!</strong> or your bank's app (<strong>PayNow</strong>) and scan this code.
                            </li>
                            <li>
                              Type in <strong>{wm.price}</strong> as the amount and pay.{wm.qrPayee ? ` The payee shows as "${wm.qrPayee}".` : ''}
                            </li>
                            <li>
                              Come back here and press <strong>I've paid</strong>.
                            </li>
                          </ol>
                          <p className="muted small">
                            On this phone?{' '}
                            <a href={`${import.meta.env.BASE_URL}pay/grab-paynow-card.jpg`} download="RBR-pay-QR.jpg">
                              Save the QR
                            </a>
                            , then pick it from your gallery in the app's scanner.
                          </p>
                          <div className="row">
                            <Button onClick={() => void confirmQrPaid()} icon={<I.check />}>
                              I've paid {wm.price}
                            </Button>
                            <button type="button" className="linkish" onClick={() => setShowQr(false)}>
                              Cancel
                            </button>
                          </div>
                          <p className="muted small">QR payments go straight from your app to Grab, so this page can't see them: removing the line works on trust. Thank you for keeping it fair!</p>
                        </div>
                      </div>
                    ) : (
                      <>
                        <p className="small">
                          The free download is a PDF with a small "{wm.text}" line at the bottom. Pay {wm.price} to remove the line and unlock DOCX, Markdown, Text, JSON and Copy.
                        </p>
                        {wm.methods.length === 0 ? (
                          <p className="muted small">Payments are unavailable right now. Try again in a little while.</p>
                        ) : (
                          (() => {
                            const hasGrab = wm.methods.includes('grab');
                            const hasStripe = wm.methods.includes('stripe');
                            const hasQr = wm.methods.includes('qr');
                            return (
                              <>
                                <div className="row">
                                  {hasGrab && (
                                    <Button onClick={() => void startPayment('grab')} icon={<I.sparkle />}>
                                      Pay {wm.price} with GrabPay
                                    </Button>
                                  )}
                                  {hasQr && (
                                    <Button variant={hasGrab ? 'ghost' : undefined} onClick={() => setShowQr(true)} icon={hasGrab ? undefined : <I.sparkle />}>
                                      {hasGrab ? 'Scan a QR instead' : `Scan to pay ${wm.price}`}
                                    </Button>
                                  )}
                                  {hasStripe && (
                                    <Button variant={hasGrab || hasQr ? 'ghost' : undefined} onClick={() => void startPayment('stripe')} icon={hasGrab || hasQr ? undefined : <I.sparkle />}>
                                      {hasQr ? 'Pay by card' : hasGrab ? 'Card, PayNow and more' : `Pay ${wm.price}`}
                                    </Button>
                                  )}
                                </div>
                                {hasQr && !hasGrab && <p className="muted small">GrabPay, PayLah! or any banking app with PayNow.</p>}
                                {hasStripe && !hasGrab && !hasQr ? (
                                  <p className="muted small">
                                    Pay on Stripe's secure checkout, in a new tab: scan the PayNow QR with PayLah! or your bank's app, or use GrabPay or a card. This page unlocks by itself once the payment goes through. Your résumé never leaves this tab.
                                  </p>
                                ) : (hasGrab || hasStripe) && (
                                  <p className="muted small">
                                    {hasGrab ? "GrabPay is paid on Grab's own page" : "Cards are paid on Stripe's own page"}
                                    {hasStripe && hasGrab ? ", card and PayNow on Stripe's" : ''}, in a new tab. Your résumé never leaves this tab; the payment service only learns that a payment was made.
                                  </p>
                                )}
                              </>
                            );
                          })()
                        )}
                      </>
                    )}
                  </div>
                )}
                {session.features.projectStorage && (
                  <Button variant="ghost" onClick={() => openPanel('projects')} icon={<I.folder />}>
                    Save as a local project
                  </Button>
                )}
              </div>

              <div className="card">
                <h3 className="card-title">
                  <I.alert /> Check before sending {openChecks.length > 0 && <Badge tone="warn">{openChecks.length}</Badge>}
                </h3>
                {openChecks.length === 0 ? (
                  <p className="muted small">RBR found nothing it could not trace back to your material. Still read it all: you are the final check.</p>
                ) : (
                  <>
                    <p className="muted small">Names or numbers that do not appear in your material, the approved profile or the job advert, and approved items the AI left out. Fix or confirm each one.</p>
                    <ul className="checks">
                      {openChecks.map((c) => (
                        <li key={c.id}>
                          <button type="button" className="linkish" onClick={() => document.getElementById(`sec-${c.sectionId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })}>
                            “{c.text}”
                          </button>
                          <span className="muted small">{c.reason}</span>
                          <button
                            type="button"
                            className="linkish small"
                            onClick={() => update({ documents: { [current.kind]: { ...current, checks: current.checks.map((x) => (x.id === c.id ? { ...x, dismissed: true } : x)) } } })}
                          >
                            It is correct
                          </button>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </div>
              <p className="muted small">
                Generated with {current.provider === 'demo' ? 'the offline demo rules' : `${current.provider} · ${current.model}`} on {new Date(current.generatedAt).toLocaleString()}.
              </p>
            </aside>
          </div>
        </div>
      )}

      <footer className="step-foot">
        <Button variant="ghost" onClick={back} icon={<I.back />}>
          Back
        </Button>
      </footer>
    </section>
  );
}
