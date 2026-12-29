import { useEffect, useState } from 'react';
import App from './App';
import { authEvents, getMe, IS_STATIC, signOut, type AppMode, type User } from './api';
import { McsApp } from './McsApp';
import { HubApp } from './HubApp';
import { ProjectsApp } from './ProjectsApp';
import { SignIn } from './components/SignIn';

const TEST_USER: User = { id: 'test', email: '', name: 'Test', role: 'admin', createdAt: '' };

/** Shows the sign-in (or first-time setup) screen until someone is signed in. */
export function Root() {
  const [app, setApp] = useState<AppMode>('quotes');
  const [hubUrl, setHubUrl] = useState('');
  const [state, setState] = useState<{ loading: boolean; user: User | null; setupNeeded: boolean }>(
    IS_STATIC ? { loading: false, user: TEST_USER, setupNeeded: false } : { loading: true, user: null, setupNeeded: false },
  );

  useEffect(() => {
    if (IS_STATIC) return;
    getMe()
      .then(({ app: mode, hubUrl: hub, ...r }) => { setApp(mode ?? 'quotes'); setHubUrl(hub ?? ''); setState({ loading: false, ...r }); })
      .catch(() => setState({ loading: false, user: null, setupNeeded: false }));
    const ended = () => setState((s) => ({ ...s, user: null }));
    authEvents.addEventListener('unauthorized', ended);
    return () => authEvents.removeEventListener('unauthorized', ended);
  }, []);

  if (state.loading) return <div className="signin-wrap"><p className="muted">Loading…</p></div>;
  if (!state.user) {
    return <SignIn app={app} hubUrl={hubUrl} setupNeeded={state.setupNeeded} onSignedIn={(user) => setState({ loading: false, user, setupNeeded: false })} />;
  }
  const signOutNow = () => { signOut().finally(() => setState({ loading: false, user: null, setupNeeded: false })); };
  // The MCS compliance site (mcs.rexperts.co.uk) runs this same build
  if (app === 'hub') return <HubApp key={state.user.id} user={state.user} onSignOut={signOutNow} />;
  if (app === 'projects') return <ProjectsApp key={state.user.id} user={state.user} hubUrl={hubUrl} onSignOut={signOutNow} />;
  if (app === 'mcs') return <McsApp key={state.user.id} user={state.user} hubUrl={hubUrl} onSignOut={signOutNow} />;
  return (
    <App
      key={state.user.id}
      user={state.user}
      hubUrl={hubUrl}
      onSignOut={signOutNow}
    />
  );
}
