import { describe, expect, it } from 'vitest';
import settingsJson from '../data/settings.json';
import { partsOf, priceEvCommercial, priceEvCommercialOptions, type EvCommercialInput } from '../shared/evCommercial';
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
    expect(r.costs).toEqual({ chargers: charger.cost * 4, materials: 980, labour: 1200, groundworks: 0, other: 800 });
    expect(r.cost).toBe(cost);
  });

  it('adds profit per charger, plus the works uplift on other costs', () => {
    const r = priceEvCommercial(base, ev, s);
    const works = (800 * s.worksUpliftPct) / 100;
    expect(r.net).toBe(cost + 2000 + works);
    expect(r.profit).toBe(2000 + works);
    expect(r.lines.find((l) => l.description === 'Groundworks')!.amount).toBe(800 + works);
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

  it('prices groundworks per metre or fixed, with their own uplift', () => {
    const input: EvCommercialInput = {
      ...base, other: [],
      groundworks: [
        { id: 'g1', surface: 'concrete', method: 'perMetre', metres: 20, rate: 90, cost: 0 },
        { id: 'g2', surface: 'grass', method: 'fixed', metres: 0, rate: 0, cost: 600 },
      ],
      profit: { mode: 'perCharger', value: 500, worksPct: 25 },
    };
    const r = priceEvCommercial(input, ev, s);
    expect(r.costs.groundworks).toBe(2400);
    expect(r.profit).toBe(2000 + 600);
    const g = r.lines.find((l) => l.description === 'Groundworks')!;
    expect(g.amount).toBe(3000);
    expect(g.detail).toContain('concrete and grass');
    const d = evCommercialPdfData(input, r, settings);
    expect(d.scope.works.join(' ')).toContain('Groundworks: 20 m of trenching');
  });

  it('applies the same uplift to groundworks in margin mode', () => {
    const input: EvCommercialInput = { ...base, other: [], groundworks: [{ id: 'g', surface: 'tarmac', method: 'fixed', metres: 0, rate: 0, cost: 1000 }], profit: { mode: 'margin', value: 30 } };
    const r = priceEvCommercial(input, ev, s);
    expect(r.net).toBeCloseTo((cost - 800 + 1000) * 1.3, 1);
  });

  it('builds PDF data', () => {
    const r = priceEvCommercial(base, ev, s);
    const d = evCommercialPdfData(base, r, settings);
    expect(d.clientName).toBe('Acme Ltd');
    expect(d.total).toBe(r.gross);
    expect(d.scope.works.join(' ')).toContain('Groundworks');
    expect(d.scope.works.join(' ')).toContain('New three-phase distribution board');
  });

  it('prices options with their own parts and lists items on the PDF', () => {
    const input: EvCommercialInput = {
      ...base,
      options: [
        { ...partsOf(base), id: 'b', name: 'Option B', relation: 'alternative', chargers: [{ id: 'c', chargerId: 'easee-22', qty: 6 }] },
        { ...partsOf(base), id: 'c', name: 'Option C', relation: 'addition', chargers: [{ id: 'c', chargerId: 'easee-22', qty: 2 }], materials: [], labour: [], other: [] },
      ],
    };
    const main = priceEvCommercial(input, ev, s);
    const [b, c] = priceEvCommercialOptions(input, ev, s);
    expect(main.chargers).toBe(4);
    expect(b.chargers).toBe(6);
    expect(b.cost).toBe(main.cost + charger.cost * 2);
    expect(c.relation).toBe('addition');
    expect(c.cost).toBe(charger.cost * 2);

    const d = evCommercialPdfData(input, main, settings);
    expect(d.listOnly).toBe(true);
    expect(d.rows.map((r) => r.description)).toContain('10mm² 5-core SWA');
    expect(d.rows.find((r) => r.description === '10mm² 5-core SWA')!.qty).toBe('60 m');
    expect(d.moreCostings).toHaveLength(2);
    expect(d.moreCostings![1].costingLabel).toContain('Option C (in addition)');
    expect(d.comparison!.columns).toEqual(['Option A', 'Option B', 'Option C (in addition)']);
    expect(d.comparison!.rows.some((r) => r.label === 'Total with Option C, inc. VAT')).toBe(true);
  });
});
