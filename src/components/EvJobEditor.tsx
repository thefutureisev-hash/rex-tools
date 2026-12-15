import { chargerBand, type EvSettings } from '../../shared/ev';
import { groundworksCost, type EvChargerLine, type EvCommercialParts, type EvCommercialResult, type EvCommercialSettings, type EvGroundworks, type EvLabourLine } from '../../shared/evCommercial';
import { money, num, uid } from '../api';
import { MaterialLines } from './MaterialsEditor';
import { SearchSelect } from './SearchSelect';

/**
 * The costing of an EV job: chargers, materials, labour, groundworks, other costs and profit.
 * Used on the commercial EV quote and for EV charging on developer quotes.
 */
export function EvJobEditor({ value, set, ev, s, view, label, prefix }: {
  value: EvCommercialParts;
  set: <K extends keyof EvCommercialParts>(k: K, v: EvCommercialParts[K]) => void;
  ev: EvSettings;
  s: EvCommercialSettings;
  view: EvCommercialResult | null;
  /** Shown after the Chargers heading, e.g. the option being edited */
  label?: string;
  /** Put before each heading, e.g. "EV" on a solar quote */
  prefix?: string;
}) {
  const h = (t: string) => (prefix ? `${prefix} ${t.toLowerCase()}` : t);
  const setCharger = (id: string, c: Partial<EvChargerLine>) => set('chargers', value.chargers.map((x) => (x.id === id ? { ...x, ...c } : x)));
  const setLabour = (id: string, c: Partial<EvLabourLine>) => set('labour', value.labour.map((x) => (x.id === id ? { ...x, ...c } : x)));
  const ground = value.groundworks ?? [];
  const setGround = (id: string, c: Partial<EvGroundworks>) => set('groundworks', ground.map((x) => (x.id === id ? { ...x, ...c } : x)));
  const addGround = () => {
    const sf = s.surfaces[0];
    set('groundworks', [...ground, { id: uid(), surface: sf?.id ?? 'grass', method: 'perMetre', metres: 0, rate: sf?.ratePerMetre ?? 0, cost: 0 }]);
  };
  const setOther = (id: string, c: { description?: string; cost?: number }) => set('other', value.other.map((x) => (x.id === id ? { ...x, ...c } : x)));

  return (
    <>
    <section className="card">
      <h2>{h('Chargers')}{label ? ` – ${label}` : ''}</h2>
      {value.chargers.map((l) => {
        const c = ev.chargers.find((x) => x.id === l.chargerId);
        return (
          <div key={l.id} className="charger-line">
            <SearchSelect value={l.chargerId} onChange={(e) => setCharger(l.id, { chargerId: e.target.value })}>
              {[7, 22].map((p) => (
                <optgroup key={p} label={p === 22 ? 'Three-phase (above 7.4 kW)' : 'Single-phase (up to 7.4 kW)'}>
                  {ev.chargers.filter((c) => chargerBand(c) === String(p)).map((c) => (
                    <option key={c.id} value={c.id}>{c.brand} {c.name} (cost £{num(c.cost)}){c.supplier ? ` · ${c.supplier}` : ''}</option>
                  ))}
                </optgroup>
              ))}
            </SearchSelect>
            <input type="number" min={1} title="Number of chargers" value={l.qty || ''} onChange={(e) => setCharger(l.id, { qty: Math.max(0, Math.round(+e.target.value)) })} />
            <span className="small n">{money((c?.cost ?? 0) * (l.qty || 0))}</span>
            <button className="link danger" disabled={value.chargers.length < 2} onClick={() => set('chargers', value.chargers.filter((x) => x.id !== l.id))}>✕</button>
          </div>
        );
      })}
      <div className="chips">
        <button className="chip" onClick={() => set('chargers', [...value.chargers, { id: uid(), chargerId: value.chargers[value.chargers.length - 1]?.chargerId ?? '', qty: 1 }])}>+ Another charger type</button>
        {view && <span className="small"><b>{view.chargers}</b> charger{view.chargers === 1 ? '' : 's'} · cost {money(view.costs.chargers)}</span>}
      </div>
    </section>

    <section className="card">
      <h2>{h('Materials')}</h2>
      <p className="muted small">Cable, containment, protection, boards, posts… from the materials list on the EV price list, or typed in. One "Installation materials" line on the PDF.</p>
      <MaterialLines lines={value.materials} onChange={(v) => set('materials', v)} catalogue={ev.materials ?? []} />
      {view && <p className="small"><b>Materials cost {money(view.costs.materials)}</b></p>}
    </section>

    <section className="card">
      <h2>{h('Labour')}</h2>
      {value.labour.length > 0 && (
        <div className="scroll-x">
          <table className="lines materials-table">
            <thead><tr><th>Labour</th><th>Unit</th><th className="n">Qty</th><th className="n">Rate £</th><th className="n">Total</th><th /></tr></thead>
            <tbody>
              {value.labour.map((l) => (
                <tr key={l.id}>
                  <td><input value={l.description} placeholder="e.g. Electrician" onChange={(e) => setLabour(l.id, { description: e.target.value })} /></td>
                  <td><input className="unit" value={l.unit} onChange={(e) => setLabour(l.id, { unit: e.target.value })} /></td>
                  <td className="n"><input type="number" min={0} step="any" value={l.qty || ''} onChange={(e) => setLabour(l.id, { qty: +e.target.value })} /></td>
                  <td className="n"><input type="number" min={0} step="any" value={l.rate || ''} placeholder="£" onChange={(e) => setLabour(l.id, { rate: +e.target.value })} /></td>
                  <td className="n">{money((l.qty || 0) * (l.rate || 0))}</td>
                  <td><button className="link danger" onClick={() => set('labour', value.labour.filter((x) => x.id !== l.id))}>✕</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="chips">
        {s.labourPresets.map((p) => (
          <button key={p.description} className="chip" onClick={() => set('labour', [...value.labour, { id: uid(), description: p.description, unit: p.unit, qty: 1, rate: p.rate }])}>+ {p.description} ({p.unit}{p.rate ? ` £${num(p.rate)}` : ''})</button>
        ))}
        <button className="chip" onClick={() => set('labour', [...value.labour, { id: uid(), description: '', unit: 'day', qty: 1, rate: 0 }])}>+ Labour</button>
        {view && <span className="small"><b>Labour cost {money(view.costs.labour)}</b></span>}
      </div>
    </section>

    <section className="card">
      <div className="card-head">
        <h2>{h('Groundworks')}</h2>
        <label className="toggle">
          <input type="checkbox" checked={ground.length > 0} onChange={(e) => (e.target.checked ? addGround() : set('groundworks', []))} /> Groundworks needed
        </label>
      </div>
      {ground.length > 0 && (
        <>
          <p className="muted small">One row per run: the surface, then either metres × rate or a fixed price (e.g. a subcontractor's quote). Shows on the PDF as one "Groundworks" line.</p>
          {ground.map((g) => {
            const sf = s.surfaces.find((x) => x.id === g.surface);
            return (
              <div key={g.id} className="ground">
                <select value={g.surface} onChange={(e) => {
                  const next = s.surfaces.find((x) => x.id === e.target.value);
                  setGround(g.id, { surface: e.target.value, ...(next?.ratePerMetre && !g.rate ? { rate: next.ratePerMetre } : {}) });
                }}>
                  {s.surfaces.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
                </select>
                <div className="seg">
                  <button type="button" className={g.method === 'perMetre' ? 'on' : ''} onClick={() => setGround(g.id, { method: 'perMetre' })}>Per metre</button>
                  <button type="button" className={g.method === 'fixed' ? 'on' : ''} onClick={() => setGround(g.id, { method: 'fixed' })}>Fixed price</button>
                </div>
                {g.method === 'perMetre' ? (
                  <>
                    <label className="inline">m<input type="number" min={0} step="any" value={g.metres || ''} onChange={(e) => setGround(g.id, { metres: +e.target.value })} /></label>
                    <label className="inline">£/m<input type="number" min={0} step="any" value={g.rate || ''} placeholder={sf?.ratePerMetre ? String(sf.ratePerMetre) : '£'} onChange={(e) => setGround(g.id, { rate: +e.target.value })} /></label>
                  </>
                ) : (
                  <label className="inline">Cost £<input type="number" min={0} step="any" value={g.cost || ''} onChange={(e) => setGround(g.id, { cost: +e.target.value })} /></label>
                )}
                <span className="small n">{money(groundworksCost(g))}</span>
                <button className="link danger" onClick={() => set('groundworks', ground.filter((x) => x.id !== g.id))}>✕</button>
                <input className="span-all" placeholder="Note (optional, internal): e.g. car park to bay 3, 600 mm deep" value={g.description ?? ''} onChange={(e) => setGround(g.id, { description: e.target.value })} />
              </div>
            );
          })}
          <div className="chips">
            <button className="chip" onClick={addGround}>+ Another run</button>
            {view && <span className="small"><b>Groundworks cost {money(view.costs.groundworks)}</b></span>}
          </div>
        </>
      )}
    </section>

    <section className="card">
      <h2>{h('Other costs')}</h2>
      <p className="muted small">Subcontractors, hire, supply upgrade, bay markings, signage… Each shows as its own line on the PDF.</p>
      {value.other.map((o) => (
        <div className="extra other" key={o.id}>
          <input placeholder="Description" value={o.description} onChange={(e) => setOther(o.id, { description: e.target.value })} />
          <input type="number" min={0} placeholder="Cost £" title="Our cost" value={o.cost || ''} onChange={(e) => setOther(o.id, { cost: +e.target.value })} />
          <button className="link danger" onClick={() => set('other', value.other.filter((y) => y.id !== o.id))}>✕</button>
        </div>
      ))}
      <div className="chips">
        <button className="chip" onClick={() => set('other', [...value.other, { id: uid(), description: '', cost: 0 }])}>+ Other cost</button>
      </div>
    </section>

    <section className="card">
      <h2>{h('Profit')}</h2>
      <div className="grid">
        <label className="span2">Add profit as
          <div className="seg">
            <button type="button" className={value.profit.mode === 'perCharger' ? 'on' : ''} onClick={() => set('profit', { mode: 'perCharger', value: s.profitPerCharger, worksPct: s.worksUpliftPct })}>£ per charger + % on groundworks &amp; other costs</button>
            <button type="button" className={value.profit.mode === 'margin' ? 'on' : ''} onClick={() => set('profit', { mode: 'margin', value: s.marginPct })}>% uplift on the whole job</button>
          </div>
        </label>
        <label>{value.profit.mode === 'margin' ? 'Uplift on cost %' : 'Profit per charger £'}
          <input type="number" min={0} step="any" value={value.profit.value} onChange={(e) => set('profit', { ...value.profit, value: +e.target.value })} />
        </label>
        {value.profit.mode === 'perCharger' && (
          <label>Uplift on groundworks &amp; other costs %
            <input type="number" min={0} step="any" value={value.profit.worksPct ?? s.worksUpliftPct} onChange={(e) => set('profit', { ...value.profit, worksPct: +e.target.value })} />
          </label>
        )}
      </div>
      <p className="muted small">
        {value.profit.mode === 'perCharger'
          ? 'Simple installs: the £ per charger covers the standard work, and digging or other extra works get their own uplift on top.'
          : 'Complex jobs: the same % is added to every cost, chargers, materials, labour, groundworks and the rest.'}
      </p>
      {view && view.cost > 0 && (
        <p className="small">
          Profit {money(view.plannedProfit)} on cost {money(view.cost)}
          {' '}= {view.chargers ? `${money(view.plannedProfit / view.chargers)} per charger, ` : ''}{num(view.cost ? (view.plannedProfit / view.cost) * 100 : 0, 1)}% uplift. Minimum £{s.profitPerCharger} per charger.
        </p>
      )}
    </section>
    </>
  );
}
