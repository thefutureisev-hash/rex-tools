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

  it('builds residential options with their own panel arrangement', () => {
    const panel = products.find((p) => p.category === 'panel' && p.sku !== 'PNL-HX450')!;
    const { kind, input } = buildInput({
      kind: 'residential',
      residential: {
        client: { name: '', address: '2 Example Road', phone: '', email: '' }, panelCount: 8, roof: 'pitched', orientation: 'S',
        batteryKwh: 0, scaffoldNeeded: true, optionName: 'Front roof', batteryOptions: [5],
        options: [{ name: 'Front and rear', panelCount: 14, orientation: 'E_W', batteryKwh: 5, batteryOptions: [10] }, { panelSku: panel.sku }],
      },
    }, catalog, settings);
    const r = input as import('../shared/residential').ResidentialInput;
    expect(r.optionName).toBe('Front roof');
    expect(r.batteryOptions!.map((o) => o.batteryKwh)).toEqual([5]);
    expect(r.arrangements).toEqual([
      expect.objectContaining({ name: 'Front and rear', panelCount: 14, orientation: 'E_W', batteryKwh: 5, panelSku: null, batteryOptions: [expect.objectContaining({ batteryKwh: 10 })] }),
      expect.objectContaining({ panelSku: panel.sku, batteryKwh: 0, panelCount: null, batteryOptions: [] }),
    ]);
    const s = summarise(kind, input, catalog, settings);
    const opts = (s.summary as { options: { name: string; panelCount: number; kWp: number }[] }).options;
    expect(opts.map((o) => [o.name, o.panelCount])).toEqual([
      ['Front roof – 5 kWh battery', 8], ['Front and rear – 5 kWh battery', 14], ['Front and rear – 10 kWh battery', 14], ['Option C', 8],
    ]);
    expect(opts[1].kWp).toBeGreaterThan(opts[0].kWp);
    noInternals(s);
    expect(() => buildInput({ kind: 'residential', residential: { client: { name: '', address: '', phone: '', email: '' }, panelCount: 8,
      roof: 'pitched', batteryKwh: 0, scaffoldNeeded: true, options: [{ panelSku: 'NOPE' }] } }, catalog, settings)).toThrow(/panel/i);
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
    expect((s.summary as { plots: number }).plots).toBe(12);
    expect(s.total).toBeGreaterThan(0);
    noInternals(s);
  });

  it('adds EV chargers to a developer draft', () => {
    const { kind, input } = buildInput({
      kind: 'developer',
      developer: {
        project: { clientName: 'Homes Ltd', contactName: '', siteName: 'Example Park', siteAddress: '' },
        houseTypes: [{ name: 'Type A', plots: 12, panelCount: 8, roofType: 'pitched_tile', orientation: 'S', arrays: 1, phase: 1 }],
        ev: { mode: 'optional', phase: 1, mounting: 'wall', newBoard: false, chargers: [{ chargerId: settings.ev.chargers[0].id, qty: 12 }], labour: [{ description: 'Electrician', unit: 'day', qty: 6 }] },
      },
    }, catalog, settings);
    const s = summarise(kind, input, catalog, settings);
    const ev = (s.summary as { evCharging: { mode: string; chargers: number; total: number } }).evCharging;
    expect(ev.mode).toBe('optional');
    expect(ev.chargers).toBe(12);
    expect(ev.total).toBeGreaterThan(0);
    noInternals(s);
  });

  it('rejects SKUs that are not in the price list, or of the wrong kind', () => {
    const base = { client: { name: '', address: '', phone: '', email: '' }, panelCount: 8, roof: 'pitched' as const, batteryKwh: 0, scaffoldNeeded: true };
    expect(() => buildInput({ kind: 'residential', residential: { ...base, panelSku: 'NOPE' } }, catalog, settings)).toThrow(/search_products/);
    expect(() => buildInput({ kind: 'residential', residential: { ...base, panelSku: battery.sku } }, catalog, settings)).toThrow(/not a panel/);
    expect(() => buildInput({ kind: 'commercial' }, catalog, settings)).toThrow(/fill in the "commercial" object/);
  });
});

describe('AI connector: EV charging', () => {
  const charger22 = settings.ev.chargers.find((c) => c.power > 7.4)!;
  it('builds a residential EV quote with an alternative charger', () => {
    const { kind, input } = buildInput({
      kind: 'ev',
      ev: { client: { name: 'A Client', address: '2 Example Road', phone: '', email: '' }, qty: 1, alternatives: [{ chargerId: charger22.id }] },
    }, catalog, settings);
    expect(kind).toBe('ev');
    const e = input as import('../shared/ev').EvInput;
    expect(e.chargerId).toBe(settings.ev.chargers[0].id);
    expect(e.referenceAuto).toBe(true);
    const s = summarise(kind, input, catalog, settings);
    expect(s.total).toBeGreaterThan(0);
    const sum = s.summary as { options: { name: string }[] };
    expect(sum.options).toHaveLength(1);
    expect(sum.options[0].name).toBe('Option B');
    noInternals(s);
  });

  it('builds a commercial EV quote from quantities, with costs only from the price list', () => {
    const { kind, input } = buildInput({
      kind: 'ev-commercial',
      evCommercial: {
        client: { company: 'Example Ltd', contact: '', address: '', phone: '', email: '' }, phase: 3, mounting: 'post', newBoard: true,
        chargers: [{ chargerId: charger22.id, qty: 4 }],
        labour: [{ description: 'Electrician', unit: 'day', qty: 3 }],
        groundworks: [{ surface: 'tarmac', metres: 20 }],
        otherWorks: [{ description: 'DNO application' }],
      },
    }, catalog, settings);
    const e = input as import('../shared/evCommercial').EvCommercialInput;
    expect(e.chargers[0].qty).toBe(4);
    expect(e.groundworks![0].surface).toBe('tarmac');
    expect(e.profit.value).toBe(settings.evCommercial.profitPerCharger);
    const s = summarise(kind, input, catalog, settings);
    expect(s.title).toBe('Example Ltd');
    expect(s.total).toBeGreaterThan(0);
    noInternals(s);
    expect(() => buildInput({ kind: 'ev-commercial', evCommercial: { client: e.client, phase: 3, mounting: 'wall', newBoard: false, chargers: [{ chargerId: 'nope', qty: 1 }] } }, catalog, settings)).toThrow(/ev_charger/);
  });

  it('adds EV charging to a solar quote', () => {
    const { kind, input } = buildInput({
      kind: 'residential',
      residential: { client: { name: '', address: '', phone: '', email: '' }, panelCount: 10, roof: 'pitched', batteryKwh: 0, scaffoldNeeded: true, ev: { qty: 1, mode: 'optional' } },
    }, catalog, settings);
    expect((input as import('../shared/residential').ResidentialInput).ev?.mode).toBe('optional');
    const s = summarise(kind, input, catalog, settings);
    expect((s.summary as { optionalExtras: unknown[] }).optionalExtras.length).toBeGreaterThan(0);
    noInternals(s);
  });
});

describe('AI connector: discounts and prices set when instructed', () => {
  const client = { name: 'A Client', address: '1 Example Road', phone: '', email: '' };
  it('applies a residential discount, per-option discounts and a priced extra', () => {
    const { kind, input } = buildInput({
      kind: 'residential',
      residential: {
        client, panelCount: 10, roof: 'pitched', batteryKwh: 5, scaffoldNeeded: true,
        discount: { type: 'percent', value: 10 }, hideDiscount: true,
        batteryOptions: [{ batteryKwh: 10, discount: { type: 'amount', value: 500 } }],
        options: [{ panelCount: 14, discount: { type: 'percent', value: 0 } }],
        extras: [{ description: 'Pigeon mesh', price: 350 }],
      },
    }, catalog, settings);
    const r = input as import('../shared/residential').ResidentialInput;
    expect(r.discount).toEqual({ type: 'percent', value: 10 });
    expect(r.hideDiscount).toBe(true);
    expect(r.extras.find((x) => x.description === 'Pigeon mesh')?.price).toBe(350);
    const s = summarise(kind, input, catalog, settings).summary as { discount?: number; options: { discount?: number; batteryKwh: number; name: string }[] };
    expect(s.discount).toBeGreaterThan(0);
    expect(s.options.find((o) => o.batteryKwh === 10)?.discount).toBe(500);
    expect(s.options.find((o) => o.name.startsWith('Option B'))?.discount).toBeUndefined();
    noInternals(s);
  });

  it('sets a final price, and flags one below the minimum without giving figures', () => {
    const { kind, input } = buildInput({
      kind: 'residential', residential: { client, panelCount: 10, roof: 'pitched', batteryKwh: 0, scaffoldNeeded: true, priceOverride: 1000 },
    }, catalog, settings);
    const s = summarise(kind, input, catalog, settings);
    expect((s.summary as { net: number }).net).toBeCloseTo(1000, 0);
    expect(JSON.stringify(s)).toMatch(/reviewer must approve/);
    noInternals(s);
  });

  it('gives commercial options their own discount and final price', () => {
    const { kind, input } = buildInput({
      kind: 'commercial',
      commercial: {
        project: { clientName: 'Example Ltd', contactName: '', siteName: 'Site', siteAddress: '' }, phase: 3,
        options: [
          { panelCount: 60, roofType: 'flat', orientation: 'S', arrays: 1, discount: { type: 'percent', value: 5 } },
          { panelCount: 80, roofType: 'flat', orientation: 'S', arrays: 1, priceOverride: 40000, extras: [{ description: 'Bird mesh', price: 900 }] },
        ],
        accessPrice: 2500,
      },
    }, catalog, settings);
    const c = input as import('../shared/commercial').CommercialInput;
    expect(c.discount).toEqual({ type: 'percent', value: 5 });
    expect(c.access.price).toBe(2500);
    const s = summarise(kind, input, catalog, settings).summary as { options: { discount?: number; net: number }[] };
    expect(s.options[0].discount).toBeGreaterThan(0);
    expect(s.options[1].net).toBeCloseTo(40000, 0);
    noInternals(s);
  });
});

describe('AI connector: developer house types with their own prices and costs', () => {
  const project = { clientName: 'Homes Ltd', contactName: '', siteName: 'Site', siteAddress: '' };
  const ht = (o: Record<string, unknown>) => ({ name: 'Type', plots: 5, panelCount: 8, roofType: 'pitched_tile' as const, orientation: 'S' as const, arrays: 1, phase: 1 as const, ...o });
  it('sets a price per plot for one house type and a line cost for another', () => {
    const base = buildInput({ kind: 'developer', developer: { project, houseTypes: [ht({ name: 'A' }), ht({ name: 'B', panelCount: 12 })] } }, catalog, settings);
    const b0 = summarise(base.kind, base.input, catalog, settings).summary as { houseTypes: { pricePerPlot: number }[] };
    const { kind, input } = buildInput({ kind: 'developer', developer: { project, houseTypes: [
      ht({ name: 'A', pricePerPlot: 4321 }),
      ht({ name: 'B', panelCount: 12, costOverrides: { labour: 1500, nonsense: 5 } }),
    ] } }, catalog, settings);
    const d = input as import('../shared/types').QuoteInput;
    expect(d.houseTypes[1].costOverrides).toEqual({ labour: 1500, nonsense: 5 });
    const s = summarise(kind, input, catalog, settings).summary as { houseTypes: { pricePerPlot: number; warnings: string[] }[] };
    expect(s.houseTypes[0].pricePerPlot).toBeCloseTo(4321, 2);
    expect(s.houseTypes[1].pricePerPlot).toBeGreaterThanOrEqual(b0.houseTypes[1].pricePerPlot);
    expect(s.houseTypes[1].warnings.join(' ')).toMatch(/"nonsense" not found/);
    noInternals(s);
  });
});

describe('AI connector: developer AC works', () => {
  const project = { clientName: 'Homes Ltd', contactName: '', siteName: 'Site', siteAddress: '' };
  const ht = { name: 'Flat', plots: 3, panelCount: 4, roofType: 'flat' as const, orientation: 'E_W' as const, arrays: 1, phase: 1 as const };
  it('has REX do the AC works unless told otherwise', () => {
    const on = buildInput({ kind: 'developer', developer: { project, houseTypes: [ht], acWorks: true } } as never, catalog, settings);
    expect((on.input as import('../shared/types').QuoteInput).acWorks).toBe(true);
    const off = buildInput({ kind: 'developer', developer: { project, houseTypes: [ht], acWorks: false } } as never, catalog, settings);
    expect((off.input as import('../shared/types').QuoteInput).acWorks).toBe(false);
  });
});
