import { type CustomProducts, customSku, customWarnings, productName, withCustom } from './custom';
import { optionalExtra, priceEvAddOn, splitVat, type EvAddOn, type EvAddOnResult } from './ev';
import { arrayYield, dcCableReels, effectivePanels, inverterFits, MIN_PANELS, priceQuote, round2, scaleLinesTo, type DirectionSplit } from './pricing';
import { DAYTIME_USE_DEFAULT, estimateSavings, type Savings } from './savings';
import type { Catalog, Orientation, PaymentStage, Product, Settings } from './types';

/**
 * Residential solar uses REX's fixed selling-price model (from the
 * "Dynamic Residential Solar Price Generator" spreadsheet), not cost-plus.
 * A cost estimate from the developer engine is shown alongside, internally,
 * to check the margin.
 */

/** mixed: some panels on a pitched roof and some on a flat roof (flatPanels says how many) */
export type ResidentialRoof = 'pitched' | 'flat' | 'mixed';

/** Share of the panels on a flat roof, 0–1 */
export function flatShare(q: Pick<ResidentialInput, 'roof' | 'flatPanels' | 'panelCount'>): number {
  if (q.roof === 'flat') return 1;
  if (q.roof !== 'mixed' || !(q.panelCount > 0)) return 0;
  return Math.min(1, Math.max(0, (q.flatPanels ?? 0) / q.panelCount));
}

/** e.g. "pitched roof", "flat roof", "pitched and flat roofs (4 panels on the flat roof)" */
export function roofLabel(q: Pick<ResidentialInput, 'roof' | 'flatPanels' | 'panelCount'>): string {
  if (q.roof !== 'mixed') return `${q.roof} roof`;
  const n = Math.round(flatShare(q) * q.panelCount);
  return `pitched and flat roofs (${n} panel${n === 1 ? '' : 's'} on the flat roof)`;
}

export interface ResidentialSystemType {
  id: string;
  label: string;
  /** Added to the solar price, before rounding */
  solarUplift: number;
  batteryPer5kWh: number;
  /** Shown as a warning while the figures are placeholders */
  unconfirmed?: boolean;
  /** The make used for this system: its hybrid inverter is chosen automatically (e.g. "Eleven Energy") */
  brand?: string;
  /** The battery's name on the quote (e.g. "Eleven Energy sodium-ion battery") */
  batteryName?: string;
  /** Size of one battery module, kWh: battery sizes are offered in these steps (e.g. 4.5) */
  batteryModuleKwh?: number;
}

/** The batteries of a system's make in the price list (real batteries, not brackets or enclosures) */
export function systemBatteries(products: Product[], system: ResidentialSystemType | undefined): Product[] {
  if (!system?.brand) return [];
  const brand = system.brand.toLowerCase();
  return products.filter((p) => p.category === 'battery' && (p.brand ?? '').toLowerCase() === brand
    && (p.capacityKwh ?? 0) > 0 && !/bracket|enclosure|mount|cable|stand|cover|kit\b/i.test(p.name));
}

/** The battery model used: the one chosen, else the first of the system's make */
export function systemBattery(products: Product[], system: ResidentialSystemType | undefined, sku?: string | null): Product | null {
  const list = systemBatteries(products, system);
  return list.find((p) => p.sku === sku) ?? list[0] ?? null;
}

/** Battery sizes to offer for a system: its module steps (4.5, 9, 13.5…) or 5 kWh steps */
export function batterySizes(system: ResidentialSystemType | undefined, upTo = 20): number[] {
  const m = system?.batteryModuleKwh && system.batteryModuleKwh > 0 ? system.batteryModuleKwh : 5;
  const out = [0];
  for (let k = m; k <= upTo + 1e-9 || out.length < 5; k += m) out.push(Math.round(k * 100) / 100);
  return out;
}

export interface ResidentialSettings {
  /** [kWp, £] anchor packages for a pitched roof, solar only */
  anchors: [number, number][];
  /** £ per kWp below the first anchor */
  belowPerKwp: number;
  /** £ per kWp above the last anchor */
  abovePerKwp: number;
  flatRoofUplift: number;
  /** Prices round to the nearest £100, minus this (5 → £x,x95) */
  roundingOffset: number;
  /** Deducted when scaffolding isn't needed or the builder provides it */
  scaffoldDeduction: number;
  kwpRange: [number, number];
  systemTypes: ResidentialSystemType[];
  extrasPresets: { description: string; price: number }[];
  paymentSchedule: { pct: number; label: string }[];
  /** Internal cost estimate assumptions (not shown to customers) */
  cost: {
    scaffold: number;
    mcs: number;
    dcCableMetres: number;
    /** Battery supply per 5 kWh, plus the extra for a hybrid inverter, by system type id */
    batteryPer5kWh: Record<string, number>;
    hybridInverterExtra: Record<string, number>;
    /** Extra cost of the system type's inverter etc. over standard, per system */
    systemExtra: Record<string, number>;
    /** With a battery, the hybrid inverter needs at least this many kW per kWh of storage (default 0.5) */
    hybridKwPerBatteryKwh?: number;
  };
  /** Savings assumptions for homes (defaults: RESIDENTIAL_SAVINGS) */
  savings?: ResidentialSavingsSettings;
}

export interface ResidentialSavingsSettings {
  /** Electricity unit rate, £/kWh */
  importRate: number;
  /** Smart Export Guarantee rate, £/kWh */
  exportRate: number;
  /** Share of generation used in the home: solar only, and with a battery big enough for an average day's generation */
  selfConsumptionPct: { solar: number; battery: number };
  degradationPct: number;
}

export const RESIDENTIAL_SAVINGS: ResidentialSavingsSettings = {
  importRate: 0.27, exportRate: 0.15, selfConsumptionPct: { solar: 40, battery: 80 }, degradationPct: 0.5,
};

/** Share of generation used at home: rises from the solar-only figure to the battery figure as the battery
 * approaches an average day's generation (annual ÷ 365). */
export function homeSelfUsePct(annualKwh: number, batteryKwh: number, s: ResidentialSavingsSettings): number {
  const { solar, battery } = s.selfConsumptionPct;
  if (!(batteryKwh > 0) || !(annualKwh > 0)) return solar;
  return Math.round(solar + (battery - solar) * Math.min(1, batteryKwh / (annualKwh / 365)));
}

export interface ResidentialInput {
  client: { name: string; address: string; phone: string; email: string };
  reference: string;
  panelSku: string;
  panelCount: number;
  roof: ResidentialRoof;
  /** Mixed roof: how many of the panels are on the flat roof (the rest are on the pitched roof) */
  flatPanels?: number | null;
  /** Mixed roof: which way the flat-roof panels face (default south); used when no direction split is given */
  flatOrientation?: Orientation | null;
  orientation?: Orientation;
  /** Panels facing other directions, for the generation estimate */
  split?: DirectionSplit[] | null;
  systemTypeId: string;
  batteryKwh: number;
  /** false = scaffolding not needed / provided by the builder */
  scaffoldNeeded: boolean;
  /** Extras: the price to the client, our cost (optional), and whether it shows as its own priced line */
  extras: ResidentialExtra[];
  discount: { type: 'percent' | 'amount'; value: number };
  /** Build the discount into the line prices on the PDF instead of showing it */
  hideDiscount?: boolean;
  /** Estimate: no site visit yet, so the PDF says assumptions were made (off = final, subject to DNO) */
  estimate?: boolean;
  /** Optional free text added to the scope of works on the PDF */
  scopeNotes?: string;
  /** A final price ex VAT typed in by hand: the lines are adjusted to add up to it */
  priceOverride?: number | null;
  /** The discounts apply to a price typed in (it is the price before discount). Unset on quotes made
   *  before this: there a price typed in replaced the discount, and they keep their price. */
  discountAfterPrice?: boolean;
  /** The reference is the next quote number, not yet taken (it is when saved or a PDF is made) */
  referenceAuto?: boolean;
  /** The price list and settings this quote was saved with; while set, it is priced with them */
  priceLock?: import('./types').PriceLock | null;
  vatRate: number;
  /** Manual internal cost per line, by line key */
  costOverrides?: Record<string, number>;
  /** EV charging added to the quote, included or as an optional extra */
  ev?: EvAddOn | null;
  /** Panel / inverter / battery typed in by hand (owner id "r") */
  custom?: CustomProducts;
  /** An inverter chosen from the price list for Option A (unset: matched automatically) */
  inverterSku?: string | null;
  /** The battery model, for a system with its own make (Eleven Energy): unset = the first of that make's batteries */
  batterySku?: string | null;
  /** DC cable needed, metres (unset: the standard allowance); bought in 100 m reels. More than the standard adds to the price */
  dcCableMetres?: number | null;
  /** Payment stages for this quote; null = the default residential schedule */
  paymentSchedule?: PaymentStage[] | null;
  /** Name of Option A, the panel arrangement above (default "Option A") */
  optionName?: string;
  /** Option A with other batteries, each priced separately */
  batteryOptions?: ResidentialOption[];
  /** Option B, C…: other panel arrangements, each with its own battery options and layout image */
  arrangements?: ResidentialArrangement[];
  /** Savings: the client's electricity and export rates, £/kWh (default from settings) */
  importRate?: number | null;
  exportRate?: number | null;
  /** The client's annual electricity use, kWh (optional): caps the solar used at home month by month */
  annualUsageKwh?: number | null;
  /** With the usage: share of it in the daytime, percent (default DAYTIME_USE_DEFAULT.residential) */
  daytimeUsePct?: number | null;
  /** Share of generation used at home, % (default worked out from the battery size) */
  selfConsumptionPct?: number | null;
}

export interface ResidentialExtra {
  id: string;
  description: string;
  /** Price to the client, ex VAT */
  price: number;
  /** Our cost, ex VAT (added to the internal cost) */
  cost?: number;
  /** true: listed without a price, its price built into the solar line; false/unset: its own priced line */
  included?: boolean;
  /** Added automatically for the roof type (bird protection on pitched roofs) and not changed since */
  auto?: boolean;
}

/**
 * An alternative to the main option. Anything left unset is the same as the main option, so an
 * option with only a battery is the same panels with a different battery.
 */
export interface ResidentialOption {
  id: string;
  name?: string;
  batteryKwh: number;
  /** Another panel (unset: the main option's) */
  panelSku?: string | null;
  /** Another number of panels (unset: the main option's) */
  panelCount?: number | null;
  /** Panels facing another way (unset: the main option's orientation and split) */
  orientation?: Orientation | null;
  /** An inverter chosen from the price list for this option (unset: matched automatically) */
  inverterSku?: string | null;
  /** This option's own discount (unset: the quote's discount) */
  discount?: Discount | null;
  /** This option's final price ex VAT typed in by hand (replaces its calculated price and discount) */
  priceOverride?: number | null;
}
export type Discount = { type: 'percent' | 'amount'; value: number };
/** @deprecated the old name */
export type BatteryOption = ResidentialOption;

/** Another panel arrangement (Option B, C…). Panel fields left unset are the same as Option A. */
export interface ResidentialArrangement {
  id: string;
  name?: string;
  panelSku?: string | null;
  panelCount?: number | null;
  orientation?: Orientation | null;
  /**
   * alternative (OR, the default): a separate option with its own price. addition (AND): extra panels
   * added to Option A (same panel), priced as the extra on top of Option A; no battery of its own.
   */
  relation?: 'alternative' | 'addition';
  batteryKwh: number;
  /**
   * An inverter chosen from the price list (unset: matched automatically). For an addition, the
   * inverter for Option A with the extra panels; unset keeps Option A's if it is big enough.
   */
  inverterSku?: string | null;
  /** This option's own discount (unset: the quote's discount); for an addition, the discount on the extra */
  discount?: Discount | null;
  /** This option's final price ex VAT typed in by hand; for an addition, the price of the extra */
  priceOverride?: number | null;
  /** This arrangement with other batteries */
  batteryOptions?: { id: string; name?: string; batteryKwh: number; inverterSku?: string | null; discount?: Discount | null; priceOverride?: number | null }[];
}

/** Older quotes kept other panel arrangements among the battery options: move them to arrangements */
export function normaliseOptions<T extends ResidentialInput>(input: T): T {
  const moved = (input.batteryOptions ?? []).filter((o) => optionArrangement(input, o).own);
  if (!moved.length) return input;
  return {
    ...input,
    batteryOptions: (input.batteryOptions ?? []).filter((o) => !moved.includes(o)),
    arrangements: [...(input.arrangements ?? []), ...moved.map((o) => ({
      id: o.id, name: o.name, panelSku: o.panelSku, panelCount: o.panelCount, orientation: o.orientation, batteryKwh: o.batteryKwh, inverterSku: o.inverterSku, discount: o.discount, priceOverride: o.priceOverride,
    }))],
  };
}

const batteryLabel = (kWh: number) => (kWh > 0 ? `${kWh} kWh battery` : 'no battery');
/** A priced option's name: the arrangement's name, plus the battery when the arrangement has battery options */
export const variantName = (group: string, kWh: number, many: boolean, own?: string) =>
  own?.trim() || (many ? `${group} – ${batteryLabel(kWh)}` : group);

/** The panels an option uses: its own where set, otherwise the main option's */
export function optionArrangement(input: ResidentialInput, o?: ResidentialOption | null) {
  const own = !!o && (!!o.panelSku || (o.panelCount != null && o.panelCount > 0) || !!o.orientation);
  return {
    panelSku: o?.panelSku || input.panelSku,
    panelCount: o?.panelCount != null && o.panelCount > 0 ? o.panelCount : input.panelCount,
    orientation: o?.orientation || input.orientation || 'S',
    split: o?.orientation ? null : input.split ?? null,
    /** true when the option changes the panels, not just the battery */
    own,
  };
}

export const OPTION_LETTERS = 'ABCDEFGH';
export const optionName = (o: { name?: string } | undefined, i: number) => o?.name?.trim() || `Option ${OPTION_LETTERS[i] ?? i + 1}`;

/**
 * The hybrid inverter for a battery: single phase, big enough for the array, and at
 * least hybridKwPerBatteryKwh kW per kWh of storage; the cheapest that qualifies
 * (or the largest that takes the array, if none is big enough). With a brand (the system's make),
 * that make's hybrids are used when one fits.
 */
export function matchHybrid(products: Product[], kWp: number, batteryKwh: number, orientation: Orientation, settings: Settings, brand?: string): Product | null {
  let hybrids = products.filter((p) => p.category === 'inverter' && p.phase === 1 && p.hybrid && inverterFits(p, kWp, orientation, settings));
  if (brand) {
    const own = hybrids.filter((p) => (p.brand ?? '').toLowerCase() === brand.toLowerCase());
    if (own.length) hybrids = own;
  }
  if (!hybrids.length) return null;
  const need = batteryKwh * (settings.residential.cost.hybridKwPerBatteryKwh ?? 0.5);
  const big = hybrids.filter((p) => (p.acKw ?? 0) >= need);
  if (!big.length) return [...hybrids].sort((a, b) => (b.acKw ?? 0) - (a.acKw ?? 0) || a.costPrice - b.costPrice)[0];
  return [...big].sort((a, b) => a.costPrice - b.costPrice || (a.acKw ?? 0) - (b.acKw ?? 0))[0];
}

export interface ResidentialLine {
  description: string;
  amount: number;
  /** Customer lines: number and price each (shown when more than one) */
  qty?: number;
  unit?: number;
  detail?: string;
  /** EV charging line (charged at the EV VAT rate) */
  ev?: boolean;
  /** Listed without a price: its price is in the solar line above */
  included?: boolean;
  /** Cost lines: key for a manual override, and the standard cost when overridden */
  key?: string;
  overridden?: boolean;
  standard?: number;
}

export interface ResidentialResult {
  kWp: number;
  /** Estimated annual generation, kWh */
  annualKwh: number;
  /** Inverter used in the cost estimate */
  inverterName: string | null;
  /** The inverter chosen, or the hybrid matched to the battery (from the price list), if any */
  inverter: Product | null;
  /** The inverter was chosen by hand rather than matched */
  inverterChosen?: boolean;
  /** SKU of the inverter used in the cost estimate */
  inverterSkuUsed?: string | null;
  savings: Savings;
  lines: ResidentialLine[];
  subtotal: number;
  discount: number;
  /** The discount as a percentage, when it was given as one (null for a £ discount or none) */
  discountPct?: number | null;
  net: number;
  vat: number;
  /** VAT by rate (solar and EV charging differ) */
  vatLines: { label: string; rate: number; amount: number }[];
  gross: number;
  payments: { label: string; pct: number; amount: number }[];
  /** EV charging on this quote, if any */
  ev: EvAddOnResult | null;
  /** EV charging offered as an optional extra (not in the total) */
  optional: { description: string; amount: number; vat: number; total: number }[];
  cost: { total: number; breakdown: ResidentialLine[] } | null;
  margin: number | null;
  marginPct: number | null;
  warnings: string[];
  /** Every other priced option: Option A's battery options, then each arrangement and its battery options */
  options: ResidentialOptionResult[];
  /** Name of the main priced option (Option A as chosen above) */
  mainName: string;
}

export type ResidentialOptionResult = Omit<ResidentialResult, 'options' | 'mainName'> & {
  id: string; name: string; batteryKwh: number;
  /** The panel arrangement it belongs to: "main" (Option A) or the arrangement's id */
  group: string;
  /** The arrangement's name, e.g. "Option B" */
  groupName: string;
  /** The first (battery as chosen) of its arrangement: it carries the layout and generation pages */
  first: boolean;
  /** addition: extra panels on top of Option A, priced as the extra (kWp, generation and price are the extra) */
  relation?: 'alternative' | 'addition';
  /** The option's panels */
  panelSku: string; panelCount: number; orientation: Orientation; split: DirectionSplit[] | null;
  /** The option has its own panel arrangement (not just another battery) */
  ownPanels: boolean;
};

const isBirdProtection = (x: { description: string }) => /\bbird/i.test(x.description);

/**
 * Pitched roofs come with bird protection, listed as included on the quote (it stays an extra:
 * it can be switched to its own priced line or removed). Changing to a flat roof takes off the
 * one that was added automatically, unless someone has changed it since.
 */
export function withRoofDefaults(input: ResidentialInput, s: Pick<ResidentialSettings, 'extrasPresets'> | null | undefined, newId: () => string): ResidentialInput {
  if (input.roof === 'flat') {
    const extras = input.extras.filter((x) => !x.auto);
    return extras.length === input.extras.length ? input : { ...input, extras };
  }
  if (input.extras.some(isBirdProtection)) return input;
  const preset = s?.extrasPresets.find(isBirdProtection);
  return {
    ...input,
    extras: [...input.extras, { id: newId(), description: preset?.description ?? 'Bird protection', price: preset?.price ?? 0, cost: 0, included: true, auto: true }],
  };
}

export const roundPrice = (n: number, offset: number) => Math.round(n / 100) * 100 - offset;

/** Raw solar price for a pitched roof, interpolated between the anchor packages */
export function anchorPrice(kWp: number, s: ResidentialSettings): number {
  const a = [...s.anchors].sort((x, y) => x[0] - y[0]);
  const first = a[0];
  const last = a[a.length - 1];
  if (kWp < first[0]) return first[1] - (first[0] - kWp) * s.belowPerKwp;
  if (kWp > last[0]) return last[1] + (kWp - last[0]) * s.abovePerKwp;
  for (let i = 1; i < a.length; i++) {
    const [k0, p0] = a[i - 1];
    const [k1, p1] = a[i];
    if (kWp <= k1) return p0 + ((kWp - k0) / (k1 - k0)) * (p1 - p0);
  }
  return last[1];
}

/** The solar price as the spreadsheet calculates it: anchors, flat-roof uplift, rounding */
export function solarPrice(kWp: number, roof: ResidentialRoof, s: ResidentialSettings, uplift = 0, flat?: number): number {
  // Mixed roofs: the flat-roof uplift on the flat-roof share of the panels
  const share = roof === 'flat' ? 1 : roof === 'mixed' ? flat ?? 0.5 : 0;
  const raw = (anchorPrice(kWp, s) + uplift) * (1 + s.flatRoofUplift * share);
  return roundPrice(raw, s.roundingOffset);
}

export function priceResidential(
  rawInput: ResidentialInput,
  rawCatalog: Catalog,
  settings: Settings,
): ResidentialResult {
  const catalog = withCustom(rawCatalog, [{ id: 'r', custom: rawInput.custom, phase: 1 }]);
  const input: ResidentialInput = { ...rawInput, panelCount: effectivePanels(rawInput.panelCount) };
  const s = settings.residential;
  const warnings: string[] = [];
  if (rawInput.panelCount < MIN_PANELS) warnings.push(`Minimum ${MIN_PANELS} panels; priced as ${MIN_PANELS}.`);
  const panel = catalog.products.find((p) => p.sku === input.panelSku);
  const kWp = round2(((panel?.watts ?? 0) * input.panelCount) / 1000);
  const system = s.systemTypes.find((t) => t.id === input.systemTypeId) ?? s.systemTypes[0];
  // A system with its own make (Eleven Energy): the battery model chosen, in whole modules
  const batteryModel = input.batteryKwh > 0 && !input.custom?.battery ? systemBattery(catalog.products, system, input.batterySku) : null;
  const batteryModules = batteryModel ? Math.ceil(input.batteryKwh / (batteryModel.capacityKwh || 1) - 0.01) : 0;
  if (input.batterySku && batteryModel && batteryModel.sku !== input.batterySku) warnings.push('The battery chosen is not in the price list; priced with ' + productName(batteryModel) + '.');

  if (!panel) warnings.push('Choose a panel.');
  if (kWp > 0 && (kWp < s.kwpRange[0] || kWp > s.kwpRange[1])) {
    warnings.push(`${kWp} kWp is outside the residential model's range (${s.kwpRange[0]}–${s.kwpRange[1]} kWp); check the price.`);
  }
  if (system.unconfirmed) warnings.push(`${system.label} prices are placeholders until confirmed.`);
  const mod = system.batteryModuleKwh ?? 0;
  if (mod > 0 && input.batteryKwh > 0 && !input.custom?.battery && Math.abs(input.batteryKwh / mod - Math.round(input.batteryKwh / mod)) > 0.01) {
    warnings.push(`${system.brand ?? system.label} batteries come in ${mod} kWh modules: ${input.batteryKwh} kWh isn't a whole number of them (try ${Math.max(1, Math.round(input.batteryKwh / mod)) * mod} kWh).`);
  }
  warnings.push(...customWarnings(rawInput.custom));

  // The solar line always comes first and carries the battery and any extras marked "included":
  // those are listed underneath without a price.
  let lines: ResidentialLine[] = [];
  const bundled: ResidentialLine[] = [];
  // DC cable typed in: extra reels over the standard allowance go into the solar price (cost plus the electrical markup)
  const dcTyped = input.dcCableMetres && input.dcCableMetres > 0 ? Math.round(input.dcCableMetres) : null;
  const autoReels = dcCableReels(input.panelCount, s.cost.dcCableMetres, settings);
  const extraReels = dcTyped ? Math.max(0, Math.ceil(dcTyped / 100) - autoReels) : 0;
  const cablePrice = round2(extraReels * settings.electrical.dcCablePer100m * (1 + (settings.markup.electrical ?? 0) / 100));
  let bundledPrice = 0;
  if (input.batteryKwh > 0) {
    bundledPrice += round2((input.batteryKwh / 5) * system.batteryPer5kWh);
    bundled.push({
      description: batteryModel
        ? `${input.batteryKwh} kWh ${system.batteryName ?? `${system.label} battery`} (${batteryModules} × ${productName(batteryModel)})`
        : system.batteryName ? `${input.batteryKwh} kWh ${system.batteryName}`
        : `${input.batteryKwh} kWh battery storage${system.id !== s.systemTypes[0].id ? ` (${system.label})` : ''}`,
      amount: 0, included: true,
    });
  }
  const extras = input.extras.filter((x) => x.description || x.price || x.cost);
  for (const x of extras.filter((e) => e.included)) {
    bundledPrice += round2(x.price || 0);
    bundled.push({ description: x.description || 'Extra', amount: 0, included: true });
  }
  if (kWp > 0) {
    lines.push({
      description: `${kWp} kWp solar PV, ${input.panelCount} × ${panel?.watts ?? ''}W panels, ${roofLabel(input)}${system.solarUplift ? `, ${system.label}` : ''}`,
      // Scaffolding not needed: taken off the solar price itself, not shown to the client as a deduction
      amount: round2(solarPrice(kWp, input.roof, s, system.solarUplift, flatShare(input)) - (input.scaffoldNeeded ? 0 : s.scaffoldDeduction) + bundledPrice + cablePrice),
    });
    lines.push(...bundled);
  } else if (bundledPrice) {
    lines.push({ description: bundled.map((b) => b.description).join(', '), amount: round2(bundledPrice) });
  }
  for (const x of extras.filter((e) => !e.included)) lines.push({ description: x.description || 'Extra', amount: round2(x.price || 0) });
  const solarSubtotal = round2(lines.reduce((t, l) => t + l.amount, 0));
  const ev = priceEvAddOn(input.ev, settings.ev);
  if (ev) warnings.push(...ev.warnings);
  if (ev?.mode === 'included') {
    for (const r of ev.rows) lines.push({ description: r.description, detail: r.detail, qty: r.qty, unit: r.unit, amount: r.amount, ev: true });
  }
  let evSubtotal = ev?.mode === 'included' ? ev.subtotal : 0;
  let mainSubtotal = solarSubtotal;

  // A final price typed in replaces the calculated one; the discount then applies to it
  // (on older quotes, without discountAfterPrice, it also replaced the discount)
  const override = input.priceOverride && input.priceOverride > 0 ? input.priceOverride : null;
  if (override) {
    lines = scaleLinesTo(lines, override);
    evSubtotal = round2(lines.filter((l) => l.ev).reduce((t, l) => t + l.amount, 0));
    mainSubtotal = round2(lines.filter((l) => !l.ev).reduce((t, l) => t + l.amount, 0));
  }
  const subtotal = round2(lines.reduce((t, l) => t + l.amount, 0));
  const discount = override && !input.discountAfterPrice ? 0 : round2(Math.min(
    subtotal,
    input.discount.type === 'percent' ? (subtotal * input.discount.value) / 100 : input.discount.value,
  ));
  const net = round2(subtotal - discount);
  const { vat, vatLines } = splitVat(mainSubtotal, evSubtotal, discount, input.vatRate, settings.ev.vatRate);
  const gross = round2(net + vat);
  const optional = ev?.mode === 'optional' && ev.subtotal > 0 ? [optionalExtra(ev)] : [];
  const schedule = input.paymentSchedule?.length ? input.paymentSchedule : s.paymentSchedule;
  const payments = schedule.map((p) => ({ ...p, amount: round2((gross * p.pct) / 100) }));
  if (Math.abs(schedule.reduce((t, p) => t + p.pct, 0) - 100) > 0.01) warnings.push('Payment stages do not add up to 100%.');
  const orientation = input.orientation ?? 'S';
  const flatN = Math.round(flatShare(input) * input.panelCount);
  const mixedSplit = input.roof === 'mixed' && !input.split?.some((x) => x.panels > 0) && flatN > 0
    ? [{ orientation: input.flatOrientation || 'S', panels: flatN }] : null;
  const yieldInfo = arrayYield(orientation, input.panelCount, mixedSplit ?? input.split, settings);
  const annualKwh = Math.round(kWp * yieldInfo.perKwp);
  if (yieldInfo.over) warnings.push('More panels are given directions than the quote has; the split is used as a proportion.');
  let inverterName: string | null = null;
  let inverterSkuUsed: string | null = null;
  // An inverter chosen from the price list; otherwise, with a battery, the standard system uses a hybrid matched to the battery size
  const chosen = !input.custom?.inverter && input.inverterSku ? catalog.products.find((p) => p.sku === input.inverterSku && p.category === 'inverter') ?? null : null;
  if (input.inverterSku && !input.custom?.inverter && !chosen) warnings.push('The chosen inverter is no longer in the price list; one is matched automatically.');
  if (chosen && panel) {
    if (!inverterFits(chosen, kWp, orientation, settings)) warnings.push(`The chosen inverter (${chosen.acKw ?? '?'} kW) is not sized for ${kWp} kWp; check it.`);
    if (input.batteryKwh > 0 && !chosen.hybrid) warnings.push('The chosen inverter is not a hybrid; a battery needs a hybrid inverter or its own battery inverter.');
    if ((chosen.phase ?? 1) !== 1) warnings.push('The chosen inverter is three phase; most homes are single phase.');
  }
  // With a battery, the standard system uses a hybrid matched to the battery (the system's make first, e.g. Eleven
  // Energy); without one, a system with its own make still uses that make's hybrid (battery-ready) when one fits
  const auto = !input.custom?.inverter && !!panel;
  const hybrid = chosen ?? (auto && input.batteryKwh > 0 && (system.id === s.systemTypes[0].id || system.brand)
    ? matchHybrid(catalog.products, kWp, input.batteryKwh, orientation, settings, system.brand)
    : auto && input.batteryKwh === 0 && system.brand
      ? matchHybrid(catalog.products.filter((p) => (p.brand ?? '').toLowerCase() === system.brand!.toLowerCase()), kWp, 0, orientation, settings)
      : null);

  // Internal cost estimate, using the developer engine for one plot
  let cost: ResidentialResult['cost'] = null;
  if (panel && input.panelCount > 0) {
    const run = (panelCount: number, roofType: 'flat' | 'pitched_tile', ori: Orientation) => priceQuote({
      projectType: 'residential',
      project: { clientName: '', siteName: '', siteAddress: '', reference: '' },
      houseTypes: [{
        id: 'r', name: '', plots: 1, panelSku: input.panelSku, panelCount,
        roofType, orientation: ori, arrays: ori === 'E_W' && roofType !== 'flat' ? 2 : 1, phase: 1,
        batterySku: null, inverterSku: input.custom?.inverter ? customSku('r', 'inverter') : hybrid?.sku ?? null, dcCableMetres: dcTyped ?? s.cost.dcCableMetres, dcCableExact: !!dcTyped,
        scaffoldPerPlot: input.scaffoldNeeded ? s.cost.scaffold : 0, custom: input.custom,
      }],
      extras: [], discount: { type: 'percent', value: 0 }, vatRate: 0, labourDiscountPct: 0,
    }, catalog, settings).houseTypes[0];
    const dev = run(input.panelCount, input.roof === 'flat' ? 'flat' : 'pitched_tile', orientation);
    // Mixed roof: mounting for each roof's panels (pitched kit for the pitched part, flat-roof frames and ballast for the flat part)
    let devLines = dev.lines;
    if (input.roof === 'mixed' && flatN > 0) {
      const mount = (ls: typeof dev.lines, prefix: string, label: string) => ls.filter((l) => l.category === 'mounting')
        .map((l) => ({ ...l, key: `${prefix}${l.key ?? l.description}`, description: `${l.description} (${label})` }));
      const pitchedN = input.panelCount - flatN;
      devLines = [
        ...dev.lines.filter((l) => l.category !== 'mounting'),
        ...(pitchedN > 0 ? mount(run(pitchedN, 'pitched_tile', orientation).lines, '', 'pitched roof') : []),
        ...mount(run(flatN, 'flat', input.flatOrientation || 'S').lines, 'flat:', 'flat roof'),
      ];
    }
    const inv = dev.inverter;
    inverterName = inv ? `${productName(inv)}` : null;
    inverterSkuUsed = inv?.sku ?? null;
    const breakdown: ResidentialLine[] = [
      ...devLines.filter((l) => l.category !== 'package').map((l) => ({ description: l.description, amount: l.cost, key: l.key ?? l.description })),
      { description: 'MCS certification', amount: s.cost.mcs, key: 'mcs' },
    ];
    if (input.batteryKwh > 0) {
      breakdown.push({
        key: 'battery-package',
        description: `Battery ${input.batteryKwh} kWh${batteryModel ? ` (${batteryModules} × ${productName(batteryModel)})` : ''}${hybrid?.hybrid ? '' : ', hybrid inverter extra'}, battery installation`,
        // A battery typed in by hand uses its own cost
        amount: round2((input.custom?.battery ? input.custom.battery.cost || 0
          // A battery model from the price list (Eleven Energy): its modules at their cost
          : batteryModel ? batteryModules * batteryModel.costPrice
          : (input.batteryKwh / 5) * (s.cost.batteryPer5kWh[system.id] ?? 0))
          // The matched hybrid is already in the inverter line; otherwise allow for the upgrade
          + (hybrid?.hybrid ? 0 : s.cost.hybridInverterExtra[system.id] ?? 0) + settings.labour.batteryInstall),
      });
    }
    if (s.cost.systemExtra[system.id]) breakdown.push({ description: `${system.label} equipment extra`, amount: s.cost.systemExtra[system.id], key: 'system-extra' });
    for (const l of breakdown) {
      const v = input.costOverrides?.[l.key ?? l.description];
      if (v != null && Number.isFinite(v)) { l.standard = l.amount; l.amount = round2(v); l.overridden = true; }
    }
    // Extras with a cost typed in
    for (const x of extras) {
      if (x.cost) breakdown.push({ key: `extra:${x.id}`, description: `Extra: ${x.description || 'extra'}`, amount: round2(x.cost) });
    }
    // EV charging costs (overrides are kept on the EV add-on itself)
    if (ev?.mode === 'included') {
      for (const l of ev.costLines) breakdown.push({ key: `ev:${l.key}`, description: `EV: ${l.description}`, amount: l.amount, overridden: l.overridden, standard: l.standard });
    }
    const extrasNote = extras.some((x) => x.price && !x.cost) ? ' Some extras have no cost entered.' : '';
    if (dev.inverter && (dev.inverter.acKw ?? 0) > kWp * 1.6) {
      warnings.push(`Cost estimate uses a ${dev.inverter.acKw} kW inverter (the smallest in the price list), so it is overstated.${extrasNote}`);
    } else if (extrasNote) warnings.push(extrasNote.trim());
    cost = { total: round2(breakdown.reduce((t, l) => t + l.amount, 0)), breakdown };
  }

  const margin = cost ? round2(net - cost.total) : null;
  // Other options: Option A with other batteries, then each other panel arrangement with its batteries
  // (a typed-in battery and final price are the main option's only; a typed-in panel only where the panel is kept)
  const norm = normaliseOptions(rawInput);
  const { battery: _b, ...customRest } = rawInput.custom ?? {};
  const groupA = optionName({ name: rawInput.optionName }, 0);
  const aMany = (norm.batteryOptions ?? []).length > 0;
  const variant = (o: ResidentialOption, name: string, group: string, groupName: string, first: boolean): ResidentialOptionResult => {
    const a = optionArrangement(norm, o);
    const { panel: _p, ...noPanel } = customRest;
    const { options: _o, mainName: _m, ...r } = priceResidential({
      ...norm, discount: o.discount ?? norm.discount, batteryKwh: Math.max(0, o.batteryKwh || 0), custom: o.panelSku && o.panelSku !== norm.panelSku ? noPanel : customRest,
      panelSku: a.panelSku, panelCount: a.panelCount, orientation: a.orientation, split: a.split,
      priceOverride: o.priceOverride && o.priceOverride > 0 ? o.priceOverride : null,
      batteryOptions: [], arrangements: [], selfConsumptionPct: null, inverterSku: o.inverterSku || null,
    }, rawCatalog, settings);
    return {
      ...r, id: o.id, name, batteryKwh: Math.max(0, o.batteryKwh || 0), group, groupName, first,
      panelSku: a.panelSku, panelCount: effectivePanels(a.panelCount), orientation: a.orientation, split: a.split, ownPanels: group !== 'main',
    };
  };
  // An addition (AND): Option A with the extra panels, less Option A on its own
  const addition = (arr: ResidentialArrangement, g: string): ResidentialOptionResult => {
    const extra = effectivePanels(arr.panelCount || 0);
    const facing = arr.orientation || orientation;
    const aSplit = input.split?.length ? input.split : [{ orientation, panels: input.panelCount }];
    const combined = {
      ...norm, panelCount: input.panelCount + extra, split: [...aSplit, { orientation: facing, panels: extra }],
      priceOverride: null, batteryOptions: [], arrangements: [], selfConsumptionPct: null,
    };
    // The inverter for Option A with the extra panels: the one chosen for the addition, else Option A's
    // chosen one while it is still big enough, else matched automatically
    const bothKwp = round2(((panel?.watts ?? 0) * (input.panelCount + extra)) / 1000);
    const keepA = chosen && inverterFits(chosen, bothKwp, orientation, settings) ? chosen.sku : null;
    combined.inverterSku = arr.inverterSku || keepA;
    // A bigger inverter is charged for: its extra cost plus the usual inverter markup
    const probe = priceResidential(combined, rawCatalog, settings);
    const costOf = (sku: string | null | undefined) => (sku ? catalog.products.find((p) => p.sku === sku)?.costPrice ?? null : null);
    const fromCost = costOf(inverterSkuUsed);
    const toCost = costOf(probe.inverterSkuUsed);
    const upgraded = !!probe.inverterSkuUsed && probe.inverterSkuUsed !== inverterSkuUsed;
    const upgradeCost = upgraded && fromCost != null && toCost != null ? round2(toCost - fromCost) : 0;
    const upgradePrice = upgradeCost > 0 ? round2(upgradeCost * (1 + (settings.markup.inverter ?? 0) / 100)) : 0;
    const upInv = upgraded ? catalog.products.find((p) => p.sku === probe.inverterSkuUsed) ?? null : null;
    const upgradeText = upInv ? `Inverter upgrade to ${upInv.acKw != null ? `${upInv.acKw} kW ` : ''}${productName(upInv)} for the extra panels` : '';
    const { options: _o, mainName: _m, ...both } = upgradePrice > 0
      ? priceResidential({ ...combined, extras: [...combined.extras, { id: 'inverter-upgrade', description: upgradeText, price: upgradePrice }] }, rawCatalog, settings)
      : probe;
    const d = (a: number, b: number) => round2(a - b);
    const addSub = d(both.subtotal, subtotal);
    const addGross = d(both.gross, gross);
    const addKwp = round2(((panel?.watts ?? 0) * extra) / 1000);
    const addCost = both.cost && cost ? d(both.cost.total, cost.total) : null;
    // Its own discount (on the extra), or the quote's discount as it falls on Option A with the extra
    // A price typed in for the extra replaces it (and any discount)
    // (with discountAfterPrice: the price is before discount, and its own discount, or the quote's % discount, applies to it)
    const fixed = arr.priceOverride && arr.priceOverride > 0 ? round2(arr.priceOverride) : null;
    const noDisc = { type: 'amount' as const, value: 0 };
    const own = !fixed ? arr.discount
      : !input.discountAfterPrice ? noDisc
      : arr.discount ?? (input.discount.type === 'percent' ? input.discount : noDisc);
    const base = fixed ?? addSub;
    const ownDisc = own ? round2(Math.min(base, own.type === 'percent' ? (base * own.value) / 100 : own.value)) : 0;
    const addNet = own ? round2(base - ownDisc) : d(both.net, net);
    const addVat = own ? round2((addNet * input.vatRate) / 100) : d(both.vat, vat);
    const addGrossV = own ? round2(addNet + addVat) : addGross;
    const shownSub = base;
    const solarVat = both.vatLines.find((v) => v.rate === input.vatRate) ?? { label: `VAT ${input.vatRate}%`, rate: input.vatRate, amount: 0 };
    return {
      ...both, id: arr.id, name: g, batteryKwh: 0, group: arr.id, groupName: g, first: true, relation: 'addition',
      panelSku: input.panelSku, panelCount: extra, orientation: facing, split: null, ownPanels: true,
      kWp: addKwp, annualKwh: d(both.annualKwh, annualKwh),
      inverter: upgraded ? upInv : null, inverterName: upgraded ? both.inverterName : null, inverterChosen: upgraded && !!arr.inverterSku,
      lines: [
        // The bigger inverter is in the addition's price, listed as included (its own price is not shown)
        { description: `Additional ${addKwp} kWp solar PV, ${extra} × ${panel?.watts ?? ''}W panels, added to ${groupA}`, amount: shownSub },
        ...(upgradePrice > 0 ? [{ description: upgradeText, amount: 0, included: true }] : []),
      ],
      subtotal: shownSub, discount: own ? ownDisc : d(both.discount, discount), net: addNet, vat: addVat,
      discountPct: own ? (ownDisc > 0 && own.type === 'percent' ? own.value : null) : both.discountPct,
      vatLines: own ? [{ ...solarVat, amount: addVat }] : both.vatLines.map((v, k) => ({ ...v, amount: d(v.amount, vatLines[k]?.amount ?? 0) })),
      gross: addGrossV, optional: [],
      payments: schedule.map((p) => ({ ...p, amount: round2((addGrossV * p.pct) / 100) })),
      cost: addCost != null ? {
        total: addCost,
        breakdown: upgradeCost > 0
          ? [{ description: `Extra cost of adding ${extra} panels`, amount: d(addCost, upgradeCost), key: 'addition' }, { description: `${upgradeText} (cost difference)`, amount: upgradeCost, key: 'addition-inverter' }]
          : [{ description: `Extra cost of adding ${extra} panels`, amount: addCost, key: 'addition' }],
      } : null,
      margin: addCost != null ? d(addNet, addCost) : null,
      marginPct: addCost != null && addNet > 0 ? round2(((addNet - addCost) / addNet) * 100) : null,
      // Savings shown are for Option A with the addition
      savings: both.savings,
      warnings: [
        ...(arr.inverterSku ? both.warnings.filter((w) => /chosen inverter/.test(w)) : []),
        ...(chosen && !arr.inverterSku && !keepA ? [`${chosen.acKw ?? ''} kW inverter chosen for ${groupA} is too small with the extra panels of ${g}; a bigger one is matched (choose one for ${g} to change it).`] : []),
      ],
    };
  };
  const options: ResidentialOptionResult[] = [
    ...(norm.batteryOptions ?? []).map((o) => variant({ id: o.id, batteryKwh: o.batteryKwh, inverterSku: o.inverterSku, discount: o.discount, priceOverride: o.priceOverride }, variantName(groupA, o.batteryKwh, true, o.name), 'main', groupA, false)),
    ...(norm.arrangements ?? []).flatMap((arr, i) => {
      const g = optionName(arr, i + 1);
      if (arr.relation === 'addition') return [addition(arr, g)];
      const many = (arr.batteryOptions ?? []).length > 0;
      const panels = { panelSku: arr.panelSku, panelCount: arr.panelCount, orientation: arr.orientation };
      return [
        variant({ id: arr.id, batteryKwh: arr.batteryKwh, inverterSku: arr.inverterSku, discount: arr.discount, priceOverride: arr.priceOverride, ...panels }, variantName(g, arr.batteryKwh, many), arr.id, g, true),
        ...(arr.batteryOptions ?? []).map((b) => variant({ id: b.id, batteryKwh: b.batteryKwh, inverterSku: b.inverterSku, discount: b.discount, priceOverride: b.priceOverride, ...panels }, variantName(g, b.batteryKwh, true, b.name), arr.id, g, false)),
      ];
    }),
  ];
  // Savings: payback on the price paid for the solar and battery (EV charging left out)
  const sv = { ...RESIDENTIAL_SAVINGS, ...(s.savings ?? {}) };
  const evNet = subtotal > 0 ? round2(evSubtotal - discount * (evSubtotal / subtotal)) : 0;
  const solarPaid = round2((net - evNet) * (1 + input.vatRate / 100));
  const savings = estimateSavings({
    annualKwh,
    selfConsumptionPct: input.selfConsumptionPct ?? homeSelfUsePct(annualKwh, input.batteryKwh, sv),
    importRate: input.importRate ?? sv.importRate,
    exportRate: input.exportRate ?? sv.exportRate,
    annualUsageKwh: input.annualUsageKwh,
    net: solarPaid, degradationPct: sv.degradationPct, monthlyShare: settings.monthlyShare,
    daily: input.selfConsumptionPct == null
      ? { daytimePct: input.daytimeUsePct ?? DAYTIME_USE_DEFAULT.residential, batteryKwh: input.batteryKwh }
      : null,
  });
  if (input.annualUsageKwh && annualKwh > input.annualUsageKwh * 1.5) warnings.push('The system generates much more than the home uses in a year; most of the extra is exported at the lower export rate.');
  return {
    options, mainName: variantName(groupA, input.batteryKwh, aMany), inverter: hybrid, inverterChosen: !!chosen, inverterSkuUsed, savings,
    kWp, annualKwh, inverterName, lines, subtotal, discount, discountPct: discount > 0 && input.discount.type === 'percent' ? input.discount.value : null, net, vat, vatLines, gross, payments, ev, optional, cost, margin,
    marginPct: cost && net > 0 ? round2(((net - cost.total) / net) * 100) : null,
    warnings,
  };
}
