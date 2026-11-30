import { describe, expect, it } from 'vitest';
import settingsJson from '../data/settings.json';
import { priceEvCommercial, type EvCommercialInput } from '../shared/evCommercial';
import { evCommercialPdfData } from '../shared/quoteDocs';
import type { Settings } from '../shared/types';

const settings = settingsJson as unknown as Settings;
const s = settings.evCommercial;
const ev = settings.ev;
const base: EvCommercialInput = {
  client: { company: 'Acme Ltd', contact: 'Sam', address: '1 High St', phone: '', email: '' },
  reference: 'REX-1', phase: 3, chargerId: 'easee-22',
  circuits: [{ id: 'a', name: 'C1', lengthM: 30, chargers: 2 }, { id: 'b', name: 'C2', lengthM: 20, chargers: 2 }],
  board: 'existing', mounting: 'wall', perPost: 2, extras: [], discount: { type: 'percent', value: 0 }, vatRate: 20,
};

describe('commercial EV pricing', () => {
  it('counts chargers, cable and circuits from the circuits table', () => {
    const r = priceEvCommercial(base, ev, s);
    expect(r.chargers).toBe(4);
    expect(r.cableM).toBe(50);
    expect(r.circuits).toBe(2);
    expect(r.posts).toBe(0);
    expect(r.costLines.find((l) => l.key === 'cable')!.amount).toBe(50 * s.cablePerMetre.three);
  });

  it('makes the standard profit per charger', () => {
    const r = priceEvCommercial(base, ev, s);
    expect(r.profit).toBeCloseTo(s.profitPerCharger * 4, 1);
    expect(r.warnings.some((w) => w.includes('below'))).toBe(false);
  });

  it('works out posts from chargers per post and adds a board', () => {
    const r = priceEvCommercial({ ...base, circuits: [{ id: 'a', name: 'C1', lengthM: 40, chargers: 5 }], mounting: 'post', perPost: 2, board: 'new' }, ev, s);
    expect(r.posts).toBe(3);
    expect(r.costLines.find((l) => l.key === 'posts')!.amount).toBe(3 * s.post.double);
    expect(r.costLines.some((l) => l.key === 'board')).toBe(true);
    expect(r.lines.map((l) => l.description)).toContain('Charging posts and groundworks');
  });

  it('warns when the discount takes profit below £500 per charger', () => {
    const r = priceEvCommercial({ ...base, discount: { type: 'percent', value: 15 } }, ev, s);
    expect(r.warnings.some((w) => w.includes('below'))).toBe(true);
  });

  it('applies a final price and cost overrides', () => {
    const r = priceEvCommercial({ ...base, priceOverride: 9000, costOverrides: { cable: 100 } }, ev, s);
    expect(r.net).toBe(9000);
    expect(r.costLines.find((l) => l.key === 'cable')).toMatchObject({ amount: 100, overridden: true });
  });

  it('builds PDF data', () => {
    const r = priceEvCommercial({ ...base, mounting: 'post' }, ev, s);
    const d = evCommercialPdfData({ ...base, mounting: 'post' }, r, settings);
    expect(d.clientName).toBe('Acme Ltd');
    expect(d.total).toBe(r.gross);
    expect(d.scope.works.join(' ')).toContain('charging post');
  });
});
