import { useEffect, useState } from 'react';
import type { User } from './api';
import { AdminPage } from './components/AdminPage';
import { Compliance } from './components/compliance/Compliance';

/** The MCS compliance site: job files, company records and assessment readiness, plus the team. */
export function McsApp({ user, onSignOut, hubUrl = '' }: { user: User; onSignOut: () => void; hubUrl?: string }) {
  const isAdmin = user.role === 'admin';
  const [page, setPage] = useState<'mcs' | 'team'>('mcs');
  useEffect(() => { document.title = 'Rexperts MCS Compliance'; }, []);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">Rexperts <span>MCS Compliance</span></div>
        <nav className="tabs">
          <button className={page === 'mcs' ? 'active' : ''} onClick={() => setPage('mcs')}>Compliance</button>
        </nav>
        <div className="account">
          {hubUrl && <a className="link" href={hubUrl}>All apps</a>}
          <button className={`link${page === 'team' ? ' current' : ''}`} onClick={() => setPage('team')}>{isAdmin ? 'Team' : 'Account'}</button>
          <span className="who" title={user.email}>{user.name}</span>
          <button className="link" onClick={onSignOut}>Sign out</button>
        </div>
      </header>
      {page === 'mcs' && <Compliance isAdmin={isAdmin} me={user.name || user.email} />}
      {page === 'team' && <AdminPage me={user} teamOnly onDataChanged={() => {}} />}
    </div>
  );
}
