import { round2, scaleLinesTo } from './pricing';
import type { PaymentStage, PriceLock } from './types';

/**
 * Air source heat pump (ASHP) quotes: PLACEHOLDER pricing until REX has its own figures.
 *
 * Costed like commercial EV: our cost for the heat pump, cylinder, radiators, labour,
 * materials and commissioning, plus a margin spread across the lines the client sees.
 * The Boiler Upgrade Scheme grant comes off the client's price. Every cost in the
 * settings starts at £0, so each line can be typed in per quote until the price list exists.
 */

export interface HeatPumpUnit { id: string; brand: string; name: string; kw: number; cost: number }
export interface HeatPumpCylinder { id: string; name: string; litres: number; cost: number }

export type PropertyAge = 'pre1919' | '1919to1990' | '1991to2010' | 'post2010';
export type PropertyType = 'detached' | 'semi' | 'terraced' | 'flat' | 'bungalow';
export type HeatingFuel = 'gas' | 'oil' | 'lpg' | 'electric' | 'other';

export interface HeatPumpSettings {
  /** true while the figures below are placeholders (shown as a warning on every quote) */
  placeholder: boolean;
  units: HeatPumpUnit[];
  cylinders: HeatPumpCylinder[];
  /** Our cost per radiator replaced, supplied and fitted */
  radiatorCost: number;
  labourDayRate: number;
  defaultLabourDays: number;
  /** Pipework, fittings, controls, etc. per installation */
  materials: number;
  /** Commissioning, MCS certificate and BUS application per installation */
  commissioning: number;
  /** Margin on cost, % (uplift on cost) */
  marginPct: number;
  /** Boiler Upgrade Scheme grant, £ */
  busGrant: number;
  vatRate: number;
  /** Rough heat loss by property age, W per m² of floor area (used only without a heat loss survey) */
  heatLossWPerM2: Record<PropertyAge, number>;
  paymentSchedule: PaymentStage[];
  extrasPresets: { description: string; cost: number; price: number }[];
  pdf: { notes: string[] };
}

export interface HeatPumpExtra { id: string; description: string; cost: number; price: number }

export interface HeatPumpInput {
  client: { name: string; address: string; phone: string; email: string };
  reference: string;
  referenceAuto?: boolean;
  property: {
    type: PropertyType;
    bedrooms: number;
    floorAreaM2: number | null;
    age: PropertyAge;
    currentFuel: HeatingFuel;
  };
  /** Design heat loss from a survey, kW; null = rough estimate from floor area and age */
  heatLossKw: number | null;
  /** Heat pump; null = the smallest that covers the heat loss */
  unitId: string | null;
  /** Hot water cylinder; null = none (keeping the existing one) */
  cylinderId: string | null;
  radiators: number;
  labourDays: number | null;
  /** Our cost per line, by key, replacing the settings figure */
  costOverrides?: Record<string, number>;
  marginPct?: number | null;
  /** Claim the Boiler Upgrade Scheme grant for the client */
  busGrant: boolean;
  extras: HeatPumpExtra[];
  discount: { type: 'percent' | 'amount'; value: number };
  hideDiscount?: boolean;
  estimate?: boolean;
  scopeNotes?: string;
  priceOverride?: number | null;
  vatRate: number;
  paymentSchedule?: PaymentStage[] | null;
  priceLock?: PriceLock | null;
}

export interface HeatPumpCostLine { key: string; description: string; amount: number; overridden?: boolean; standard: number }
type ClientLine = { description: string; detail?: string; qty: number; unit: number; amount: number };

export interface HeatPumpResult {
  heatLossKw: number;
  heatLossEstimated: boolean;
  unit: HeatPumpUnit | null;
  cylinder: HeatPumpCylinder | null;
  lines: ClientLine[];
  subtotal: number;
  discount: number;
  /** The discount as a percentage, when it was given as one (null for a £ discount or none) */
  discountPct?: number | null;
  net: number;
  vat: number;
  gross: number;
  /** Boiler Upgrade Scheme grant, taken off what the client pays */
  grant: number;
  /** What the client pays after the grant */
  clientPays: number;
  payments: { pct: number; label: string; amount: number }[];
  /** Internal */
  costLines: HeatPumpCostLine[];
  cost: number;
  profit: number;
  profitPct: number;
  warnings: string[];
}

export const PROPERTY_AGES: Record<PropertyAge, string> = {
  pre1919: 'Before 1919', '1919to1990': '1919–1990', '1991to2010': '1991–2010', post2010: 'After 2010',
};
export const PROPERTY_TYPES: Record<PropertyType, string> = {
  detached: 'Detached house', semi: 'Semi-detached house', terraced: 'Terraced house', flat: 'Flat', bungalow: 'Bungalow',
};
export const FUELS: Record<HeatingFuel, string> = { gas: 'Gas boiler', oil: 'Oil boiler', lpg: 'LPG boiler', electric: 'Electric heating', other: 'Other' };

/** Rough heat loss from floor area and age; a proper (MCS) heat loss survey replaces this */
export function estimateHeatLoss(p: HeatPumpInput['property'], s: HeatPumpSettings): number | null {
  if (!p.floorAreaM2 || p.floorAreaM2 <= 0) return null;
  return round2((p.floorAreaM2 * s.heatLossWPerM2[p.age]) / 1000);
}

/** The smallest heat pump that covers the heat loss (the largest, if none does) */
export function matchUnit(units: HeatPumpUnit[], kw: number): HeatPumpUnit | null {
  const sorted = [...units].sort((a, b) => a.kw - b.kw);
  return sorted.find((u) => u.kw >= kw) ?? sorted[sorted.length - 1] ?? null;
}

export function priceHeatPump(input: HeatPumpInput, s: HeatPumpSettings): HeatPumpResult {
  const warnings: string[] = [];
  if (s.placeholder) warnings.push('Heat pump pricing is a placeholder: check every cost before sending this quote.');

  const estimated = input.heatLossKw == null || !(input.heatLossKw > 0);
  const heatLossKw = estimated ? estimateHeatLoss(input.property, s) ?? 0 : input.heatLossKw!;
  if (estimated) {
    warnings.push(heatLossKw
      ? 'Heat loss is a rough estimate from the floor area: a heat loss survey is needed before the heat pump is confirmed.'
      : 'Enter the heat loss from the survey, or the floor area for a rough estimate.');
  }
  const unit = (input.unitId ? s.units.find((u) => u.id === input.unitId) : null) ?? (heatLossKw ? matchUnit(s.units, heatLossKw) : null);
  if (!unit) warnings.push('Choose a heat pump.');
  else if (heatLossKw && unit.kw < heatLossKw) warnings.push(`The ${unit.kw} kW heat pump is smaller than the ${heatLossKw} kW heat loss.`);
  const cylinder = input.cylinderId ? s.cylinders.find((c) => c.id === input.cylinderId) ?? null : null;
  const radiators = Math.max(0, Math.round(input.radiators || 0));
  const days = input.labourDays ?? s.defaultLabourDays;

  // Internal cost lines: settings figures, each replaceable per quote
  const ov = input.costOverrides ?? {};
  const cost = (key: string, description: string, standard: number): HeatPumpCostLine => {
    const o = ov[key];
    return o != null ? { key, description, amount: round2(o), overridden: true, standard: round2(standard) } : { key, description, amount: round2(standard), standard: round2(standard) };
  };
  const costLines: HeatPumpCostLine[] = [
    ...(unit ? [cost('unit', `${unit.brand} ${unit.name}`, unit.cost)] : []),
    ...(cylinder ? [cost('cylinder', `${cylinder.name} hot water cylinder`, cylinder.cost)] : []),
    ...(radiators ? [cost('radiators', `${radiators} radiator${radiators === 1 ? '' : 's'}`, s.radiatorCost * radiators)] : []),
    cost('labour', `Labour, ${days} day${days === 1 ? '' : 's'}`, s.labourDayRate * days),
    cost('materials', 'Materials (pipework, fittings, controls)', s.materials),
    cost('commissioning', 'Commissioning, MCS and grant application', s.commissioning),
  ];
  const extras = input.extras.filter((e) => e.description || e.cost || e.price);
  const totalCost = round2(costLines.reduce((t, l) => t + l.amount, 0) + extras.reduce((t, e) => t + (e.cost || 0), 0));
  if (unit && costLines.some((l) => !l.amount)) warnings.push('Some costs are £0: type them in (click a figure under cost & profit).');

  // Client lines at cost, then the margin spread across them in proportion
  const at = (k: string) => costLines.find((l) => l.key === k)?.amount ?? 0;
  const installCost = round2(at('unit') + at('labour') + at('materials') + at('commissioning'));
  const margin = input.marginPct ?? s.marginPct;
  const core: ClientLine[] = [
    ...(unit ? [{
      description: `${unit.brand} ${unit.kw} kW air source heat pump – supplied and installed`,
      detail: 'Outdoor unit, controls, pipework, commissioning and MCS certification',
      qty: 1, unit: installCost, amount: installCost,
    }] : []),
    ...(cylinder ? [{ description: `${cylinder.name} hot water cylinder`, detail: 'Supplied and installed', qty: 1, unit: at('cylinder'), amount: at('cylinder') }] : []),
    ...(radiators ? [{ description: 'Radiator upgrades', detail: 'Larger radiators where the heat loss survey needs them', qty: radiators, unit: round2(at('radiators') / radiators), amount: at('radiators') }] : []),
  ];
  const coreCost = round2(core.reduce((t, l) => t + l.amount, 0));
  let lines: ClientLine[] = [
    ...(coreCost > 0 ? scaleLinesTo(core, round2(coreCost * (1 + margin / 100))) : core),
    ...extras.map((e) => ({ description: e.description || 'Extra', qty: 1, unit: round2(e.price || 0), amount: round2(e.price || 0) })),
  ];
  const override = input.priceOverride && input.priceOverride > 0 ? input.priceOverride : null;
  if (override) lines = scaleLinesTo(lines, override);

  const subtotal = round2(lines.reduce((t, l) => t + l.amount, 0));
  const discount = override ? 0 : round2(Math.min(subtotal, input.discount.type === 'percent' ? (subtotal * input.discount.value) / 100 : input.discount.value));
  const net = round2(subtotal - discount);
  const vat = round2((net * input.vatRate) / 100);
  const gross = round2(net + vat);
  const grant = input.busGrant ? round2(Math.min(s.busGrant, gross)) : 0;
  const clientPays = round2(gross - grant);
  if (input.busGrant && input.property.currentFuel === 'electric') {
    warnings.push('The Boiler Upgrade Scheme normally replaces fossil-fuel heating: check the property qualifies.');
  }
  const schedule = input.paymentSchedule?.length ? input.paymentSchedule : s.paymentSchedule;
  const payments = schedule.map((p) => ({ ...p, amount: round2((clientPays * p.pct) / 100) }));
  if (Math.abs(schedule.reduce((t, p) => t + p.pct, 0) - 100) > 0.01) warnings.push('Payment stages do not add up to 100%.');

  const profit = round2(net - totalCost);
  return {
    heatLossKw, heatLossEstimated: estimated, unit, cylinder, lines, subtotal, discount, discountPct: discount > 0 && input.discount.type === 'percent' ? input.discount.value : null, net, vat, gross, grant, clientPays, payments,
    costLines, cost: totalCost, profit, profitPct: net > 0 ? round2((profit / net) * 100) : 0, warnings,
  };
}
