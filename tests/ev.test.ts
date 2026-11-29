import { describe, expect, it } from 'vitest';
import settingsJson from '../data/settings.json';
import { priceEv, type EvInput } from '../shared/ev';
import type { Settings } from '../shared/types';

const ev = (settingsJson as unknown as Settings).ev;
const input = (o: Partial<EvInput> = {}): EvInput => ({
  client: { name: '', address: '', phone: '', email: '' }, reference: '', chargerId: 'easee-7', qty: 1, extras: [],
  discount: { type: 'percent', value: 0 }, vatRate: 20, ...o,
});

describe('residential EV pricing', () => {
  it('prices a standard 7 kW install as charger + materials + labour + profit', () => {
    expect(priceEv(input(), ev).net).toBe(385 + 100 + 220 + 250);
    expect(priceEv(input({ chargerId: 'nexblue-7' }), ev).net).toBe(350 + 100 + 220 + 250);
    const r = priceEv(input(), ev);
    expect(r.gross).toBe(955 * 1.2);
    expect(r.profit).toBe(250);
  });

  it('uses the 22 kW allowances', () => {
    expect(priceEv(input({ chargerId: 'easee-22' }), ev).net).toBe(580 + 200 + 220 + 350);
    expect(priceEv(input({ chargerId: 'nexblue-22' }), ev).profit).toBe(350);
  });

  it('multiplies by the number of chargers and adds extras at their price', () => {
    const r = priceEv(input({ qty: 2, extras: [{ id: 'x', description: 'Extra 15 m cable run', cost: 90, price: 180 }] }), ev);
    expect(r.net).toBe(955 * 2 + 180);
    expect(r.profit).toBe(250 * 2 + 90);
  });

  it('lets costs and profit be overridden, with the price following', () => {
    const r = priceEv(input({ costOverrides: { labour: 300 }, profitOverride: 200 }), ev);
    expect(r.net).toBe(385 + 100 + 300 + 200);
    expect(r.costLines.find((l) => l.key === 'labour')).toMatchObject({ amount: 300, overridden: true, standard: 220 });
    expect(r.warnings.some((w) => /below the standard/.test(w))).toBe(true);
  });
});
