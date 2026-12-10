import { describe, expect, it } from 'vitest';
import settingsJson from '../data/settings.json';
import { estimateHeatLoss, matchUnit, priceHeatPump, type HeatPumpInput, type HeatPumpSettings } from '../shared/heatPump';
import type { Settings } from '../shared/types';

const base = (settingsJson as unknown as Settings).heatPump;
// Example costs, so the arithmetic can be checked (the real settings are placeholders at £0)
const s: HeatPumpSettings = {
  ...base,
  units: base.units.map((u) => ({ ...u, cost: u.kw * 500 })),
  cylinders: base.cylinders.map((c) => ({ ...c, cost: c.litres * 4 })),
  radiatorCost: 200, labourDayRate: 300, materials: 800, commissioning: 400, marginPct: 25,
};
const input = (o: Partial<HeatPumpInput> = {}): HeatPumpInput => ({
  client: { name: 'A Client', address: '1 Example Road', phone: '', email: '' }, reference: '',
  property: { type: 'semi', bedrooms: 3, floorAreaM2: 100, age: '1919to1990', currentFuel: 'gas' },
  heatLossKw: null, unitId: null, cylinderId: 'cyl-200', radiators: 3, labourDays: null, busGrant: true,
  extras: [], discount: { type: 'percent', value: 0 }, vatRate: 0, ...o,
});

describe('heat pump quotes (placeholder pricing)', () => {
  it('estimates heat loss and picks the smallest heat pump that covers it', () => {
    expect(estimateHeatLoss(input().property, s)).toBe(7);
    expect(matchUnit(s.units, 7)?.kw).toBe(7);
    expect(matchUnit(s.units, 7.1)?.kw).toBe(9);
    expect(matchUnit(s.units, 40)?.kw).toBe(16);
  });

  it('prices cost plus margin and takes the grant off what the client pays', () => {
    const r = priceHeatPump(input(), s);
    expect(r.heatLossEstimated).toBe(true);
    expect(r.unit?.kw).toBe(7);
    // 3500 unit + 800 cylinder + 600 radiators + 1500 labour + 800 materials + 400 commissioning
    expect(r.cost).toBe(7600);
    expect(r.net).toBe(9500);
    expect(r.vat).toBe(0);
    expect(r.grant).toBe(7500);
    expect(r.clientPays).toBe(2000);
    expect(r.payments.reduce((t, p) => t + p.amount, 0)).toBeCloseTo(2000, 2);
    expect(r.warnings.some((w) => /placeholder/i.test(w))).toBe(true);
  });

  it('uses the survey heat loss, typed costs and no grant', () => {
    const r = priceHeatPump(input({ heatLossKw: 10, busGrant: false, costOverrides: { unit: 5000 } }), s);
    expect(r.heatLossEstimated).toBe(false);
    expect(r.unit?.kw).toBe(12);
    expect(r.costLines.find((l) => l.key === 'unit')).toMatchObject({ amount: 5000, overridden: true, standard: 6000 });
    expect(r.grant).toBe(0);
    expect(r.clientPays).toBe(r.gross);
  });

  it('works with the placeholder settings (all £0) without errors', () => {
    const r = priceHeatPump(input(), base);
    expect(r.net).toBe(0);
    expect(r.grant).toBe(0);
    expect(r.warnings.some((w) => /£0/.test(w))).toBe(true);
  });
});
