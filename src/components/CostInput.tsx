import { useEffect, useState } from 'react';

/**
 * An internal cost that can be overridden by hand. Typing a figure replaces the
 * standard cost for this quote; ↺ puts the standard cost back.
 */
export function CostInput({ value, overridden, standard, onSet }: {
  value: number;
  overridden?: boolean;
  standard?: number;
  onSet: (v: number | null) => void;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => {
    const t = draft.trim();
    if (t === '') { onSet(null); return; }
    const n = Number(t.replace(/[£,]/g, ''));
    if (Number.isFinite(n) && n >= 0 && n !== value) onSet(n);
    else setDraft(String(value));
  };
  return (
    <span className={`cost-input${overridden ? ' overridden' : ''}`}>
      <input
        inputMode="decimal"
        value={draft}
        title={overridden ? `Entered by hand (standard £${standard?.toLocaleString('en-GB')})` : 'Our cost: type to override'}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
      />
      {overridden && <button type="button" className="link" title="Back to the standard cost" onClick={() => onSet(null)}>↺</button>}
    </span>
  );
}

/** Set or clear one override in a map */
export const withOverride = (m: Record<string, number> | undefined, key: string, v: number | null) => {
  const next = { ...(m ?? {}) };
  if (v == null) delete next[key];
  else next[key] = v;
  return next;
};
