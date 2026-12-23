import { SearchSelect } from './SearchSelect';
import { DirectionSplitEditor } from './DirectionSplit';
import { isCustomSku } from '../../shared/custom';
import { choose, InverterOptions, MANUAL, ManualFields, ProductOptions, selectValue } from './ManualProduct';
import { optionKey, ORIENTATION_LABELS, ROOF_LABELS } from '../../shared/pricing';
import type { AcConnection, HouseTypeInput, HouseTypeResult, Orientation, Product, RoofType, Settings } from '../../shared/types';
import { num, supplierLabel } from '../api';

interface Props {
  /** AC works switched off for the quote: connected by others at the AC isolator */
  acOff?: boolean;
  value: HouseTypeInput;
  products: Product[];
  result?: HouseTypeResult;
  onChange: (v: HouseTypeInput) => void;
  onRemove?: () => void;
  onDuplicate: () => void;
  /** Products picked in this quote's house types, listed first */
  used: { panel: Set<string>; inverter: Set<string>; battery: Set<string> };
  settings?: Pick<Settings, 'specificYield' | 'maxDcAcRatio'> | null;
}

const gbp = (n: number) => `£${n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const stockLabel = (p: Product) =>
  p.stock === null ? '' : p.stock > 0 ? `, ${p.stock} in stock` : `, out of stock ${p.leadTimeDays}d`;
const by = <T,>(f: (x: T) => number) => (a: T, b: T) => f(a) - f(b);

export function HouseTypeCard({ value, products, result, onChange, onRemove, onDuplicate, used, settings, acOff }: Props) {
  const set = <K extends keyof HouseTypeInput>(k: K, v: HouseTypeInput[K]) => onChange({ ...value, [k]: v });
  const panels = products.filter((p) => p.category === 'panel').sort(by((p) => (p.watts ?? 0) * 1e4 + p.costPrice));
  const sup = supplierLabel(products);
  const inverters = products.filter((p) => p.category === 'inverter').sort(by((p) => (p.acKw ?? 0) * 1e4 + p.costPrice));
  const batteries = products.filter((p) => p.category === 'battery').sort(by((p) => (p.capacityKwh ?? 0) * 1e4 + p.costPrice));
  // Only offer bundles on the right phase, to keep the list manageable
  const bundles = products
    .filter((p) => p.category === 'bundle' && (p.phase === value.phase || p.sku === value.batterySku))
    .sort(by((p) => (p.acKw ?? 0) * 1e4 + (p.capacityKwh ?? 0)));

  const panel = products.find((p) => p.sku === value.panelSku);
  const watts = isCustomSku(value.panelSku) ? value.custom?.panel?.watts ?? 0 : panel?.watts ?? 0;
  const kWp = (watts * value.panelCount) / 1000;
  const maxRatio = value.orientation === 'E_W' ? settings?.maxDcAcRatio?.E_W ?? 1.5 : settings?.maxDcAcRatio?.default ?? 1.3;
  const needsHybrid = products.find((p) => p.sku === value.batterySku)?.category === 'battery';

  return (
    <section className="card">
      <div className="card-head">
        <input
          className="title-input"
          value={value.name}
          placeholder="House type name"
          onChange={(e) => set('name', e.target.value)}
        />
        <div className="card-actions">
          <label className="inline option-pick" title="House types in the same option are added together; different options are alternatives, each with its own total">
            Option
            <select value={optionKey(value)} onChange={(e) => set('option', e.target.value)}>
              {'ABCDEF'.split('').map((l) => <option key={l} value={l}>{l}</option>)}
            </select>
          </label>
          <button type="button" className="link" onClick={onDuplicate}>Duplicate</button>
          {onRemove && <button type="button" className="link danger" onClick={onRemove}>Remove</button>}
        </div>
      </div>

      <div className="grid">
        <label>Number of plots
          <input type="number" min={0} value={value.plots} onChange={(e) => set('plots', +e.target.value)} />
        </label>
        <label>Supply
          <select value={value.phase} onChange={(e) => set('phase', +e.target.value as 1 | 3)}>
            <option value={1}>Single phase</option>
            <option value={3}>Three phase</option>
          </select>
        </label>

        <label className="span2">Panel
          <SearchSelect value={selectValue(value.panelSku)} onChange={(e) => onChange(choose(value, value.id, 'panel', e.target.value, 'panelSku'))}>
            <option value={MANUAL}>Enter manually…</option>
            <ProductOptions items={panels} used={used.panel} label="All panels" render={(p) => (
              <option key={p.sku} value={p.sku}>{p.brand} {p.name} ({gbp(p.costPrice)}{stockLabel(p)}){sup(p)}</option>
            )} />
          </SearchSelect>
        </label>
        {isCustomSku(value.panelSku) && <ManualFields kind="panel" custom={value.custom} onChange={(c) => set('custom', c)} />}
        <label>Panels per plot
          <input type="number" min={2} value={value.panelCount} onChange={(e) => set('panelCount', +e.target.value)}
            onBlur={() => { if (value.panelCount < 2) set('panelCount', 2); }} />
        </label>
        <label>Arrays (roof faces)
          <input type="number" min={1} value={value.arrays} onChange={(e) => set('arrays', Math.max(1, +e.target.value))} />
        </label>

        <label>Roof type
          <select value={value.roofType} onChange={(e) => set('roofType', e.target.value as RoofType)}>
            {Object.entries(ROOF_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </label>
        <label>Orientation
          <select value={value.orientation} onChange={(e) => set('orientation', e.target.value as Orientation)}>
            {Object.entries(ORIENTATION_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </label>
        <DirectionSplitEditor className="span2" orientation={value.orientation} panels={value.panelCount} value={value.split} onChange={(v) => set('split', v)} settings={settings ?? null} />

        <label title="Bought in 100 m reels: one reel per 10 panels, or enough for a longer run typed here">DC cable per plot (m, longer runs only)
          <input type="number" min={100} value={value.dcCableMetres || ''} placeholder="auto" onChange={(e) => set('dcCableMetres', +e.target.value)}
            onBlur={() => { if ((value.dcCableMetres || 0) < 100) set('dcCableMetres', 100); }} />
        </label>
        <label>Scaffolding per plot (£ cost)
          <input type="number" min={0} value={value.scaffoldPerPlot || ''} placeholder="0 if not needed" onChange={(e) => set('scaffoldPerPlot', +e.target.value)} />
        </label>
        <label title="This house type's selling price per plot ex VAT (system, battery and scaffolding together), instead of the calculated price">Price per plot (£ ex VAT, optional)
          <input type="number" min={0} value={value.pricePerPlot || ''}
            placeholder={result ? `Calculated: £${num(Math.round(result.sellPerPlot))}` : 'Calculated'}
            onChange={(e) => set('pricePerPlot', e.target.value === '' ? null : Math.max(0, +e.target.value))} />
        </label>

        <label className="span2">Battery
          <SearchSelect value={selectValue(value.batterySku)} onChange={(e) => onChange(choose(value, value.id, 'battery', e.target.value, 'batterySku'))}>
            <option value={MANUAL}>Enter manually…</option>
            <option value="">No battery</option>
            {[...batteries, ...bundles].some((p) => used.battery.has(p.sku)) && (
              <optgroup label="Used in this quote">
                {[...batteries, ...bundles].filter((p) => used.battery.has(p.sku)).map((p) => <option key={`u-${p.sku}`} value={p.sku}>{p.brand} {p.name} ({gbp(p.costPrice)}){sup(p)}</option>)}
              </optgroup>
            )}
            {batteries.length > 0 && (
              <optgroup label="Battery only (matching hybrid inverter auto-selected)">
                {batteries.map((p) => <option key={p.sku} value={p.sku}>{p.brand} {p.name} ({gbp(p.costPrice)}{stockLabel(p)}){sup(p)}</option>)}
              </optgroup>
            )}
            {bundles.length > 0 && (
              <optgroup label={`Inverter + battery bundles (${value.phase}-phase)`}>
                {bundles.map((p) => <option key={p.sku} value={p.sku}>{p.brand} {p.name} ({gbp(p.costPrice)}){sup(p)}</option>)}
              </optgroup>
            )}
          </SearchSelect>
        </label>
        {isCustomSku(value.batterySku) && <ManualFields kind="battery" custom={value.custom} onChange={(c) => set('custom', c)} />}
        <label className="span2">AC connection
          <select value={acOff ? 'contractor' : value.acConnection ?? 'existing_board'} disabled={acOff} title={acOff ? 'AC works are switched off for this quote' : undefined}
            onChange={(e) => set('acConnection', e.target.value as AcConnection)}>
            <option value="contractor">{acOff ? 'AC works off: by others from the AC isolator' : 'By main contractor (at the AC isolator)'}</option>
            <option value="existing_board">To existing fuse board by REX (+£100 single / £75 per unit)</option>
            <option value="new_board">New fuse board by REX (+£350 single / £250 per unit)</option>
          </select>
        </label>
        <label className="span2">Inverter
          <SearchSelect
            value={selectValue(value.inverterSku)}
            disabled={products.find((p) => p.sku === value.batterySku)?.category === 'bundle'}
            onChange={(e) => onChange(choose(value, value.id, 'inverter', e.target.value, 'inverterSku'))}
          >
            <option value="">Auto-select</option>
            <option value={MANUAL}>Enter manually…</option>
            <InverterOptions items={inverters} used={used.inverter} kWp={kWp} phase={value.phase} maxRatio={maxRatio} hybrid={needsHybrid}
              render={(p) => <option key={p.sku} value={p.sku}>{p.brand} {p.name} ({gbp(p.costPrice)}){sup(p)}</option>} />
          </SearchSelect>
        </label>
        {isCustomSku(value.inverterSku) && <ManualFields kind="inverter" custom={value.custom} onChange={(c) => set('custom', c)} />}
      </div>

      {result && (
        <div className="card-foot">
          <span><strong>{num(result.kWp, 2)} kWp</strong> per plot</span>
          <span>{num(result.annualKwhPerPlot)} kWh/yr</span>
          <span className="muted">
            {result.inverter
              ? `${result.inverter.category === 'bundle' ? 'Bundle: ' : value.inverterSku ? '' : 'Auto: '}${result.inverter.brand} ${result.inverter.name}`
              : 'No inverter'}
          </span>
        </div>
      )}
      {result?.warnings.map((w) => <p key={w} className="warn">{w}</p>)}
    </section>
  );
}
