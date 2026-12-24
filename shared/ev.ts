import { productName } from './custom';
import { round2, scaleLinesTo } from './pricing';
import type { PaymentStage } from './types';

/**
 * Residential EV charging. A standard installation is priced as
 * charger + materials + labour + profit, with the allowances set by charger
 * power (7 kW single-phase, 22 kW three-phase). Extras are entered by hand.
 */

export interface EvCharger {
  id: string;
  brand: string;
  name: string;
  /** kW (up to 7.4 kW is single-phase and uses the 7 kW allowances; above that, three-phase and the 22 kW ones) */
  power: number;
  /** Supplier, when the charger came from an uploaded price list */
  supplier?: string;
  /** Our cost, ex VAT */
  cost: number;
}

/** Which standard allowances a charger uses: up to 7.4 kW single-phase ("7"), above that three-phase ("22") */
export const chargerBand = (c?: { power: number } | null): '7' | '22' => ((c?.power ?? 7) > 7.4 ? '22' : '7');
export const isThreePhase = (c?: { power: number } | null) => chargerBand(c) === '22';

/** An item on the EV materials list (from the Materials tab of the EV price list) */
export interface EvMaterial { id: string; supplier?: string; name: string; unit: string; cost: number; category?: string }

/** A materials line on a quote: copied from the list when added, so later price changes don't alter saved quotes */
export interface EvMaterialLine { id: string; materialId: string | null; name: string; unit: string; cost: number; qty: number }

/**
 * Materials for a job: the standard allowance per charger, or an itemised list for
 * the whole job (shown on the PDF as one "Installation materials" line).
 */
export type EvMaterials = { mode: 'standard' } | { mode: 'itemised'; lines: EvMaterialLine[] };

export const materialsTotal = (m: EvMaterials | null | undefined) =>
  m?.mode === 'itemised' ? round2(m.lines.reduce((t, l) => t + (l.cost || 0) * (l.qty || 0), 0)) : 0;

export interface EvSettings {
  chargers: EvCharger[];
  /** Materials to pick from, uploaded on the EV price list template */
  materials?: EvMaterial[];
  /** Standard allowances per charger, by power */
  standard: Record<'7' | '22', { materials: number; labour: number; profit: number }>;
  vatRate: number;
  paymentSchedule: PaymentStage[];
  extrasPresets: { description: string; cost: number; price: number }[];
  pdf: { notes: string[] };
}

export interface EvExtra { id: string; description: string; cost: number; price: number }

export interface EvInput {
  client: { name: string; address: string; phone: string; email: string };
  reference: string;
  chargerId: string;
  qty: number;
  extras: EvExtra[];
  discount: { type: 'percent' | 'amount'; value: number };
  /** Build the discount into the line prices on the PDF instead of showing it */
  hideDiscount?: boolean;
  /** Estimate: no site visit yet, so the PDF says assumptions were made (off = final, subject to DNO) */
  estimate?: boolean;
  /** Optional free text added to the scope of works on the PDF */
  scopeNotes?: string;
  /** The top of the Scope of Works page written by hand (otherwise filled in automatically) */
  scopeText?: import('./evScope').EvScopeText | null;
  /** A final price ex VAT typed in by hand: the lines are adjusted to add up to it, instead of a discount */
  priceOverride?: number | null;
  /** The reference is the next quote number, not yet taken (it is when saved or a PDF is made) */
  referenceAuto?: boolean;
  /** The price list and settings this quote was saved with; while set, it is priced with them */
  priceLock?: import('./types').PriceLock | null;
  vatRate: number;
  paymentSchedule?: PaymentStage[] | null;
  /** Manual cost per charger, by line key (charger, materials, labour) */
  costOverrides?: Record<string, number>;
  /** Profit per charger, replacing the standard figure */
  profitOverride?: number | null;
  /** Standard allowance (default) or an itemised materials list */
  materials?: EvMaterials | null;
  /** Name of the main option when there are others (default "Option A") */
  name?: string;
  /** Further options: a different charger instead (alternative), or something on top (addition) */
  options?: EvOption[];
}

export interface EvOption {
  id: string;
  name: string;
  chargerId: string;
  qty: number;
  relation: 'alternative' | 'addition';
  /** Materials for this option; not set = an alternative uses the main option's, an addition the standard allowance */
  materials?: EvMaterials | null;
  /** A final price ex VAT typed in for this option */
  priceOverride?: number | null;
}

export interface EvOptionResult extends EvResult { id: string; name: string; relation: 'alternative' | 'addition' }

/**
 * Prices the further options. An alternative is the whole quote again with its charger
 * (same extras, discount and labour/material changes); an addition is just its chargers,
 * on top of whichever option the client picks.
 */
export function priceEvOptions(input: EvInput, s: EvSettings): EvOptionResult[] {
  return (input.options ?? []).map((o) => {
    // A changed charger cost only applies to the main option's charger
    const { charger: _c, ...overrides } = input.costOverrides ?? {};
    const costOverrides = o.chargerId === input.chargerId ? input.costOverrides : overrides;
    const materials = o.materials ?? (o.relation === 'addition' ? null : input.materials);
    const r = priceEv({
      ...input, chargerId: o.chargerId, qty: o.qty, costOverrides, materials, priceOverride: o.priceOverride ?? null,
      extras: o.relation === 'addition' ? [] : input.extras,
    }, s);
    return { ...r, id: o.id, name: o.name, relation: o.relation };
  });
}

export interface EvCostLine { key: string; description: string; amount: number; overridden?: boolean; standard?: number }

export interface EvResult {
  charger: EvCharger | null;
  qty: number;
  /** Customer-facing lines */
  lines: { description: string; detail?: string; qty: number; unit: number; amount: number }[];
  subtotal: number;
  discount: number;
  /** The discount as a percentage, when it was given as one (null for a £ discount or none) */
  discountPct?: number | null;
  net: number;
  vat: number;
  gross: number;
  payments: { pct: number; label: string; amount: number }[];
  /** Internal, per charger */
  costLines: EvCostLine[];
  /** Itemised materials for the whole job (0 with the standard allowance) */
  materialsTotal: number;
  profitPerCharger: number;
  standardProfit: number;
  /** Whole quote */
  cost: number;
  profit: number;
  profitPct: number;
  warnings: string[];
}

export function priceEv(input: EvInput, s: EvSettings): EvResult {
  const warnings: string[] = [];
  const charger = s.chargers.find((c) => c.id === input.chargerId) ?? null;
  const qty = Math.max(1, Math.round(input.qty || 1));
  if (!charger) warnings.push('Choose a charger.');
  const std = s.standard[chargerBand(charger)];

  const itemised = input.materials?.mode === 'itemised';
  const jobMaterials = materialsTotal(input.materials);
  const costLines: EvCostLine[] = charger
    ? [
        { key: 'charger', description: `${productName(charger)}`, amount: charger.cost },
        // Itemised materials are for the whole job, not per charger
        ...(itemised ? [] : [{ key: 'materials', description: 'Materials (cable, protection, fixings)', amount: std.materials }]),
        { key: 'labour', description: 'Labour – standard installation', amount: std.labour },
      ]
    : [];
  for (const l of costLines) {
    const v = input.costOverrides?.[l.key];
    if (v != null && Number.isFinite(v)) { l.standard = l.amount; l.amount = round2(v); l.overridden = true; }
  }
  const standardProfit = std.profit;
  const profitPerCharger = input.profitOverride != null && Number.isFinite(input.profitOverride) ? input.profitOverride : standardProfit;
  if (profitPerCharger < standardProfit) {
    warnings.push(`Internal: profit is below the standard £${standardProfit} per charger.`);
  }

  const costPerCharger = round2(costLines.reduce((t, l) => t + l.amount, 0));
  const unit = round2(costPerCharger + profitPerCharger);
  const extras = input.extras.filter((x) => x.description || x.price || x.cost);

  let lines: EvResult['lines'] = [];
  if (charger) {
    lines.push({
      description: `${productName(charger)} – supplied and installed`,
      detail: `${charger.power} kW ${isThreePhase(charger) ? 'three-phase' : 'single-phase'} smart charger, cabling, protection, installation, testing, commissioning and app set-up`,
      qty, unit, amount: round2(unit * qty),
    });
  }
  if (itemised && jobMaterials > 0) {
    lines.push({ description: 'Installation materials', qty: 1, unit: jobMaterials, amount: jobMaterials });
  }
  for (const x of extras) lines.push({ description: x.description || 'Additional works', qty: 1, unit: round2(x.price || 0), amount: round2(x.price || 0) });

  // A final price typed in replaces the calculated one (and any discount)
  const override = input.priceOverride && input.priceOverride > 0 ? input.priceOverride : null;
  if (override) lines = scaleLinesTo(lines, override);
  const subtotal = round2(lines.reduce((t, l) => t + l.amount, 0));
  const discount = override ? 0 : round2(Math.min(subtotal, input.discount.type === 'percent' ? (subtotal * input.discount.value) / 100 : input.discount.value));
  const net = round2(subtotal - discount);
  const vat = round2((net * input.vatRate) / 100);
  const gross = round2(net + vat);
  const schedule = input.paymentSchedule?.length ? input.paymentSchedule : s.paymentSchedule;
  const payments = schedule.map((p) => ({ ...p, amount: round2((gross * p.pct) / 100) }));
  if (Math.abs(schedule.reduce((t, p) => t + p.pct, 0) - 100) > 0.01) warnings.push('Payment stages do not add up to 100%.');

  const cost = round2(costPerCharger * qty + jobMaterials + extras.reduce((t, x) => t + (x.cost || 0), 0));
  if (itemised && !(jobMaterials > 0)) warnings.push('Itemised materials is chosen but no materials are listed.');
  const profit = round2(net - cost);
  if (override && profit < standardProfit * qty) {
    warnings.push(`Internal: at the price entered, profit is £${Math.round(profit).toLocaleString('en-GB')}, below the standard £${standardProfit} per charger.`);
  }
  if (extras.some((x) => x.price && !x.cost)) warnings.push('Some extras have no cost entered, so profit is overstated.');
  return {
    charger, qty, lines, subtotal, discount, discountPct: discount > 0 && input.discount.type === 'percent' ? input.discount.value : null, net, vat, gross, payments,
    costLines, profitPerCharger, standardProfit, materialsTotal: jobMaterials, cost, profit,
    profitPct: net > 0 ? round2((profit / net) * 100) : 0,
    warnings,
  };
}

// ---------- EV charging added to a solar quote ----------

export interface EvManualLine { id: string; description: string; qty: number; cost: number; price: number }

/**
 * EV charging on a solar quote. "standard" uses the residential EV pricing above;
 * "commercial" lines are typed in until commercial EV pricing is set up.
 * "included" adds it to the quote total; "optional" prices it as an optional extra.
 */
export interface EvAddOn {
  pricing: 'standard' | 'commercial';
  mode: 'included' | 'optional';
  chargerId: string;
  qty: number;
  costOverrides?: Record<string, number>;
  profitOverride?: number | null;
  lines: EvManualLine[];
}

export interface EvAddOnRow { description: string; detail?: string; qty: number; unit: number; amount: number }

export interface EvAddOnResult {
  mode: 'included' | 'optional';
  rows: EvAddOnRow[];
  /** Price ex VAT */
  subtotal: number;
  cost: number;
  /** Internal cost lines for the whole add-on (standard pricing: per charger × number of chargers) */
  costLines: EvCostLine[];
  /** Short description for the scope of works */
  summary: string;
  vatRate: number;
  warnings: string[];
}

export const newEvAddOn = (s?: EvSettings): EvAddOn => ({
  pricing: 'standard', mode: 'included', chargerId: s?.chargers[0]?.id ?? 'easee-7', qty: 1, lines: [],
});

export function priceEvAddOn(a: EvAddOn | null | undefined, s: EvSettings): EvAddOnResult | null {
  if (!a) return null;
  if (a.pricing === 'commercial') {
    const lines = a.lines.filter((l) => l.description || l.price || l.cost);
    const rows = lines.map((l) => {
      const qty = Math.max(1, Math.round(l.qty || 1));
      return { description: l.description || 'EV charging works', qty, unit: round2(l.price || 0), amount: round2((l.price || 0) * qty) };
    });
    return {
      mode: a.mode,
      rows,
      subtotal: round2(rows.reduce((t, r) => t + r.amount, 0)),
      cost: round2(lines.reduce((t, l) => t + (l.cost || 0) * Math.max(1, Math.round(l.qty || 1)), 0)),
      costLines: lines.map((l) => ({ key: `line:${l.id}`, description: l.description || 'EV charging works', amount: round2((l.cost || 0) * Math.max(1, Math.round(l.qty || 1))) })),
      summary: rows.map((r) => `${r.qty > 1 ? `${r.qty} × ` : ''}${r.description}`).join('; ') || 'EV charging',
      vatRate: s.vatRate,
      warnings: lines.some((l) => l.price && !l.cost) ? ['EV: some lines have no cost entered, so profit is overstated.'] : [],
    };
  }
  const r = priceEv({
    client: { name: '', address: '', phone: '', email: '' }, reference: '', chargerId: a.chargerId, qty: a.qty,
    extras: [], discount: { type: 'amount', value: 0 }, vatRate: 0,
    costOverrides: a.costOverrides, profitOverride: a.profitOverride,
  }, s);
  return {
    mode: a.mode,
    rows: r.lines.map((l) => ({ description: l.description, detail: l.detail, qty: l.qty, unit: l.unit, amount: l.amount })),
    subtotal: r.net,
    cost: r.cost,
    costLines: r.costLines.map((l) => ({ ...l, amount: round2(l.amount * r.qty), standard: l.standard != null ? round2(l.standard * r.qty) : undefined })),
    summary: r.charger ? `${r.qty > 1 ? `${r.qty} × ` : ''}${r.charger.brand} ${r.charger.power} kW smart charger${r.qty > 1 ? 's' : ''}, supplied and installed` : 'EV charger',
    vatRate: s.vatRate,
    warnings: r.warnings.map((w) => `EV: ${w}`),
  };
}

/**
 * VAT when part of the quote (EV charging) is at a different rate from the rest.
 * Any discount is shared between the parts in proportion to their prices.
 */
export function splitVat(mainSubtotal: number, evSubtotal: number, discount: number, mainRate: number, evRate: number) {
  const total = mainSubtotal + evSubtotal;
  const evShare = total > 0 ? evSubtotal / total : 0;
  const evNet = round2(evSubtotal - discount * evShare);
  const mainNet = round2(total - discount - evNet);
  const mainVat = round2((mainNet * mainRate) / 100);
  const evVat = round2((evNet * evRate) / 100);
  const vatLines = evSubtotal > 0 && mainRate !== evRate
    ? [
        { label: `VAT ${mainRate}% (solar)`, rate: mainRate, amount: mainVat },
        { label: `VAT ${evRate}% (EV charging)`, rate: evRate, amount: evVat },
      ]
    : [{ label: `VAT ${mainRate}%`, rate: mainRate, amount: round2(mainVat + evVat) }];
  return { vat: round2(mainVat + evVat), vatLines };
}

/** An optional extra priced on its own: ex VAT, VAT and total */
export const optionalExtra = (ev: EvAddOnResult) => {
  const vat = round2((ev.subtotal * ev.vatRate) / 100);
  return { description: `Optional: ${ev.summary}`, amount: ev.subtotal, vat, total: round2(ev.subtotal + vat), ev: true };
};
