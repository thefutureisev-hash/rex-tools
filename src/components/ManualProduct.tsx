import type React from 'react';
import { customSku, isCustomSku, newCustom, type CustomKind, type CustomProducts } from '../../shared/custom';

/** Value of the "Enter manually…" choice in the panel / inverter / battery lists */
export const MANUAL = '__manual__';

/** What a product list should show as selected */
export const selectValue = (sku: string | null | undefined) => (isCustomSku(sku) ? MANUAL : sku ?? '');

/**
 * Handles a choice in a product list: "Enter manually…" switches to a hand-entered
 * product (kept on the quote); anything else is a normal price-list product.
 */
export function choose<T extends { custom?: CustomProducts }>(obj: T, owner: string, kind: CustomKind, value: string, skuKey: keyof T): T {
  if (value === MANUAL) {
    const custom = { ...(obj.custom ?? {}), [kind]: obj.custom?.[kind] ?? newCustom[kind]() };
    return { ...obj, [skuKey]: customSku(owner, kind), custom };
  }
  return { ...obj, [skuKey]: value || null };
}

/** The fields for a hand-entered panel, inverter or battery */
export function ManualFields({ kind, custom, onChange }: {
  kind: CustomKind;
  custom: CustomProducts | undefined;
  onChange: (c: CustomProducts) => void;
}) {
  const v = custom?.[kind];
  if (!v) return null;
  const set = (k: string, val: string | number | boolean) => onChange({ ...(custom ?? {}), [kind]: { ...v, [k]: val } });
  const label = kind === 'panel' ? 'Panel' : kind === 'inverter' ? 'Inverter' : 'Battery';
  return (
    <div className="manual-product span2">
      <input placeholder={`${label} make and model`} value={v.name} onChange={(e) => set('name', e.target.value)} />
      {kind === 'panel' && 'watts' in v && (
        <label className="inline">W<input type="number" min={1} value={v.watts || ''} onChange={(e) => set('watts', +e.target.value)} /></label>
      )}
      {kind === 'inverter' && 'acKw' in v && (
        <>
          <label className="inline">kW<input type="number" min={0} step="0.1" value={v.acKw || ''} onChange={(e) => set('acKw', +e.target.value)} /></label>
          <label className="inline toggle"><input type="checkbox" checked={v.hybrid} onChange={(e) => set('hybrid', e.target.checked)} /> Hybrid</label>
        </>
      )}
      {kind === 'battery' && 'kWh' in v && (
        <label className="inline">kWh<input type="number" min={0} step="0.1" value={v.kWh || ''} onChange={(e) => set('kWh', +e.target.value)} /></label>
      )}
      <label className="inline">Our cost £<input type="number" min={0} step="0.01" value={v.cost || ''} onChange={(e) => set('cost', +e.target.value)} /></label>
    </div>
  );
}

/**
 * Options for a product list with the products already used elsewhere in the quote
 * at the top ("Used in this quote"), then the rest under their own heading.
 */
export function ProductOptions<P extends { sku: string }>({ items, used, label, render }: {
  items: P[];
  used: Set<string>;
  label: string;
  render: (p: P) => React.ReactNode;
}) {
  const top = items.filter((p) => used.has(p.sku));
  const rest = items.filter((p) => !used.has(p.sku));
  if (!top.length) return <optgroup label={label}>{rest.map(render)}</optgroup>;
  return (
    <>
      <optgroup label="Used in this quote">{top.map(render)}</optgroup>
      <optgroup label={label}>{rest.map(render)}</optgroup>
    </>
  );
}

/**
 * Inverters grouped for picking: the ones that fit the array on the right phase first
 * (smallest that fits at the top), then any already used in the quote, then the same
 * phase in other sizes and the other phase, each by how close the size is.
 */
export function InverterOptions<P extends { sku: string; acKw?: number | null; maxDcKw?: number | null; phase?: number | null; hybrid?: boolean | null; costPrice: number }>({
  items, used, kWp, phase, maxRatio, hybrid, render, brand,
}: {
  items: P[];
  used: Set<string>;
  kWp: number;
  phase: 1 | 3;
  /** Max DC:AC ratio allowed for this array */
  maxRatio: number;
  /** A battery is fitted, so a hybrid is needed */
  hybrid?: boolean;
  render: (p: P) => React.ReactNode;
  /** A make to list first (the system's own, e.g. Eleven Energy) */
  brand?: string;
}) {
  const ac = (p: P) => p.acKw ?? 0;
  const mine = (p: P) => !!brand && ((p as { brand?: string | null }).brand ?? '').toLowerCase() === brand.toLowerCase();
  const fits = (p: P) => p.phase === phase && ac(p) * maxRatio >= kWp && (p.maxDcKw ?? 0) >= kWp && (!hybrid || !!p.hybrid);
  const target = kWp / maxRatio;
  const near = (a: P, b: P) => Math.abs(ac(a) - kWp) - Math.abs(ac(b) - kWp) || a.costPrice - b.costPrice;
  const own = brand ? items.filter((p) => mine(p) && p.phase === phase).sort((a, b) => Number(fits(b)) - Number(fits(a)) || near(a, b)) : [];
  const best = kWp > 0 ? items.filter((p) => fits(p) && !mine(p)).sort((a, b) => ac(a) - ac(b) || a.costPrice - b.costPrice) : [];
  const taken = new Set([...own, ...best].map((p) => p.sku));
  const usedRest = items.filter((p) => used.has(p.sku) && !taken.has(p.sku));
  for (const p of usedRest) taken.add(p.sku);
  const samePhase = items.filter((p) => !taken.has(p.sku) && p.phase === phase).sort(near);
  const other = items.filter((p) => !taken.has(p.sku) && p.phase !== phase).sort(near);
  const kw = kWp.toFixed(2);
  return (
    <>
      {own.length > 0 && <optgroup label={`${brand}${hybrid ? ' hybrid' : ''} (best fit first)`}>{own.map(render)}</optgroup>}
      {best.length > 0 && <optgroup label={`Best match: ${phase === 3 ? 'three' : 'single'}-phase${hybrid ? ' hybrid' : ''}, fits ${kw} kWp (from ${target.toFixed(1)} kW AC)`}>{best.map(render)}</optgroup>}
      {usedRest.length > 0 && <optgroup label="Used in this quote">{usedRest.map(render)}</optgroup>}
      {samePhase.length > 0 && <optgroup label={`${phase === 3 ? 'Three' : 'Single'}-phase, other sizes (closest first)`}>{samePhase.map(render)}</optgroup>}
      {other.length > 0 && <optgroup label={`${phase === 3 ? 'Single' : 'Three'}-phase (closest first)`}>{other.map(render)}</optgroup>}
    </>
  );
}
