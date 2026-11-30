import { round2 } from './pricing';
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
  /** kW */
  power: 7 | 22;
  /** Our cost, ex VAT */
  cost: number;
}

export interface EvSettings {
  chargers: EvCharger[];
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
  vatRate: number;
  paymentSchedule?: PaymentStage[] | null;
  /** Manual cost per charger, by line key (charger, materials, labour) */
  costOverrides?: Record<string, number>;
  /** Profit per charger, replacing the standard figure */
  profitOverride?: number | null;
}

export interface EvCostLine { key: string; description: string; amount: number; overridden?: boolean; standard?: number }

export interface EvResult {
  charger: EvCharger | null;
  qty: number;
  /** Customer-facing lines */
  lines: { description: string; detail?: string; qty: number; unit: number; amount: number }[];
  subtotal: number;
  discount: number;
  net: number;
  vat: number;
  gross: number;
  payments: { pct: number; label: string; amount: number }[];
  /** Internal, per charger */
  costLines: EvCostLine[];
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
  const std = s.standard[String(charger?.power ?? 7) as '7' | '22'];

  const costLines: EvCostLine[] = charger
    ? [
        { key: 'charger', description: `${charger.brand} ${charger.name}`, amount: charger.cost },
        { key: 'materials', description: 'Materials (cable, protection, fixings)', amount: std.materials },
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

  const lines: EvResult['lines'] = [];
  if (charger) {
    lines.push({
      description: `${charger.brand} ${charger.name} – supplied and installed`,
      detail: `${charger.power} kW ${charger.power === 22 ? 'three-phase' : 'single-phase'} smart charger, cabling, protection, installation, testing, commissioning and app set-up`,
      qty, unit, amount: round2(unit * qty),
    });
  }
  for (const x of extras) lines.push({ description: x.description || 'Additional works', qty: 1, unit: round2(x.price || 0), amount: round2(x.price || 0) });

  const subtotal = round2(lines.reduce((t, l) => t + l.amount, 0));
  const discount = round2(Math.min(subtotal, input.discount.type === 'percent' ? (subtotal * input.discount.value) / 100 : input.discount.value));
  const net = round2(subtotal - discount);
  const vat = round2((net * input.vatRate) / 100);
  const gross = round2(net + vat);
  const schedule = input.paymentSchedule?.length ? input.paymentSchedule : s.paymentSchedule;
  const payments = schedule.map((p) => ({ ...p, amount: round2((gross * p.pct) / 100) }));
  if (Math.abs(schedule.reduce((t, p) => t + p.pct, 0) - 100) > 0.01) warnings.push('Payment stages do not add up to 100%.');

  const cost = round2(costPerCharger * qty + extras.reduce((t, x) => t + (x.cost || 0), 0));
  const profit = round2(net - cost);
  if (extras.some((x) => x.price && !x.cost)) warnings.push('Some extras have no cost entered, so profit is overstated.');
  return {
    charger, qty, lines, subtotal, discount, net, vat, gross, payments,
    costLines, profitPerCharger, standardProfit, cost, profit,
    profitPct: net > 0 ? round2((profit / net) * 100) : 0,
    warnings,
  };
}
