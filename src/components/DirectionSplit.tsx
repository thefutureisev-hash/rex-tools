import { arrayYield, ORIENTATION_LABELS, type DirectionSplit } from '../../shared/pricing';
import type { Orientation, Settings } from '../../shared/types';

/**
 * Under the Orientation choice: optionally say how many panels face each way
 * (e.g. 8 south + 8 north). Pricing still uses the total; generation is worked out
 * per direction and added up.
 */
export function DirectionSplitEditor({ orientation, panels, value, onChange, settings, className }: {
  orientation: Orientation;
  panels: number;
  value: DirectionSplit[] | null | undefined;
  onChange: (v: DirectionSplit[] | null) => void;
  settings: Pick<Settings, 'specificYield'> | null;
  className?: string;
}) {
  const rows = value ?? [];
  const on = rows.length > 0;
  const given = rows.reduce((t, x) => t + (x.panels || 0), 0);
  const rest = panels - given;
  const y = settings ? arrayYield(orientation, panels, rows, settings) : null;
  const setRow = (i: number, r: Partial<DirectionSplit>) => onChange(rows.map((x, j) => (j === i ? { ...x, ...r } : x)));
  const dirs = Object.keys(ORIENTATION_LABELS).filter((o) => o !== 'E_W') as Orientation[];

  if (!on) {
    return (
      <div className={`direction-split ${className ?? ''}`}>
        <button type="button" className="link" onClick={() => {
          const half = Math.floor(panels / 2);
          onChange([{ orientation: orientation === 'E_W' ? 'E' : orientation, panels: panels - half }, { orientation: orientation === 'E_W' ? 'W' : 'N', panels: half }]);
        }}>Split panels by direction…</button>
      </div>
    );
  }
  return (
    <div className={`direction-split on ${className ?? ''}`}>
      <div className="small"><b>Panels by direction</b> (for the generation estimate; pricing uses the total)</div>
      {rows.map((r, i) => (
        <div key={i} className="dir-row">
          <select value={r.orientation} onChange={(e) => setRow(i, { orientation: e.target.value as Orientation })}>
            {dirs.map((o) => <option key={o} value={o}>{ORIENTATION_LABELS[o]}{settings ? ` (${settings.specificYield[o]} kWh/kWp)` : ''}</option>)}
          </select>
          <input type="number" min={0} value={r.panels || ''} onChange={(e) => setRow(i, { panels: Math.max(0, Math.round(+e.target.value)) })} />
          <span className="small muted">panels</span>
          <button type="button" className="link danger" onClick={() => onChange(rows.length > 1 ? rows.filter((_, j) => j !== i) : null)}>✕</button>
        </div>
      ))}
      <div className="dir-foot small">
        <button type="button" className="link" onClick={() => onChange([...rows, { orientation: 'S', panels: Math.max(0, rest) }])}>+ Direction</button>
        <span className={rest < 0 ? 'bad' : 'muted'}>
          {given} of {panels} panels given a direction
          {rest > 0 ? `; the other ${rest} face ${ORIENTATION_LABELS[orientation].toLowerCase()}` : rest < 0 ? ` – ${-rest} too many` : ''}
          {y ? ` · ≈ ${y.perKwp} kWh/kWp overall` : ''}
        </span>
        <button type="button" className="link" onClick={() => onChange(null)}>Remove split</button>
      </div>
    </div>
  );
}
