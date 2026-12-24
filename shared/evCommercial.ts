import { productName } from './custom';
import type { EvCharger, EvMaterialLine, EvSettings } from './ev';
import { round2, scaleLinesTo } from './pricing';
import type { PaymentStage, PriceLock } from './types';

/**
 * Commercial EV charging. There is no standard installation: each job is costed by hand
 * from the chargers, the materials list (uploaded on the EV price list), labour and any
 * other costs. Profit goes on top, either as £ per charger or as a % uplift on cost,
 * and is spread across the lines the client sees.
 */

export interface EvCommercialSettings {
  /** Default profit per installed charger, and the minimum we warn below */
  profitPerCharger: number;
  /** Default uplift on cost when pricing by margin */
  marginPct: number;
  vatRate: number;
  paymentSchedule: PaymentStage[];
  /** Uplift on groundworks and other costs when profit is per charger */
  worksUpliftPct: number;
  /** Groundworks surfaces, with a default £ per metre (0 = typed per quote) */
  surfaces: { id: string; label: string; ratePerMetre: number }[];
  /** Quick-add labour lines (rates typed per quote when 0) */
  labourPresets: { description: string; unit: string; rate: number }[];
  pdf: { notes: string[] };
}

export interface EvChargerLine { id: string; chargerId: string; qty: number }
export interface EvLabourLine { id: string; description: string; unit: string; qty: number; rate: number }
export interface EvOtherCost { id: string; description: string; cost: number }
/** A run of groundworks: trenching through one surface, by the metre or for a fixed price */
export interface EvGroundworks {
  id: string;
  surface: string;
  description?: string;
  method: 'perMetre' | 'fixed';
  metres: number;
  rate: number;
  /** Fixed price (our cost) */
  cost: number;
}

export const groundworksCost = (g: EvGroundworks) => round2(g.method === 'fixed' ? g.cost || 0 : (g.metres || 0) * (g.rate || 0));

export interface EvCommercialInput {
  client: { company: string; contact: string; address: string; phone: string; email: string };
  reference: string;
  /** The reference is the next quote number, not yet taken */
  referenceAuto?: boolean;
  /** Scope wording only */
  phase: 1 | 3;
  mounting: 'wall' | 'post' | 'mixed';
  newBoard?: boolean;
  chargers: EvChargerLine[];
  materials: EvMaterialLine[];
  labour: EvLabourLine[];
  other: EvOtherCost[];
  groundworks?: EvGroundworks[];
  /**
   * perCharger: £ value per charger, plus worksPct % on groundworks and other costs.
   * margin: value % uplift on the whole cost.
   */
  profit: { mode: 'perCharger' | 'margin'; value: number; worksPct?: number };
  discount: { type: 'percent' | 'amount'; value: number };
  hideDiscount?: boolean;
  estimate?: boolean;
  scopeNotes?: string;
  priceOverride?: number | null;
  vatRate: number;
  paymentSchedule?: PaymentStage[] | null;
  priceLock?: PriceLock | null;
  /** Name of the main option when there are others (default "Option A") */
  name?: string;
  options?: EvCommercialOption[];
}

/** The parts of a quote that each option has its own copy of */
export const OPTION_PARTS = ['chargers', 'materials', 'labour', 'groundworks', 'other', 'profit', 'priceOverride'] as const;
export type EvCommercialParts = Pick<EvCommercialInput, (typeof OPTION_PARTS)[number]>;

/** A further option: instead of the main one (alternative), or on top of whichever is chosen (addition) */
export interface EvCommercialOption extends EvCommercialParts {
  id: string;
  name: string;
  relation: 'alternative' | 'addition';
}

type ClientLine = { description: string; detail?: string; qty: number; unit: number; amount: number };

export interface EvCommercialResult {
  chargers: number;
  chargerLines: { charger: EvCharger | null; qty: number; cost: number }[];
  /** Cost by group, whole job */
  costs: { chargers: number; materials: number; labour: number; groundworks: number; other: number };
  cost: number;
  /** Profit before any discount or final price */
  plannedProfit: number;
  lines: ClientLine[];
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
  /** Uplift on cost actually achieved */
  upliftPct: number;
  profitEach: number;
  minProfit: number;
  warnings: string[];
}

const sum = (xs: number[]) => round2(xs.reduce((t, x) => t + (Number.isFinite(x) ? x : 0), 0));

export function priceEvCommercial(input: EvCommercialInput, ev: EvSettings, s: EvCommercialSettings): EvCommercialResult {
  const warnings: string[] = [];
  const chargerLines = input.chargers
    .filter((l) => l.qty > 0)
    .map((l) => {
      const charger = ev.chargers.find((c) => c.id === l.chargerId) ?? null;
      return { charger, qty: Math.round(l.qty), cost: round2((charger?.cost ?? 0) * Math.round(l.qty)) };
    });
  if (chargerLines.some((l) => !l.charger)) warnings.push('A charger is no longer on the price list; choose it again.');
  const n = chargerLines.reduce((t, l) => t + l.qty, 0);
  if (!n) warnings.push('Add the chargers.');
  if (input.phase === 1 && chargerLines.some((l) => l.charger && l.charger.power > 7.4)) warnings.push('A three-phase charger is chosen on a single-phase supply.');

  const materials = input.materials.filter((m) => m.name || m.cost);
  const labour = input.labour.filter((l) => l.description || l.rate);
  const other = input.other.filter((o) => o.description || o.cost);
  const ground = (input.groundworks ?? []).filter((g) => groundworksCost(g) > 0 || g.metres || g.description);
  const surfaceName = (id: string) => (s.surfaces.find((x) => x.id === id)?.label ?? id).split(' /')[0].toLowerCase();
  const costs = {
    chargers: sum(chargerLines.map((l) => l.cost)),
    materials: sum(materials.map((m) => (m.cost || 0) * (m.qty || 0))),
    labour: sum(labour.map((l) => (l.rate || 0) * (l.qty || 0))),
    groundworks: sum(ground.map(groundworksCost)),
    other: sum(other.map((o) => o.cost || 0)),
  };
  const cost = sum(Object.values(costs));
  if (n && !labour.length) warnings.push('No labour entered yet.');
  if (labour.some((l) => l.qty && !l.rate)) warnings.push('A labour line has no rate.');
  if (n && !materials.length) warnings.push('No materials entered yet.');
  if (ground.some((g) => g.method === 'perMetre' && g.metres && !g.rate)) warnings.push('A groundworks run has no rate per metre.');
  if (ground.some((g) => g.method === 'fixed' && !g.cost)) warnings.push('A fixed-price groundworks run has no price.');

  // Profit: an uplift on the whole cost, or £ per charger plus an uplift on the non-standard works
  const margin = input.profit.mode === 'margin';
  const worksPct = margin ? input.profit.value || 0 : input.profit.worksPct ?? s.worksUpliftPct;
  const worksCost = round2(costs.groundworks + costs.other);
  const worksProfit = round2((worksCost * worksPct) / 100);
  const coreProfit = round2(margin ? ((cost - worksCost) * (input.profit.value || 0)) / 100 : (input.profit.value || 0) * n);
  const plannedProfit = round2(coreProfit + worksProfit);

  // Lines at cost, then the profit spread across them in proportion
  const word = (k: number, w: string) => `${k} ${w}${k === 1 ? '' : 's'}`;
  const mounting = input.mounting === 'post' ? 'post mounted' : input.mounting === 'mixed' ? 'wall and post mounted' : 'wall mounted';
  const atCost: ClientLine[] = [
    ...chargerLines.filter((l) => l.charger).map((l) => ({
      description: `${productName(l.charger!)} – supplied`,
      detail: `${l.charger!.power} kW smart charger${l.qty > 1 ? 's' : ''}, ${mounting}`,
      qty: l.qty, unit: round2(l.cost / l.qty), amount: l.cost,
    })),
    ...(costs.materials ? [{ description: 'Installation materials', detail: 'Cabling, containment, protection, isolation and fixings', qty: 1, unit: costs.materials, amount: costs.materials }] : []),
    ...(costs.labour ? [{ description: 'Installation, testing and commissioning', detail: `${word(n, 'charger')} and circuits, testing, certification and handover`, qty: 1, unit: costs.labour, amount: costs.labour }] : []),
  ];
  const surfaces = [...new Set(ground.map((g) => surfaceName(g.surface)))];
  const metres = round2(ground.filter((g) => g.method === 'perMetre').reduce((t, g) => t + (g.metres || 0), 0));
  const works: ClientLine[] = [
    ...(costs.groundworks ? [{
      description: 'Groundworks',
      detail: `${metres ? `${metres} m of ` : ''}trenching${surfaces.length ? ` through ${surfaces.join(' and ')}` : ''}, ducting and reinstatement`,
      qty: 1, unit: costs.groundworks, amount: costs.groundworks,
    }] : []),
    ...other.map((o) => ({ description: o.description || 'Additional works', qty: 1, unit: round2(o.cost || 0), amount: round2(o.cost || 0) })),
  ];
  // Each group carries its own profit, spread across its lines in proportion to cost
  const core = cost - worksCost > 0 ? scaleLinesTo(atCost, round2(cost - worksCost + coreProfit)) : atCost;
  const uplifted = worksCost > 0 ? scaleLinesTo(works, round2(worksCost + worksProfit)) : works;
  let lines = [...core, ...uplifted];
  // Profit per charger with no core costs yet: put it on the works so the total is still right
  if (!(cost - worksCost > 0) && coreProfit && worksCost > 0) lines = scaleLinesTo(lines, round2(cost + plannedProfit));
  const override = input.priceOverride && input.priceOverride > 0 ? input.priceOverride : null;
  if (override) lines = scaleLinesTo(lines, override);

  const subtotal = sum(lines.map((l) => l.amount));
  const discount = override ? 0 : round2(Math.min(subtotal, input.discount.type === 'percent' ? (subtotal * input.discount.value) / 100 : input.discount.value));
  const net = round2(subtotal - discount);
  const vat = round2((net * input.vatRate) / 100);
  const gross = round2(net + vat);
  const schedule = input.paymentSchedule?.length ? input.paymentSchedule : s.paymentSchedule;
  const payments = schedule.map((p) => ({ ...p, amount: round2((gross * p.pct) / 100) }));
  if (Math.abs(schedule.reduce((t, p) => t + p.pct, 0) - 100) > 0.01) warnings.push('Payment stages do not add up to 100%.');

  const profit = round2(net - cost);
  const minProfit = s.profitPerCharger * n;
  if (n && cost > 0 && profit < minProfit) {
    warnings.push(`Internal: profit is £${Math.round(profit).toLocaleString('en-GB')} (£${Math.round(profit / n).toLocaleString('en-GB')} per charger), below £${s.profitPerCharger} per charger.`);
  }
  return {
    chargers: n, chargerLines, costs, cost, plannedProfit, lines, subtotal, discount, discountPct: discount > 0 && input.discount.type === 'percent' ? input.discount.value : null, net, vat, gross, payments,
    profit, profitPct: net > 0 ? round2((profit / net) * 100) : 0, upliftPct: cost > 0 ? round2((profit / cost) * 100) : 0,
    profitEach: n ? round2(profit / n) : 0, minProfit, warnings,
  };
}

export interface EvCommercialOptionResult extends EvCommercialResult { id: string; name: string; relation: 'alternative' | 'addition' }

/** The main option's parts, e.g. to copy into a new option */
export const partsOf = (x: EvCommercialParts): EvCommercialParts => JSON.parse(JSON.stringify(Object.fromEntries(OPTION_PARTS.map((k) => [k, x[k]]))));

/** Each further option priced with its own parts and the quote's discount, VAT and payment terms */
export function priceEvCommercialOptions(input: EvCommercialInput, ev: EvSettings, s: EvCommercialSettings): EvCommercialOptionResult[] {
  return (input.options ?? []).map((o) => ({
    ...priceEvCommercial({ ...input, ...partsOf(o), options: [] }, ev, s),
    id: o.id, name: o.name, relation: o.relation,
  }));
}
