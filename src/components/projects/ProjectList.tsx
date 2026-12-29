import { useState } from 'react';
import { RECOMMENDATION_LABEL, type MondayState, type ProjectSummary } from '../../../shared/projects';

export const gbp = (n: number) => `£${Math.round(n).toLocaleString('en-GB')}`;
export const ukDay = (d: string) => new Date(d.length === 10 ? `${d}T12:00:00` : d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const ukTime = (d: string) => new Date(d).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const TONE = { bid: 'good', budget: 'warn', 'need-info': 'warn', decline: 'bad' } as const;

export function ReviewPill({ review }: { review: NonNullable<ProjectSummary['review']> }) {
  return <span className={`pill ${TONE[review.recommendation]}`}>{RECOMMENDATION_LABEL[review.recommendation]}{review.score != null ? ` · ${Math.round(review.score)}` : ''}</span>;
}
const healthTone = (h: string) => (/on track/i.test(h) ? 'good' : /delayed/i.test(h) ? 'bad' : 'warn');

export function ProjectList({ projects, enquiries, monday, error, busy, onRefresh, onOpen }: {
  projects: ProjectSummary[] | null; enquiries: boolean; monday: MondayState | null; error: string; busy: boolean;
  onRefresh: () => void; onOpen: (id: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [only, setOnly] = useState<'all' | 'reviewed' | 'waiting'>('all');
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = (projects ?? [])
    .filter((p) => only === 'all' || (only === 'reviewed') === p.reviewCount > 0)
    .filter((p) => words.every((w) => `${p.title} ${p.client} ${p.address} ${p.type} ${p.stage}`.toLowerCase().includes(w)));

  return (
    <main className="admin wide projects">
      <section className="card">
        <div className="project-tools">
          <input type="search" aria-label="Search" placeholder="Search name, address or stage" value={query} onChange={(e) => setQuery(e.target.value)} />
          {enquiries && (
            <select aria-label="Reviews" value={only} onChange={(e) => setOnly(e.target.value as typeof only)}>
              <option value="all">All enquiries</option><option value="reviewed">Reviewed</option><option value="waiting">Not reviewed yet</option>
            </select>
          )}
          <button className="link" disabled={busy} onClick={onRefresh}>{busy ? 'Updating…' : 'Update from Monday'}</button>
        </div>
        {error && <p className="warn">{error}</p>}
        {monday && !monday.configured && <p className="warn">Monday isn't connected yet: MONDAY_API_TOKEN is not set on the server.</p>}
        {monday?.error && <p className="warn">{monday.error} {monday.syncedAt ? `Showing the copy from ${ukTime(monday.syncedAt)}.` : ''}</p>}
        {monday?.syncedAt && !monday.error && <p className="muted small">Updated from Monday {ukTime(monday.syncedAt)}. Change stages, values and dates there.</p>}
        {projects === null ? (!error && <p className="muted">Loading…</p>) : !shown.length ? <p className="muted">{projects.length ? 'Nothing matches.' : 'Nothing here yet.'}</p> : (
          <ul className="project-list">
            {shown.map((p) => (
              <li key={p.mondayIds.at(-1) ?? p.id}>
                <button onClick={() => onOpen(p.id)}>
                  <span className="p-main">
                    <b>{p.title}</b>
                    <span className="muted small">{[p.client !== p.title && p.client, p.address !== p.title && p.address].filter(Boolean).join(' · ')}</span>
                  </span>
                  <span className="p-type small">{p.type || p.market || '–'}</span>
                  <span className="p-stage small">
                    {p.stage || 'New'}
                    {p.health && <span className={`pill ${healthTone(p.health)}`}>{p.health}</span>}
                    {p.blocker && <span className="pill bad">Blocked: {p.blocker}</span>}
                  </span>
                  <span className="p-value">{p.value ? gbp(p.value) : '–'}{p.value && p.estimated ? <span className="muted small"> est.</span> : null}</span>
                  <span className="p-next small">
                    {p.review && <ReviewPill review={p.review} />}
                    {p.deadline && p.phase === 'enquiry' && <span>Due {ukDay(p.deadline)}</span>}
                    {p.next ? <span>{p.next}</span> : enquiries && p.received && !p.review ? <span className="muted">Received {ukDay(p.received)}</span> : null}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
