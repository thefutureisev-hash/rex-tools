import { describe, expect, it } from 'vitest';
import settingsJson from '../data/settings.json';
import { priceEvCommercial, type EvCommercialInput } from '../shared/evCommercial';
import { evCommercialPdfData } from '../shared/quoteDocs';
import type { Settings } from '../shared/types';

const settings = settingsJson as unknown as Settings;
const s = settings.evCommercial;
const ev = settings.ev;
const charger = ev.chargers.find((c) => c.id === 'easee-22')!;
const base: EvCommercialInput = {
  client: { company: 'Acme Ltd', contact: 'Sam', address: '1 High St', phone: '', email: '' },
  reference: 'REX-1', phase: 3, mounting: 'post', newBoard: true,
  chargers: [{ id: 'c', chargerId: 'easee-22', qty: 4 }],
  materials: [
    { id: 'm1', materialId: null, name: '10mm² 5-core SWA', unit: 'm', cost: 8, qty: 60 },
    { id: 'm2', materialId: null, name: 'Double post', unit: 'each', cost: 250, qty: 2 },
  ],
  labour: [{ id: 'l', description: 'Electrician', unit: 'day', qty: 4, rate: 300 }],
  other: [{ id: 'o', description: 'Groundworks', cost: 800 }],
  profit: { mode: 'perCharger', value: 500 },
  discount: { type: 'percent', value: 0 }, vatRate: 20,
};
const cost = charger.cost * 4 + 8 * 60 + 500 + 1200 + 800;

describe('commercial EV pricing', () => {
  it('adds up the job cost from chargers, materials, labour and other costs', () => {
    const r = priceEvCommercial(base, ev, s);
    expect(r.chargers).toBe(4);
    expect(r.costs).toEqual({ chargers: charger.cost * 4, materials: 980, labour: 1200, other: 800 });
    expect(r.cost).toBe(cost);
  });

  it('adds profit per charger, spread across the lines', () => {
    const r = priceEvCommercial(base, ev, s);
    expect(r.net).toBe(cost + 2000);
    expect(r.profit).toBe(2000);
    expect(r.lines.map((l) => l.description)).toEqual([`${charger.brand} ${charger.name} – supplied`, 'Installation materials', 'Installation, testing and commissioning', 'Groundworks']);
    for (const l of r.lines) expect(l.amount).toBeCloseTo(l.unit * l.qty, 2);
    expect(r.warnings.some((w) => w.includes('below'))).toBe(false);
  });

  it('can price by margin uplift on cost', () => {
    const r = priceEvCommercial({ ...base, profit: { mode: 'margin', value: 30 } }, ev, s);
    expect(r.net).toBeCloseTo(cost * 1.3, 1);
    expect(r.upliftPct).toBeCloseTo(30, 1);
  });

  it('warns when profit is below £500 per charger', () => {
    const r = priceEvCommercial({ ...base, profit: { mode: 'margin', value: 5 } }, ev, s);
    expect(r.warnings.some((w) => w.includes('below'))).toBe(true);
  });

  it('applies a final price', () => {
    const r = priceEvCommercial({ ...base, priceOverride: 12000 }, ev, s);
    expect(r.net).toBe(12000);
    expect(r.profit).toBe(12000 - cost);
  });

  it('builds PDF data', () => {
    const r = priceEvCommercial(base, ev, s);
    const d = evCommercialPdfData(base, r, settings);
    expect(d.clientName).toBe('Acme Ltd');
    expect(d.total).toBe(r.gross);
    expect(d.scope.works.join(' ')).toContain('Groundworks');
    expect(d.scope.works.join(' ')).toContain('New three-phase distribution board');
  });
});
