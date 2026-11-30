import type { Catalog, Product } from './types';

/**
 * Panels, inverters and batteries typed in by hand, for kit that isn't in the
 * supplier price list. They're kept with the quote and added to the price list
 * just for that quote, so the normal pricing applies to them.
 */
export interface CustomProducts {
  panel?: { name: string; watts: number; cost: number };
  inverter?: { name: string; acKw: number; hybrid: boolean; cost: number };
  battery?: { name: string; kWh: number; cost: number };
}

export type CustomKind = keyof CustomProducts;

/** "Brand Name", without a stray space when a hand-entered product has no brand */
export const productName = (p: { brand: string; name: string }) => [p.brand, p.name].filter(Boolean).join(' ');

/** The SKU a hand-entered product uses on one house type / option */
export const customSku = (owner: string, kind: CustomKind) => `custom:${owner}:${kind}`;
export const isCustomSku = (sku: string | null | undefined) => !!sku?.startsWith('custom:');

export const newCustom = {
  panel: () => ({ name: '', watts: 450, cost: 0 }),
  inverter: () => ({ name: '', acKw: 5, hybrid: false, cost: 0 }),
  battery: () => ({ name: '', kWh: 5, cost: 0 }),
};

function products(owner: string, c: CustomProducts | undefined, phase: 1 | 3): Product[] {
  if (!c) return [];
  const base = { supplier: 'Entered manually', brand: '', stock: null, leadTimeDays: 0 };
  const out: Product[] = [];
  if (c.panel) out.push({ ...base, sku: customSku(owner, 'panel'), category: 'panel', name: c.panel.name || `${c.panel.watts}W panel`, costPrice: c.panel.cost || 0, watts: c.panel.watts || 0 });
  if (c.inverter) {
    out.push({
      ...base, sku: customSku(owner, 'inverter'), category: 'inverter', name: c.inverter.name || `${c.inverter.acKw} kW inverter`,
      costPrice: c.inverter.cost || 0, acKw: c.inverter.acKw || 0, maxDcKw: (c.inverter.acKw || 0) * 2, phase, hybrid: !!c.inverter.hybrid,
    });
  }
  if (c.battery) out.push({ ...base, sku: customSku(owner, 'battery'), category: 'battery', name: c.battery.name || `${c.battery.kWh} kWh battery`, costPrice: c.battery.cost || 0, capacityKwh: c.battery.kWh || 0 });
  return out;
}

/** Warnings for hand-entered products still missing a cost */
export function customWarnings(c: CustomProducts | undefined, label = ''): string[] {
  if (!c) return [];
  return (['panel', 'inverter', 'battery'] as const)
    .filter((k) => c[k] && !(c[k]!.cost > 0))
    .map((k) => `${label}Enter our cost for the ${k} typed in by hand, or the cost and profit will be wrong.`);
}

/** The price list plus any hand-entered products on the quote */
export function withCustom(catalog: Catalog, owners: { id: string; custom?: CustomProducts; phase?: 1 | 3 }[]): Catalog {
  const extra = owners.flatMap((o) => products(o.id, o.custom, o.phase ?? 1));
  return extra.length ? { ...catalog, products: [...catalog.products, ...extra] } : catalog;
}
