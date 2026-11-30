import { useEffect, useState } from 'react';
import { installEvents, installSteps, isInstalled, promptInstall } from '../install';
import { pendingCount, syncOutbox } from '../quoteStore';


/**
 * Online/offline badge for the top bar. Uploads quotes saved on this device when
 * the connection comes back, and offers "Install app" where the browser allows it.
 */
export function ConnectionStatus() {
  const [online, setOnline] = useState(navigator.onLine);
  const [pending, setPending] = useState(0);
  const [note, setNote] = useState('');
  const [, redraw] = useState(0);
  const [help, setHelp] = useState(false);

  useEffect(() => {
    const refresh = () => pendingCount().then(setPending).catch(() => {});
    const sync = async () => {
      const n = await syncOutbox().catch(() => 0);
      if (n) setNote(`${n} quote${n > 1 ? 's' : ''} saved offline uploaded`);
      refresh();
    };
    const up = () => { setOnline(true); sync(); };
    const down = () => setOnline(false);
    const offer = () => redraw((n) => n + 1);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    installEvents.addEventListener('change', offer);
    sync();
    const t = setInterval(() => (navigator.onLine ? sync() : refresh()), 60_000);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
      installEvents.removeEventListener('change', offer);
      clearInterval(t);
    };
  }, []);
  useEffect(() => { if (note) { const t = setTimeout(() => setNote(''), 6000); return () => clearTimeout(t); } }, [note]);

  return (
    <div className="conn">
      {!online && <span className="conn-badge offline" title="Quotes are priced on this device and saved here until you're back online">Offline</span>}
      {pending > 0 && <span className="conn-badge pending" title="Will upload when online">{pending} waiting to upload</span>}
      {note && <span className="conn-badge ok">{note}</span>}
      {!isInstalled() && (
        <span className="install">
          <button type="button" className="link" onClick={async () => { if (!(await promptInstall())) setHelp((h) => !h); }}>
            Install app
          </button>
          {help && (
            <div className="install-help" role="dialog">
              <strong>Install REX Quotes</strong>
              <ol>{installSteps().map((s) => <li key={s}>{s}</li>)}</ol>
              <button type="button" className="link" onClick={() => setHelp(false)}>Close</button>
            </div>
          )}
        </span>
      )}
    </div>
  );
}
