import { useEffect, useRef, useState } from 'react';
import {
  addDays, CADENCE_LABEL, CADENCES, dayKey, dayValue, IDEA_STATUS, isDone, metricId, parseDay, PLACE_STATUS,
  periodKey, periodRange, progress, rangeTotal, rate,
  type Cadence, type Idea, type IdeaStatus, type LeadGenLog, type LeadGenPlan, type Metric, type Place, type PlaceStatus, type Task,
} from '../../shared/leadgen';
import {
  connectMonday, disconnectMonday, getLeadGen, makeLeadGenToken, removeLeadGenToken, saveLeadGenDay, saveLeadGenPlan, syncMonday, uid, type LeadGenData,
} from '../api';
import { ConfirmButton } from './ConfirmButton';

type View = 'today' | 'numbers' | 'tasks' | 'places' | 'ideas' | 'setup';
const VIEWS: [View, string][] = [['today', 'Today'], ['numbers', 'Numbers'], ['tasks', 'Tasks'], ['places', 'Places'], ['ideas', 'Ideas'], ['setup', 'Targets & setup']];
const fmtDay = (d: string, opts: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short' }) => parseDay(d).toLocaleDateString('en-GB', opts);
const ago = (iso: string) => {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : new Date(iso).toLocaleDateString('en-GB');
};
const pct = (n: number | null) => (n === null ? '–' : `${(n * 100).toFixed(1)}%`);

export function LeadGen() {
  const [data, setData] = useState<LeadGenData | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState<'saved' | 'saving' | 'error'>('saved');
  const [view, setView] = useState<View>(() => {
    try { return (localStorage.getItem('rex-leadgen-view') as View) || 'today'; } catch { return 'today'; }
  });
  useEffect(() => { try { localStorage.setItem('rex-leadgen-view', view); } catch { /* ignore */ } }, [view]);
  const today = dayKey();

  const load = () => getLeadGen().then((d) => { setData(d); setError(''); return d; }).catch((e) => { setError((e as Error).message); return null; });
  useEffect(() => {
    // The server refreshes stale monday.com numbers in the background: look again shortly
    load().then((d) => {
      const m = d?.monday;
      if (m?.connected && (!m.lastSyncAt || Date.now() - Date.parse(m.lastSyncAt) > 30 * 60_000)) setTimeout(load, 10_000);
    });
  }, []);
  const [syncing, setSyncing] = useState(false);
  const sync = async () => {
    setSyncing(true);
    try { setData(await syncMonday()); setError(''); } catch (e) { setError((e as Error).message); load(); } finally { setSyncing(false); }
  };

  // Save the plan shortly after each change
  const pending = useRef<LeadGenPlan | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const flush = async () => {
    const p = pending.current;
    if (!p) return;
    pending.current = null;
    try { await saveLeadGenPlan(p); setSaving('saved'); } catch (e) { setSaving('error'); setError((e as Error).message); }
  };
  useEffect(() => () => { clearTimeout(timer.current); flush(); }, []);
  const setPlan = (fn: (p: LeadGenPlan) => LeadGenPlan) => setData((d) => {
    if (!d) return d;
    const plan = fn(d.plan);
    pending.current = plan;
    setSaving('saving');
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, 600);
    return { ...d, plan };
  });
  const setLog = (log: LeadGenLog) => setData((d) => (d ? { ...d, log } : d));

  if (!data) return <main className="admin lg">{error ? <p className="error">{error}</p> : <p className="muted">Loading…</p>}</main>;
  const { plan, log } = data;

  return (
    <main className="lg">
      <div className="lg-nav">
        {VIEWS.map(([v, l]) => <button key={v} className={view === v ? 'active' : ''} onClick={() => setView(v)}>{l}</button>)}
        {data.monday.connected && (
          <button className="lg-sync" onClick={sync} disabled={syncing} title={data.monday.lastError ?? 'Read the latest numbers from monday.com'}>
            {syncing ? 'Syncing monday.com…' : `monday.com ${data.monday.lastError ? '⚠' : '↻'} ${data.monday.lastSyncAt ? ago(data.monday.lastSyncAt) : ''}`}
          </button>
        )}
        <span className={`small lg-save ${saving}`}>{saving === 'saving' ? 'Saving…' : saving === 'error' ? 'Not saved' : 'Saved'}</span>
      </div>
      {error && <p className="error">{error}</p>}
      {view === 'today' && <Today plan={plan} log={log} today={today} setPlan={setPlan} setLog={setLog} goto={setView} monday={data.monday} />}
      {view === 'numbers' && <Numbers plan={plan} log={log} today={today} setLog={setLog} />}
      {view === 'tasks' && <Tasks plan={plan} today={today} setPlan={setPlan} />}
      {view === 'places' && <Places plan={plan} today={today} setPlan={setPlan} />}
      {view === 'ideas' && <Ideas plan={plan} setPlan={setPlan} />}
      {view === 'setup' && <Setup plan={plan} setPlan={setPlan} connection={data.connection} reload={load} monday={data.monday} setData={setData} syncing={syncing} sync={sync} />}
    </main>
  );
}

type PlanProps = { plan: LeadGenPlan; setPlan: (fn: (p: LeadGenPlan) => LeadGenPlan) => void };

const toggleTask = (t: Task, day: string): Task => {
  const k = periodKey(t.cadence, day);
  const done = { ...t.done };
  if (done[k]) delete done[k]; else done[k] = new Date().toISOString();
  return { ...t, done };
};

function TaskCheck({ task, day, setPlan }: { task: Task; day: string } & Pick<PlanProps, 'setPlan'>) {
  const done = isDone(task, day);
  const overdue = task.cadence === 'once' && task.due && task.due < day && !done;
  return (
    <label className={`lg-task${done ? ' done' : ''}`}>
      <input type="checkbox" checked={done} onChange={() => setPlan((p) => ({ ...p, tasks: p.tasks.map((x) => (x.id === task.id ? toggleTask(x, day) : x)) }))} />
      <span>{task.title}{task.due && <span className={`small ${overdue ? 'lg-bad' : 'muted'}`}> · {overdue ? 'overdue, ' : 'due '}{fmtDay(task.due)}</span>}</span>
    </label>
  );
}

function Bar({ p }: { p: ReturnType<typeof progress>[number] }) {
  // Today's numbers are still coming in, so don't show them as behind
  const state = p.cadence === 'daily' && p.state === 'behind' ? 'on-track' : p.state;
  return (
    <div className="lg-bar">
      <div className="lg-bar-label">
        <span>{p.metric.name}</span>
        <b className={state}>{p.actual.toLocaleString('en-GB')} / {p.target.toLocaleString('en-GB')}</b>
      </div>
      <div className="lg-track" title={`Pace: ${Math.round(p.expected)} by now`}>
        <div className={`lg-fill ${state}`} style={{ width: `${Math.min(100, p.ratio * 100)}%` }} />
        {p.cadence !== 'daily' && <div className="lg-pace" style={{ left: `${Math.min(100, (p.expected / p.target) * 100)}%` }} />}
      </div>
    </div>
  );
}

function Today({ plan, log, today, setPlan, setLog, goto, monday }: PlanProps & { log: LeadGenLog; today: string; setLog: (l: LeadGenLog) => void; goto: (v: View) => void; monday: LeadGenData['monday'] }) {
  const live = plan.tasks.filter((t) => !t.archived);
  const oneOffs = live.filter((t) => t.cadence === 'once' && (!isDone(t, today) || t.done.once?.slice(0, 10) === today))
    .sort((a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999'));
  const testing = plan.ideas.filter((i) => i.status === 'testing');
  const [wFrom, wTo] = periodRange('weekly', today);
  const [mFrom, mTo] = periodRange('monthly', today);
  return (
    <>
      <div className="lg-cols">
        {CADENCES.map((c) => {
          const tasks = live.filter((t) => t.cadence === c);
          const left = tasks.filter((t) => !isDone(t, today)).length;
          const bars = progress(plan, log, c, today);
          const [a, b] = periodRange(c, today);
          return (
            <section className="card" key={c}>
              <div className="card-head">
                <h2>{CADENCE_LABEL[c]}</h2>
                <span className="small muted">{c === 'daily' ? fmtDay(today) : c === 'weekly' ? `${fmtDay(a, { day: 'numeric', month: 'short' })} – ${fmtDay(b, { day: 'numeric', month: 'short' })}` : fmtDay(today, { month: 'long', year: 'numeric' })}</span>
              </div>
              {bars.length > 0 && <div className="lg-bars">{bars.map((p) => <Bar key={p.metric.id} p={p} />)}</div>}
              <h3>Tasks {tasks.length > 0 && <span className={`tag${left === 0 ? ' issued' : ''}`}>{left === 0 ? 'All done' : `${left} to do`}</span>}</h3>
              {tasks.length === 0 ? <p className="muted small">No {c} tasks. <button className="link" onClick={() => goto('tasks')}>Add some</button></p>
                : tasks.map((t) => <TaskCheck key={t.id} task={t} day={today} setPlan={setPlan} />)}
            </section>
          );
        })}
      </div>
      <div className="lg-cols two">
        <QuickLog plan={plan} log={log} day={today} setLog={setLog} />
        <div>
        {monday.connected ? (
          <section className="card">
            <h2>Waiting in monday.com</h2>
            {(monday.pipeline ?? []).length === 0 ? <p className="muted small">{monday.lastError ?? 'Not synced yet.'}</p> : (
              <div className="lg-pipe">
                {monday.pipeline!.map((l) => (
                  <details key={l.key} className={l.count ? '' : 'empty'}>
                    <summary><b>{l.count}</b><span>{l.label}</span><a href={l.url} target="_blank" rel="noreferrer noopener" onClick={(e) => e.stopPropagation()}>Open</a></summary>
                    {l.names.length > 0 && <ul className="small muted">{l.names.map((n, i) => <li key={i}>{n}</li>)}{l.count > l.names.length && <li>…and {l.count - l.names.length} more</li>}</ul>}
                  </details>
                ))}
              </div>
            )}
          </section>
        ) : (
          <section className="card"><p className="small muted" style={{ margin: 0 }}>Connect monday.com to fill in your numbers and see what's waiting there. <button className="link" onClick={() => goto('setup')}>Set it up</button></p></section>
        )}
        <section className="card">
          <h2>On the go</h2>
          {oneOffs.length > 0 && <><h3>One-off tasks</h3>{oneOffs.map((t) => <TaskCheck key={t.id} task={t} day={today} setPlan={setPlan} />)}</>}
          <h3>Ideas being tested</h3>
          {testing.length === 0 ? <p className="muted small">None right now. <button className="link" onClick={() => goto('ideas')}>Pick an idea to test</button></p>
            : testing.map((i) => <div key={i.id} className="small lg-line"><b>{i.title}</b>{i.log.length > 0 && <span className="muted"> · {i.log[i.log.length - 1].text}</span>}</div>)}
          <h3>Conversion</h3>
          <table className="lines">
            <thead><tr><th></th><th className="n">This week</th><th className="n">This month</th></tr></thead>
            <tbody>
              {[['replies', 'emails_sent', 'Reply rate'], ['enrolled', 'prospects_found', 'Enrolled ÷ found'], ['outreach_enquiries', 'enrolled', 'Enquiries ÷ enrolled'], ['quotes_sent', 'site_visits', 'Quoted ÷ visited'], ['deals_won', 'quotes_sent', 'Won ÷ quoted']]
                .filter(([n, d]) => plan.metrics.some((m) => m.id === n) && plan.metrics.some((m) => m.id === d))
                .map(([n, d, l]) => <tr key={l}><td>{l}</td><td className="n">{pct(rate(log, n, d, wFrom, wTo))}</td><td className="n">{pct(rate(log, n, d, mFrom, mTo))}</td></tr>)}
            </tbody>
          </table>
        </section>
        </div>
      </div>
    </>
  );
}

/** Hand-typed numbers for one day; the outreach app's numbers are shown alongside */
function QuickLog({ plan, log, day, setLog, title = 'Log today\'s numbers' }: { plan: LeadGenPlan; log: LeadGenLog; day: string; setLog: (l: LeadGenLog) => void; title?: string }) {
  const [vals, setVals] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState('');
  useEffect(() => {
    const m = log.days[day]?.manual ?? {};
    setVals(Object.fromEntries(Object.entries(m).map(([k, v]) => [k, String(v)])));
    setMsg('');
  }, [day]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = async () => {
    const values = Object.fromEntries(Object.entries(vals).filter(([, v]) => v.trim() !== '').map(([k, v]) => [k, Number(v)]));
    try { setLog((await saveLeadGenDay(day, values)).log); setMsg('Saved'); } catch (e) { setMsg((e as Error).message); }
  };
  const anyOutreach = plan.metrics.some((m) => dayValue(log, m.id, day, 'outreach') + dayValue(log, m.id, day, 'monday') > 0);
  return (
    <section className="card">
      <h2>{title}</h2>
      <p className="muted small">Type in anything the outreach app doesn't send (calls, quotes, wins…). {anyOutreach && 'Numbers from monday.com and the outreach app are shown underneath and added on.'}</p>
      <div className="grid">
        {plan.metrics.map((m) => {
          const o = dayValue(log, m.id, day, 'outreach');
          const mo = dayValue(log, m.id, day, 'monday');
          return (
            <label key={m.id}>{m.name}
              <input type="number" min={0} inputMode="numeric" value={vals[m.id] ?? ''} placeholder="0" onChange={(e) => { setVals({ ...vals, [m.id]: e.target.value }); setMsg(''); }} />
              {(o > 0 || mo > 0) && <span className="small muted">+ {[mo > 0 && `${mo} from monday.com`, o > 0 && `${o} from outreach`].filter(Boolean).join(', ')}</span>}
            </label>
          );
        })}
      </div>
      <div className="card-foot"><button className="primary" onClick={save}>Save numbers</button>{msg && <span className="small muted">{msg}</span>}</div>
    </section>
  );
}

function Numbers({ plan, log, today, setLog }: { plan: LeadGenPlan; log: LeadGenLog; today: string; setLog: (l: LeadGenLog) => void }) {
  const [day, setDay] = useState(today);
  const [span, setSpan] = useState<Cadence>('weekly');
  const days = Array.from({ length: 14 }, (_, i) => addDays(today, -i));
  // Last 8 weeks or 6 months, newest first
  const periods = span === 'weekly'
    ? Array.from({ length: 8 }, (_, i) => periodRange('weekly', addDays(today, -7 * i)))
    : Array.from({ length: 6 }, (_, i) => { const d = parseDay(today); d.setDate(1); d.setMonth(d.getMonth() - i); return periodRange('monthly', dayKey(d)); });
  const hit = (m: Metric, c: Cadence, v: number) => (m.targets[c] ? (v >= m.targets[c]! ? 'lg-good' : 'lg-bad') : '');
  return (
    <>
      <section className="card">
        <div className="card-head">
          <h2>{span === 'weekly' ? 'Week by week' : 'Month by month'}</h2>
          <select style={{ width: 140 }} value={span} onChange={(e) => setSpan(e.target.value as Cadence)}>
            <option value="weekly">Weeks</option><option value="monthly">Months</option>
          </select>
        </div>
        <div className="scroll-x">
          <table className="lines">
            <thead><tr><th>{span === 'weekly' ? 'Week of' : 'Month'}</th>{plan.metrics.map((m) => <th key={m.id} className="n">{m.name}{m.targets[span] ? <div className="muted">target {m.targets[span]}</div> : null}</th>)}</tr></thead>
            <tbody>
              {periods.map(([a, b]) => (
                <tr key={a}>
                  <td>{span === 'weekly' ? fmtDay(a, { day: 'numeric', month: 'short' }) : fmtDay(a, { month: 'short', year: 'numeric' })}</td>
                  {plan.metrics.map((m) => { const v = rangeTotal(log, m.id, a, b); return <td key={m.id} className={`n ${b < today ? hit(m, span, v) : ''}`}>{v || ''}</td>; })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <div className="lg-cols two">
        <section className="card">
          <h2>Last 14 days</h2>
          <div className="scroll-x">
            <table className="lines">
              <thead><tr><th>Day</th>{plan.metrics.map((m) => <th key={m.id} className="n">{m.name}</th>)}</tr></thead>
              <tbody>
                {days.map((d) => (
                  <tr key={d} className={d === day ? 'lg-sel' : ''} onClick={() => setDay(d)} style={{ cursor: 'pointer' }}>
                    <td>{fmtDay(d)}</td>
                    {plan.metrics.map((m) => { const v = dayValue(log, m.id, d); return <td key={m.id} className={`n ${d < today ? hit(m, 'daily', v) : ''}`}>{v || ''}</td>; })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="small muted">Click a day to correct its numbers.</p>
        </section>
        <div>
          <section className="card"><label>Day to edit<input type="date" value={day} max={today} onChange={(e) => e.target.value && setDay(e.target.value)} /></label></section>
          <QuickLog plan={plan} log={log} day={day} setLog={setLog} title={day === today ? 'Today\'s numbers' : `Numbers for ${fmtDay(day)}`} />
        </div>
      </div>
    </>
  );
}

function Tasks({ plan, today, setPlan }: PlanProps & { today: string }) {
  const [title, setTitle] = useState('');
  const [cadence, setCadence] = useState<Task['cadence']>('daily');
  const [due, setDue] = useState('');
  const [showDone, setShowDone] = useState(false);
  const add = () => {
    if (!title.trim()) return;
    setPlan((p) => ({ ...p, tasks: [...p.tasks, { id: uid(), title: title.trim(), cadence, due: cadence === 'once' && due ? due : undefined, done: {} }] }));
    setTitle(''); setDue('');
  };
  const update = (id: string, patch: Partial<Task>) => setPlan((p) => ({ ...p, tasks: p.tasks.map((t) => (t.id === id ? { ...t, ...patch } : t)) }));
  const groups: [Task['cadence'], string][] = [['daily', 'Every day'], ['weekly', 'Every week'], ['monthly', 'Every month'], ['once', 'One-off']];
  return (
    <section className="card">
      <h2>Tasks</h2>
      <div className="lg-add">
        <input value={title} placeholder="New task, e.g. Post a case study on LinkedIn" onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
        <select value={cadence} onChange={(e) => setCadence(e.target.value as Task['cadence'])}>
          <option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option><option value="once">One-off</option>
        </select>
        {cadence === 'once' && <input type="date" value={due} onChange={(e) => setDue(e.target.value)} title="Due date (optional)" />}
        <button className="primary" onClick={add}>Add</button>
      </div>
      {groups.map(([c, label]) => {
        const list = plan.tasks.filter((t) => t.cadence === c && !t.archived && (c !== 'once' || showDone || !t.done.once));
        if (!list.length) return null;
        return (
          <div key={c}>
            <h3>{label}</h3>
            {list.map((t) => {
              // Last 7 periods ticked off, as a streak strip
              const hist = c === 'once' ? [] : Array.from({ length: 7 }, (_, i) => {
                const d = c === 'daily' ? addDays(today, -i) : c === 'weekly' ? addDays(today, -7 * i) : (() => { const x = parseDay(today); x.setDate(1); x.setMonth(x.getMonth() - i); return dayKey(x); })();
                return !!t.done[periodKey(c, d)];
              }).reverse();
              return (
                <div className="lg-row" key={t.id}>
                  <input type="checkbox" checked={isDone(t, today)} onChange={() => setPlan((p) => ({ ...p, tasks: p.tasks.map((x) => (x.id === t.id ? toggleTask(x, today) : x)) }))} />
                  <input className="title-input" value={t.title} onChange={(e) => update(t.id, { title: e.target.value })} />
                  {c === 'once'
                    ? <input type="date" value={t.due ?? ''} onChange={(e) => update(t.id, { due: e.target.value || undefined })} style={{ width: 150 }} />
                    : <span className="lg-streak" title="Last 7, oldest first">{hist.map((h, i) => <i key={i} className={h ? 'on' : ''} />)}</span>}
                  <ConfirmButton label="✕" confirmLabel="Delete?" onConfirm={() => setPlan((p) => ({ ...p, tasks: p.tasks.filter((x) => x.id !== t.id) }))} />
                </div>
              );
            })}
          </div>
        );
      })}
      <label className="toggle small" style={{ marginTop: 12 }}><input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} />Show finished one-off tasks</label>
    </section>
  );
}

const PLACE_KINDS = ['Directory', 'LinkedIn', 'Facebook group', 'Area / postcode', 'Trade body', 'Event', 'Referral partner', 'Website / forum', 'Other'];

function Places({ plan, today, setPlan }: PlanProps & { today: string }) {
  const [name, setName] = useState('');
  const [status, setStatus] = useState<PlaceStatus | ''>('');
  const update = (id: string, patch: Partial<Place>) => setPlan((p) => ({ ...p, places: p.places.map((x) => (x.id === id ? { ...x, ...patch } : x)) }));
  const add = () => {
    if (!name.trim()) return;
    setPlan((p) => ({ ...p, places: [{ id: uid(), name: name.trim(), kind: 'Other', status: 'to-try', leads: 0 }, ...p.places] }));
    setName('');
  };
  const order: PlaceStatus[] = ['active', 'to-try', 'paused', 'dropped'];
  const shown = plan.places.filter((p) => !status || p.status === status)
    .sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || b.leads - a.leads);
  return (
    <section className="card">
      <div className="card-head">
        <h2>Places to find leads</h2>
        <select style={{ width: 160 }} value={status} onChange={(e) => setStatus(e.target.value as PlaceStatus | '')}>
          <option value="">All</option>
          {Object.entries(PLACE_STATUS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
      </div>
      <p className="muted small">Directories, groups, areas, partners and events where leads come from. Count the leads each one brings, so you know where to spend time.</p>
      <div className="lg-add">
        <input value={name} placeholder="e.g. Checkatrade, Leeds landlords Facebook group, LS17 new builds" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
        <button className="primary" onClick={add}>Add place</button>
      </div>
      {shown.length === 0 ? <p className="muted">No places{status ? ' with that status' : ' yet'}.</p> : shown.map((p) => (
        <div className="lg-place" key={p.id}>
          <div className="lg-place-head">
            <input className="title-input" value={p.name} onChange={(e) => update(p.id, { name: e.target.value })} />
            <ConfirmButton label="✕" confirmLabel="Delete?" onConfirm={() => setPlan((x) => ({ ...x, places: x.places.filter((y) => y.id !== p.id) }))} />
          </div>
          <div className="grid">
            <label>Type<select value={p.kind} onChange={(e) => update(p.id, { kind: e.target.value })}>{PLACE_KINDS.map((k) => <option key={k}>{k}</option>)}</select></label>
            <label>Status<select value={p.status} onChange={(e) => update(p.id, { status: e.target.value as PlaceStatus })}>{Object.entries(PLACE_STATUS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            <label>Leads from here
              <div className="row lg-count">
                <button type="button" onClick={() => update(p.id, { leads: Math.max(0, p.leads - 1) })}>−</button>
                <input type="number" min={0} value={p.leads} onChange={(e) => update(p.id, { leads: Math.max(0, Number(e.target.value) || 0) })} />
                <button type="button" onClick={() => update(p.id, { leads: p.leads + 1, lastWorked: today })}>+</button>
              </div>
            </label>
            <label>Last worked<input type="date" value={p.lastWorked ?? ''} onChange={(e) => update(p.id, { lastWorked: e.target.value || undefined })} /></label>
            <label className="span2">Link
              <input value={p.url ?? ''} placeholder="https://…" onChange={(e) => update(p.id, { url: e.target.value })} />
              {p.url && /^https?:\/\//.test(p.url) && <a className="small" href={p.url} target="_blank" rel="noreferrer noopener">Open</a>}
            </label>
            <label className="span2">Notes<input value={p.notes ?? ''} onChange={(e) => update(p.id, { notes: e.target.value })} /></label>
          </div>
        </div>
      ))}
    </section>
  );
}

function Ideas({ plan, setPlan }: PlanProps) {
  const [title, setTitle] = useState('');
  const [filter, setFilter] = useState<IdeaStatus | 'open'>('open');
  const [open, setOpen] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const update = (id: string, patch: Partial<Idea>) => setPlan((p) => ({ ...p, ideas: p.ideas.map((x) => (x.id === id ? { ...x, ...patch } : x)) }));
  const add = () => {
    if (!title.trim()) return;
    setPlan((p) => ({ ...p, ideas: [{ id: uid(), title: title.trim(), status: 'new', impact: 2, createdAt: new Date().toISOString(), log: [] }, ...p.ideas] }));
    setTitle('');
  };
  const order: IdeaStatus[] = ['testing', 'working', 'new', 'parked', 'dropped'];
  const shown = plan.ideas.filter((i) => (filter === 'open' ? i.status !== 'dropped' && i.status !== 'parked' : i.status === filter))
    .sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || b.impact - a.impact);
  const count = (s: IdeaStatus) => plan.ideas.filter((i) => i.status === s).length;
  return (
    <section className="card">
      <h2>Ideas</h2>
      <div className="lg-add">
        <input value={title} placeholder="Jot an idea, e.g. Offer free EV charger survey to letting agents" onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
        <button className="primary" onClick={add}>Add idea</button>
      </div>
      <div className="chips">
        <button className={`chip${filter === 'open' ? ' on' : ''}`} onClick={() => setFilter('open')}>Open</button>
        {(Object.keys(IDEA_STATUS) as IdeaStatus[]).map((s) => <button key={s} className={`chip${filter === s ? ' on' : ''}`} onClick={() => setFilter(s)}>{IDEA_STATUS[s]} ({count(s)})</button>)}
      </div>
      {shown.length === 0 ? <p className="muted">No ideas here yet.</p> : shown.map((i) => (
        <div className={`lg-idea ${i.status}`} key={i.id}>
          <div className="lg-place-head">
            <button className="link strong" onClick={() => { setOpen(open === i.id ? null : i.id); setNote(''); }}>{i.title}</button>
            <span className="small muted">{'●'.repeat(i.impact)}{'○'.repeat(3 - i.impact)}</span>
            <select value={i.status} style={{ width: 130 }} onChange={(e) => update(i.id, { status: e.target.value as IdeaStatus })}>
              {Object.entries(IDEA_STATUS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </div>
          {i.log.length > 0 && open !== i.id && <div className="small muted">{i.log[i.log.length - 1].text}</div>}
          {open === i.id && (
            <div className="lg-idea-body">
              <div className="grid">
                <label className="span2">Idea<input value={i.title} onChange={(e) => update(i.id, { title: e.target.value })} /></label>
                <label>Potential<select value={i.impact} onChange={(e) => update(i.id, { impact: Number(e.target.value) as Idea['impact'] })}><option value={1}>Small</option><option value={2}>Medium</option><option value={3}>Big</option></select></label>
                <label className="span2">How it would work / how to test it<textarea rows={3} value={i.detail ?? ''} onChange={(e) => update(i.id, { detail: e.target.value })} /></label>
              </div>
              <h3>Progress</h3>
              {i.log.map((l, k) => <div key={k} className="small lg-line"><span className="muted">{new Date(l.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</span> {l.text}</div>)}
              <div className="lg-add">
                <input value={note} placeholder="What happened? e.g. Sent to 30 agents, 4 replies" onChange={(e) => setNote(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && note.trim()) { update(i.id, { log: [...i.log, { at: new Date().toISOString(), text: note.trim() }] }); setNote(''); } }} />
                <button onClick={() => { if (note.trim()) { update(i.id, { log: [...i.log, { at: new Date().toISOString(), text: note.trim() }] }); setNote(''); } }}>Add note</button>
                <ConfirmButton label="Delete idea" confirmLabel="Delete?" onConfirm={() => setPlan((p) => ({ ...p, ideas: p.ideas.filter((x) => x.id !== i.id) }))} />
              </div>
            </div>
          )}
        </div>
      ))}
    </section>
  );
}

function MondayConnect({ monday, setData, syncing, sync }: { monday: LeadGenData['monday']; setData: (d: LeadGenData) => void; syncing: boolean; sync: () => void }) {
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const connect = async () => {
    setBusy(true); setErr('');
    try { setData(await connectMonday(token)); setToken(''); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <section className="card">
      <h2>monday.com</h2>
      {monday.connected ? (
        <>
          <p className="small">
            Connected as <b>{monday.account}</b>. {monday.lastSyncAt ? `Last read ${ago(monday.lastSyncAt)}` : 'Not read yet'}; it refreshes every hour and when you open this page.
          </p>
          {monday.lastError && <p className="warn">Last sync failed: {monday.lastError}</p>}
          <div className="card-foot">
            <button className="primary" onClick={sync} disabled={syncing}>{syncing ? 'Syncing…' : 'Sync now'}</button>
            <ConfirmButton label="Disconnect" confirmLabel="Disconnect and remove its numbers?" onConfirm={async () => { try { setData(await disconnectMonday()); } catch (e) { setErr((e as Error).message); } }} />
          </div>
        </>
      ) : (
        <>
          <p className="small">
            Reads the <b>AI Prospecting</b>, <b>My Commercial Leads</b> and <b>Commercial / Residential Enquiries</b> boards to fill in your numbers
            and list what's waiting for you. In monday.com: your avatar → <b>Developers</b> → <b>API token</b> → Copy, then paste it here.
            It's stored on the server only and never shown again.
          </p>
          <div className="lg-add">
            <input type="password" autoComplete="off" value={token} placeholder="monday.com API token" onChange={(e) => setToken(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && connect()} />
            <button className="primary" onClick={connect} disabled={busy || !token.trim()}>{busy ? 'Connecting…' : 'Connect'}</button>
          </div>
        </>
      )}
      {err && <p className="warn">{err}</p>}
      <details className="small muted" style={{ marginTop: 12 }}>
        <summary>What it counts</summary>
        <ul>
          <li><b>Prospects found</b>: new items on AI Prospecting (not the coverage log), by the day they were added.</li>
          <li><b>Emails sent</b>: each email in a lead's Outreach Control record, on the day it went.</li>
          <li><b>Leads contacted</b>: Date Last Contacted on My Commercial Leads, plus Last Outreach on AI Prospecting.</li>
          <li><b>Prospects enrolled</b> and <b>Replies</b>: when a prospect reaches Actioned / Enrolled / In Sequence, or a lead's Sequence State becomes Replied. These have no date on the board, so they count from the day a sync first sees them (anything already there at the first sync is the starting point).</li>
          <li><b>Enquiries</b> (and those whose source is Cold Outreach), <b>Site visits</b> and <b>Quotes sent</b>: Date Received, Site Inspection and Date Quote Sent on both enquiry boards.</li>
          <li><b>Jobs won</b>: Sales Status Won, on its Decision Date (or when first seen).</li>
        </ul>
      </details>
    </section>
  );
}

function Setup({ plan, setPlan, connection, reload, monday, setData, syncing, sync }: PlanProps & {
  connection: LeadGenData['connection']; reload: () => void; monday: LeadGenData['monday']; setData: (d: LeadGenData) => void; syncing: boolean; sync: () => void;
}) {
  const [newName, setNewName] = useState('');
  const [token, setToken] = useState('');
  const [err, setErr] = useState('');
  const update = (id: string, patch: Partial<Metric>) => setPlan((p) => ({ ...p, metrics: p.metrics.map((m) => (m.id === id ? { ...m, ...patch } : m)) }));
  const add = () => {
    const id = metricId(newName);
    if (!id || plan.metrics.some((m) => m.id === id)) return;
    setPlan((p) => ({ ...p, metrics: [...p.metrics, { id, name: newName.trim(), targets: {} }] }));
    setNewName('');
  };
  const move = (i: number, d: number) => setPlan((p) => {
    const m = [...p.metrics];
    if (i + d < 0 || i + d >= m.length) return p;
    [m[i], m[i + d]] = [m[i + d], m[i]];
    return { ...p, metrics: m };
  });
  const url = `${location.origin}/api/leadgen/ingest`;
  return (
    <>
      <MondayConnect monday={monday} setData={setData} syncing={syncing} sync={sync} />
      <section className="card">
        <h2>Numbers and targets</h2>
        <p className="muted small">Leave a target blank if it doesn't apply. The id is what the outreach app sends.</p>
        <div className="scroll-x">
          <table className="lines">
            <thead><tr><th>Name</th><th>Id</th>{CADENCES.map((c) => <th key={c} className="n">{c === 'daily' ? 'Daily' : c === 'weekly' ? 'Weekly' : 'Monthly'}</th>)}<th></th></tr></thead>
            <tbody>
              {plan.metrics.map((m, i) => (
                <tr key={m.id}>
                  <td><input value={m.name} onChange={(e) => update(m.id, { name: e.target.value })} /></td>
                  <td className="small muted"><code>{m.id}</code></td>
                  {CADENCES.map((c) => (
                    <td key={c} className="n"><input type="number" min={0} style={{ width: 80 }} value={m.targets[c] ?? ''}
                      onChange={(e) => update(m.id, { targets: { ...m.targets, [c]: e.target.value === '' ? undefined : Math.max(0, Number(e.target.value)) } })} /></td>
                  ))}
                  <td className="n" style={{ whiteSpace: 'nowrap' }}>
                    <button className="link" onClick={() => move(i, -1)} title="Move up">↑</button>{' '}
                    <button className="link" onClick={() => move(i, 1)} title="Move down">↓</button>{' '}
                    <ConfirmButton label="✕" confirmLabel="Remove?" onConfirm={() => setPlan((p) => ({ ...p, metrics: p.metrics.filter((x) => x.id !== m.id) }))} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="lg-add">
          <input value={newName} placeholder="New number to track, e.g. LinkedIn connections" onChange={(e) => setNewName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
          <button onClick={add}>Add</button>
        </div>
      </section>

      <section className="card">
        <h2>Other apps (optional)</h2>
        <p className="small">
          {connection.connected
            ? <>Connected since {new Date(connection.createdAt!).toLocaleDateString('en-GB')}. {connection.lastUsedAt ? `Last numbers received ${new Date(connection.lastUsedAt).toLocaleString('en-GB')}.` : 'No numbers received yet.'}</>
            : 'Not connected. Make a key, then have the outreach app send its numbers (a webhook, Zapier/Make step or a scheduled job) to the address below.'}
        </p>
        {token && <p className="notice-inline">Copy this key now, it won't be shown again: <code className="lg-token">{token}</code></p>}
        {err && <p className="error">{err}</p>}
        <div className="card-foot">
          <button className="primary" onClick={async () => { try { setToken((await makeLeadGenToken()).token); setErr(''); reload(); } catch (e) { setErr((e as Error).message); } }}>{connection.connected ? 'Make a new key (stops the old one)' : 'Make a key'}</button>
          {connection.connected && <ConfirmButton label="Disconnect" confirmLabel="Disconnect?" onConfirm={async () => { await removeLeadGenToken(); setToken(''); reload(); }} />}
        </div>
        <h3>What to send</h3>
        <pre className="lg-code">{`POST ${url}
Authorization: Bearer <key>
Content-Type: application/json

{ "date": "${dayKey()}",
  "metrics": { ${plan.metrics.slice(0, 3).map((m) => `"${m.id}": 12`).join(', ')} } }`}</pre>
        <p className="small muted">
          Each count replaces that day's figure from the outreach app, so sending running totals through the day is fine
          (add <code>"mode": "add"</code> to add instead). Send several days at once as <code>{'{ "days": [ { "date": …, "metrics": … } ] }'}</code>.
          New ids appear here automatically; give them a name and targets.
        </p>
      </section>
    </>
  );
}
