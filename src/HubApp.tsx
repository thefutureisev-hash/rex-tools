import { useEffect, useState } from 'react';
import { listHubApps, openHubApp, setUserApps, type AppAccess, type HubApp as HubAppInfo, type User } from './api';
import { AdminPage } from './components/AdminPage';

const ICON: Record<HubAppInfo['id'], string> = { projects: '▤', quotes: '£', mcs: '✓', outreach: '✉' };

/** The hub: sign in once, then open any app you have access to. */
export function HubApp({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const isAdmin = user.role === 'admin';
  const [page, setPage] = useState<'apps' | 'team'>('apps');
  useEffect(() => { document.title = 'Rexperts'; }, []);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">Rexperts</div>
        <nav className="tabs">
          <button className={page === 'apps' ? 'active' : ''} onClick={() => setPage('apps')}>Apps</button>
        </nav>
        <div className="account">
          <button className={`link${page === 'team' ? ' current' : ''}`} onClick={() => setPage('team')}>{isAdmin ? 'Team' : 'Account'}</button>
          <span className="who" title={user.email}>{user.name}</span>
          <button className="link" onClick={onSignOut}>Sign out</button>
        </div>
      </header>
      {page === 'apps' && <Apps user={user} />}
      {page === 'team' && <Team me={user} />}
    </div>
  );
}

function Apps({ user }: { user: User }) {
  const [apps, setApps] = useState<HubAppInfo[] | null>(null);
  const [ready, setReady] = useState(true);
  const [error, setError] = useState('');
  const [opening, setOpening] = useState('');
  useEffect(() => { listHubApps().then((r) => { setApps(r.apps); setReady(r.ready); }).catch((e) => setError(e.message)); }, []);
  // Sent here to sign in for an app (e.g. connecting ChatGPT to MCS): go straight back once signed in
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const app = q.get('open');
    if (!app) return;
    window.history.replaceState(null, '', window.location.pathname);
    void open(app, q.get('next') ?? undefined);
  }, []);
  // Coming back with the browser's Back button restores this page as it was left ("Opening…"): unlock the tiles
  useEffect(() => {
    const reset = () => setOpening('');
    window.addEventListener('pageshow', reset);
    return () => window.removeEventListener('pageshow', reset);
  }, []);

  const open = async (id: string, next?: string) => {
    setError('');
    setOpening(id);
    try {
      const { url } = await openHubApp(id, next);
      window.location.assign(url);
    } catch (e) {
      setError((e as Error).message);
      setOpening('');
    }
  };
  const mine = (apps ?? []).filter((a) => a.access);
  const others = (apps ?? []).filter((a) => !a.access);

  return (
    <main className="admin hub">
      <h1 className="hub-hello">Hello {user.name.split(' ')[0]}</h1>
      <p className="muted">Choose an app. You'll be signed in automatically.</p>
      {!ready && <p className="warn">Single sign-in isn't switched on yet (SSO_SECRET is not set on the server).</p>}
      {error && <p className="warn">{error}</p>}
      {apps === null ? <p className="muted">Loading…</p> : (
        <>
          <div className="tiles">
            {mine.map((a) => (
              <button key={a.id} className="tile" disabled={!!opening} onClick={() => open(a.id)}>
                <span className="tile-icon" aria-hidden>{ICON[a.id]}</span>
                <b>{a.name}</b>
                <span className="muted small">{a.description}</span>
                <span className="tile-foot small">{opening === a.id ? 'Opening…' : a.access}</span>
              </button>
            ))}
          </div>
          {!mine.length && <p className="muted">You don't have access to any apps yet. Ask an admin to give you access on the Team page.</p>}
          {others.length > 0 && <p className="muted small">Not available to you: {others.map((a) => a.name).join(', ')}.</p>}
        </>
      )}
    </main>
  );
}

function Team({ me }: { me: User }) {
  const [users, setUsers] = useState<User[]>([]);
  return (
    <AdminPage me={me} teamOnly onDataChanged={() => {}} onUsersChanged={setUsers}
      roleLabels={['Member (opens the apps they are given)', 'Admin (also manages the team and access)']}>
      {me.role === 'admin' && <Access users={users} onChange={(u) => setUsers(users.map((x) => (x.id === u.id ? u : x)))} />}
    </AdminPage>
  );
}

function Access({ users, onChange }: { users: User[]; onChange: (u: User) => void }) {
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const save = async (u: User, apps: AppAccess) => {
    setError(''); setSaved('');
    try {
      onChange(await setUserApps(u.id, apps));
      setSaved(`Saved ${u.name}'s access.`);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <section className="card">
      <h2>App access</h2>
      <p className="muted small">
        What each person can open from the hub, and as what. Projects, Quote Builder and MCS sign people in by email: an existing login there with the same email is used,
        and its role is set from here. Tasks and Outreach signs people in as its admin or as one of its team members: enter their Outreach username.
      </p>
      {saved && <p className="notice-inline">{saved}</p>}
      {error && <p className="warn">{error}</p>}
      <div className="scroll-x">
        <table className="lines team">
          <thead><tr><th>Person</th><th>Projects</th><th>Quote Builder</th><th>MCS</th><th>Tasks and Outreach</th><th></th></tr></thead>
          <tbody>{users.map((u) => <AccessRow key={u.id} user={u} onSave={(apps) => save(u, apps)} />)}</tbody>
        </table>
      </div>
    </section>
  );
}

function AccessRow({ user, onSave }: { user: User; onSave: (a: AppAccess) => void }) {
  const stored = user.apps ?? {};
  const [projects, setProjects] = useState(stored.projects ?? '');
  const [quotes, setQuotes] = useState(stored.quotes ?? '');
  const [mcs, setMcs] = useState(stored.mcs ?? '');
  const [outreach, setOutreach] = useState(stored.outreach === 'admin' ? 'admin' : stored.outreach ? 'team' : '');
  const [username, setUsername] = useState(stored.outreach?.startsWith('team:') ? stored.outreach.slice(5) : '');
  const role = (v: string) => (v === 'admin' || v === 'staff' ? v : undefined);
  const apps: AppAccess = { projects: role(projects), quotes: role(quotes), mcs: role(mcs), outreach: outreach === 'admin' ? 'admin' : outreach === 'team' && username ? `team:${username}` : undefined };
  const key = (a: AppAccess) => `${a.projects ?? ''}|${a.quotes ?? ''}|${a.mcs ?? ''}|${a.outreach ?? ''}`;
  const dirty = key(apps) !== key(stored);
  const roleSelect = (v: string, set: (v: string) => void) => (
    <select value={v} onChange={(e) => set(e.target.value)}>
      <option value="">No access</option><option value="staff">Staff</option><option value="admin">Admin</option>
    </select>
  );
  return (
    <tr>
      <td>{user.name}<div className="muted small">{user.email}</div></td>
      <td>{roleSelect(projects, setProjects)}</td>
      <td>{roleSelect(quotes, setQuotes)}</td>
      <td>{roleSelect(mcs, setMcs)}</td>
      <td>
        <div className="inline">
          <select value={outreach} onChange={(e) => setOutreach(e.target.value)}>
            <option value="">No access</option><option value="admin">Admin</option><option value="team">Team member</option>
          </select>
          {outreach === 'team' && <input placeholder="Outreach username" value={username} onChange={(e) => setUsername(e.target.value.toLowerCase().trim())} />}
        </div>
      </td>
      <td>{dirty && <button className="link strong" disabled={outreach === 'team' && !username} onClick={() => onSave(apps)}>Save</button>}</td>
    </tr>
  );
}
