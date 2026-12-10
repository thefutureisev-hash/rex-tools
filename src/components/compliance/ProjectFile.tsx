import { useEffect, useMemo, useState } from 'react';
import {
  applicableItems, dnoRoute, projectStatus, STAGES, type ComplianceRules, type ItemDef, type Project, type ProjectFacts, type Tech,
} from '../../../shared/mcs';
import {
  closeProject, deleteProject, deleteProjectFile, getProject, projectFileUrl, reopenProject, saveFacts, setItem, uploadProjectFile,
} from '../../complianceApi';
import { ConfirmButton } from '../ConfirmButton';

const when = (iso?: string) => (iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
const kb = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export function ProjectFile({ id, rules, isAdmin, me, onBack }: { id: string; rules: ComplianceRules; isAdmin: boolean; me: string; onBack: () => void }) {
  const [p, setP] = useState<Project | null>(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(false);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => { getProject(id).then(setP).catch((e) => setError(e.message)); }, [id]);
  const status = useMemo(() => (p ? projectStatus(p, rules) : null), [p, rules]);
  const run = async (fn: () => Promise<Project | unknown>) => {
    setError('');
    try {
      const r = await fn();
      if (r && typeof r === 'object' && 'facts' in r) setP(r as Project);
      else setP(await getProject(id));
    } catch (e) {
      setError((e as Error).message);
    }
  };

  if (!p || !status) return <main className="admin wide"><button className="link" onClick={onBack}>← All jobs</button>{error ? <p className="warn">{error}</p> : <p className="muted">Loading…</p>}</main>;
  const f = p.facts;
  const items = applicableItems(f);
  const closed = !!p.closedAt;
  const route = dnoRoute(f);

  return (
    <main className="admin wide project-file">
      <div className="card-head no-print">
        <button className="link" onClick={onBack}>← All jobs</button>
        <div className="card-actions">
          <button className="link" onClick={() => window.print()}>Print job file</button>
          {isAdmin && <ConfirmButton label="Delete job" confirmLabel="Delete job and its files?" onConfirm={() => deleteProject(id).then(onBack).catch((e) => setError(e.message))} />}
        </div>
      </div>

      <section className="card">
        <div className="card-head">
          <div>
            <h2>{f.title || f.address || 'Untitled job'}</h2>
            <div className="muted small">{[f.client, f.address, f.postcode, f.reference && `Ref ${f.reference}`].filter(Boolean).join(' · ')}</div>
          </div>
          {!closed && <button className="link no-print" onClick={() => setEditing(!editing)}>{editing ? 'Close details' : 'Edit details & dates'}</button>}
        </div>
        <div className="facts small">
          <span><b>System</b> {f.tech.map((t) => (t === 'pv' ? 'Solar PV' : 'Battery')).join(' + ')}{f.pvKwp ? `, ${f.pvKwp} kWp` : ''}{f.inverterKw ? `, inverter ${f.inverterKw} kW` : ''}{f.batteryKwh ? `, battery ${f.batteryKwh} kWh` : ''}, {f.phase === 3 ? 'three' : 'single'} phase</span>
          <span><b>DNO</b> {route === 'unknown' ? 'enter inverter size' : route}</span>
          <span><b>Customer</b> {f.customer === 'domestic' ? 'Domestic' : 'Business'}</span>
          {f.team.supervisor && <span><b>Technical supervisor</b> {f.team.supervisor}</span>}
          {(['enquiry', 'survey', 'contractSigned', 'installStart', 'commissioned', 'handover'] as const).filter((k) => f.dates[k]).map((k) => (
            <span key={k}><b>{DATE_LABELS[k]}</b> {f.dates[k]}</span>
          ))}
        </div>
        {editing && <FactsEditor facts={f} onSave={(facts) => run(() => saveFacts(id, facts)).then(() => setEditing(false))} />}
      </section>

      <section className="card">
        <div className="card-head">
          <h2>File status: {status.done} of {status.total} done</h2>
          {closed
            ? <span className="no-print"><span className="pill good">Closed {when(p.closedAt)}</span> <button className="link" onClick={() => run(() => reopenProject(id))}>Reopen</button></span>
            : <button className="primary no-print" disabled={!status.auditReady} title={status.auditReady ? '' : 'Every item must be done or N/A, with evidence, and no red flags'} onClick={() => run(() => closeProject(id))}>Close job file</button>}
        </div>
        <div className="progress"><div style={{ width: `${(100 * status.done) / Math.max(1, status.total)}%` }} /></div>
        {status.flags.length > 0
          ? <ul className="flags">{status.flags.map((x, i) => <li key={i} className={x.level}>{x.text}</li>)}</ul>
          : <p className="good-text small">No issues.{status.auditReady ? ' This file is ready for an assessor.' : ''}</p>}
        {status.deadlines.length > 0 && (
          <table className="lines deadlines">
            <thead><tr><th>Deadline</th><th>Due</th><th>Status</th></tr></thead>
            <tbody>{status.deadlines.map((d) => (
              <tr key={d.itemId}><td>{d.label}</td><td>{d.due}</td>
                <td className={d.state === 'overdue' ? 'bad' : d.state === 'soon' ? 'warn-text' : d.state === 'done' ? 'good-text' : ''}>
                  {d.state === 'done' ? 'Done' : d.daysLeft < 0 ? `${-d.daysLeft} days overdue` : d.daysLeft === 0 ? 'Due today' : `${d.daysLeft} days left`}
                </td></tr>
            ))}</tbody>
          </table>
        )}
        {!f.dates.commissioned && <p className="muted small">The MCS registration, DNO and Building Regulations deadlines start from the commissioning date: enter it in the job details on the day.</p>}
      </section>

      {error && <p className="warn sticky-error">{error}</p>}

      <label className="toggle no-print show-all"><input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} />Show finished stages in full</label>

      {STAGES.map((st) => {
        const list = items.filter((d) => d.stage === st.id);
        if (!list.length) return null;
        const done = list.filter((d) => p.items[d.id]?.status === 'done' || p.items[d.id]?.status === 'na').length;
        const complete = done === list.length;
        const current = st.id === status.stage;
        return (
          <section key={st.id} className={`card stage-card${current ? ' current' : ''}`}>
            <div className="card-head">
              <h2>{st.label}</h2>
              <span className={complete ? 'good-text small' : 'muted small'}>{done}/{list.length}{complete ? ' ✓' : ''}</span>
            </div>
            {/* A finished stage folds away on screen but always prints in full */}
            <div className={!complete || showAll ? '' : 'print-only'}>
              {list.map((d) => (
                <Item key={d.id} def={d} project={p} closed={closed} isAdmin={isAdmin} me={me} run={run} missing={status.missingEvidence.includes(d.id)}
                  compact={!current && !status.flags.some((x) => x.itemId === d.id)} />
              ))}
            </div>
            {complete && !showAll && <p className="muted small no-print">All done. <button className="link" onClick={() => setShowAll(true)}>Show</button></p>}
          </section>
        );
      })}

      <section className="card">
        <h2>Activity</h2>
        <p className="muted small">Every change is recorded with who made it and when.</p>
        <table className="lines log"><tbody>
          {[...p.log].reverse().slice(0, showAll ? undefined : 30).map((l, i) => <tr key={i}><td className="small nowrap">{when(l.at)}</td><td className="small">{l.by}</td><td className="small">{l.text}</td></tr>)}
        </tbody></table>
      </section>
    </main>
  );
}

const DATE_LABELS = { enquiry: 'Enquiry', survey: 'Survey', contractSigned: 'Contract signed', installStart: 'Install started', commissioned: 'Commissioned', handover: 'Handover' } as const;

function Item({ def, project, closed, isAdmin, me, run, missing, compact }: {
  def: ItemDef; project: Project; closed: boolean; isAdmin: boolean; me: string; missing: boolean; compact: boolean; run: (fn: () => Promise<unknown>) => Promise<void>;
}) {
  const state = project.items[def.id];
  const files = project.files.filter((x) => x.ref === def.id);
  const [note, setNote] = useState(state?.note ?? '');
  const [busy, setBusy] = useState(false);
  // Items outside the current stage show just their title until opened, so the page stays short
  const [open, setOpen] = useState(!compact);
  useEffect(() => { setNote(state?.note ?? ''); }, [state?.note]);
  useEffect(() => { setOpen(!compact); }, [compact]);
  const finished = state?.status === 'done' || state?.status === 'na';
  const needsFile = def.evidence === 'file' && !files.length;
  const needsNote = def.evidence === 'note' && !note.trim();
  const act = async (fn: () => Promise<unknown>) => { setBusy(true); await run(fn); setBusy(false); };
  const upload = (list: FileList | null) => list && act(async () => { for (const file of Array.from(list)) await uploadProjectFile(project.id, def.id, file); });

  return (
    <div className={`item ${state?.status ?? 'open'}${missing ? ' missing' : ''}`}>
      <div className="item-head">
        <span className="tick" aria-hidden>{state?.status === 'done' ? '✓' : state?.status === 'na' ? 'N/A' : ''}</span>
        <div className="item-title">
          <button type="button" className="link plain" onClick={() => setOpen(!open)}><b>{def.title}</b></button>
          <div className="muted small">{!open && !finished && !closed && <span className="no-print">Click to open · </span>}{def.ref}{def.evidence === 'file' ? ' · file needed' : def.evidence === 'note' ? ' · note needed' : ''}</div>
        </div>
        {finished && <span className="muted small">{state?.by}, {when(state?.at)}</span>}
      </div>
      {open && <p className={`small item-detail${finished ? ' muted' : ''}`}>{def.detail}</p>}
      {files.length > 0 && (
        <ul className="files">{files.map((x) => (
          <li key={x.id}><a href={projectFileUrl(project.id, x.id)} target="_blank" rel="noreferrer">{x.name}</a> <span className="muted small">{kb(x.bytes)}, {x.by}</span>
            {!closed && (isAdmin || x.by === me) && <span className="no-print"> <ConfirmButton label="Remove" confirmLabel="Remove file?" onConfirm={() => act(() => deleteProjectFile(project.id, x.id))} /></span>}
          </li>
        ))}</ul>
      )}
      {finished && state?.note && <p className="small note-text">{state.note}</p>}
      {!closed && !finished && open && (
        <div className="item-actions no-print">
          <textarea rows={2} value={note} placeholder={def.evidence === 'note' ? 'What was done (required)…' : 'Note (optional; required for N/A)…'} onChange={(e) => setNote(e.target.value)} />
          <div className="row-actions">
            <label className="upload">Attach file{def.evidence === 'file' ? ' (required)' : ''}<input type="file" multiple disabled={busy} onChange={(e) => { upload(e.target.files); e.target.value = ''; }} /></label>
            <button className="primary small-btn" disabled={busy || needsFile || needsNote} title={needsFile ? 'Attach the evidence first' : needsNote ? 'Add a note first' : ''} onClick={() => act(() => setItem(project.id, def.id, { status: 'done', note }))}>Done</button>
            <button className="link" disabled={busy} onClick={() => (note.trim() ? act(() => setItem(project.id, def.id, { status: 'na', note })) : run(async () => { throw new Error(`Write the reason "${def.title}" doesn't apply in the note box, then press N/A.`); }))}>N/A</button>
          </div>
        </div>
      )}
      {!closed && finished && <button className="link small no-print" disabled={busy} onClick={() => act(() => setItem(project.id, def.id, { status: 'open', note: state?.note }))}>Undo</button>}
    </div>
  );
}

function FactsEditor({ facts, onSave }: { facts: ProjectFacts; onSave: (f: ProjectFacts) => void }) {
  const [f, setF] = useState<ProjectFacts>(facts);
  const set = (patch: Partial<ProjectFacts>) => setF((x) => ({ ...x, ...patch }));
  const num = (v: string) => (v === '' ? undefined : Math.max(0, Number(v)));
  const toggleTech = (t: Tech) => {
    const tech = f.tech.includes(t) ? f.tech.filter((x) => x !== t) : [...f.tech, t];
    if (tech.length) set({ tech: tech.sort((a) => (a === 'pv' ? -1 : 1)) });
  };
  return (
    <div className="facts-editor">
      <h3>Job</h3>
      <div className="grid">
        <label className="span2">Job name<input value={f.title} onChange={(e) => set({ title: e.target.value })} /></label>
        <label>Client<input value={f.client} onChange={(e) => set({ client: e.target.value })} /></label>
        <label>Quote reference<input value={f.reference} onChange={(e) => set({ reference: e.target.value })} /></label>
        <label className="span2">Installation address<input value={f.address} onChange={(e) => set({ address: e.target.value })} /></label>
        <label>Postcode<input value={f.postcode} onChange={(e) => set({ postcode: e.target.value.toUpperCase() })} /></label>
        <label>Customer
          <select value={f.customer} onChange={(e) => set({ customer: e.target.value as ProjectFacts['customer'] })}>
            <option value="domestic">Domestic (consumer)</option><option value="commercial">Business</option>
          </select>
        </label>
      </div>
      <h3>System</h3>
      <div className="chips">
        <label className="toggle"><input type="checkbox" checked={f.tech.includes('pv')} onChange={() => toggleTech('pv')} />Solar PV</label>
        <label className="toggle"><input type="checkbox" checked={f.tech.includes('battery')} onChange={() => toggleTech('battery')} />Battery storage</label>
      </div>
      <div className="grid">
        {f.tech.includes('pv') && <label>PV size (kWp)<input type="number" step="0.01" value={f.pvKwp ?? ''} onChange={(e) => set({ pvKwp: num(e.target.value) })} /></label>}
        <label>All inverters, AC (kW)<input type="number" step="0.01" value={f.inverterKw ?? ''} onChange={(e) => set({ inverterKw: num(e.target.value) })} /></label>
        <label>Supply
          <select value={f.phase} onChange={(e) => set({ phase: Number(e.target.value) as 1 | 3 })}><option value={1}>Single phase</option><option value={3}>Three phase</option></select>
        </label>
        <label>DNO route
          <select value={f.dnoRoute ?? 'auto'} onChange={(e) => set({ dnoRoute: e.target.value as ProjectFacts['dnoRoute'] })}>
            <option value="auto">Work it out from the inverter size</option><option value="G98">G98 (connect and notify)</option><option value="G99">G99 (apply first)</option>
          </select>
        </label>
        {f.tech.includes('battery') && <>
          <label>Battery (kWh)<input type="number" step="0.1" value={f.batteryKwh ?? ''} onChange={(e) => set({ batteryKwh: num(e.target.value) })} /></label>
          <label>Battery location
            <select value={f.batteryLocation ?? ''} onChange={(e) => set({ batteryLocation: e.target.value as ProjectFacts['batteryLocation'] })}>
              <option value="">–</option><option value="outside">Outside wall</option><option value="garage">Garage (attached or detached)</option>
              <option value="utility">Utility room</option><option value="cupboard">Cupboard / store</option><option value="loft">Loft (not allowed by PAS 63100)</option><option value="other">Other</option>
            </select>
          </label>
        </>}
      </div>
      <h3>Team</h3>
      <div className="grid">
        {(['surveyor', 'designer', 'installer', 'supervisor'] as const).map((k) => (
          <label key={k}>{k === 'supervisor' ? 'Technical supervisor' : k === 'installer' ? 'Installation lead' : k[0].toUpperCase() + k.slice(1)}
            <input value={f.team[k] ?? ''} onChange={(e) => set({ team: { ...f.team, [k]: e.target.value } })} /></label>
        ))}
      </div>
      <h3>Key dates</h3>
      <div className="grid">
        {(Object.keys(DATE_LABELS) as (keyof typeof DATE_LABELS)[]).map((k) => (
          <label key={k}>{DATE_LABELS[k]}<input type="date" value={f.dates[k] ?? ''} onChange={(e) => set({ dates: { ...f.dates, [k]: e.target.value } })} /></label>
        ))}
      </div>
      <label>Notes<textarea rows={3} value={f.notes ?? ''} onChange={(e) => set({ notes: e.target.value })} /></label>
      <div className="save-bar"><button className="primary" onClick={() => onSave(f)}>Save details</button></div>
    </div>
  );
}
