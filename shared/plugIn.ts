import { round2, scaleLinesTo } from './pricing';
import type { PaymentStage, PriceLock } from './types';

/**
 * Plug-in batteries (EcoFlow, Anker SOLIX and similar): a home battery that plugs into a
 * socket, often with a few balcony/garden panels. There is no standard price: the job is
 * the labour typed in plus any materials added. Each line has our cost and the price to the
 * client; a price left blank is the cost plus the default markup.
 */

export type PlugInBrand = 'ecoflow' | 'anker' | 'other';
export const BRAND_LABEL: Record<PlugInBrand, string> = { ecoflow: 'EcoFlow', anker: 'Anker SOLIX', other: 'Other' };

export interface PlugInPreset {
  description: string;
  unit: string;
  /** Our cost per unit (0 = typed per quote) */
  cost: number;
  /** Price to the client per unit (unset: cost plus markup) */
  price?: number | null;
  /** Only offered for this brand (unset: every brand) */
  brand?: PlugInBrand;
}

export interface PlugInSettings {
  /** Price = cost plus this, when no price is typed */
  labourMarkupPct: number;
  materialsMarkupPct: number;
  vatRate: number;
  paymentSchedule: PaymentStage[];
  labourPresets: PlugInPreset[];
  materialPresets: PlugInPreset[];
  pdf: { notes: string[] };
}

export interface PlugInLine {
  id: string;
  description: string;
  unit: string;
  qty: number;
  /** Our cost per unit */
  cost: number;
  /** Price to the client per unit; null/unset = cost plus markup */
  price?: number | null;
  /** Picked from the uploaded materials list */
  materialId?: string | null;
}

export interface PlugInInput {
  client: { name: string; address: string; phone: string; email: string };
  reference: string;
  referenceAuto?: boolean;
  brand: PlugInBrand;
  /** e.g. "EcoFlow STREAM Ultra with 2 × STREAM AC Pro" (scope wording) */
  system: string;
  /** Usable storage, kWh (scope wording, optional) */
  capacityKwh?: number | null;
  /** Solar panels connected to the unit (scope wording, optional) */
  panels?: number | null;
  /** The client already has the unit: we install it (otherwise we supply it, in the materials) */
  clientSupplied?: boolean;
  labour: PlugInLine[];
  materials: PlugInLine[];
  discount: { type: 'percent' | 'amount'; value: number };
  hideDiscount?: boolean;
  estimate?: boolean;
  scopeNotes?: string;
  priceOverride?: number | null;
  vatRate: number;
  paymentSchedule?: PaymentStage[] | null;
  priceLock?: PriceLock | null;
}

export interface PlugInPricedLine extends PlugInLine {
  kind: 'labour' | 'material';
  /** Price per unit used */
  unitPrice: number;
  /** The price was typed (not cost plus markup) */
  priceTyped: boolean;
  totalCost: number;
  total: number;
}

type ClientLine = { description: string; detail?: string; qty: number; unit: number; amount: number };

export interface PlugInResult {
  lines: PlugInPricedLine[];
  /** What the client sees: one line per material, then the labour as one line */
  clientLines: ClientLine[];
  costs: { labour: number; materials: number };
  cost: number;
  subtotal: number;
  discount: number;
  /** The discount as a percentage, when it was given as one (null for a £ discount or none) */
  discountPct?: number | null;
  net: number;
  vat: number;
  gross: number;
  payments: { pct: number; label: string; amount: number }[];
  profit: number;
  profitPct: number;
  warnings: string[];
}

const used = (l: PlugInLine) => !!(l.description || l.cost || l.price);
const qtyOf = (l: PlugInLine) => (Number.isFinite(l.qty) && l.qty > 0 ? l.qty : 0);
export const unitPriceOf = (l: PlugInLine, markupPct: number) =>
  l.price != null && Number.isFinite(l.price) ? round2(l.price) : round2((l.cost || 0) * (1 + markupPct / 100));

export function pricePlugIn(input: PlugInInput, s: PlugInSettings): PlugInResult {
  const warnings: string[] = [];
  const priced = (l: PlugInLine, kind: 'labour' | 'material'): PlugInPricedLine => {
    const unitPrice = unitPriceOf(l, kind === 'labour' ? s.labourMarkupPct : s.materialsMarkupPct);
    const q = qtyOf(l);
    return { ...l, kind, unitPrice, priceTyped: l.price != null && Number.isFinite(l.price), totalCost: round2((l.cost || 0) * q), total: round2(unitPrice * q) };
  };
  const labour = input.labour.filter(used).map((l) => priced(l, 'labour'));
  const materials = input.materials.filter(used).map((l) => priced(l, 'material'));
  const lines = [...materials, ...labour];
  if (!labour.length) warnings.push('No labour entered yet.');
  if (lines.some((l) => !qtyOf(l))) warnings.push('A line has no quantity.');
  if (lines.some((l) => !l.unitPrice && qtyOf(l))) warnings.push('A line has no cost or price.');
  if (lines.some((l) => l.priceTyped && l.unitPrice < (l.cost || 0))) warnings.push('Internal: a line is priced below its cost.');
  if (!input.clientSupplied && !materials.length) warnings.push('The battery is supplied by REX: add it to the materials.');

  const sum = (xs: number[]) => round2(xs.reduce((t, x) => t + x, 0));
  const costs = { labour: sum(labour.map((l) => l.totalCost)), materials: sum(materials.map((l) => l.totalCost)) };
  const cost = round2(costs.labour + costs.materials);

  const labourTotal = sum(labour.map((l) => l.total));
  const fmtQty = (l: PlugInLine) => (Math.round(qtyOf(l) * 100) / 100);
  let clientLines: ClientLine[] = [
    ...materials.filter((l) => l.total || qtyOf(l)).map((l) => ({
      description: l.description || 'Materials', qty: fmtQty(l), unit: l.unitPrice, amount: l.total,
    })),
    ...(labour.length ? [{
      description: input.clientSupplied ? 'Installation of the client’s plug-in battery' : 'Installation, set-up and commissioning',
      detail: labour.map((l) => l.description).filter((d) => d && d !== 'Installation, set-up and commissioning').join(', ') || undefined,
      qty: 1, unit: labourTotal, amount: labourTotal,
    }] : []),
  ];
  const override = input.priceOverride && input.priceOverride > 0 ? input.priceOverride : null;
  if (override) clientLines = scaleLinesTo(clientLines, override);

  const subtotal = sum(clientLines.map((l) => l.amount));
  const discount = override ? 0 : round2(Math.min(subtotal, input.discount.type === 'percent' ? (subtotal * input.discount.value) / 100 : input.discount.value));
  const net = round2(subtotal - discount);
  const vat = round2((net * input.vatRate) / 100);
  const gross = round2(net + vat);
  const schedule = input.paymentSchedule?.length ? input.paymentSchedule : s.paymentSchedule;
  const payments = schedule.map((p) => ({ ...p, amount: round2((gross * p.pct) / 100) }));
  if (Math.abs(schedule.reduce((t, p) => t + p.pct, 0) - 100) > 0.01) warnings.push('Payment stages do not add up to 100%.');
  const profit = round2(net - cost);
  if (cost > 0 && profit < 0) warnings.push(`Internal: the price is £${Math.round(-profit).toLocaleString('en-GB')} below cost.`);
  return { lines, clientLines, costs, cost, subtotal, discount, discountPct: discount > 0 && input.discount.type === 'percent' ? input.discount.value : null, net, vat, gross, payments, profit, profitPct: net > 0 ? round2((profit / net) * 100) : 0, warnings };
}

/** A line from a preset */
export const fromPreset = (p: PlugInPreset, id: string): PlugInLine => ({ id, description: p.description, unit: p.unit, qty: 1, cost: p.cost || 0, price: p.price ?? null });

/** One-line description of the system, e.g. "EcoFlow STREAM Ultra (3.84 kWh) with 4 solar panels" */
export function plugInSystemText(q: Pick<PlugInInput, 'brand' | 'system' | 'capacityKwh' | 'panels'>): string {
  const brand = q.brand === 'other' ? '' : BRAND_LABEL[q.brand];
  const name = q.system.trim() ? (brand && !q.system.toLowerCase().includes(brand.split(' ')[0].toLowerCase()) ? `${brand} ${q.system.trim()}` : q.system.trim()) : `${brand ? `${brand} ` : ''}plug-in battery`;
  const kwh = q.capacityKwh ? ` (${q.capacityKwh} kWh)` : '';
  const panels = q.panels ? ` with ${q.panels} solar panel${q.panels === 1 ? '' : 's'}` : '';
  return `${name}${kwh}${panels}`;
}
