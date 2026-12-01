import { SearchSelect } from './SearchSelect';
import { newEvAddOn, type EvAddOn, type EvSettings } from '../../shared/ev';
import { num, uid } from '../api';

/** Optional EV charging on a solar quote: included in the total, or as an optional extra */
export function EvAddOnCard({ value, onChange, ev, allowCommercial }: {
  value: EvAddOn | null | undefined;
  onChange: (v: EvAddOn | null) => void;
  ev: EvSettings | undefined;
  /** Commercial quotes can choose commercial EV (lines typed in) */
  allowCommercial?: boolean;
}) {
  const on = !!value;
  const set = <K extends keyof EvAddOn>(k: K, v: EvAddOn[K]) => value && onChange({ ...value, [k]: v });
  const setLine = (i: number, k: 'description' | 'qty' | 'cost' | 'price', v: string) =>
    value && set('lines', value.lines.map((l, j) => (j === i ? { ...l, [k]: k === 'description' ? v : +v } : l)));
  return (
    <section className="card">
      <label className="toggle">
        <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked ? newEvAddOn(ev) : null)} />
        <h2 style={{ margin: 0 }}>Add EV charging</h2>
      </label>
      {value && ev && (
        <>
          <div className="grid" style={{ marginTop: 12 }}>
            <label className="span2">On the quote
              <div className="seg">
                <button type="button" className={value.mode === 'included' ? 'on' : ''} onClick={() => set('mode', 'included')}>Included in the total</button>
                <button type="button" className={value.mode === 'optional' ? 'on' : ''} onClick={() => set('mode', 'optional')}>Optional extra (priced separately)</button>
              </div>
            </label>
            {allowCommercial && (
              <label className="span2">Pricing
                <div className="seg">
                  <button type="button" className={value.pricing === 'standard' ? 'on' : ''} onClick={() => set('pricing', 'standard')}>Standard charger</button>
                  <button type="button" className={value.pricing === 'commercial' ? 'on' : ''} onClick={() => set('pricing', 'commercial')}>Commercial EV (enter lines)</button>
                </div>
              </label>
            )}
            {value.pricing === 'standard' && (
              <>
                <label className="span2">Charger
                  <SearchSelect value={value.chargerId} onChange={(e) => set('chargerId', e.target.value)}>
                    {ev.chargers.map((c) => <option key={c.id} value={c.id}>{c.brand} {c.name} (cost £{num(c.cost)}){c.supplier ? ` · ${c.supplier}` : ""}</option>)}
                  </SearchSelect>
                </label>
                <label>Number of chargers
                  <input type="number" min={1} value={value.qty} onChange={(e) => set('qty', Math.max(1, +e.target.value))} />
                </label>
              </>
            )}
          </div>
          {value.pricing === 'commercial' && (
            <>
              {value.lines.map((l, i) => (
                <div className="extra ev-line" key={l.id}>
                  <input placeholder="Description, e.g. 22 kW twin-socket charger with payment terminal" value={l.description} onChange={(e) => setLine(i, 'description', e.target.value)} />
                  <input type="number" min={1} title="Quantity" value={l.qty} onChange={(e) => setLine(i, 'qty', e.target.value)} />
                  <input type="number" min={0} placeholder="Cost £" title="Our cost each" value={l.cost || ''} onChange={(e) => setLine(i, 'cost', e.target.value)} />
                  <input type="number" min={0} placeholder="Price £" title="Price each to the client" value={l.price || ''} onChange={(e) => setLine(i, 'price', e.target.value)} />
                  <button className="link danger" onClick={() => set('lines', value.lines.filter((x) => x.id !== l.id))}>✕</button>
                </div>
              ))}
              <div className="chips">
                <button className="chip" onClick={() => set('lines', [...value.lines, { id: uid(), description: '', qty: 1, cost: 0, price: 0 }])}>+ EV line</button>
              </div>
            </>
          )}
          <p className="muted small">
            EV charging is always charged at {ev.vatRate}% VAT; the solar keeps the VAT rate chosen below.
            {value.pricing === 'standard' ? ' Priced like an EV quote: charger + materials + labour + profit.' : ' Enter quantity, our cost each and the price each.'}
          </p>
        </>
      )}
    </section>
  );
}

/**
 * A cost typed against an EV line in the internal cost view ("ev:" keys). The view shows
 * whole-quote figures, so standard-charger costs are stored per charger and commercial
 * lines as the cost each.
 */
export function evOverride(a: EvAddOn, key: string, v: number | null): EvAddOn {
  const k = key.replace(/^ev:/, '');
  if (k.startsWith('line:')) {
    const id = k.slice(5);
    return { ...a, lines: a.lines.map((l) => (l.id === id ? { ...l, cost: v == null ? 0 : v / Math.max(1, l.qty || 1) } : l)) };
  }
  const next = { ...(a.costOverrides ?? {}) };
  if (v == null) delete next[k];
  else next[k] = v / Math.max(1, a.qty || 1);
  return { ...a, costOverrides: next };
}
