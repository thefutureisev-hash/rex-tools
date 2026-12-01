import { SearchSelect } from './SearchSelect';
import { materialsTotal, type EvMaterial, type EvMaterialLine, type EvMaterials } from '../../shared/ev';
import { money, uid } from '../api';

/**
 * Materials for an EV job: the standard allowance, or an itemised list picked from
 * the materials price list (or typed in). Itemised materials show on the PDF as one
 * "Installation materials" line.
 */
export function MaterialsEditor({ value, onChange, catalogue, standardText, inherit }: {
  value: EvMaterials | null | undefined;
  onChange: (v: EvMaterials | null | undefined) => void;
  catalogue: EvMaterial[];
  /** e.g. "£100 per charger (7 kW)" */
  standardText: string;
  /** For options: offer "Same as the main option" (stored as undefined) */
  inherit?: string;
}) {
  const mode = value === undefined && inherit ? 'inherit' : value?.mode === 'itemised' ? 'itemised' : 'standard';
  const lines = value?.mode === 'itemised' ? value.lines : [];
  const setLines = (ls: typeof lines) => onChange({ mode: 'itemised', lines: ls });

  return (
    <div className="materials">
      <div className="seg">
        {inherit && <button type="button" className={mode === 'inherit' ? 'on' : ''} onClick={() => onChange(undefined)}>{inherit}</button>}
        <button type="button" className={mode === 'standard' ? 'on' : ''} onClick={() => onChange(inherit ? { mode: 'standard' } : null)}>Standard install ({standardText})</button>
        <button type="button" className={mode === 'itemised' ? 'on' : ''} onClick={() => onChange({ mode: 'itemised', lines })}>Itemised materials</button>
      </div>
      {mode === 'itemised' && (
        <>
          <MaterialLines lines={lines} onChange={setLines} catalogue={catalogue} />
          <p className="small"><b>Materials total {money(materialsTotal(value ?? null))}</b> (whole job; one line on the PDF)</p>
        </>
      )}
    </div>
  );
}

/** A materials table: pick items from the uploaded list (grouped by category) or type them in */
export function MaterialLines({ lines, onChange, catalogue }: {
  lines: EvMaterialLine[];
  onChange: (lines: EvMaterialLine[]) => void;
  catalogue: EvMaterial[];
}) {
  const setLine = (id: string, k: 'name' | 'unit' | 'cost' | 'qty', v: string) =>
    onChange(lines.map((l) => (l.id === id ? { ...l, [k]: k === 'name' || k === 'unit' ? v : +v } : l)));
  const groups = new Map<string, EvMaterial[]>();
  for (const m of catalogue) {
    const g = m.category || 'Other';
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g)!.push(m);
  }
  const grouped = [...groups.entries()].sort(([a], [b]) => (a === 'Other' ? 1 : b === 'Other' ? -1 : a.localeCompare(b)));
  return (
    <>
      {lines.length > 0 && (
        <div className="scroll-x">
          <table className="lines materials-table">
            <thead><tr><th>Item</th><th>Unit</th><th className="n">Cost each £</th><th className="n">Qty</th><th className="n">Total</th><th /></tr></thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.id}>
                  <td><input value={l.name} placeholder="Item" onChange={(e) => setLine(l.id, 'name', e.target.value)} /></td>
                  <td><input className="unit" value={l.unit} onChange={(e) => setLine(l.id, 'unit', e.target.value)} /></td>
                  <td className="n"><input type="number" min={0} step="0.01" value={l.cost || ''} onChange={(e) => setLine(l.id, 'cost', e.target.value)} /></td>
                  <td className="n"><input type="number" min={0} step="any" value={l.qty || ''} onChange={(e) => setLine(l.id, 'qty', e.target.value)} /></td>
                  <td className="n">{money((l.cost || 0) * (l.qty || 0))}</td>
                  <td><button className="link danger" onClick={() => onChange(lines.filter((x) => x.id !== l.id))}>✕</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="chips">
        {catalogue.length > 0 && (
          <SearchSelect className="add-material" value="" onChange={(e) => {
            const m = catalogue.find((x) => x.id === e.target.value);
            if (m) onChange([...lines, { id: uid(), materialId: m.id, name: m.name, unit: m.unit, cost: m.cost, qty: 1 }]);
          }}>
            <option value="">+ Add from the materials list…</option>
            {grouped.map(([g, ms]) => (
              <optgroup key={g} label={g}>
                {ms.map((m) => <option key={m.id} value={m.id}>{m.name} – £{m.cost.toFixed(2)} / {m.unit}{m.supplier ? ` · ${m.supplier}` : ''}</option>)}
              </optgroup>
            ))}
          </SearchSelect>
        )}
        <button className="chip" onClick={() => onChange([...lines, { id: uid(), materialId: null, name: '', unit: 'each', cost: 0, qty: 1 }])}>+ Add item by hand</button>
      </div>
      {catalogue.length === 0 && (
        <p className="muted small">No materials list uploaded yet: add the Materials tab to the EV charger price list on Team &amp; data to pick items from a list.</p>
      )}
    </>
  );
}
