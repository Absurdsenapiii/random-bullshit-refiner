// Stage C: refinement and human review of the extracted profile.

import { useState } from 'react';
import { api } from '../api.ts';
import { useApp } from '../state.tsx';
import { Badge, Button, Empty, Notice } from '../ui.tsx';
import { I, BunnyLogo } from '../icons.tsx';
import { destinationSummary } from '../destination.ts';
import { PROFILE_SECTIONS } from '../../../shared/types.ts';
import type { CandidateProfile, ProfileEntry, ProfileSection, ReviewStatus } from '../../../shared/types.ts';

export const SECTION_LABELS: Record<ProfileSection, string> = {
  experience: 'Experience',
  volunteering: 'Volunteering',
  projects: 'Projects',
  education: 'Education',
  certifications: 'Certifications and licences',
  achievements: 'Achievements',
  skills: 'Skills',
  languages: 'Languages',
  interests: 'Interests',
};

function newId() {
  return `u${Math.random().toString(36).slice(2, 10)}`;
}

export function RefineStep({ next, back }: { next: () => void; back: () => void }) {
  const { ws, update, replace, withConsent, reportError, copy, flush, providers, openPanel, toast } = useApp();
  const [running, setRunning] = useState(false);
  const profile = ws.profile;
  const dest = destinationSummary(providers?.destination);
  const hasMaterial = !!ws.dumpText.trim() || ws.sources.some((s) => s.purpose === 'candidate' && s.included && s.status === 'ready');

  const run = async () => {
    if (profile && !window.confirm('Run refinement again? Your current review (approvals, edits and answers) will be replaced.')) return;
    setRunning(true);
    try {
      await flush();
      const r = await withConsent(() => api.refine());
      if (r) {
        replace(r);
        toast('ok', 'Refined. Review what RBR found below.');
      }
    } catch (e) {
      reportError(e);
    } finally {
      setRunning(false);
    }
  };

  const setProfile = (p: CandidateProfile) => update({ profile: p });

  return (
    <section className="step" aria-labelledby="step3-title">
      <header className="step-head">
        <h2 id="step3-title">
          <span className="step-num">3</span> {copy.step3}
        </h2>
        <p className="lede">{copy.step3Intro}</p>
      </header>

      <div className="card refine-bar">
        <div>
          <p className={`dest dest-${dest.tone}`}>
            {providers?.destination.scope === 'cloud' ? <I.cloud /> : <I.cpu />} {dest.text}
          </p>
          <p className="muted small">
            {providers?.settings.provider !== 'demo' ? `Model: ${providers?.settings.model || 'not chosen yet'}. ` : ''}
            <button type="button" className="linkish" onClick={() => openPanel('settings')}>
              Change provider
            </button>
          </p>
        </div>
        <Button variant="primary" className="btn-lg" busy={running} disabled={!hasMaterial} onClick={() => void run()} icon={<I.sparkle />}>
          {profile ? 'Refine again' : copy.refineButton}
        </Button>
      </div>
      {!hasMaterial && <Notice tone="warn">{copy.emptyDump}</Notice>}

      {running && (
        <div className="processing" role="status">
          <BunnyLogo size={48} />
          <div>
            <p>{copy.refining}</p>
            <p className="muted small">Local models can take a few minutes. Your work is safe if this fails; you can retry.</p>
          </div>
        </div>
      )}

      {!running && !profile && (
        <Empty icon={<BunnyLogo size={56} />} title={copy.nothingYet}>
          <p>When you refine, RBR lists every fact it found, quotes where it found it, and marks anything it could not verify. You approve, edit or reject each one.</p>
        </Empty>
      )}

      {!running && profile && <ProfileReview profile={profile} setProfile={setProfile} />}

      <footer className="step-foot">
        <Button variant="ghost" onClick={back} icon={<I.back />}>
          Back
        </Button>
        <Button variant="primary" onClick={next} disabled={!profile || !profile.entries.some((e) => e.status === 'approved')} icon={<I.arrow />}>
          Next: {copy.step4}
        </Button>
      </footer>
    </section>
  );
}

function ProfileReview({ profile, setProfile }: { profile: CandidateProfile; setProfile: (p: CandidateProfile) => void }) {
  const [adding, setAdding] = useState<ProfileSection | null>(null);
  const counts = { approved: 0, pending: 0, rejected: 0 } as Record<ReviewStatus, number>;
  for (const e of profile.entries) counts[e.status]++;
  const setEntry = (id: string, patch: Partial<ProfileEntry>) => setProfile({ ...profile, entries: profile.entries.map((e) => (e.id === id ? { ...e, ...patch } : e)) });
  const removeEntry = (id: string) => setProfile({ ...profile, entries: profile.entries.filter((e) => e.id !== id) });
  const approveVerified = () => setProfile({ ...profile, entries: profile.entries.map((e) => (e.status === 'pending' && e.verified && e.issues.length === 0 ? { ...e, status: 'approved' } : e)) });
  const flags = profile.flags.filter((f) => !f.dismissed);

  return (
    <div className="stack">
      <div className="card summary-bar">
        <div className="counts">
          <Badge tone="ok">{counts.approved} approved</Badge>
          <Badge tone="warn">{counts.pending} to review</Badge>
          <Badge>{counts.rejected} rejected</Badge>
        </div>
        <p className="muted small">Only approved items are used to write your documents. Items RBR could not trace back to your own words start unapproved.</p>
        <div className="row">
          <Button onClick={approveVerified} icon={<I.check />}>
            Approve everything found in my text
          </Button>
        </div>
      </div>

      {flags.length > 0 && (
        <div className="stack-sm">
          {flags.map((f) => (
            <Notice key={f.id} tone={f.kind === 'injection' || f.kind === 'sensitive' ? 'danger' : 'warn'}>
              <p>
                <strong>{f.kind === 'injection' ? 'Hidden instructions detected' : f.kind === 'sensitive' ? 'Sensitive information' : f.kind === 'unsupported' ? 'Unsupported claim' : f.kind === 'inconsistent' ? 'Inconsistency' : 'Needs clarifying'}:</strong> {f.text}
              </p>
              {f.suggestion && <p className="small">{f.suggestion}</p>}
              <button type="button" className="linkish small" onClick={() => setProfile({ ...profile, flags: profile.flags.map((x) => (x.id === f.id ? { ...x, dismissed: true } : x)) })}>
                Dismiss
              </button>
            </Notice>
          ))}
        </div>
      )}

      <div className="card">
        <label className="field-label" htmlFor="headline">
          One-line summary of you (used as a starting point, never shown unedited)
        </label>
        <input id="headline" value={profile.headline} onChange={(e) => setProfile({ ...profile, headline: e.target.value })} />
        {(profile.target.title || profile.target.company) && (
          <p className="muted small">
            Target: <strong>{profile.target.title || 'role'}</strong>
            {profile.target.company && <> at {profile.target.company}</>}
            {profile.target.summary && <> · {profile.target.summary}</>}
          </p>
        )}
      </div>

      <Chronology profile={profile} />

      {PROFILE_SECTIONS.map((section) => {
        const items = profile.entries.filter((e) => e.section === section);
        if (!items.length && adding !== section) return null;
        const compact = section === 'skills' || section === 'languages' || section === 'interests';
        return (
          <div key={section} className="card">
            <div className="row-between">
              <h3 className="card-title">{SECTION_LABELS[section]}</h3>
              <Button variant="ghost" onClick={() => setAdding(section)} icon={<I.plus />}>
                Add
              </Button>
            </div>
            <div className={compact ? 'chip-grid' : 'stack-sm'}>
              {items.map((e) => (compact ? <SkillChip key={e.id} entry={e} onChange={(p) => setEntry(e.id, p)} onRemove={() => removeEntry(e.id)} /> : <EntryCard key={e.id} entry={e} onChange={(p) => setEntry(e.id, p)} onRemove={() => removeEntry(e.id)} />))}
            </div>
            {adding === section && (
              <EntryEditor
                entry={{ id: newId(), section, title: '', organization: '', location: '', start: '', end: '', details: [], category: '', origin: 'user', evidence: '', verified: true, status: 'approved', issues: [] }}
                onSave={(e) => {
                  setProfile({ ...profile, entries: [...profile.entries, e] });
                  setAdding(null);
                }}
                onCancel={() => setAdding(null)}
              />
            )}
          </div>
        );
      })}
      <div className="card">
        <h3 className="card-title">Add something RBR missed</h3>
        <div className="chips">
          {PROFILE_SECTIONS.map((s) => (
            <button key={s} type="button" className="chip" onClick={() => setAdding(s)}>
              + {SECTION_LABELS[s]}
            </button>
          ))}
        </div>
      </div>

      {profile.requirements.length > 0 && <Requirements profile={profile} />}

      {profile.questions.length > 0 && (
        <div className="card">
          <h3 className="card-title">Questions that would strengthen your application</h3>
          <p className="muted small">Answer any you can. Your answers are treated as facts you stated. Leave the rest blank; RBR will leave those details out rather than guess.</p>
          <div className="stack-sm">
            {profile.questions.map((q) => (
              <label key={q.id} className="field">
                <span>
                  {q.question} {q.reason && <small className="muted">({q.reason})</small>}
                </span>
                <textarea rows={2} value={q.answer} onChange={(e) => setProfile({ ...profile, questions: profile.questions.map((x) => (x.id === q.id ? { ...x, answer: e.target.value } : x)) })} />
              </label>
            ))}
          </div>
        </div>
      )}

      {profile.suggestions.length > 0 && (
        <div className="card">
          <h3 className="card-title">
            <I.sparkle /> AI framing suggestions
          </h3>
          <p className="muted small">Advice on presenting your facts, not new facts. Accepted suggestions guide the writing.</p>
          <ul className="suggestions">
            {profile.suggestions.map((s) => (
              <li key={s.id} className={`status-${s.status}`}>
                <span>{s.text}</span>
                <StatusButtons status={s.status} onChange={(st) => setProfile({ ...profile, suggestions: profile.suggestions.map((x) => (x.id === s.id ? { ...x, status: st } : x)) })} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function StatusButtons({ status, onChange }: { status: ReviewStatus; onChange: (s: ReviewStatus) => void }) {
  return (
    <div className="status-buttons" role="group" aria-label="Review">
      <button type="button" className={`sb sb-ok ${status === 'approved' ? 'is-on' : ''}`} aria-pressed={status === 'approved'} onClick={() => onChange(status === 'approved' ? 'pending' : 'approved')} title="Approve">
        <I.check /> <span>Approve</span>
      </button>
      <button type="button" className={`sb sb-no ${status === 'rejected' ? 'is-on' : ''}`} aria-pressed={status === 'rejected'} onClick={() => onChange(status === 'rejected' ? 'pending' : 'rejected')} title="Reject">
        <I.x /> <span>Reject</span>
      </button>
    </div>
  );
}

function OriginBadges({ entry }: { entry: ProfileEntry }) {
  return (
    <>
      {entry.origin === 'user' ? <Badge tone="info">Added by you</Badge> : entry.origin === 'inferred' ? <Badge tone="accent">AI suggestion</Badge> : <Badge>From your material</Badge>}
      {entry.origin !== 'user' && (entry.verified ? <Badge tone="ok">Evidence found</Badge> : <Badge tone="warn">Evidence not found</Badge>)}
    </>
  );
}

function EntryCard({ entry, onChange, onRemove }: { entry: ProfileEntry; onChange: (p: Partial<ProfileEntry>) => void; onRemove: () => void }) {
  const [editing, setEditing] = useState(false);
  const [showEvidence, setShowEvidence] = useState(false);
  if (editing) return <EntryEditor entry={entry} onSave={(e) => (onChange(e), setEditing(false))} onCancel={() => setEditing(false)} />;
  const dates = [entry.start, entry.end].filter(Boolean).join(' to ');
  return (
    <article className={`entry status-${entry.status}`}>
      <div className="entry-main">
        <div className="entry-title">
          <strong>{entry.title}</strong>
          {entry.organization && <span>, {entry.organization}</span>}
        </div>
        {(dates || entry.location) && <div className="muted small">{[dates, entry.location].filter(Boolean).join(' | ')}</div>}
        {entry.details.length > 0 && (
          <ul className="entry-details">
            {entry.details.map((d, i) => (
              <li key={i}>{d}</li>
            ))}
          </ul>
        )}
        <div className="badges">
          <OriginBadges entry={entry} />
          {entry.evidence && (
            <button type="button" className="linkish small" onClick={() => setShowEvidence(!showEvidence)} aria-expanded={showEvidence}>
              {showEvidence ? 'Hide source' : 'Show source'}
            </button>
          )}
        </div>
        {showEvidence && <blockquote className="evidence">“{entry.evidence}”</blockquote>}
        {entry.issues.length > 0 && (
          <ul className="issues">
            {entry.issues.map((i) => (
              <li key={i}>
                <I.alert /> {i}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="entry-side">
        <StatusButtons status={entry.status} onChange={(status) => onChange({ status })} />
        <div className="row">
          <Button variant="ghost" onClick={() => setEditing(true)} icon={<I.edit />}>
            Edit
          </Button>
          <Button variant="danger-ghost" onClick={onRemove} aria-label="Delete item" icon={<I.trash />} />
        </div>
      </div>
    </article>
  );
}

function SkillChip({ entry, onChange, onRemove }: { entry: ProfileEntry; onChange: (p: Partial<ProfileEntry>) => void; onRemove: () => void }) {
  const next: Record<ReviewStatus, ReviewStatus> = { pending: 'approved', approved: 'rejected', rejected: 'pending' };
  const label = entry.status === 'approved' ? 'approved' : entry.status === 'rejected' ? 'rejected' : 'needs review';
  return (
    <span className={`skill status-${entry.status} ${entry.origin === 'inferred' ? 'is-inferred' : ''}`} title={entry.evidence ? `Source: “${entry.evidence}”${entry.issues.length ? `\n${entry.issues.join('\n')}` : ''}` : undefined}>
      <button type="button" onClick={() => onChange({ status: next[entry.status] })} aria-label={`${entry.title}: ${label}. Click to change.`}>
        {entry.status === 'approved' ? <I.check /> : entry.status === 'rejected' ? <I.x /> : <span className="dot" />}
        {entry.title}
        {entry.origin === 'inferred' && <em> (suggested)</em>}
        {!entry.verified && entry.origin !== 'user' && <em> (unverified)</em>}
      </button>
      <button type="button" className="skill-x" onClick={onRemove} aria-label={`Delete ${entry.title}`}>
        <I.x />
      </button>
    </span>
  );
}

function EntryEditor({ entry, onSave, onCancel }: { entry: ProfileEntry; onSave: (e: ProfileEntry) => void; onCancel: () => void }) {
  const [e, setE] = useState(entry);
  const [details, setDetails] = useState(entry.details.join('\n'));
  const compact = e.section === 'skills' || e.section === 'languages' || e.section === 'interests';
  const save = () => {
    if (!e.title.trim()) return;
    onSave({ ...e, title: e.title.trim(), details: details.split('\n').map((d) => d.trim()).filter(Boolean), origin: 'user', verified: true, issues: [], status: 'approved' });
  };
  return (
    <div className="entry-editor">
      <div className="fields fields-2">
        <label className="field">
          <span>{compact ? 'Name' : e.section === 'education' ? 'Qualification' : 'Title'}</span>
          <input value={e.title} onChange={(x) => setE({ ...e, title: x.target.value })} autoFocus />
        </label>
        {!compact && (
          <>
            <label className="field">
              <span>{e.section === 'education' ? 'Institution' : 'Organisation'}</span>
              <input value={e.organization} onChange={(x) => setE({ ...e, organization: x.target.value })} />
            </label>
            <label className="field">
              <span>Start</span>
              <input value={e.start} onChange={(x) => setE({ ...e, start: x.target.value })} placeholder="e.g. Mar 2022" />
            </label>
            <label className="field">
              <span>End</span>
              <input value={e.end} onChange={(x) => setE({ ...e, end: x.target.value })} placeholder="e.g. Present" />
            </label>
            <label className="field">
              <span>Location</span>
              <input value={e.location} onChange={(x) => setE({ ...e, location: x.target.value })} />
            </label>
          </>
        )}
        {e.section === 'skills' && (
          <label className="field">
            <span>Category</span>
            <select value={e.category} onChange={(x) => setE({ ...e, category: x.target.value })}>
              <option value="">Other</option>
              <option value="technical">Technical</option>
              <option value="tools">Tools</option>
              <option value="soft">Strengths</option>
              <option value="domain">Industry</option>
            </select>
          </label>
        )}
      </div>
      {!compact && (
        <label className="field">
          <span>Details (one fact per line, only true ones)</span>
          <textarea rows={5} value={details} onChange={(x) => setDetails(x.target.value)} />
        </label>
      )}
      <p className="muted small">Saving marks this item as stated by you and approves it.</p>
      <div className="row-end">
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button variant="primary" onClick={save} disabled={!e.title.trim()} icon={<I.check />}>
          Save
        </Button>
      </div>
    </div>
  );
}

function yearOf(s: string): number {
  if (/present|current|now/i.test(s)) return 9999;
  const m = /(19|20)\d{2}/.exec(s);
  return m ? Number(m[0]) : 0;
}

function Chronology({ profile }: { profile: CandidateProfile }) {
  const items = profile.entries
    .filter((e) => ['experience', 'education', 'volunteering'].includes(e.section) && e.status !== 'rejected')
    .map((e) => ({ e, end: yearOf(e.end || e.start), start: yearOf(e.start) }))
    .sort((a, b) => b.end - a.end || b.start - a.start);
  if (items.length < 2) return null;
  return (
    <div className="card">
      <h3 className="card-title">Chronology</h3>
      <ol className="timeline">
        {items.map(({ e }) => (
          <li key={e.id} className={`tl-${e.section}`}>
            <span className="tl-when">{[e.start, e.end].filter(Boolean).join(' to ') || 'Dates unknown'}</span>
            <span className="tl-what">
              {e.title}
              {e.organization && `, ${e.organization}`}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function Requirements({ profile }: { profile: CandidateProfile }) {
  const titleOf = (id: string) => profile.entries.find((e) => e.id === id)?.title;
  return (
    <div className="card">
      <h3 className="card-title">How you match the role</h3>
      <ul className="reqs">
        {profile.requirements.map((r) => (
          <li key={r.id}>
            <Badge tone={r.match === 'strong' ? 'ok' : r.match === 'partial' ? 'warn' : 'danger'}>{r.match === 'strong' ? 'Strong match' : r.match === 'partial' ? 'Partial' : 'Gap'}</Badge>
            <div>
              <p>
                {r.text} {r.importance !== 'unknown' && <small className="muted">({r.importance})</small>}
              </p>
              {r.matchedBy.length > 0 && <p className="muted small">Matched by: {r.matchedBy.map(titleOf).filter(Boolean).join(', ')}</p>}
              {r.note && <p className="muted small">{r.note}</p>}
            </div>
          </li>
        ))}
      </ul>
      <p className="muted small">Gaps are left out of your documents rather than covered up. If you do have the experience, add it above.</p>
    </div>
  );
}
