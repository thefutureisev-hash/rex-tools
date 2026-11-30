import type { PriceLock } from '../../shared/types';

/** Shown on a saved quote whose prices are locked to when it was saved */
export function PriceLockBanner({ lock, onUnlock }: { lock: PriceLock | null | undefined; onUnlock: () => void }) {
  if (!lock) return null;
  const when = new Date(lock.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  return (
    <div className="price-lock">
      <span>🔒 Prices locked to {when}, when this quote was saved, so it shows the same figures as before.</span>
      <button type="button" className="link" onClick={onUnlock}>Re-price with current prices</button>
    </div>
  );
}
