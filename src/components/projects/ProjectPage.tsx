import { useEffect, useState } from 'react';
import { CRITERIA, CRITERION_LABEL, type Finding, type ProjectDetail, type ProjectSummary, type Review } from '../../../shared/projects';
import { getPipelineProject, linkToMonday } from '../../projectsApi';
import { gbp, ReviewPill, ukDay } from './ProjectList';

/** One job: the brief from Monday, then what the agents reported. */
export function ProjectPage({ id, all, onBack, onLinked }: { id: string; all: ProjectSummary[]; onBack: () => void; onLinked: (id: string) => void }) {
  const [p, setP] = useState<ProjectDetail | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { getPipelineProject(id).then(setP).catch((e) => setError((e as Error).message)); }, [id]);

  const facts: [string, string][] = !p ? [] : ([
    ['Stage', p.stage], ['Type', p.type], ['Client', p.client], ['Address', p.address],
    ['Value', p.value ? `${gbp(p.value)}${p.estimated ? ' (estimate)' : ''}` : ''], ['Received', p.received ? ukDay(p.received) : ''],
    ['Deadline', p.deadline ? ukDay(p.deadline) : ''], ['Next', p.next], ['Health', p.health ?? ''], ['Blocked by', p.blocker ?? ''],
  ] as [string, string][]).filter(([, v]) => v);

  return (
    <main className="admin wide projects">
      <p><button className="link" onClick={onBack}>← Back to the list</button></p>
      {error && <p className="warn">{error}</p>}
      {!p ? (!error && <p className="muted">Loading…</p>) : <>
        <section className="card">
          <div className="card-head">
            <h2>{p.title}</h2>
            {p.mondayUrl && <a className="link" href={p.mondayUrl} target="_blank" rel="noreferrer">Open in Monday</a>}
          </div>
          <div className="facts">{facts.map(([k, v]) => <span key={k}><b>{k}</b>{v}</span>)}</div>
          {!p.mondayIds.length && <LinkToMonday id={p.id} all={all} onLinked={onLinked} />}
        </section>
        {!p.reviews.length && <section className="card"><p className="muted">No agent has reviewed this yet.</p></section>}
        {p.reviews[0] && <ReviewCard review={p.reviews[0]} />}
        {p.reviews.length > 1 && <h3>Earlier reviews</h3>}
        {p.reviews.slice(1).map((r) => (
          <details key={r.id} className="earlier"><summary>{ukDay(r.at)} <ReviewPill review={{ ...r, replyInDrafts: false }} /></summary><ReviewCard review={r} /></details>
        ))}
      </>}
    </main>
  );
}

function LinkToMonday({ id, all, onLinked }: { id: string; all: ProjectSummary[]; onLinked: (id: string) => void }) {
  const [pick, setPick] = useState('');
  const [error, setError] = useState('');
  const options = all.filter((p) => p.mondayIds.length && p.phase !== 'closed').sort((a, b) => a.title.localeCompare(b.title));
  const link = async () => {
    setError('');
    try { onLinked((await linkToMonday(id, pick)).id); } catch (e) { setError((e as Error).message); }
  };
  return (
    <div className="link-monday">
      <label>Already on Monday? Choose it, so it shows once
        <select value={pick} onChange={(e) => setPick(e.target.value)}>
          <option value="">Choose a project…</option>
          {options.map((p) => <option key={p.mondayIds.at(-1)} value={p.id}>{p.title}{p.stage ? ` (${p.stage})` : ''}</option>)}
        </select>
      </label>
      {pick && <button className="primary small-btn" onClick={link}>Link</button>}
      {error && <p className="warn">{error}</p>}
    </div>
  );
}

function Findings({ title, items }: { title: string; items: Finding[] }) {
  if (!items.length) return null;
  return <><h3>{title}</h3><ul className="findings">{items.map((f, i) => <li key={i}>{f.text}{f.source && <span className="muted small"> ({f.source})</span>}</li>)}</ul></>;
}

function ReviewCard({ review: r }: { review: Review }) {
  const [copied, setCopied] = useState('');
  const copy = () => navigator.clipboard.writeText(r.reply!.text).then(() => setCopied('Copied'), () => setCopied("Couldn't copy. Select the text instead."));
  const plain = (list: string[]) => list.map((text) => ({ text }));
  return (
    <section className="card review">
      <div className="card-head"><h2>Enquiry review</h2><ReviewPill review={{ ...r, replyInDrafts: false }} /></div>
      <p className="review-summary">{r.summary}</p>
      <p className="muted small">{r.by}, {ukDay(r.at)}</p>
      {r.scores && Object.keys(r.scores).length > 0 && (
        <table className="lines scores"><tbody>
          {CRITERIA.filter((c) => r.scores![c]).map((c) => <tr key={c}><td>{CRITERION_LABEL[c]}</td><td><b>{r.scores![c]!.score}</b>/5</td><td>{r.scores![c]!.reason}</td></tr>)}
        </tbody></table>
      )}
      <Findings title="Missing information" items={r.gaps} />
      <Findings title="Questions for the client" items={plain(r.questions)} />
      {r.reply && <>
        <h3>Suggested reply</h3>
        <p className="muted small">
          {r.reply.to && <>To {r.reply.to}. </>}{r.reply.subject && <>Subject: {r.reply.subject}. </>}
          {r.reply.savedInDrafts ? 'Saved in your Outlook drafts, not sent.' : 'Not saved in Outlook, not sent.'}
        </p>
        <div className="note-text reply">{r.reply.text}</div>
        <p><button className="link" onClick={copy}>Copy reply</button> <span className="muted small" role="status">{copied}</span></p>
      </>}
      <Findings title="Key dates" items={r.keyDates} />
      <Findings title="Risks" items={r.risks} />
      <Findings title="Scope" items={r.scope} />
      <Findings title="Quantities" items={r.quantities} />
      <Findings title="Assumptions" items={plain(r.assumptions)} />
      <Findings title="Files not read" items={plain(r.notRead)} />
    </section>
  );
}
