import { costStack, extensionFor, stackKwh, stackLabel } from './batteries';
import { DAYTIME_USE_DEFAULT, estimateSavings, type Savings } from './savings';
import { type CustomProducts, customWarnings, productName, withCustom } from './custom';
import { optionalExtra, priceEvAddOn, splitVat, type EvAddOn, type EvAddOnResult } from './ev';
import { applyCostOverrides, arrayYield, effectivePanels, MIN_PANELS, priceHouseType, round2, scaleLinesTo, type DirectionSplit } from './pricing';
import type { Catalog, HouseTypeInput, Line, Orientation, PaymentStage, Product, RoofType, Settings } from './types';

/**
 * Commercial solar (8 kWp and up, to the simple G99 limit). The solar system is sold
 * at a £ per kWp rate that falls as systems get bigger; batteries, access and
 * extras are priced on top. Each quote can carry several options (A, B, C…),
 * priced separately and compared at the end of the PDF.
 *
 * Costs come from the same engine as developer quotes, plus the commercial project
 * costs (structural survey, design, switchgear…). They are internal: a 10% safety
 * net is added and the solar price is raised quietly if an option would make less
 * than the minimum profit.
 */

export interface CommercialSettings {
  /** [kWp, £ per kWp] points; the rate between points is interpolated */
  rate: [number, number][];
  /** Systems under this are normally quoted as residential */
  minKwp: number;
  /** Total inverter AC capacity allowed (the simple G99 route) */
  maxAcKw: number;
  contingencyPct: number;
  /** Each option must make at least this profit after the safety net… */
  minProfit: number;
  /** …and at least this share of the price ex VAT (after any discount), percent */
  minProfitPct: number;
  /** Prices round up to a multiple of this */
  rounding: number;
  /** Battery price = its extra cost (equipment, hybrid inverter, install) at this gross margin */
  batteryMarginPct: number;
  /** Scaffolding / access price = its cost plus this markup (unless a price is entered) */
  accessMarkupPct: number;
  /** Internal costs on every commercial job, included in the £/kWp price */
  projectCosts: { description: string; cost: number }[];
  /**
   * AC electrical works scale with the system: [kWp, labour £, materials £] points,
   * interpolated between (below the first / above the last, those figures apply).
   */
  acWorks?: [number, number, number][];
  batteryInstall: number;
  /** Share of generation used on site, percent, when the team doesn't enter one */
  selfConsumptionPct: { solar: number; battery: number };
  /** Default electricity prices, £/kWh, until the client's bill is entered */
  importRate: number;
  exportRate: number;
  /** Panel output loss per year, percent */
  degradationPct: number;
  paymentSchedule: PaymentStage[];
  extrasPresets: { description: string; cost: number; price: number }[];
  pdf: { notes: string[] };
  /** Insurance-backed guarantee for domestic clients (see ibgFor); defaults to IBG_DEFAULT */
  ibg?: IbgSettings;
}

/**
 * Insurance-backed guarantee (IBG), domestic solar PV (incl. battery): about 1.1% of the contract value,
 * insurance premium tax included, one-off per install, with a minimum. Over the MCS-size contract limit
 * it's price on application: budgeted at a higher rate until the provider quotes.
 */
export interface IbgSettings { pct: number; min: number; poaOver: number; poaPct: number }
export const IBG_DEFAULT: IbgSettings = { pct: 1.1, min: 110, poaOver: 50000, poaPct: 1.5 };

/** IBG for a contract value (what the client pays, incl. VAT): MAX(minimum, value × rate); over the limit, a budget at the higher rate */
export function ibgFor(contractValue: number, s: IbgSettings = IBG_DEFAULT): { amount: number; poa: boolean } {
  const poa = contractValue > s.poaOver;
  return { amount: Math.round(Math.max(s.min, (Math.max(0, contractValue) * (poa ? s.poaPct : s.pct)) / 100)), poa };
}

export const IBG_ROW = 'Insurance-backed guarantee (IBG)';

export interface CommercialExtra { id: string; description: string; cost: number; price: number }

export interface CommercialOptionInput {
  id: string;
  /** e.g. "Option A – no battery" */
  name: string;
  panelSku: string;
  panelCount: number;
  roofType: RoofType;
  orientation: Orientation;
  /** Panels facing other directions, for the generation estimate */
  split?: DirectionSplit[] | null;
  arrays: number;
  batterySku: string | null;
  /** Number of battery modules (standalone batteries only) */
  batteryQty: number;
  /** Module for the units after the first: a SKU, 'same' as the first, or null/undefined to find the slave in the price list */
  batteryExtraSku?: string | null;
  inverterSku: string | null;
  dcCableMetres: number;
  /** Annual generation from the design software (e.g. Pylon), kWh; null = estimate */
  annualKwh: number | null;
  /** Share of generation used on site, percent; null = default */
  selfConsumptionPct: number | null;
  extras: CommercialExtra[];
  /** Manual cost per line, by line key, replacing the standard cost */
  costOverrides?: Record<string, number>;
  /** An alternative to the other options (OR), or an addition to them (AND). The first option is always the main one. */
  relation?: 'alternative' | 'addition';
  /** Panel / inverter / battery typed in by hand */
  custom?: CustomProducts;
  /** A final price ex VAT typed in by hand: the lines are adjusted to add up to it, instead of a discount */
  priceOverride?: number | null;
  /** This option's own discount (unset: the quote's discount) */
  discount?: { type: 'percent' | 'amount'; value: number } | null;
  /**
   * An optional battery offered within this option (not in its total): priced as the battery plus the
   * step up from the option's inverter to a hybrid, and fitting. Only for options without a battery.
   */
  batteryUpgrade?: { batterySku: string; batteryQty: number; extraSku?: string | null } | null;
}

/** The optional battery upgrade on an option, priced on its own (not in the option's total) */
export interface BatteryUpgradeResult {
  battery: Product;
  batteryQty: number;
  /** The module used for the units after the first (a slave), if different */
  extension: Product | null;
  batteryKwh: number;
  /** The hybrid inverter that replaces the option's inverter (null with a bundle, or when none fits) */
  inverter: Product | null;
  /** The option's own inverter, which the hybrid replaces */
  replaces: Product | null;
  /** Internal: what the upgrade adds to the cost */
  cost: number;
  price: number;
  vat: number;
  total: number;
  /** Internal: profit on the upgrade after the safety net */
  profit: number;
  /** Generation and savings with the battery fitted; payback on the option's price plus the upgrade */
  savings: Savings;
  warnings: string[];
}

export interface CommercialInput {
  project: { clientName: string; contactName: string; siteName: string; siteAddress: string; reference: string };
  phase: 1 | 3;
  options: CommercialOptionInput[];
  /**
   * Scaffolding / access for the site; applies to every option. Its cost is always in the
   * cost list. Shown as a separate line to the client only when `separate` is on (otherwise
   * it's included in the £/kWp price). Quotes saved before this option existed showed it.
   */
  access: { description: string; cost: number; price: number | null; separate?: boolean };
  /** From the client's electricity bill, £/kWh */
  importRate: number;
  /** The client's annual electricity use, kWh (optional): savings are capped by it month by month */
  annualUsageKwh?: number | null;
  /** With the usage: share of it in the daytime, percent (default DAYTIME_USE_DEFAULT.commercial) */
  daytimeUsePct?: number | null;
  exportRate: number;
  discount: { type: 'percent' | 'amount'; value: number };
  /** Build the discount into the line prices on the PDF instead of showing it */
  hideDiscount?: boolean;
  /** Estimate: no site visit yet, so the PDF says assumptions were made (off = final, subject to DNO) */
  estimate?: boolean;
  /** Optional free text added to the scope of works on the PDF */
  scopeNotes?: string;
  /** The reference is the next quote number, not yet taken (it is when saved or a PDF is made) */
  referenceAuto?: boolean;
  /** The price list and settings this quote was saved with; while set, it is priced with them */
  priceLock?: import('./types').PriceLock | null;
  vatRate: number;
  paymentSchedule?: PaymentStage[] | null;
  /** EV charging on the quote: added to every main option, included or as an optional extra */
  ev?: EvAddOn | null;
  /**
   * Domestic client (large residential priced here): add an insurance-backed guarantee to every option,
   * at cost, as its own line. Off for business clients unless their contract asks for one.
   */
  ibg?: boolean;
  /** AC works by REX (default). false: REX stops at the AC isolator, the AC works are by others and their cost is taken off the price */
  acWorks?: boolean;
}

export interface CommercialRow { description: string; detail?: string; amount: number; qty?: number; unit?: number; ev?: boolean; ibg?: boolean }

export interface CommercialOptionResult {
  id: string;
  name: string;
  relation: 'alternative' | 'addition';
  kWp: number;
  panelCount: number;
  panel: Product | null;
  inverter: Product | null;
  battery: Product | null;
  batteryQty: number;
  /** The module used for the units after the first (a slave), if different */
  batteryExtension: Product | null;
  batteryKwh: number;
  /** £ per kWp the solar was priced at (before any top-up) */
  ratePerKwp: number;
  /** The insurance-backed guarantee on this option, if added; poa = over the limit, budget only */
  ibg: { amount: number; contractValue: number; poa: boolean } | null;
  /** Customer-facing lines */
  rows: CommercialRow[];
  subtotal: number;
  discount: number;
  /** The discount as a percentage, when it was given as one (null for a £ discount or none) */
  discountPct?: number | null;
  net: number;
  vat: number;
  vatLines: { label: string; rate: number; amount: number }[];
  gross: number;
  payments: { pct: number; label: string; amount: number }[];
  ev: EvAddOnResult | null;
  /** Optional extras offered alongside (not in the total) */
  optional: { description: string; amount: number; vat: number; total: number; ev?: boolean }[];
  /** The optional battery upgrade, if offered */
  upgrade: BatteryUpgradeResult | null;
  /** Internal */
  costLines: Line[];
  cost: number;
  contingency: number;
  profit: number;
  profitPct: number;
  topUp: number;
  savings: Savings;
  warnings: string[];
}

export interface CommercialResult {
  options: CommercialOptionResult[];
  warnings: string[];
}

const roundUp = (n: number, to: number) => (to > 0 ? Math.ceil(n / to - 1e-9) * to : round2(n));

/** £ per kWp for a system of this size */
export function commercialRate(kWp: number, s: CommercialSettings): number {
  const r = [...s.rate].sort((a, b) => a[0] - b[0]);
  if (!r.length) return 0;
  if (kWp <= r[0][0]) return r[0][1];
  const last = r[r.length - 1];
  if (kWp >= last[0]) return last[1];
  const i = r.findIndex(([k]) => k >= kWp);
  const [k0, p0] = r[i - 1];
  const [k1, p1] = r[i];
  return p0 + ((kWp - k0) / (k1 - k0)) * (p1 - p0);
}

/** AC labour and materials for a system of this size (smaller jobs cost less) */
export function acWorksFor(kWp: number, s: CommercialSettings): { description: string; cost: number }[] {
  const pts = [...(s.acWorks ?? [])].sort((a, b) => a[0] - b[0]);
  if (!pts.length || kWp <= 0) return [];
  let labour: number;
  let materials: number;
  if (kWp <= pts[0][0]) [, labour, materials] = pts[0];
  else if (kWp >= pts[pts.length - 1][0]) [, labour, materials] = pts[pts.length - 1];
  else {
    const i = pts.findIndex(([k]) => k >= kWp);
    const [k0, l0, m0] = pts[i - 1];
    const [k1, l1, m1] = pts[i];
    const f = (kWp - k0) / (k1 - k0);
    labour = l0 + f * (l1 - l0);
    materials = m0 + f * (m1 - m0);
  }
  return [
    { description: 'AC electrical works – labour', cost: Math.round(labour / 10) * 10 },
    { description: 'AC electrical materials (switchgear, protection, metering, AC cabling)', cost: Math.round(materials / 10) * 10 },
  ];
}

/** Solar price, ex VAT, before any minimum-profit top-up */
export const commercialSolarPrice = (kWp: number, s: CommercialSettings) => roundUp(kWp * commercialRate(kWp, s), s.rounding);

export function priceCommercialOption(
  raw: CommercialOptionInput, input: CommercialInput, catalog: Catalog, settings: Settings, isAddition = false,
): CommercialOptionResult {
  const s = settings.commercial;
  const o = { ...raw, panelCount: effectivePanels(raw.panelCount) };
  const warnings: string[] = [];
  if (raw.panelCount < MIN_PANELS) warnings.push(`Minimum ${MIN_PANELS} panels; priced as ${MIN_PANELS}.`);
  const disc = raw.discount ?? input.discount;
  const bySku = new Map(catalog.products.map((p) => [p.sku, p]));
  const battery = o.batterySku ? bySku.get(o.batterySku) ?? null : null;
  const batteryQty = battery && battery.category !== 'bundle' ? Math.max(1, Math.round(o.batteryQty || 1)) : battery ? 1 : 0;

  // Costs from the shared engine, without the developer package price
  const engine: Settings = { ...settings, developerPricing: undefined as unknown as Settings['developerPricing'] };
  const engineSettings: Settings = { ...engine, labour: { ...engine.labour, batteryInstall: s.batteryInstall } };
  const ht = (withBattery: boolean, batterySku = o.batterySku, inverterSku = o.inverterSku): HouseTypeInput => ({
    id: o.id, name: o.name, plots: 1, panelSku: o.panelSku, panelCount: o.panelCount, roofType: o.roofType,
    orientation: o.orientation, arrays: Math.max(1, o.arrays || 1), phase: input.phase,
    batterySku: withBattery ? batterySku : null, inverterSku, dcCableMetres: o.dcCableMetres,
    scaffoldPerPlot: 0, acConnection: 'contractor',
  });
  const { result: full } = priceHouseType(ht(!!battery), catalog, engineSettings, 0, 1);
  const costLines: Line[] = full.lines.map((l) => ({ ...l, sell: 0 }));
  const batteryExtension = battery && batteryQty > 1 ? extensionFor(catalog.products, battery, o.batteryExtraSku) : null;
  if (battery && batteryQty > 1) costStack(costLines, battery, batteryQty, batteryExtension, productName);
  const batteryKwh = battery ? stackKwh(battery, batteryQty, batteryExtension) : 0;
  const engineLines = costLines.length;
  // AC works off: not in our costs, and what they would have cost comes off the price
  const acOff = input.acWorks === false;
  const ac = acOff ? [] : acWorksFor(full.kWp, s);
  let acDeduct = 0;
  if (acOff) {
    const lines: Line[] = acWorksFor(full.kWp, s).map((c) => ({ description: c.description, category: 'labour', qty: 1, unitCost: c.cost, cost: c.cost, sell: 0, key: c.description }));
    applyCostOverrides(lines, o.costOverrides, engineSettings);
    acDeduct = round2(lines.reduce((t, l) => t + l.cost, 0));
  }
  for (const c of [...ac, ...s.projectCosts]) {
    costLines.push({ description: c.description, category: 'labour', qty: 1, unitCost: c.cost, cost: c.cost, sell: 0, key: c.description });
  }
  applyCostOverrides(costLines, o.costOverrides, engineSettings);
  warnings.push(...full.warnings.filter((w) => !/G99 application is needed/.test(w)));

  const kWp = full.kWp;
  const inverter = full.inverter;
  const panel = bySku.get(o.panelSku) ?? null;

  // The battery's price covers what it adds to the cost: the battery, the dearer hybrid inverter and fitting
  let batteryCost = 0;
  if (battery) {
    const { result: solarOnly } = priceHouseType(ht(false), catalog, engineSettings, 0, 1);
    applyCostOverrides(solarOnly.lines, o.costOverrides, engineSettings);
    const total = (ls: Line[]) => ls.reduce((t, l) => t + l.cost, 0);
    batteryCost = round2(total(costLines.slice(0, engineLines)) - total(solarOnly.lines));
  }

  if (kWp > 0 && kWp < s.minKwp) warnings.push(`${kWp} kWp is under ${s.minKwp} kWp: this would normally be a residential quote.`);
  const acKw = inverter?.acKw ?? 0;
  if (acKw > s.maxAcKw) {
    warnings.push(`The inverter is ${acKw} kW: above ${s.maxAcKw} kW the simple G99 route no longer applies. Check the DNO process before quoting.`);
  }
  if (input.phase === 1 && kWp > 0) warnings.push('Commercial systems are normally three-phase; check the supply.');
  warnings.push(...customWarnings(o.custom));

  // ----- selling price -----
  const ratePerKwp = round2(commercialRate(kWp, s));
  let solarPrice = kWp > 0 ? Math.max(0, commercialSolarPrice(kWp, s) - acDeduct) : 0;
  const batteryPrice = battery ? roundUp((batteryCost * (1 + s.contingencyPct / 100)) / (1 - s.batteryMarginPct / 100), s.rounding) : 0;
  // Access and EV charging belong to the main options; an addition shares them
  const accessOn = !isAddition && (input.access.cost > 0 || (input.access.price ?? 0) > 0);
  const separate = input.access.separate ?? true;
  let accessCost = accessOn ? input.access.cost || 0 : 0;
  if (accessOn) {
    // In the cost list either way, so it counts against profit and can be changed there
    const line: Line = { description: input.access.description || 'Scaffolding / access', category: 'access', qty: 1, unitCost: accessCost, cost: accessCost, sell: 0, key: 'access' };
    applyCostOverrides([line], o.costOverrides, settings);
    line.sell = 0;
    accessCost = line.cost;
    costLines.push(line);
  }
  // Charged as its own line only when shown separately; otherwise it's in the £/kWp price
  const access = accessOn && separate
    ? { cost: accessCost, price: input.access.price ?? roundUp(accessCost * (1 + s.accessMarkupPct / 100), s.rounding) }
    : null;
  const extras = o.extras.filter((x) => x.description || x.price || x.cost);
  const ev = isAddition ? null : priceEvAddOn(input.ev, settings.ev);
  if (ev) warnings.push(...ev.warnings);
  const evIncluded = ev?.mode === 'included' ? ev : null;
  if (evIncluded) {
    for (const l of evIncluded.costLines) {
      costLines.push({ description: `EV: ${l.description}`, category: 'extras', qty: 1, unitCost: l.amount, cost: l.amount, sell: 0, key: `ev:${l.key}`, overridden: l.overridden, standardCost: l.standard });
    }
  }

  // Insurance-backed guarantee: on the solar contract (EV charging aside), passed on at cost.
  // Its cost can be changed in the cost list (e.g. the provider's quote when over the limit).
  let ibg: CommercialOptionResult['ibg'] = null;
  let ibgLine: Line | null = null;
  let ibgExNet = 0;
  if (input.ibg && kWp > 0) {
    const ex = solarPrice + batteryPrice + (access?.price ?? 0) + extras.reduce((t, x) => t + (x.price || 0), 0);
    const exNet = o.priceOverride && o.priceOverride > 0
      ? o.priceOverride - (evIncluded?.subtotal ?? 0)
      : ex - (disc.type === 'percent' ? (ex * disc.value) / 100 : disc.value);
    ibgExNet = exNet;
    const contractValue = round2(Math.max(0, exNet) * (1 + input.vatRate / 100));
    const ibgSettings = s.ibg ?? IBG_DEFAULT;
    const b = ibgFor(contractValue, ibgSettings);
    const line: Line = { description: IBG_ROW, category: 'extras', qty: 1, unitCost: b.amount, cost: b.amount, sell: 0, key: 'ibg' };
    applyCostOverrides([line], o.costOverrides, settings);
    line.sell = 0;
    costLines.push(line);
    ibgLine = line;
    ibg = { amount: round2(line.cost), contractValue, poa: b.poa };
    if (b.poa) {
      warnings.push(line.overridden
        ? `IBG: the contract is over £${ibgSettings.poaOver.toLocaleString('en-GB')}, price on application; the cost entered (£${ibg.amount.toLocaleString('en-GB')}) is used.`
        : `IBG: the contract is over £${ibgSettings.poaOver.toLocaleString('en-GB')}, so the guarantee is price on application. Budgeted at ${ibgSettings.poaPct}% (£${ibg.amount.toLocaleString('en-GB')}); get the provider's quote and enter it in the cost list.`);
    }
  }
  let ibgPrice = ibg?.amount ?? 0;

  let cost = round2(
    costLines.reduce((t, l) => t + l.cost, 0) + extras.reduce((t, x) => t + (x.cost || 0), 0),
  );
  let contingency = round2((cost * s.contingencyPct) / 100);

  const solarSum = () => solarPrice + batteryPrice + (access?.price ?? 0) + extras.reduce((t, x) => t + (x.price || 0), 0) + ibgPrice;
  const sum = () => solarSum() + (evIncluded?.subtotal ?? 0);
  const discountOf = (sub: number) =>
    round2(Math.min(sub, disc.type === 'percent' ? (sub * disc.value) / 100 : disc.value));

  // Minimum profit after the safety net (£ floor, or a share of the price, whichever is more):
  // raise the solar price, quietly
  let topUp = 0;
  const override = o.priceOverride && o.priceOverride > 0 ? o.priceOverride : null;
  if (kWp > 0 && !override) {
    const sub = sum();
    const netNow = sub - discountOf(sub);
    const floor = cost + contingency;
    const needNet = Math.max(floor + s.minProfit, floor / (1 - Math.min(90, s.minProfitPct || 0) / 100));
    if (netNow < needNet - 0.005) {
      const pct = disc.type === 'percent' ? Math.min(99, disc.value) / 100 : 0;
      topUp = roundUp((needNet - netNow) / (1 - pct), s.rounding);
      solarPrice += topUp;
      warnings.push(`Internal: below the minimum profit (£${s.minProfit.toLocaleString('en-GB')} or ${s.minProfitPct}% of the price) at the standard rate, so £${topUp.toLocaleString('en-GB')} has been added to the solar price.`);
      // The guarantee covers the contract as quoted, so it is worked out again with the top-up in it
      if (ibg && ibgLine && !ibgLine.overridden) {
        const contractValue = round2(Math.max(0, ibgExNet + topUp * (1 - pct)) * (1 + input.vatRate / 100));
        const b = ibgFor(contractValue, s.ibg ?? IBG_DEFAULT);
        const delta = round2(b.amount - ibg.amount);
        ibg = { amount: b.amount, contractValue, poa: b.poa };
        ibgLine.unitCost = ibgLine.cost = b.amount;
        ibgPrice = b.amount;
        cost = round2(cost + delta);
        contingency = round2((cost * s.contingencyPct) / 100);
      }
    }
  }

  let rows: CommercialRow[] = [];
  if (kWp > 0) {
    rows.push({
      description: `Solar PV system – ${kWp.toFixed(2)} kWp`,
      detail: `${o.panelCount} × ${panel?.watts ?? ''}W panels, ${inverter ? `${productName(inverter)}` : 'inverter'}, mounting, ${acOff ? 'DC cabling to the AC isolator (AC works by others)' : 'cabling'}, installation and commissioning; structural survey, G99 application and MCS certification included`,
      amount: solarPrice,
    });
  }
  if (battery) {
    rows.push({
      description: `Battery storage – ${batteryKwh} kWh`,
      detail: `${stackLabel(battery, batteryQty, batteryExtension, productName)}${battery.category === 'bundle' ? '' : ', with hybrid inverter'}, installed and commissioned`,
      amount: batteryPrice,
    });
  }
  if (access) rows.push({ description: input.access.description || 'Scaffolding / access', amount: access.price });
  for (const x of extras) rows.push({ description: x.description || 'Additional works', amount: round2(x.price || 0) });
  if (ibg) {
    rows.push({
      description: IBG_ROW, ibg: true, amount: ibgPrice,
      detail: 'Insures the deposit and the workmanship warranty if the installer can no longer honour them; insurance premium tax included',
    });
  }
  for (const r of evIncluded?.rows ?? []) rows.push({ ...r, ev: true });

  // A final price typed in replaces the calculated one (and any discount)
  let mainSub = round2(solarSum());
  let evSub = evIncluded?.subtotal ?? 0;
  if (override) {
    // The guarantee stays at its cost; the other lines make up the rest
    const fixed = rows.filter((r) => r.ibg);
    const at = rows.findIndex((r) => r.ibg);
    const scaled = scaleLinesTo(rows.filter((r) => !r.ibg), round2(override - ibgPrice));
    rows = at < 0 ? scaled : [...scaled.slice(0, at), ...fixed, ...scaled.slice(at)];
    evSub = round2(rows.filter((r) => r.ev).reduce((t, r) => t + r.amount, 0));
    mainSub = round2(rows.filter((r) => !r.ev).reduce((t, r) => t + r.amount, 0));
  }
  const subtotal = override ? round2(mainSub + evSub) : round2(sum());
  const discount = override ? 0 : discountOf(subtotal);
  const net = round2(subtotal - discount);
  const { vat, vatLines } = splitVat(mainSub, evSub, discount, input.vatRate, settings.ev.vatRate);
  if (override && net - cost - contingency < Math.max(s.minProfit, (net * s.minProfitPct) / 100)) {
    warnings.push(`Internal: at the price entered, profit after the safety net is £${Math.round(net - cost - contingency).toLocaleString('en-GB')}, below the minimum (£${s.minProfit.toLocaleString('en-GB')} or ${s.minProfitPct}% of the price).`);
  }
  const optional: CommercialOptionResult["optional"] = ev?.mode === "optional" && ev.subtotal > 0 ? [optionalExtra(ev)] : [];
  const gross = round2(net + vat);
  const profit = round2(net - cost - contingency);

  const schedule = input.paymentSchedule?.length ? input.paymentSchedule : s.paymentSchedule;
  const payments = schedule.map((p) => ({ ...p, amount: round2((gross * p.pct) / 100) }));
  if (Math.abs(schedule.reduce((t, p) => t + p.pct, 0) - 100) > 0.01) warnings.push('Payment stages do not add up to 100%.');

  // ----- generation and savings -----
  const entered = (o.annualKwh ?? 0) > 0;
  const yieldInfo = arrayYield(o.orientation, o.panelCount, o.split, settings);
  const annualKwh = Math.round(entered ? o.annualKwh! : kWp * yieldInfo.perKwp);
  if (!entered && yieldInfo.over) warnings.push('More panels are given directions than the option has; the split is used as a proportion.');
  const selfPct = o.selfConsumptionPct ?? (battery ? s.selfConsumptionPct.battery : s.selfConsumptionPct.solar);
  const usage = input.annualUsageKwh && input.annualUsageKwh > 0 ? input.annualUsageKwh : null;
  const daytimePct = input.daytimeUsePct ?? DAYTIME_USE_DEFAULT.commercial;
  const savings = estimateSavings({
    annualKwh, annualKwhEntered: entered, selfConsumptionPct: selfPct, importRate: input.importRate, exportRate: input.exportRate,
    annualUsageKwh: usage, net, degradationPct: s.degradationPct, monthlyShare: settings.monthlyShare,
    // With the client's usage (and no share typed in), worked out day by day, battery included
    daily: o.selfConsumptionPct == null ? { daytimePct: daytimePct, batteryKwh } : null,
  });
  if (usage && annualKwh > usage * 1.5) warnings.push('The system generates much more than the client uses in a year; most of the extra is exported at the lower export rate.');
  if (!entered && kWp > 0) warnings.push('Annual generation is estimated from the orientation; enter the figure from the design software (e.g. Pylon) for the quote.');

  // ----- optional battery upgrade -----
  // Its cost is what fitting the battery adds to this option as quoted: the battery (every module), the
  // hybrid inverter less the inverter already costed, and fitting. Priced like a battery in the option.
  let upgrade: BatteryUpgradeResult | null = null;
  const upBattery = !battery && kWp > 0 && o.batteryUpgrade?.batterySku ? bySku.get(o.batteryUpgrade.batterySku) ?? null : null;
  if (upBattery) {
    const upWarnings: string[] = [];
    const qty = upBattery.category === 'bundle' ? 1 : Math.max(1, Math.round(o.batteryUpgrade!.batteryQty || 1));
    // A chosen inverter that isn't hybrid is swapped for the cheapest hybrid that fits
    const keep = inverter?.hybrid ? o.inverterSku : null;
    const { result: withBat } = priceHouseType(ht(true, upBattery.sku, keep), catalog, engineSettings, 0, 1);
    const lines = withBat.lines.map((l) => ({ ...l }));
    const ext = qty > 1 ? extensionFor(catalog.products, upBattery, o.batteryUpgrade!.extraSku) : null;
    if (qty > 1) costStack(lines, upBattery, qty, ext, productName);
    applyCostOverrides(lines, o.costOverrides, engineSettings);
    const total = (ls: Line[]) => ls.reduce((t, l) => t + l.cost, 0);
    const upCost = round2(Math.max(0, total(lines) - total(costLines.slice(0, engineLines))));
    const upPrice = roundUp((upCost * (1 + s.contingencyPct / 100)) / (1 - s.batteryMarginPct / 100), s.rounding);
    const upVat = round2((upPrice * input.vatRate) / 100);
    const newInverter = upBattery.category === 'bundle' ? null : withBat.inverter;
    if (upBattery.category !== 'bundle' && !newInverter?.hybrid) upWarnings.push('Battery upgrade: no hybrid inverter in the price list fits this array; check the upgrade price.');
    upWarnings.push(...withBat.warnings.filter((w) => /hybrid|bundle|compatib/i.test(w)).map((w) => `Battery upgrade: ${w}`));
    const upKwh = stackKwh(upBattery, qty, ext);
    upgrade = {
      battery: upBattery, batteryQty: qty, extension: ext, batteryKwh: upKwh,
      inverter: newInverter && newInverter.sku !== inverter?.sku ? newInverter : null,
      replaces: newInverter && newInverter.sku !== inverter?.sku ? inverter : null,
      cost: upCost, price: upPrice, vat: upVat, total: round2(upPrice + upVat),
      profit: round2(upPrice - upCost * (1 + s.contingencyPct / 100)),
      savings: estimateSavings({
        annualKwh, annualKwhEntered: entered, selfConsumptionPct: s.selfConsumptionPct.battery,
        importRate: input.importRate, exportRate: input.exportRate, annualUsageKwh: usage,
        net: round2(net + upPrice), degradationPct: s.degradationPct, monthlyShare: settings.monthlyShare,
        daily: { daytimePct, batteryKwh: upKwh },
      }),
      warnings: upWarnings,
    };
    warnings.push(...upWarnings);
    optional.push({
      description: `Optional upgrade: ${num2(upKwh)} kWh battery storage${upgrade.inverter ? ', with hybrid inverter' : ''}`,
      amount: upPrice, vat: upVat, total: upgrade.total,
    });
  }

  return {
    id: o.id, name: o.name, relation: isAddition ? 'addition' : 'alternative', kWp, panelCount: o.panelCount, panel, inverter, battery, batteryQty,
    batteryExtension, batteryKwh, ratePerKwp, ibg,
    rows, subtotal, discount, discountPct: discount > 0 && disc.type === 'percent' ? disc.value : null, net, vat, vatLines, gross, payments, ev, optional,
    costLines, cost, contingency, profit, profitPct: net > 0 ? round2((profit / net) * 100) : 0, topUp,
    savings, upgrade,
    warnings,
  };
}

const num2 = (n: number) => (Math.round(n * 100) / 100).toLocaleString('en-GB');

export function priceCommercial(input: CommercialInput, rawCatalog: Catalog, settings: Settings): CommercialResult {
  const catalog = withCustom(rawCatalog, input.options.map((o) => ({ id: o.id, custom: o.custom, phase: input.phase })));
  const options = input.options.map((o, i) => priceCommercialOption(o, input, catalog, settings, i > 0 && o.relation === 'addition'));
  const warnings: string[] = [];
  if (!catalog.live) {
    warnings.push(catalog.priceDate
      ? `Costs use the Midsummer price sheet dated ${catalog.priceDate}.`
      : `Costs use sample data from "${catalog.source}", not a supplier price list.`);
  }
  if (!(input.importRate > 0)) warnings.push('Enter the client’s electricity unit rate to show savings and payback.');
  return { options, warnings };
}
