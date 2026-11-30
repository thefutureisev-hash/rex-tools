import { productName } from './custom';
import { chargerBand, type EvCostLine, type EvExtra, type EvSettings } from './ev';
import { round2, scaleLinesTo } from './pricing';
import type { PaymentStage, PriceLock } from './types';

/**
 * Commercial EV charging. The job is built from its circuits (cable runs, each with a
 * number of chargers), the supply (single or three-phase), the board (existing or new)
 * and the mounting (wall, or posts with one or two chargers each). Costs come from the
 * rates in settings.evCommercial; the price is cost plus a profit per installed charger.
 */

type Phase = 'single' | 'three';

export interface EvCommercialSettings {
  /** Materials per charger (fixings, glands, consumables) */
  materialsPerCharger: Record<Phase, number>;
  /** Armoured cable per metre */
  cablePerMetre: Record<Phase, number>;
  /** Protection and isolation per circuit (RCBO / MCB, isolator) */
  protectionPerCircuit: Record<Phase, number>;
  /** A new distribution board, supplied */
  newBoard: Record<Phase, number>;
  /** Post, supplied: for one charger, or two back to back */
  post: { single: number; double: number };
  /** Groundworks and base per post */
  groundworksPerPost: number;
  labour: {
    perCharger: number;
    perCircuit: number;
    perMetre: number;
    perPost: number;
    newBoard: Record<Phase, number>;
  };
  /** Profit per installed charger */
  profitPerCharger: number;
  vatRate: number;
  paymentSchedule: PaymentStage[];
  /** Rates still to be confirmed (shown as a reminder) */
  unconfirmed?: string[];
  pdf: { notes: string[] };
}

export interface EvCircuit { id: string; name: string; lengthM: number; chargers: number }

export interface EvCommercialInput {
  client: { company: string; contact: string; address: string; phone: string; email: string };
  reference: string;
  /** The reference is the next quote number, not yet taken */
  referenceAuto?: boolean;
  phase: 1 | 3;
  chargerId: string;
  circuits: EvCircuit[];
  board: 'existing' | 'new';
  mounting: 'wall' | 'post';
  /** Chargers per post */
  perPost: 1 | 2;
  extras: EvExtra[];
  discount: { type: 'percent' | 'amount'; value: number };
  hideDiscount?: boolean;
  estimate?: boolean;
  scopeNotes?: string;
  priceOverride?: number | null;
  vatRate: number;
  paymentSchedule?: PaymentStage[] | null;
  /** Manual cost per line (whole job), by line key */
  costOverrides?: Record<string, number>;
  /** Profit per charger, replacing the standard figure */
  profitOverride?: number | null;
  priceLock?: PriceLock | null;
}

export interface EvCommercialResult {
  chargers: number;
  circuits: number;
  cableM: number;
  posts: number;
  charger: EvSettings['chargers'][number] | null;
  lines: { description: string; detail?: string; qty: number; unit: number; amount: number }[];
  subtotal: number;
  discount: number;
  net: number;
  vat: number;
  gross: number;
  payments: { pct: number; label: string; amount: number }[];
  /** Internal, whole job */
  costLines: EvCostLine[];
  profitPerCharger: number;
  standardProfit: number;
  cost: number;
  profit: number;
  profitPct: number;
  warnings: string[];
}

export function priceEvCommercial(input: EvCommercialInput, ev: EvSettings, s: EvCommercialSettings): EvCommercialResult {
  const warnings: string[] = [];
  const phase: Phase = input.phase === 3 ? 'three' : 'single';
  const charger = ev.chargers.find((c) => c.id === input.chargerId) ?? null;
  if (!charger) warnings.push('Choose a charger.');
  if (charger && input.phase === 1 && chargerBand(charger) === '22') warnings.push('A three-phase charger is chosen on a single-phase supply.');

  const circuits = input.circuits.filter((c) => (c.chargers || 0) > 0);
  const n = circuits.reduce((t, c) => t + Math.max(0, Math.round(c.chargers)), 0);
  const cableM = Math.round(circuits.reduce((t, c) => t + Math.max(0, c.lengthM || 0), 0));
  const posts = input.mounting === 'post' ? Math.ceil(n / (input.perPost || 1)) : 0;
  if (!n) warnings.push('Add at least one circuit with chargers on it.');
  if (circuits.some((c) => !(c.lengthM > 0))) warnings.push('Enter a cable length for every circuit.');

  // Internal costs for the whole job; each can be changed on the quote
  const line = (key: string, description: string, amount: number): EvCostLine => ({ key, description, amount: round2(amount) });
  const costLines: EvCostLine[] = [
    ...(charger && n ? [line('chargers', `${n} × ${productName(charger)}`, charger.cost * n)] : []),
    ...(n ? [line('materials', `Materials per charger (${n} × £${s.materialsPerCharger[phase]})`, s.materialsPerCharger[phase] * n)] : []),
    ...(cableM ? [line('cable', `${phase === 'three' ? 'Three' : 'Single'}-phase armoured cable (${cableM} m × £${s.cablePerMetre[phase]})`, s.cablePerMetre[phase] * cableM)] : []),
    ...(circuits.length ? [line('protection', `Protection and isolation (${circuits.length} circuit${circuits.length > 1 ? 's' : ''})`, s.protectionPerCircuit[phase] * circuits.length)] : []),
    ...(input.board === 'new' ? [line('board', `New ${phase}-phase distribution board`, s.newBoard[phase])] : []),
    ...(posts ? [
      line('posts', `${posts} × ${input.perPost === 2 ? 'double (two chargers)' : 'single'} post`, (input.perPost === 2 ? s.post.double : s.post.single) * posts),
      line('groundworks', `Groundworks and bases (${posts} post${posts > 1 ? 's' : ''})`, s.groundworksPerPost * posts),
    ] : []),
    ...(n ? [line('labour-chargers', `Labour: install and commission ${n} charger${n > 1 ? 's' : ''}`, s.labour.perCharger * n)] : []),
    ...(circuits.length ? [line('labour-circuits', `Labour: ${circuits.length} circuit${circuits.length > 1 ? 's' : ''}, ${cableM} m of cable`, s.labour.perCircuit * circuits.length + s.labour.perMetre * cableM)] : []),
    ...(posts ? [line('labour-posts', `Labour: ${posts} post${posts > 1 ? 's' : ''}`, s.labour.perPost * posts)] : []),
    ...(input.board === 'new' ? [line('labour-board', 'Labour: new board', s.labour.newBoard[phase])] : []),
  ];
  for (const l of costLines) {
    const v = input.costOverrides?.[l.key];
    if (v != null && Number.isFinite(v)) { l.standard = l.amount; l.amount = round2(v); l.overridden = true; }
  }
  const costOf = (...keys: string[]) => round2(costLines.filter((l) => keys.includes(l.key)).reduce((t, l) => t + l.amount, 0));

  const standardProfit = s.profitPerCharger;
  const profitPerCharger = input.profitOverride != null && Number.isFinite(input.profitOverride) ? input.profitOverride : standardProfit;

  // Customer lines: the chargers carry the profit; the rest is priced at cost
  let lines: EvCommercialResult['lines'] = [];
  if (charger && n) {
    const each = round2((costOf('chargers', 'materials', 'labour-chargers') + profitPerCharger * n) / n);
    lines.push({
      description: `${productName(charger)} – supplied and installed`,
      detail: `${charger.power} kW smart charger${n > 1 ? 's' : ''}, ${input.mounting === 'post' ? 'post' : 'wall'} mounted, installed, tested and commissioned`,
      qty: n, unit: each, amount: round2(each * n),
    });
  }
  const infra = costOf('cable', 'protection', 'labour-circuits');
  if (infra) {
    lines.push({
      description: 'Electrical infrastructure',
      detail: `${circuits.length} dedicated circuit${circuits.length > 1 ? 's' : ''}, ${cableM} m of armoured cable, protection and isolation`,
      qty: 1, unit: infra, amount: infra,
    });
  }
  const postsPrice = costOf('posts', 'groundworks', 'labour-posts');
  if (postsPrice) {
    lines.push({
      description: `Charging posts and groundworks`,
      detail: `${posts} ${input.perPost === 2 ? 'double' : 'single'} post${posts > 1 ? 's' : ''} with bases and groundworks`,
      qty: 1, unit: postsPrice, amount: postsPrice,
    });
  }
  const boardPrice = costOf('board', 'labour-board');
  if (boardPrice) lines.push({ description: `New ${phase}-phase distribution board`, detail: 'Supplied, installed and tested', qty: 1, unit: boardPrice, amount: boardPrice });
  const extras = input.extras.filter((x) => x.description || x.price || x.cost);
  for (const x of extras) lines.push({ description: x.description || 'Additional works', qty: 1, unit: round2(x.price || 0), amount: round2(x.price || 0) });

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

  const cost = round2(costLines.reduce((t, l) => t + l.amount, 0) + extras.reduce((t, x) => t + (x.cost || 0), 0));
  const profit = round2(net - cost);
  if (n && profit < standardProfit * n) {
    warnings.push(`Internal: profit is £${Math.round(profit).toLocaleString('en-GB')}, below £${standardProfit} per charger (£${(standardProfit * n).toLocaleString('en-GB')}).`);
  }
  if (extras.some((x) => x.price && !x.cost)) warnings.push('Some extras have no cost entered, so profit is overstated.');
  if (s.unconfirmed?.length) warnings.push(`Internal: placeholder rates still to confirm: ${s.unconfirmed.join(', ')}.`);
  return {
    chargers: n, circuits: circuits.length, cableM, posts, charger, lines, subtotal, discount, net, vat, gross, payments,
    costLines, profitPerCharger, standardProfit, cost, profit, profitPct: net > 0 ? round2((profit / net) * 100) : 0, warnings,
  };
}
