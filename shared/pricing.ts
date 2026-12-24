import { customWarnings, productName, withCustom } from './custom';
import { priceEvCommercial } from './evCommercial';
import type {
  AcConnection,
  AvailabilityRow,
  DeveloperEvResult,
  RoofType,
  Catalog,
  HouseTypeInput,
  HouseTypeResult,
  Line,
  LineCategory,
  Orientation,
  Product,
  QuoteInput,
  QuoteResult,
  Settings,
} from './types';

export const round2 = (n: number) => Math.round(n * 100) / 100;

export const ROOF_LABELS = {
  pitched_tile: 'Pitched – tile',
  pitched_slate: 'Pitched – slate',
  in_roof: 'In-roof (integrated)',
  flat: 'Flat roof',
  metal: 'Metal (clip / mini-rail)',
} as const;

/** Labour for one system, read from the flat-roof curve and scaled by roof type. */
export function labourFor(panels: number, roofType: RoofType, settings: Settings): number {
  const curve = [...settings.labour.flatCurve].sort((a, b) => a[0] - b[0]);
  if (panels <= 0 || !curve.length) return 0;
  let flat: number;
  const last = curve[curve.length - 1];
  if (panels <= curve[0][0]) flat = curve[0][1];
  else if (panels >= last[0]) flat = last[1] + (panels - last[0]) * settings.labour.beyondPerPanel;
  else {
    const i = curve.findIndex(([n]) => n >= panels);
    const [n0, c0] = curve[i - 1];
    const [n1, c1] = curve[i];
    flat = c0 + ((panels - n0) / (n1 - n0)) * (c1 - c0);
  }
  return round2(flat * (settings.labour.roofFactor[roofType] ?? 1));
}

export const ORIENTATION_LABELS: Record<Orientation, string> = {
  S: 'South',
  SE_SW: 'South-east / South-west',
  E_W: 'East / West split',
  E: 'East',
  W: 'West',
  N: 'North',
};

/** Panels facing one direction, when an array is split across several */
export interface DirectionSplit { orientation: Orientation; panels: number }

/**
 * Yield (kWh per kWp per year) for an array: its orientation, or the panel-weighted mix
 * when the panels are split across directions. Panels not given a direction face the
 * main orientation.
 */
export function arrayYield(orientation: Orientation, totalPanels: number, split: DirectionSplit[] | null | undefined, settings: Pick<Settings, 'specificYield'>) {
  const rows = (split ?? []).filter((x) => x.panels > 0);
  if (!rows.length) return { perKwp: settings.specificYield[orientation], parts: [{ orientation, panels: totalPanels }], split: false, over: false };
  const given = rows.reduce((t, x) => t + x.panels, 0);
  const rest = Math.max(0, totalPanels - given);
  const merged = new Map<Orientation, number>();
  for (const x of [...rows, ...(rest ? [{ orientation, panels: rest }] : [])]) merged.set(x.orientation, (merged.get(x.orientation) ?? 0) + x.panels);
  const parts = [...merged.entries()].map(([o, panels]) => ({ orientation: o, panels }));
  const n = parts.reduce((t, x) => t + x.panels, 0) || 1;
  const perKwp = Math.round(parts.reduce((t, x) => t + x.panels * settings.specificYield[x.orientation], 0) / n);
  return { perKwp, parts, split: true, over: given > totalPanels };
}

/** e.g. "8 south, 8 north facing" */
export const splitLabel = (parts: { orientation: Orientation; panels: number }[]) =>
  `${parts.map((x) => `${x.panels} ${ORIENTATION_LABELS[x.orientation].toLowerCase()}`).join(', ')} facing`;


/** 100 m reels of DC cable for one system: one per panelsPerDcReel panels, or enough for the run typed in, whichever is more */
export function dcCableReels(panels: number, metres: number | undefined, settings: Settings): number {
  const per = settings.electrical.panelsPerDcReel ?? 0;
  const byPanels = per > 0 ? Math.ceil(Math.max(0, panels) / per) : 0;
  const byRun = Math.ceil(Math.max(settings.electrical.minDcCableMetres ?? 0, metres || 0) / 100);
  return Math.max(byPanels, byRun);
}

function line(
  settings: Settings,
  category: LineCategory,
  description: string,
  qty: number,
  unitCost: number,
  sku?: string,
  key?: string,
): Line {
  const cost = round2(qty * unitCost);
  const sell = round2(cost * (1 + settings.markup[category] / 100));
  return { description, category, qty, unitCost: round2(unitCost), cost, sell, sku, key: key ?? description };
}

/** Key for a cost line's manual override */
export const lineKey = (l: Line) => l.key ?? l.description;

/**
 * Manual cost overrides, keyed by line key: the line's total cost is replaced
 * (its standard cost is kept for reference). Lines priced at cost plus markup
 * follow the new cost.
 */
export function applyCostOverrides(lines: Line[], overrides: Record<string, number> | undefined, settings: Settings) {
  if (!overrides) return;
  for (const l of lines) {
    const v = overrides[lineKey(l)];
    if (v == null || !Number.isFinite(v)) continue;
    l.standardCost = l.cost;
    l.cost = round2(v);
    l.unitCost = l.qty ? round2(v / l.qty) : round2(v);
    l.overridden = true;
    if (l.sell && l.category !== 'connection' && l.category !== 'package') {
      l.sell = round2(l.cost * (1 + settings.markup[l.category] / 100));
    }
  }
}

export const maxRatioFor = (orientation: Orientation, settings: Settings) =>
  orientation === 'E_W' ? settings.maxDcAcRatio.E_W : settings.maxDcAcRatio.default;

/** Does an inverter (or bundle) have enough capacity for the array? */
export const inverterFits = (p: Product, kWp: number, orientation: Orientation, settings: Settings) =>
  (p.acKw ?? 0) * maxRatioFor(orientation, settings) >= kWp && (p.maxDcKw ?? 0) >= kWp;

/**
 * Pick the cheapest inverter that can take the array.
 * Rules: same phase; hybrid if a battery is fitted, and the same brand as the
 * battery where that brand makes one; AC rating × max DC:AC ratio must cover
 * the DC array size; the inverter's max DC input must cover it too.
 */
export function selectInverter(
  products: Product[],
  kWp: number,
  phase: 1 | 3,
  needsHybrid: boolean,
  orientation: Orientation,
  settings: Settings,
  batteryBrand?: string,
): { inverter: Product | null; reason: string } {
  const maxRatio = maxRatioFor(orientation, settings);
  let candidates = products
    .filter((p) => p.category === 'inverter' && p.phase === phase)
    .filter((p) => !needsHybrid || p.hybrid)
    .filter((p) => inverterFits(p, kWp, orientation, settings));

  let brandNote = '';
  if (needsHybrid && batteryBrand) {
    const sameBrand = candidates.filter((p) => p.brand === batteryBrand);
    if (sameBrand.length) candidates = sameBrand;
    else if (candidates.length) brandNote = ` No ${batteryBrand} hybrid fits; check battery compatibility.`;
  }
  candidates.sort((a, b) => a.costPrice - b.costPrice || (a.acKw ?? 0) - (b.acKw ?? 0));

  const inverter = candidates[0] ?? null;
  const kind = `${phase}-phase ${needsHybrid ? `${batteryBrand && !brandNote ? `${batteryBrand} ` : ''}hybrid ` : ''}inverter`;
  if (!inverter) {
    return { inverter: null, reason: `No ${kind} in the price list fits a ${kWp.toFixed(2)} kWp array.` };
  }
  const ratio = kWp / (inverter.acKw ?? 1);
  return {
    inverter,
    reason: `Cheapest ${kind} for ${kWp.toFixed(2)} kWp (DC:AC ${ratio.toFixed(2)}, max ${maxRatio}).${brandNote}`,
  };
}

/** Price reduction per unit for large sites, from developerPricing.volumeDiscount tiers */
export function siteVolumeDiscount(plots: number, settings: Settings): number {
  let off = 0;
  for (const [minPlots, amount] of [...(settings.developerPricing?.volumeDiscount ?? [])].sort((a, b) => a[0] - b[0])) {
    if (plots >= minPlots) off = amount;
  }
  return off;
}

/** Labour discount for sites with several plots, from the settings tiers */
export function multiPlotDiscount(plots: number, settings: Settings): number {
  let pct = 0;
  for (const [minPlots, p] of [...settings.labour.multiPlotDiscount].sort((a, b) => a[0] - b[0])) {
    if (plots >= minPlots) pct = p;
  }
  return pct;
}

export function priceHouseType(
  ht: HouseTypeInput,
  catalog: Catalog,
  settings: Settings,
  labourDiscountPct: number,
  totalPlots: number,
): { result: HouseTypeResult; needsG99: boolean } {
  const bySku = new Map(catalog.products.map((p) => [p.sku, p]));
  const warnings: string[] = [];
  const lines: Line[] = [];

  const panel = bySku.get(ht.panelSku);
  const watts = panel?.watts ?? 0;
  if (!panel) warnings.push('Choose a panel.');
  const kWp = round2((ht.panelCount * watts) / 1000);

  if (panel && ht.panelCount > 0) {
    lines.push(line(settings, 'panel', `${productName(panel)}`, ht.panelCount, panel.costPrice, panel.sku, 'panels'));
  }

  // Inverter and battery. A bundle supplies both.
  const battery = ht.batterySku ? bySku.get(ht.batterySku) ?? null : null;
  const bundle = battery?.category === 'bundle' ? battery : null;
  let inverter: Product | null = null;
  let inverterReason = '';
  let autoSelected = false;

  if (bundle) {
    inverter = bundle;
    inverterReason = 'Inverter is included in the battery bundle.';
    if (ht.inverterSku) warnings.push('Inverter choice ignored: the battery bundle includes its own inverter.');
    if (kWp > 0 && !inverterFits(bundle, kWp, ht.orientation, settings)) {
      warnings.push(`The bundle's ${bundle.acKw} kW inverter is too small for ${kWp.toFixed(2)} kWp; pick a larger bundle.`);
    }
    if (bundle.phase !== ht.phase) warnings.push('The bundle inverter does not match the supply phase.');
    lines.push(line(settings, 'battery', `${productName(bundle)}`, 1, bundle.costPrice, bundle.sku, 'battery'));
  } else {
    if (ht.inverterSku) {
      inverter = bySku.get(ht.inverterSku) ?? null;
      inverterReason = 'Chosen manually.';
      if (inverter && battery && !inverter.hybrid) warnings.push('A battery is fitted but the chosen inverter is not hybrid.');
      if (inverter && inverter.phase !== ht.phase) warnings.push('The chosen inverter does not match the supply phase.');
      if (inverter && kWp > 0 && !inverterFits(inverter, kWp, ht.orientation, settings)) {
        warnings.push(`The chosen ${inverter.acKw} kW inverter is too small for ${kWp.toFixed(2)} kWp.`);
      }
    } else if (kWp > 0) {
      ({ inverter, reason: inverterReason } = selectInverter(
        catalog.products, kWp, ht.phase, !!battery, ht.orientation, settings, battery?.brand,
      ));
      autoSelected = true;
    }
    if (inverter) {
      lines.push(line(settings, 'inverter', `${productName(inverter)}`, 1, inverter.costPrice, inverter.sku, 'inverter'));
    } else if (kWp > 0) {
      warnings.push(inverterReason);
    }
    if (battery) {
      lines.push(line(settings, 'battery', `${productName(battery)}`, 1, battery.costPrice, battery.sku, 'battery'));
    }
  }

  if (autoSelected && inverter && (inverter.acKw ?? 0) > kWp * 1.6) {
    warnings.push(
      `The smallest suitable inverter in the price list is ${inverter.acKw} kW, oversized for ${kWp.toFixed(2)} kWp. Add smaller inverters to the supplier price list.`,
    );
  }
  for (const p of new Set([panel, inverter, battery])) {
    if (p?.notes && !warnings.includes(p.notes)) warnings.push(`${productName(p)}: ${p.notes}`);
  }

  // Mounting: kit per panel by roof type. Flat roofs also need ballast blocks
  // (assumed 4 per panel; the numbers per layout are in settings).
  if (ht.panelCount > 0) {
    const flatEW = ht.roofType === 'flat' && ht.orientation === 'E_W';
    if (flatEW) {
      lines.push(line(settings, 'mounting', 'Flat-roof east/west mounting (back-to-back)', ht.panelCount, settings.flatEastWestPerPanel, undefined, 'mounting'));
    } else {
      const m = settings.mounting[ht.roofType];
      const desc = ht.roofType === 'flat'
        ? 'Flat-roof south-facing mounting (incl. windbreakers)'
        : `Mounting kit – ${ROOF_LABELS[ht.roofType].toLowerCase()}`;
      lines.push(line(settings, 'mounting', desc, ht.panelCount, m.perPanel, undefined, 'mounting'));
      if (ht.arrays > 1) {
        lines.push(line(settings, 'mounting', 'Additional array (rail offcuts, end clamps, caps)', ht.arrays - 1, m.perArray, undefined, 'arrays'));
      }
    }
    if (ht.roofType === 'flat') {
      const b = settings.ballast;
      const blocks = Math.ceil(ht.panelCount * (flatEW ? b.blocksPerPanelEW : b.blocksPerPanelSouth));
      lines.push(line(settings, 'mounting', 'Ballast blocks', blocks, b.blockCost, undefined, 'ballast'));
    }
  }

  // Electrical (to the AC isolator; anything further is entered as an extra)
  if (ht.panelCount > 0) {
    // DC cable, bought in whole 100 m reels: one reel per so many panels, or the run typed in if longer
    const exact = ht.dcCableExact && ht.dcCableMetres > 0;
    const reels = exact ? Math.ceil(ht.dcCableMetres / 100) : dcCableReels(ht.panelCount, ht.dcCableMetres, settings);
    if (reels > 0) lines.push(line(settings, 'electrical', `DC solar cable – ${exact ? `${ht.dcCableMetres} m, ` : ''}${reels} × 100 m reel${reels === 1 ? '' : 's'}`, reels, settings.electrical.dcCablePer100m, undefined, 'dc-cable'));
    lines.push(line(settings, 'electrical', 'DC isolator, generation meter, AC isolator & cabling', 1, settings.electrical.fixedPerPlot, undefined, 'electrical'));
  }

  // Labour, from the labour curve, less any multi-plot discount
  if (ht.panelCount > 0) {
    const factor = settings.labour.roofFactor[ht.roofType] ?? 1;
    const notes = [
      factor !== 1 ? `×${factor} roof` : '',
      labourDiscountPct > 0 ? `−${labourDiscountPct}% multi-plot` : '',
    ].filter(Boolean).join(', ');
    lines.push(line(
      settings, 'labour',
      `Installation, testing & commissioning – ${ht.panelCount} panels${notes ? ` (${notes})` : ''}`,
      1, round2(labourFor(ht.panelCount, ht.roofType, settings) * (1 - labourDiscountPct / 100)), undefined, 'labour',
    ));
  }
  if (battery) lines.push(line(settings, 'labour', 'Battery installation', 1, settings.labour.batteryInstall, undefined, 'battery-install'));
  if (ht.panelCount > 0) {
    for (const c of settings.perPlotCosts) lines.push(line(settings, 'labour', c.description, 1, c.cost, undefined, c.description));
  }

  // AC connection by REX (otherwise the main contractor connects at the AC isolator)
  const ac = ht.acConnection && ht.acConnection !== 'contractor' ? settings.acConnection?.[ht.acConnection] : undefined;
  if (ac && ht.panelCount > 0) {
    const rate = totalPlots > 1 ? ac.multiple : ac.single;
    lines.push({ description: ac.label, category: 'connection', qty: 1, unitCost: rate.cost, cost: rate.cost, sell: rate.price, key: 'ac-connection' });
  }

  // Scaffolding / access: entered per project, since it isn't always needed
  if (ht.panelCount > 0 && (ht.scaffoldPerPlot || 0) > 0) {
    lines.push(line(settings, 'access', 'Scaffolding / access', 1, ht.scaffoldPerPlot, undefined, 'access'));
  }

  // Checks
  if (ht.orientation === 'N') warnings.push('North-facing arrays generate much less; check the customer understands.');
  const needsG99 = !!inverter && ht.phase === 1 && (inverter.acKw ?? 0) > settings.g98LimitKw;
  if (needsG99) warnings.push(`Inverter is over ${settings.g98LimitKw} kW single-phase; a G99 application is needed.`);
  if (ht.roofType !== 'flat' && ht.orientation === 'E_W' && ht.arrays < 2) {
    warnings.push('East/west on a pitched roof is normally two roof faces; set arrays to 2.');
  }
  if (ht.roofType === 'flat' && ht.arrays > 1 && ht.orientation === 'E_W') {
    warnings.push('Flat-roof E/W systems are priced per panel; additional arrays are not added.');
  }

  applyCostOverrides(lines, ht.costOverrides, settings);

  let volumeDiscount = 0;
  let unitTopUp = 0;
  // Selling price: the solar system is sold as a package at a fixed price per unit
  // plus a price per panel. Its component lines keep their cost (shown internally)
  // but carry no separate price. Battery, scaffolding and extras are priced on top.
  const dp = settings.developerPricing;
  if (dp && ht.panelCount > 0) {
    const packaged = new Set<LineCategory>(['panel', 'inverter', 'mounting', 'electrical', 'labour']);
    for (const l of lines) if (packaged.has(l.category) && l.description !== 'Battery installation') l.sell = 0;
    const flatAdj = ht.roofType === 'flat' && dp.flatAdjustmentPerPanel
      ? (ht.orientation === 'E_W' ? dp.flatAdjustmentPerPanel.eastWest : dp.flatAdjustmentPerPanel.south)
      : 0;
    const perPanel = dp.perPanel + (dp.roofAdjustmentPerPanel[ht.roofType] ?? 0) + (flatAdj || 0);
    volumeDiscount = siteVolumeDiscount(totalPlots, settings);
    lines.unshift({
      description: `Solar PV system – ${ht.panelCount} panels`,
      category: 'package', qty: 1, unitCost: 0, cost: 0,
      sell: round2(dp.perUnit + perPanel * ht.panelCount - volumeDiscount),
    });
  }

  const costPerPlot = round2(lines.reduce((s, l) => s + l.cost, 0));
  const fixedPrice = ht.pricePerPlot && ht.pricePerPlot > 0 && ht.panelCount > 0 ? ht.pricePerPlot : null;
  // Minimum profit per unit (after the safety net): raise the unit price if this house type falls short
  if (!fixedPrice && dp?.minUnitProfit && ht.panelCount > 0) {
    const pkg = lines.find((l) => l.category === 'package')!;
    const sell = lines.reduce((t, l) => t + l.sell, 0);
    const profit = sell - costPerPlot * (1 + (dp.contingencyPct ?? 0) / 100);
    if (profit < dp.minUnitProfit) {
      const roundTo = dp.topUpRounding || 1;
      unitTopUp = Math.ceil((dp.minUnitProfit - profit) / roundTo) * roundTo;
      pkg.sell = round2(pkg.sell + unitTopUp);
    }
  }
  // A price per plot typed in: the system package takes up the difference from the other priced lines
  if (fixedPrice) {
    let pkg = lines.find((l) => l.category === 'package');
    if (!pkg) {
      pkg = { description: `Solar PV system – ${ht.panelCount} panels`, category: 'package', qty: 1, unitCost: 0, cost: 0, sell: 0 };
      for (const l of lines) if (l.category !== 'battery' && l.category !== 'access' && l.category !== 'connection') l.sell = 0;
      lines.unshift(pkg);
    }
    const others = lines.reduce((t, l) => t + (l === pkg ? 0 : l.sell), 0);
    if (fixedPrice < others) {
      for (const l of lines) if (l !== pkg) l.sell = round2((l.sell * fixedPrice) / others);
      pkg.sell = 0;
    } else pkg.sell = round2(fixedPrice - others);
    volumeDiscount = 0;
    const profit = fixedPrice - costPerPlot * (1 + (dp?.contingencyPct ?? 0) / 100);
    if (dp?.minUnitProfit && profit < dp.minUnitProfit) {
      warnings.push(`Internal: at the price per plot entered, profit after the safety net is £${Math.round(profit).toLocaleString('en-GB')}, below the minimum of £${dp.minUnitProfit.toLocaleString('en-GB')} per plot.`);
    }
  }
  const sellPerPlot = round2(lines.reduce((s, l) => s + l.sell, 0));
  const plots = Math.max(0, ht.plots);

  return {
    needsG99,
    result: {
      id: ht.id,
      name: ht.name,
      plots,
      kWp,
      annualKwhPerPlot: Math.round(kWp * arrayYield(ht.orientation, ht.panelCount, ht.split, settings).perKwp),
      inverter,
      inverterReason,
      lines,
      costPerPlot,
      sellPerPlot,
      costTotal: round2(costPerPlot * plots),
      sellTotal: round2(sellPerPlot * plots),
      volumeDiscount,
      unitTopUp,
      warnings,
    },
  };
}

/** Every system has at least this many panels */
export const MIN_PANELS = 2;
export const effectivePanels = (n: number) => Math.max(MIN_PANELS, Math.round(n || 0));

/** The option a house type is in: as chosen, else from a name like "Option B – …", else A */
export const optionKey = (h: { option?: string; name?: string }) =>
  h.option?.trim().toUpperCase() || /^\s*option\s+([a-f])\b/i.exec(h.name ?? '')?.[1].toUpperCase() || 'A';

/**
 * Prices a developer quote. When its house types are split into options (A, B…), each option is
 * priced as a quote of its own (its own multi-plot discount, minimum profit, totals and payments),
 * project extras and the discount applying to each; a final price typed in applies to Option A.
 */
export function priceQuote(rawInput: QuoteInput, rawCatalog: Catalog, settings: Settings): QuoteResult {
  const keys = [...new Set(rawInput.houseTypes.map(optionKey))].sort();
  if (keys.length < 2) return priceOne(rawInput, rawCatalog, settings);
  const options = keys.map((key, i) => ({
    key,
    name: `Option ${key}`,
    result: priceOne({ ...rawInput, houseTypes: rawInput.houseTypes.filter((h) => optionKey(h) === key), priceOverride: i === 0 ? rawInput.priceOverride : null }, rawCatalog, settings),
  }));
  const first = options[0].result;
  const warnings = [...new Set(options.flatMap((o) => o.result.warnings.map((w) => (/^(Prices|The supplier|EV charging)/.test(w) ? w : `${o.name}: ${w}`))))];
  if (rawInput.priceOverride) warnings.push(`The final price typed in applies to ${options[0].name} only.`);
  for (const o of options) if (!o.result.totals.plots) warnings.push(`${o.name} has no plots, so it is priced at £0: set its number of plots.`);
  return {
    ...first,
    options,
    // Every house type, each priced within its own option
    houseTypes: rawInput.houseTypes.map((h) => options.flatMap((o) => o.result.houseTypes).find((r) => r.id === h.id)!).filter(Boolean),
    g99Required: options.some((o) => o.result.g99Required),
    warnings,
  };
}

/** The EV charging on a developer quote, priced with the commercial EV rules (no discount: that is on the solar) */
export function priceDeveloperEv(input: QuoteInput, settings: Settings): DeveloperEvResult | null {
  const e = input.ev;
  if (!e || !settings.ev || !settings.evCommercial) return null;
  const vatRate = e.vatRate ?? settings.evCommercial.vatRate;
  const result = priceEvCommercial({
    client: { company: '', contact: '', address: '', phone: '', email: '' }, reference: '',
    phase: e.phase, mounting: e.mounting, newBoard: e.newBoard,
    chargers: e.chargers ?? [], materials: e.materials ?? [], labour: e.labour ?? [], other: e.other ?? [], groundworks: e.groundworks ?? [],
    profit: e.profit ?? { mode: 'perCharger', value: settings.evCommercial.profitPerCharger, worksPct: settings.evCommercial.worksUpliftPct },
    priceOverride: e.priceOverride, discount: { type: 'amount', value: 0 }, vatRate,
    paymentSchedule: [{ pct: 100, label: 'EV charging' }],
  }, settings.ev, settings.evCommercial);
  return { mode: e.mode, vatRate, result };
}

/** Whether REX does any AC works on a developer quote (the switch, or else any house type connected by REX) */
/**
 * Each house type's AC connection as quoted: AC works off = by others at the AC isolator for every
 * house type; AC works on = to the existing fuse board unless a house type says otherwise
 */
export const acConnectionOf = (q: Pick<QuoteInput, 'acWorks'>, h: Pick<HouseTypeInput, 'acConnection'>): AcConnection =>
  q.acWorks === false ? 'contractor' : h.acConnection ?? (q.acWorks ? 'existing_board' : 'contractor');

export const acWorksOn = (q: Pick<QuoteInput, 'acWorks' | 'houseTypes'>) =>
  q.acWorks ?? q.houseTypes.some((h) => (h.acConnection ?? 'contractor') !== 'contractor');

function priceOne(rawInput: QuoteInput, rawCatalog: Catalog, settings: Settings): QuoteResult {
  const catalog = withCustom(rawCatalog, rawInput.houseTypes.map((h) => ({ id: h.id, custom: h.custom, phase: h.phase })));
  const input: QuoteInput = { ...rawInput, houseTypes: rawInput.houseTypes.map((h) => ({
    ...h, panelCount: effectivePanels(h.panelCount),
    // AC works off: connected by others at the AC isolator; on: to the existing board unless set
    acConnection: acConnectionOf(rawInput, h),
  })) };
  const plots = input.houseTypes.reduce((s, h) => s + Math.max(0, h.plots), 0);
  const labourDiscountPct = input.labourDiscountPct ?? multiPlotDiscount(plots, settings);
  const priced = input.houseTypes.map((ht) => priceHouseType(ht, catalog, settings, labourDiscountPct, plots));
  rawInput.houseTypes.forEach((h, i) => {
    if (h.panelCount < MIN_PANELS) priced[i].result.warnings.push(`Minimum ${MIN_PANELS} panels per unit; priced as ${MIN_PANELS}.`);
  });
  input.houseTypes.forEach((h, i) => priced[i].result.warnings.push(...customWarnings(h.custom)));
  const houseTypes = priced.map((p) => p.result);

  // Project-level lines (once per project, or multiplied across every plot)
  const projectLines: Line[] = [];
  for (const e of input.extras) {
    if (!e.description && !e.unitCost) continue;
    const qty = e.per === 'plot' ? e.qty * plots : e.qty;
    const l = line(settings, 'extras', e.description || 'Extra', qty, e.unitCost);
    // A fixed selling price per unit overrides the markup
    if (e.unitPrice != null) l.sell = round2(qty * e.unitPrice);
    projectLines.push(l);
  }
  // G99 applications are done by REX at no extra charge, so they are flagged but not priced
  const g99Required = priced.some((p) => p.needsG99 && p.result.plots > 0);

  const cost = round2(houseTypes.reduce((s, h) => s + h.costTotal, 0) + projectLines.reduce((s, l) => s + l.cost, 0));
  // Safety net: profit is measured against cost plus a contingency
  const contingencyPct = settings.developerPricing?.contingencyPct ?? 0;
  const contingency = round2((cost * contingencyPct) / 100);
  let subtotal = round2(houseTypes.reduce((s, h) => s + h.sellTotal, 0) + projectLines.reduce((s, l) => s + l.sell, 0));
  const override = input.priceOverride && input.priceOverride > 0 ? input.priceOverride : null;
  let discount = round2(
    Math.min(subtotal, input.discount.type === 'percent' ? (subtotal * input.discount.value) / 100 : input.discount.value),
  );
  let net = round2(subtotal - discount);

  // Minimum profit per project: when a small job falls short, the shortfall is added to the
  // unit price (spread evenly over the units, rounded up per unit). Internal only: the
  // customer just sees the unit price.
  const minProfit = settings.developerPricing?.minProjectProfit ?? 0;
  const roundTo = settings.developerPricing?.topUpRounding || 1;
  let topUp = 0;
  // House types with a price per plot typed in keep it
  const pricedUnits = houseTypes.filter((h, i) => h.plots > 0 && !(input.houseTypes[i].pricePerPlot! > 0) && h.lines.some((l) => l.category === 'package'));
  const unitCount = pricedUnits.reduce((n, h) => n + h.plots, 0);
  if (!override && minProfit > 0 && unitCount > 0 && net - cost - contingency < minProfit) {
    const perUnit = Math.ceil((minProfit - (net - cost - contingency)) / unitCount / roundTo) * roundTo;
    for (const h of pricedUnits) {
      const pkg = h.lines.find((l) => l.category === 'package')!;
      pkg.sell = round2(pkg.sell + perUnit);
      h.sellPerPlot = round2(h.sellPerPlot + perUnit);
      h.sellTotal = round2(h.sellPerPlot * h.plots);
    }
    topUp = perUnit * unitCount;
    subtotal = round2(subtotal + topUp);
    net = round2(net + topUp);
  }

  // A final price typed in replaces the calculated one (and any discount): unit prices and
  // project lines are adjusted in proportion so they add up to it
  if (override) {
    const units = houseTypes.filter((h) => h.plots > 0);
    const items = [
      ...units.map((h) => ({ amount: h.sellTotal, qty: h.plots, unit: h.sellPerPlot })),
      ...projectLines.map((l) => ({ amount: l.sell, qty: 1, unit: l.sell })),
    ];
    const scaled = scaleLinesTo(items, override);
    units.forEach((h, i) => {
      const s = scaled[i];
      // Keep the unit's own lines adding up: the change goes on its package (or first priced) line
      const line = h.lines.find((l) => l.category === 'package') ?? h.lines.find((l) => l.sell > 0);
      if (line) line.sell = round2(line.sell + s.unit - h.sellPerPlot);
      h.sellPerPlot = s.unit;
      h.sellTotal = s.amount;
    });
    projectLines.forEach((l, i) => { l.sell = scaled[units.length + i].amount; });
    subtotal = round2(scaled.reduce((t, s) => t + s.amount, 0));
    discount = 0;
    net = subtotal;
  }

  let vat = round2((net * input.vatRate) / 100);
  let margin = round2(net - cost);
  let profit = round2(net - cost - contingency);

  // Stock check across all plots
  const need = new Map<string, number>();
  for (const h of houseTypes) {
    for (const l of h.lines) {
      if (l.sku) need.set(l.sku, (need.get(l.sku) ?? 0) + l.qty * h.plots);
    }
  }
  const bySku = new Map(catalog.products.map((p) => [p.sku, p]));
  const availability: AvailabilityRow[] = [...need.entries()]
    .filter(([, required]) => required > 0)
    .map(([sku, required]) => {
      const p = bySku.get(sku)!;
      const status: AvailabilityRow['status'] =
        p.stock === null ? 'unknown' : p.stock >= required ? 'in_stock' : p.stock > 0 ? 'partial' : 'out_of_stock';
      return { sku, name: `${productName(p)}`, required, stock: p.stock, leadTimeDays: p.leadTimeDays, status };
    });

  const warnings: string[] = [];
  if (!catalog.live) {
    if (catalog.priceDate) {
      const days = Math.floor((Date.now() - Date.parse(catalog.priceDate)) / 86_400_000);
      warnings.push(`Prices come from a price sheet dated ${catalog.priceDate} (${days} days old), not a live feed.`);
    } else {
      warnings.push(`Prices are sample data from "${catalog.source}", not a live supplier feed.`);
    }
  }
  if (availability.some((a) => a.status === 'partial' || a.status === 'out_of_stock')) {
    warnings.push('Some items are short of stock; check lead times.');
  }
  if (availability.some((a) => a.status === 'unknown')) {
    warnings.push('The supplier does not publish stock levels; confirm availability before ordering.');
  }
  if (override && net - cost - contingency < minProfit) {
    warnings.push(`Internal: at the price entered, profit after the safety net is £${Math.round(net - cost - contingency).toLocaleString('en-GB')}, below the £${minProfit.toLocaleString('en-GB')} minimum.`);
  }
  if (topUp > 0) {
    warnings.push(`Internal: minimum profit of £${minProfit.toLocaleString('en-GB')} not reached at the standard rate, so £${topUp.toLocaleString('en-GB')} has been added to the unit price.`);
  }

  // EV charging: costed like a commercial EV job, then added to the totals when included
  const ev = priceDeveloperEv(input, settings);
  const solarNet = net;
  let totalCost = cost;
  if (ev) {
    warnings.push(...ev.result.warnings.map((w) => `EV charging: ${w}`));
    if (ev.mode === 'included') {
      totalCost = round2(cost + ev.result.cost);
      subtotal = round2(subtotal + ev.result.net);
      net = round2(net + ev.result.net);
      vat = round2(vat + ev.result.vat);
      margin = round2(margin + ev.result.profit);
      profit = round2(profit + ev.result.profit);
    }
  }

  const gross = round2(net + vat);
  const schedule = input.paymentSchedule?.length ? input.paymentSchedule : settings.developerPaymentSchedule ?? [];
  const payments = schedule.map((p) => ({ ...p, amount: round2((gross * p.pct) / 100) }));
  if (schedule.length && Math.abs(schedule.reduce((t, p) => t + p.pct, 0) - 100) > 0.01) {
    warnings.push('Payment stages do not add up to 100%.');
  }

  return {
    houseTypes,
    projectLines,
    ev,
    payments,
    totals: {
      plots,
      kWp: round2(houseTypes.reduce((s, h) => s + h.kWp * h.plots, 0)),
      annualKwh: houseTypes.reduce((s, h) => s + h.annualKwhPerPlot * h.plots, 0),
      cost: totalCost,
      subtotal,
      discount,
      discountPct: discount > 0 && input.discount.type === 'percent' ? input.discount.value : null,
      net,
      vat,
      gross,
      margin,
      marginPct: net > 0 ? round2((margin / net) * 100) : 0,
      contingency,
      profit,
      profitPct: net > 0 ? round2((profit / net) * 100) : 0,
      topUp,
      unitTopUp: round2(houseTypes.reduce((t, h) => t + h.unitTopUp * h.plots, 0)),
      volumeDiscount: round2(houseTypes.reduce((t, h) => t + h.volumeDiscount * h.plots, 0)),
      labourDiscountPct,
      solarNet,
    },
    g99Required,
    availability,
    warnings,
  };
}

/**
 * A price typed in by hand ("final price ex VAT"): spreads the difference across the
 * customer lines in proportion, so they add up to it (to the penny where possible)
 * without a discount line. Returns the new lines; quantities are kept.
 */
export function scaleLinesTo<L extends { amount: number; qty?: number; unit?: number }>(lines: L[], target: number): L[] {
  const total = lines.reduce((t, l) => t + l.amount, 0);
  if (!(target > 0) || !(total > 0)) return lines;
  const f = target / total;
  const out = lines.map((l) => {
    const qty = l.qty ?? 1;
    const unit = round2((l.unit ?? l.amount / qty) * f);
    return { ...l, unit, amount: round2(unit * qty) };
  });
  // Put any rounding difference on a single-quantity line, so the total is exact
  const diff = round2(target - out.reduce((t, l) => t + l.amount, 0));
  const one = out.find((l) => (l.qty ?? 1) === 1 && l.amount > 0);
  if (diff && one) { one.amount = round2(one.amount + diff); one.unit = one.amount; }
  return out;
}
