import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api';
import { companyAlerts, DEFAULT_RULES, STAGES, type CompanyRecords, type ProjectFacts, type Tech } from '../../../shared/mcs';
import { createProject, getCompany, listProjects, type ProjectSummary } from '../../complianceApi';
import type { SavedQuoteSummary } from '../../quoteStore';
import { CompanyRecordsView } from './CompanyRecords';
import { ProjectFile } from './ProjectFile';

type View = 'jobs' | 'readiness' | 'company';
const stageLabel = (id: string) => STAGES.find((s) => s.id === id)?.short ?? id;
const techLabel = (t: Tech[]) => t.map((x) => (x === 'pv' ? 'Solar PV' : 'Battery')).join(' + ');

/** MCS compliance: every job's file, the company registers, and how ready we are for an assessment. */
export function Compliance({ isAdmin, me }: { isAdmin: boolean; me: string }) {
  const [view, setView] = useState<View>('jobs');
  // ?job=… opens that job file (links from AI assistants)
  const [openId, setOpenId] = useState<string | null>(() => new URLSearchParams(window.location.search).get('job'));
  useEffect(() => { if (window.location.search) window.history.replaceState(null, '', window.location.pathname); }, []);
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [company, setCompany] = useState<CompanyRecords | null>(null);
  const [error, setError] = useState('');

  const load = async () => {
    try {
      const [p, c] = await Promise.all([listProjects(), getCompany()]);
      setProjects(p);
      setCompany(c);
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  };
  useEffect(() => { load(); }, []);

  if (openId) {
    return <ProjectFile id={openId} rules={company?.rules ?? DEFAULT_RULES} isAdmin={isAdmin} me={me} onBack={() => { setOpenId(null); load(); }} />;
  }

  return (
    <main className="admin wide">
      <div className="seg subnav">
        <button className={view === 'jobs' ? 'on' : ''} onClick={() => setView('jobs')}>Job files</button>
        <button className={view === 'readiness' ? 'on' : ''} onClick={() => setView('readiness')}>Assessment readiness</button>
        <button className={view === 'company' ? 'on' : ''} onClick={() => setView('company')}>Company records</button>
      </div>
      {error && <p className="warn">{error}</p>}
      {view === 'jobs' && <Jobs projects={projects} onOpen={setOpenId} onCreated={(id) => setOpenId(id)} />}
      {view === 'readiness' && <Readiness projects={projects} company={company} onOpen={setOpenId} onGo={setView} />}
      {view === 'company' && company && <CompanyRecordsView company={company} isAdmin={isAdmin} onChange={setCompany} />}
    </main>
  );
}

function Jobs({ projects, onOpen, onCreated }: { projects: ProjectSummary[] | null; onOpen: (id: string) => void; onCreated: (id: string) => void }) {
  const [filter, setFilter] = useState('');
  const [show, setShow] = useState<'open' | 'closed' | 'all'>('open');
  const [adding, setAdding] = useState(false);
  const f = filter.trim().toLowerCase();
  const shown = (projects ?? []).filter((p) => (show === 'all' || (show === 'open' ? !p.closedAt : !!p.closedAt))
    && (!f || [p.facts.title, p.facts.client, p.facts.address, p.facts.postcode, p.facts.reference].some((s) => s?.toLowerCase().includes(f))));

  return (
    <>
      {adding ? <NewJob onCancel={() => setAdding(false)} onCreated={onCreated} /> : <button className="add" onClick={() => setAdding(true)}>+ New job file</button>}
      <section className="card">
        <div className="card-head"><h2>Job files</h2></div>
        <p className="muted small">
          One file per installation. Work down the checklist as the job progresses: each item says what MCS needs and what proof to keep.
          Assessors pick jobs from this list, so a job is only finished when its file is complete.
        </p>
        <div className="grid">
          <label className="span2">Search<input value={filter} placeholder="Client, address, postcode, reference…" onChange={(e) => setFilter(e.target.value)} /></label>
          <label>Show
            <select value={show} onChange={(e) => setShow(e.target.value as typeof show)}>
              <option value="open">Open jobs</option><option value="closed">Closed jobs</option><option value="all">All</option>
            </select>
          </label>
        </div>
        {projects === null ? <p className="muted">Loading…</p> : !shown.length ? <p className="muted">No jobs here yet.</p> : (
          <div className="scroll-x">
            <table className="lines jobs">
              <thead><tr><th>Job</th><th>System</th><th>Stage</th><th className="n">Done</th><th>Next deadline</th><th>Issues</th></tr></thead>
              <tbody>
                {shown.map((p) => {
                  const next = p.status.deadlines.filter((d) => !d.done).sort((a, b) => a.due.localeCompare(b.due))[0];
                  const bad = p.status.flags.filter((x) => x.level === 'bad').length;
                  const warn = p.status.flags.length - bad;
                  return (
                    <tr key={p.id} className="clickable" onClick={() => onOpen(p.id)}>
                      <td><button type="button" className="link strong">{p.facts.title || p.facts.address || 'Untitled job'}</button>
                        <div className="muted small">{[p.facts.client, p.facts.postcode, p.facts.reference].filter(Boolean).join(' · ')}</div></td>
                      <td className="small">{techLabel(p.facts.tech)}{p.facts.pvKwp ? ` · ${p.facts.pvKwp} kWp` : ''}{p.facts.batteryKwh ? ` · ${p.facts.batteryKwh} kWh` : ''}</td>
                      <td>{p.closedAt ? <span className="pill good">Closed</span> : stageLabel(p.status.stage)}</td>
                      <td className="n">{p.status.done}/{p.status.total}</td>
                      <td className="small">{next ? <span className={next.state === 'overdue' ? 'bad' : next.state === 'soon' ? 'warn-text' : ''}>{next.label}: {next.due}</span> : <span className="muted">–</span>}</td>
                      <td>{bad > 0 && <span className="pill bad">{bad} red</span>} {warn > 0 && <span className="pill warn">{warn}</span>}{!bad && !warn && <span className="muted small">None</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

function NewJob({ onCancel, onCreated }: { onCancel: () => void; onCreated: (id: string) => void }) {
  const [facts, setFacts] = useState<Partial<ProjectFacts>>({ tech: ['pv'], customer: 'domestic', phase: 1, title: '', client: '', address: '', postcode: '', reference: '' });
  const [quotes, setQuotes] = useState<SavedQuoteSummary[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { api<SavedQuoteSummary[]>('/api/quotes').then((q) => setQuotes(q.filter((x) => x.kind !== 'ev' && x.kind !== 'ev-commercial'))).catch(() => {}); }, []);
  const set = (patch: Partial<ProjectFacts>) => setFacts((f) => ({ ...f, ...patch }));
  const toggleTech = (t: Tech) => {
    const has = facts.tech!.includes(t);
    const tech = has ? facts.tech!.filter((x) => x !== t) : [...facts.tech!, t].sort((a) => (a === 'pv' ? -1 : 1));
    if (tech.length) set({ tech });
  };
  const fromQuote = (id: string) => {
    const q = quotes.find((x) => x.id === id);
    if (!q) return set({ quoteId: undefined });
    set({ quoteId: q.id, title: q.title, client: q.client, reference: q.reference, customer: q.kind === 'commercial' || q.kind === 'developer' ? 'commercial' : 'domestic' });
  };
  const create = async () => {
    setBusy(true);
    try {
      const p = await createProject(facts);
      onCreated(p.id);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <section className="card">
      <div className="card-head"><h2>New job file</h2><button className="link" onClick={onCancel}>Cancel</button></div>
      <div className="grid">
        {quotes.length > 0 && (
          <label className="span2">From a saved quote (optional)
            <select value={facts.quoteId ?? ''} onChange={(e) => fromQuote(e.target.value)}>
              <option value="">–</option>
              {quotes.map((q) => <option key={q.id} value={q.id}>{[q.reference, q.title, q.client].filter(Boolean).join(' · ')}</option>)}
            </select>
          </label>
        )}
        <label className="span2">Job name<input value={facts.title} placeholder="e.g. 12 Example Road solar + battery" onChange={(e) => set({ title: e.target.value })} /></label>
        <label>Client<input value={facts.client} onChange={(e) => set({ client: e.target.value })} /></label>
        <label>Quote reference<input value={facts.reference} onChange={(e) => set({ reference: e.target.value })} /></label>
        <label className="span2">Installation address<input value={facts.address} onChange={(e) => set({ address: e.target.value })} /></label>
        <label>Postcode<input value={facts.postcode} onChange={(e) => set({ postcode: e.target.value.toUpperCase() })} /></label>
        <label>Customer
          <select value={facts.customer} onChange={(e) => set({ customer: e.target.value as ProjectFacts['customer'] })}>
            <option value="domestic">Domestic (consumer)</option><option value="commercial">Business</option>
          </select>
        </label>
      </div>
      <div className="chips">
        <label className="toggle"><input type="checkbox" checked={facts.tech!.includes('pv')} onChange={() => toggleTech('pv')} />Solar PV</label>
        <label className="toggle"><input type="checkbox" checked={facts.tech!.includes('battery')} onChange={() => toggleTech('battery')} />Battery storage</label>
      </div>
      {error && <p className="warn">{error}</p>}
      <div className="save-bar"><button className="primary" disabled={busy} onClick={create}>{busy ? 'Creating…' : 'Create job file'}</button></div>
    </section>
  );
}

function Readiness({ projects, company, onOpen, onGo }: {
  projects: ProjectSummary[] | null; company: CompanyRecords | null; onOpen: (id: string) => void; onGo: (v: View) => void;
}) {
  const alerts = useMemo(() => (company ? companyAlerts(company) : []), [company]);
  if (!projects || !company) return <p className="muted">Loading…</p>;
  const open = projects.filter((p) => !p.closedAt);
  const flags = projects.flatMap((p) => p.status.flags.map((f) => ({ p, f })));
  const red = flags.filter((x) => x.f.level === 'bad');
  const overdue = projects.flatMap((p) => p.status.deadlines.filter((d) => d.state === 'overdue')).length;
  const upcoming = projects.flatMap((p) => p.status.deadlines.filter((d) => !d.done).map((d) => ({ p, d }))).sort((a, b) => a.d.due.localeCompare(b.d.due)).slice(0, 12);
  const finished = projects.filter((p) => p.facts.dates.commissioned);
  const ready = finished.filter((p) => p.status.auditReady);
  const companyRed = alerts.filter((a) => a.level === 'bad');
  const cert = company.certification;

  return (
    <>
      <section className="card">
        <div className="card-head"><h2>Assessment readiness</h2></div>
        <p className="muted small">
          {cert.nextAssessment ? `Next assessment: ${cert.nextAssessment}. ` : 'Add the next assessment date in Company records. '}
          The assessor looks at the business (people, procedures, complaints, calibration) and samples installed jobs
          {cert.assessmentFrequency === 'enhanced' ? ' (at least five per technology on enhanced frequency)' : cert.assessmentFrequency === 'standard' ? ' (at least one per technology on standard frequency)' : ''}.
          Everything below should be green before they arrive.
        </p>
        <div className="kpis four">
          <div><b>{open.length}</b><span>Open jobs</span></div>
          <div><b className={ready.length < finished.length ? 'warn-text' : ''}>{ready.length}/{finished.length}</b><span>Installed jobs with a complete file</span></div>
          <div><b className={overdue ? 'bad' : ''}>{overdue}</b><span>Overdue registrations / notifications</span></div>
          <div><b className={red.length + companyRed.length ? 'bad' : ''}>{red.length + companyRed.length}</b><span>Red flags</span></div>
        </div>
      </section>

      <section className="card">
        <div className="card-head"><h2>Business records</h2><button className="link" onClick={() => onGo('company')}>Open company records</button></div>
        {!alerts.length ? <p className="good-text">Nothing expired, due or missing.</p> : (
          <ul className="flags">{alerts.map((a, i) => <li key={i} className={a.level}>{a.text}</li>)}</ul>
        )}
      </section>

      <section className="card">
        <h2>Deadlines coming up</h2>
        {!upcoming.length ? <p className="muted">None. Deadlines start once a job's commissioning date is entered.</p> : (
          <table className="lines">
            <tbody>{upcoming.map(({ p, d }) => (
              <tr key={p.id + d.itemId} className="clickable" onClick={() => onOpen(p.id)}>
                <td>{p.facts.title || p.facts.address}</td><td>{d.label}</td>
                <td className={`n ${d.state === 'overdue' ? 'bad' : d.state === 'soon' ? 'warn-text' : ''}`}>{d.due} ({d.daysLeft < 0 ? `${-d.daysLeft} days late` : d.daysLeft === 0 ? 'today' : `${d.daysLeft} days`})</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </section>

      <section className="card">
        <h2>Job file issues</h2>
        {!flags.length ? <p className="good-text">No issues on any job file.</p> : (
          <ul className="flags">
            {[...red, ...flags.filter((x) => x.f.level === 'warn')].slice(0, 60).map(({ p, f }, i) => (
              <li key={i} className={f.level}><button className="link" onClick={() => onOpen(p.id)}>{p.facts.title || p.facts.address || 'Untitled'}</button>: {f.text}</li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
