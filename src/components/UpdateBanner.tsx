import { useEffect, useState } from 'react';

/** The app's own script, e.g. /assets/index-AbC123.js */
const current = () => document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/index-"]')?.src.split('/').pop() ?? null;

/**
 * Tells the user when a newer version of the app has been put live, so a device that keeps the
 * app open (or the installed app) doesn't go on pricing with old rules. Checked when the app
 * comes back into view and every 10 minutes.
 */
export function UpdateBanner() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const mine = current();
    if (!mine) return;
    let stop = false;
    const check = async () => {
      if (stop || document.visibilityState !== 'visible' || !navigator.onLine) return;
      try {
        const html = await (await fetch('/', { cache: 'no-store', headers: { 'Cache-Control': 'no-cache' } })).text();
        const live = /\/assets\/(index-[\w-]+\.js)/.exec(html)?.[1];
        if (live && live !== mine) setReady(true);
      } catch { /* offline: check later */ }
    };
    const t = setInterval(check, 10 * 60 * 1000);
    document.addEventListener('visibilitychange', check);
    const first = setTimeout(check, 5000);
    return () => { stop = true; clearInterval(t); clearTimeout(first); document.removeEventListener('visibilitychange', check); };
  }, []);
  if (!ready) return null;
  return (
    <div className="update-banner" role="status">
      <span>A new version of the Quote Builder is available. Save what you're working on, then reload to use it.</span>
      <button type="button" onClick={() => location.reload()}>Reload now</button>
    </div>
  );
}
