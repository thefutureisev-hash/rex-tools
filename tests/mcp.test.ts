import { describe, expect, it } from 'vitest';
import catalogProducts from '../data/sample-catalog.json';
import settingsJson from '../data/settings.json';
import { buildInput, summarise } from '../server/mcp';
import type { Catalog, Product, Settings } from '../shared/types';

const settings = settingsJson as unknown as Settings;
const products = (catalogProducts as Omit<Product, 'supplier'>[]).map((p) => ({ ...p, supplier: 'test' })) as Product[];
const catalog: Catalog = { source: 'test', live: true, fetchedAt: '', products };
const battery = products.find((p) => p.category === 'battery')!;
const noInternals = (o: unknown) => expect(JSON.stringify(o)).not.toMatch(/cost|profit|margin|contingency|topUp/i);

describe('AI connector drafts', () => {
  it('builds a residential draft with the default panel, an automatic number and battery options', () => {
    const { kind, input } = buildInput({
      kind: 'residential',
      residential: {
        client: { name: 'A Client', address: '1 Example Road', phone: '', email: '' }, panelCount: 10, roof: 'pitched',
        batteryKwh: 5, scaffoldNeeded: true, batteryOptions: [5, 10],
      },
    }, catalog, settings);
    expect(kind).toBe('residential');
    const r = input as import('../shared/residential').ResidentialInput;
    expect(r.panelSku).toBeTruthy();
    expect(r.reference).toBe('');
    expect(r.referenceAuto).toBe(true);
    expect(r.estimate).toBe(true);
    expect(r.batteryOptions!.map((o) => o.batteryKwh)).toEqual([10]);
    const s = summarise(kind, input, catalog, settings);
    expect(s.total).toBeGreaterThan(0);
    expect(s.title).toBe('1 Example Road');
    noInternals(s);
  });

  it('builds a commercial draft with options and keeps costs out of the summary', () => {
    const { kind, input } = buildInput({
      kind: 'commercial',
      commercial: {
        project: { clientName: 'Example Ltd', contactName: '', siteName: 'Example House', siteAddress: '' }, phase: 3,
        options: [
          { panelCount: 60, roofType: 'flat', orientation: 'S', arrays: 1 },
          { panelCount: 60, roofType: 'flat', orientation: 'S', arrays: 1, batterySku: battery.sku, batteryQty: 2 },
        ],
      },
    }, catalog, settings);
    const c = input as import('../shared/commercial').CommercialInput;
    expect(c.options.map((o) => o.name)).toEqual(['Option A', 'Option B']);
    expect(c.options[1].batteryQty).toBe(2);
    expect(c.importRate).toBe(settings.commercial.importRate);
    const s = summarise(kind, input, catalog, settings);
    expect(s.summary.options).toHaveLength(2);
    noInternals(s);
  });

  it('builds a developer draft by house type', () => {
    const { kind, input } = buildInput({
      kind: 'developer',
      developer: {
        project: { clientName: 'Homes Ltd', contactName: '', siteName: 'Example Park', siteAddress: '' },
        houseTypes: [{ name: 'Type A', plots: 12, panelCount: 8, roofType: 'pitched_tile', orientation: 'S', arrays: 1, phase: 1 }],
      },
    }, catalog, settings);
    const s = summarise(kind, input, catalog, settings);
    expect(s.summary.plots).toBe(12);
    expect(s.total).toBeGreaterThan(0);
    noInternals(s);
  });

  it('rejects SKUs that are not in the price list, or of the wrong kind', () => {
    const base = { client: { name: '', address: '', phone: '', email: '' }, panelCount: 8, roof: 'pitched' as const, batteryKwh: 0, scaffoldNeeded: true };
    expect(() => buildInput({ kind: 'residential', residential: { ...base, panelSku: 'NOPE' } }, catalog, settings)).toThrow(/search_products/);
    expect(() => buildInput({ kind: 'residential', residential: { ...base, panelSku: battery.sku } }, catalog, settings)).toThrow(/not a panel/);
    expect(() => buildInput({ kind: 'commercial' }, catalog, settings)).toThrow(/fill in the "commercial" object/);
  });
});
