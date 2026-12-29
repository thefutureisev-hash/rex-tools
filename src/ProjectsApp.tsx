import { useEffect, useState } from 'react';
import type { User } from './api';
import { AdminPage } from './components/AdminPage';
import { ProjectList } from './components/projects/ProjectList';
import { ProjectPage } from './components/projects/ProjectPage';
import { listPipeline } from './projectsApi';
import type { MondayState, ProjectSummary } from '../shared/projects';

type Tab = 'enquiries' | 'projects' | 'closed';
const TABS: [Tab, string][] = [['enquiries', 'Enquiries'], ['projects', 'Projects'], ['closed', 'Paused & closed']];
const inTab = (p: ProjectSummary, t: Tab) => (t === 'enquiries' ? p.phase === 'enquiry' : t === 'projects' ? p.phase === 'project' : p.phase === 'paused' || p.phase === 'closed');
const openId = () => new URLSearchParams(window.location.search).get('project');

/** The Projects site: enquiries with their reviews, live projects, and a page for each. */
export function ProjectsApp({ user, onSignOut, hubUrl = '' }: { user: User; onSignOut: () => void; hubUrl?: string }) {
  const isAdmin = user.role === 'admin';
  const [tab, setTab] = useState<Tab>('enquiries');
  const [team, setTeam] = useState(false);
  const [open, setOpen] = useState<string | null>(openId);
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [monday, setMonday] = useState<MondayState | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = async (refresh = false) => {
    setBusy(true);
    setError('');
    try {
      const r = await listPipeline(refresh);
      setProjects(r.projects);
      setMonday(r.monday);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => { document.title = 'Rexperts Projects'; void load(); }, []);
  // Each project has its own address, so links from agents and the Back button work
  useEffect(() => {
    const back = () => { setOpen(openId()); setTeam(false); };
    window.addEventListener('popstate', back);
    return () => window.removeEventListener('popstate', back);
  }, []);
  const go = (id: string | null) => {
    if (id !== open) window.history.pushState(null, '', id ? `/?project=${encodeURIComponent(id)}` : '/');
    setOpen(id);
    setTeam(false);
    window.scrollTo(0, 0);
  };

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">Rexperts <span>Projects</span></div>
        <nav className="tabs">
          {TABS.map(([id, label]) => (
            <button key={id} className={!team && !open && tab === id ? 'active' : ''} onClick={() => { setTab(id); go(null); }}>
              {label}{projects ? ` (${projects.filter((p) => inTab(p, id)).length})` : ''}
            </button>
          ))}
        </nav>
        <div className="account">
          {hubUrl && <a className="link" href={hubUrl}>All apps</a>}
          <button className={`link${team ? ' current' : ''}`} onClick={() => setTeam(true)}>{isAdmin ? 'Team' : 'Account'}</button>
          <span className="who" title={user.email}>{user.name}</span>
          <button className="link" onClick={onSignOut}>Sign out</button>
        </div>
      </header>
      {team ? (
        <AdminPage me={user} teamOnly onDataChanged={() => {}} roleLabels={['Staff (projects and reviews)', 'Admin (team too)']} aiText={<>
          Claude's agents can read the project list and save their enquiry reviews here for you to read. They can't send emails, change Monday or delete anything.
          To connect, add a custom connector in Claude named <b>Rexperts Projects</b> with this address, then sign in:
        </>} />
      ) : open ? (
        <ProjectPage key={open} id={open} all={projects ?? []} onBack={() => go(null)} onLinked={(id) => { go(id); void load(); }} />
      ) : (
        <ProjectList key={tab} enquiries={tab === 'enquiries'} projects={projects?.filter((p) => inTab(p, tab)) ?? null}
          monday={monday} error={error} busy={busy} onRefresh={() => load(true)} onOpen={go} />
      )}
    </div>
  );
}
