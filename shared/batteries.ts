import type { Line, Product } from './types';

/**
 * Battery stacks often come as one master module (with the battery management) plus cheaper
 * slave / expansion modules. These helpers pick the module for the extra units and cost them.
 */
const round2 = (n: number) => Math.round(n * 100) / 100;
const SLAVE = /\b(slave|expansion|extension)\b|-S\b/i;
const MASTER = /\bmaster\b|-M\b/i;

/** The model code of a module without its master/slave marker, e.g. "EQ4800-M 4.19kWh…" → "EQ4800" */
const modelCode = (p: Product) => (p.name.trim().split(/\s+/)[0] ?? '').replace(/-(M|S)$/i, '').toUpperCase();

/** The slave / expansion module that goes with this master, from the price list (same brand and model code) */
export function findExtension(products: Product[], master: Product): Product | null {
  if (master.category !== 'battery' || SLAVE.test(master.name)) return null;
  const code = modelCode(master);
  if (!code) return null;
  const matches = products.filter((p) => p.category === 'battery' && p.sku !== master.sku && p.brand === master.brand
    && SLAVE.test(p.name) && !MASTER.test(p.name) && modelCode(p) === code);
  return matches.sort((a, b) => a.costPrice - b.costPrice)[0] ?? null;
}

/**
 * The module used for the extra units: chosen (a SKU), the same as the first ('same'), or worked out from
 * the price list (undefined / null).
 */
export function extensionFor(products: Product[], master: Product, chosen: string | null | undefined): Product | null {
  if (chosen === 'same') return null;
  if (chosen) return products.find((p) => p.sku === chosen && p.category === 'battery') ?? null;
  return findExtension(products, master);
}

export const stackKwh = (master: Product, qty: number, ext: Product | null) =>
  round2((master.capacityKwh ?? 0) + (qty - 1) * ((ext ?? master).capacityKwh ?? 0));

/** "1 × master + 2 × slave" or "3 × module" */
export function stackLabel(master: Product, qty: number, ext: Product | null, name: (p: Product) => string): string {
  if (qty <= 1) return name(master);
  if (!ext) return `${qty} × ${name(master)}`;
  return `${name(master)} + ${qty - 1} × ${name(ext)}`;
}

/** Sets the battery cost line to the first module and adds a line for the others (at the extension price) */
export function costStack(lines: Line[], master: Product, qty: number, ext: Product | null, name: (p: Product) => string): void {
  const i = lines.findIndex((l) => l.category === 'battery' && l.sku === master.sku);
  if (i < 0 || qty <= 1) return;
  const b = lines[i];
  if (!ext) {
    b.qty = qty;
    b.cost = round2(b.unitCost * qty);
    return;
  }
  b.qty = 1;
  b.cost = b.unitCost;
  lines.splice(i + 1, 0, {
    description: `${name(ext)} (additional modules)`, category: 'battery', qty: qty - 1, unitCost: ext.costPrice,
    cost: round2(ext.costPrice * (qty - 1)), sell: 0, sku: ext.sku, key: 'battery-extension',
  });
}
