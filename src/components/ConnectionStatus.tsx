import { useEffect, useState } from 'react';
import { pendingCount, syncOutbox } from '../quoteStore';

interface InstallPrompt extends Event { prompt: () => Promise<void> }

/**
 * Online/offline badge for the top bar. Uploads quotes saved on this device when
 * the connection comes back, and offers "Install app" where the browser allows it.
 */
export function ConnectionStatus() {
  const [online, setOnline] = useState(navigator.onLine);
  const [pending, setPending] = useState(0);
  const [note, setNote] = useState('');
  const [install, setInstall] = useState<InstallPrompt | null>(null);

  useEffect(() => {
    const refresh = () => pendingCount().then(setPending).catch(() => {});
    const sync = async () => {
      const n = await syncOutbox().catch(() => 0);
      if (n) setNote(`${n} quote${n > 1 ? 's' : ''} saved offline uploaded`);
      refresh();
    };
    const up = () => { setOnline(true); sync(); };
    const down = () => setOnline(false);
    const offer = (e: Event) => { e.preventDefault(); setInstall(e as InstallPrompt); };
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    window.addEventListener('beforeinstallprompt', offer);
    sync();
    const t = setInterval(() => (navigator.onLine ? sync() : refresh()), 60_000);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
      window.removeEventListener('beforeinstallprompt', offer);
      clearInterval(t);
    };
  }, []);
  useEffect(() => { if (note) { const t = setTimeout(() => setNote(''), 6000); return () => clearTimeout(t); } }, [note]);

  return (
    <div className="conn">
      {!online && <span className="conn-badge offline" title="Quotes are priced on this device and saved here until you're back online">Offline</span>}
      {pending > 0 && <span className="conn-badge pending" title="Will upload when online">{pending} waiting to upload</span>}
      {note && <span className="conn-badge ok">{note}</span>}
      {install && (
        <button type="button" className="link" onClick={async () => { await install.prompt(); setInstall(null); }}>Install app</button>
      )}
    </div>
  );
}
