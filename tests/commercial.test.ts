import { readFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import catalogProducts from '../data/sample-catalog.json';
import settingsJson from '../data/settings.json';
import { acWorksFor, commercialRate, commercialSolarPrice, priceCommercial, type CommercialInput, type CommercialOptionInput } from '../shared/commercial';
import { commercialPdfData } from '../shared/quoteDocs';
import { buildQuotePdf, TEMPLATE } from '../shared/quotePdf';
import type { Catalog, Product, Settings } from '../shared/types';

const settings = settingsJson as unknown as Settings;
const cs = settings.commercial;
const products = (catalogProducts as Omit<Product, 'supplier'>[]).map((p) => ({ ...p, supplier: 'test' })) as Product[];
const catalog: Catalog = { source: 'test', live: true, fetchedAt: '', products };
const panel = products.find((p) => p.category === 'panel')!;
const battery = products.find((p) => p.category === 'battery');

const option = (o: Partial<CommercialOptionInput> = {}): CommercialOptionInput => ({
  id: 'a', name: 'Option A', panelSku: panel.sku, panelCount: Math.ceil(25000 / panel.watts!), roofType: 'flat', orientation: 'S',
  arrays: 1, batterySku: null, batteryQty: 1, inverterSku: null, dcCableMetres: 150, annualKwh: null, selfConsumptionPct: null, extras: [], ...o,
});
const quote = (options: CommercialOptionInput[], o: Partial<CommercialInput> = {}): CommercialInput => ({
  project: { clientName: 'Example Ltd', contactName: 'A Person', siteName: 'Example House', siteAddress: '1 Example Road', reference: 'C-001' },
  phase: 3, options, access: { description: 'Scaffolding', cost: 0, price: null }, importRate: 0.24, exportRate: 0.05,
  discount: { type: 'percent', value: 0 }, vatRate: 20, ...o,
});

describe('commercial pricing', () => {
  it('has a £/kWp rate that falls with size while the price keeps rising', () => {
    expect(commercialRate(8, cs)).toBe(1450);
    expect(commercialRate(5, cs)).toBe(1450);
    expect(commercialRate(12.5, cs)).toBeCloseTo(1275);
    expect(commercialRate(60, cs)).toBe(800);
    let last = 0;
    for (let k = 8; k <= 50; k += 0.5) {
      const p = commercialSolarPrice(k, cs);
      expect(p).toBeGreaterThan(last);
      last = p;
    }
  });

  it('prices the solar at the rate card, with the survey, G99 and MCS in the cost', () => {
    const r = priceCommercial(quote([option()]), catalog, settings).options[0];
    expect(r.rows[0].amount).toBe(commercialSolarPrice(r.kWp, cs) + r.topUp);
    for (const c of cs.projectCosts) expect(r.costLines.some((l) => l.description === c.description)).toBe(true);
    expect(r.profit).toBeGreaterThanOrEqual(cs.minProfit);
    expect(r.payments.map((p) => p.pct)).toEqual([10, 50, 35, 5]);
    expect(r.vat).toBeCloseTo(r.net * 0.2, 1);
  });

  it('tops up small jobs to the minimum profit, without a separate line', () => {
    const r = priceCommercial(quote([option({ panelCount: 4 })]), catalog, settings).options[0];
    expect(r.topUp).toBeGreaterThan(0);
    expect(r.profit).toBeGreaterThanOrEqual(cs.minProfit);
    expect(r.rows).toHaveLength(1);
    expect(r.warnings.some((w) => /residential/.test(w))).toBe(true);
  });

  it('keeps larger jobs at the minimum share of the price, even after a discount', () => {
    const big = option({ panelCount: Math.ceil(45000 / panel.watts!) });
    const r = priceCommercial(quote([big], { discount: { type: 'percent', value: 40 } }), catalog, settings).options[0];
    expect(r.topUp).toBeGreaterThan(0);
    expect(r.profit).toBeGreaterThanOrEqual((r.net * cs.minProfitPct) / 100 - 0.01);
    expect(r.profit).toBeGreaterThan(cs.minProfit);
  });

  it('prices access at cost plus markup unless a price is given, on every option', () => {
    const q = quote([option(), option({ id: 'b', name: 'Option B' })], { access: { description: 'Scaffolding', cost: 2000, price: null } });
    const r = priceCommercial(q, catalog, settings);
    for (const o of r.options) expect(o.rows.find((x) => x.description === 'Scaffolding')!.amount).toBe(2300);
    const fixed = priceCommercial({ ...q, access: { ...q.access, price: 2500 } }, catalog, settings);
    expect(fixed.options[0].rows.find((x) => x.description === 'Scaffolding')!.amount).toBe(2500);
  });

  it('can include scaffolding in the £/kWp price: in our costs, not a line for the client', () => {
    const none = priceCommercial(quote([option()]), catalog, settings).options[0];
    const q = quote([option()], { access: { description: 'Scaffolding', cost: 2000, price: null, separate: false } });
    const r = priceCommercial(q, catalog, settings).options[0];
    expect(r.rows.some((x) => x.description === 'Scaffolding')).toBe(false);
    expect(r.costLines.find((l) => l.key === 'access')!.cost).toBe(2000);
    expect(r.cost).toBeCloseTo(none.cost + 2000, 2);
    // Same price to the client, unless the minimum profit needs a top-up
    expect(r.net).toBe(none.net + r.topUp - none.topUp);
    expect(r.profit).toBeGreaterThanOrEqual(cs.minProfit);
    expect(commercialPdfData(q, priceCommercial(q, catalog, settings), settings).sections[0].scope.rows.access[0]).toBe('Scaffolding included in the price');
    const shown = priceCommercial(quote([option()], { access: { description: 'Scaffolding', cost: 2000, price: null, separate: true } }), catalog, settings).options[0];
    expect(shown.rows.find((x) => x.description === 'Scaffolding')!.amount).toBe(2300);
  });

  it('sets an option to a final price typed in, with an internal warning when profit is too low', () => {
    const r = priceCommercial(quote([option({ priceOverride: 20000 }), option({ id: 'b', name: 'B' })], { discount: { type: 'percent', value: 5 } }), catalog, settings);
    expect(r.options[0].net).toBe(20000);
    expect(r.options[0].discount).toBe(0);
    expect(r.options[0].rows.reduce((t, x) => t + x.amount, 0)).toBeCloseTo(20000, 2);
    expect(r.options[1].discount).toBeGreaterThan(0); // other options keep the discount
    const low = priceCommercial(quote([option({ priceOverride: 5000 })]), catalog, settings).options[0];
    expect(low.topUp).toBe(0);
    expect(low.warnings.some((w) => /at the price entered/.test(w))).toBe(true);
  });

  it.runIf(!!battery)('prices a battery from the cost it adds, at the battery margin', () => {
    const r = priceCommercial(quote([option({ batterySku: battery!.sku, batteryQty: 2 })]), catalog, settings).options[0];
    const row = r.rows.find((x) => x.description.startsWith('Battery'))!;
    expect(row.amount).toBeGreaterThan(battery!.costPrice * 2);
    expect(r.batteryKwh).toBeCloseTo((battery!.capacityKwh ?? 0) * 2);
    expect(r.savings.selfConsumptionPct).toBe(cs.selfConsumptionPct.battery);
  });

  it('uses the entered annual generation for savings and payback', () => {
    const r = priceCommercial(quote([option({ annualKwh: 20000, selfConsumptionPct: 75 })]), catalog, settings).options[0];
    expect(r.savings.annualKwh).toBe(20000);
    expect(r.savings.annualSaving).toBeCloseTo(15000 * 0.24 + 5000 * 0.05);
    expect(r.savings.paybackYears).toBeCloseTo(r.net / r.savings.annualSaving, 1);
    expect(r.warnings.some((w) => /Pylon/.test(w))).toBe(false);
  });

  it('scales AC works with the size of the system', () => {
    const at = (k: number) => acWorksFor(k, cs).map((x) => x.cost);
    expect(at(5)).toEqual([800, 400]);
    expect(at(8)).toEqual([800, 400]);
    expect(at(20)).toEqual([1400, 700]);
    expect(at(30)).toEqual([1700, 850]);
    expect(at(60)).toEqual([2000, 1000]);
  });

  it('lets any cost line be overridden, including the commercial project costs', () => {
    const r0 = priceCommercial(quote([option()]), catalog, settings).options[0];
    const key = 'AC electrical works – labour';
    const ac0 = r0.costLines.find((l) => l.key === key)!.cost;
    expect(ac0).toBe(acWorksFor(r0.kWp, cs)[0].cost);
    const r = priceCommercial(quote([option({ costOverrides: { [key]: 3000, labour: 500 } })]), catalog, settings).options[0];
    const lab0 = r0.costLines.find((l) => l.key === 'labour')!.cost;
    expect(r.cost).toBeCloseTo(r0.cost + 3000 - ac0 + 500 - lab0, 2);
    expect(r.costLines.find((l) => l.key === key)!.overridden).toBe(true);
  });

  it('builds a PDF with pages for each option and a comparison page', async () => {
    const q = quote([option(), option({ id: 'b', name: 'Option B', panelCount: 60 })]);
    const r = priceCommercial(q, catalog, settings);
    const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
    const data = commercialPdfData(q, r, settings, { a: { bytes: png, type: 'png' } });
    expect(data.sections).toHaveLength(2);
    expect(data.sections[1].layout).toBeDefined(); // falls back to Option A's site plan
    expect(data.comparison!.columns).toEqual(['Option A', 'Option B']);
    expect(data.sections[0].scope.heading).toMatch(/^Option A: /);
    const tpl = await PDFDocument.create();
    for (let i = 0; i < 11; i++) tpl.addPage([595.5, 842.25]);
    tpl.setSubject(TEMPLATE.id);
    const font = (w: string) => readFile(`node_modules/roboto-fontface/fonts/roboto/Roboto-${w}.woff`);
    const pdf = await PDFDocument.load(await buildQuotePdf(data, {
      template: await tpl.save(), regular: await font('Regular'), medium: await font('Medium'), bold: await font('Bold'),
    }));
    // cover, about, services, solar, 2 × (scope, layout, production, costing), comparison, 2 notes pages, work
    expect(pdf.getPageCount()).toBe(4 + 2 * 4 + 4);
  });
});

describe('EV charging on solar quotes, and options in addition', () => {
  const evOn = { pricing: 'standard' as const, mode: 'included' as const, chargerId: 'easee-7', qty: 1, lines: [] };

  it('adds EV charging to the total with its own 20% VAT, the solar keeping its rate', () => {
    // No minimum-profit top-up, so the solar price is the same with and without EV
    const noFloor: Settings = { ...settings, commercial: { ...cs, minProfit: 0, minProfitPct: 0 } };
    const r0 = priceCommercial(quote([option()], { vatRate: 0 }), catalog, noFloor).options[0];
    const r = priceCommercial(quote([option()], { vatRate: 0, ev: evOn }), catalog, noFloor).options[0];
    expect(r.net).toBeCloseTo(r0.net + 955, 2);
    expect(r.vat).toBeCloseTo(955 * 0.2, 2);
    expect(r.vatLines.map((v) => v.label)).toEqual(['VAT 0% (solar)', 'VAT 20% (EV charging)']);
    expect(r.rows.some((x) => x.ev)).toBe(true);
  });

  it('shares a discount between solar and EV before working out VAT', () => {
    const r = priceCommercial(quote([option()], { vatRate: 0, ev: evOn, discount: { type: 'percent', value: 10 } }), catalog, settings).options[0];
    expect(r.vat).toBeCloseTo(955 * 0.9 * 0.2, 1);
  });

  it('prices EV as an optional extra outside the total', () => {
    const r0 = priceCommercial(quote([option()]), catalog, settings).options[0];
    const r = priceCommercial(quote([option()], { ev: { ...evOn, mode: 'optional' } }), catalog, settings).options[0];
    expect(r.net).toBe(r0.net);
    expect(r.optional).toEqual([{ description: expect.stringMatching(/^Optional: /), amount: 955, vat: 191, total: 1146, ev: true }]);
  });

  it('takes commercial EV lines typed in', () => {
    const ev = { ...evOn, pricing: 'commercial' as const, lines: [{ id: 'l', description: '22 kW twin charger with payment terminal', qty: 2, cost: 1500, price: 2400 }] };
    const r = priceCommercial(quote([option()], { ev }), catalog, settings).options[0];
    expect(r.rows.find((x) => x.ev)).toMatchObject({ qty: 2, unit: 2400, amount: 4800 });
    expect(r.costLines.find((l) => l.key === 'ev:line:l')!.cost).toBe(3000);
  });

  it('an option in addition is priced on its own, without access or EV again, and the PDF shows totals with it', () => {
    const q = quote([option(), option({ id: 'b', name: 'Option B', panelCount: 30 }), option({ id: 'c', name: 'Option C', panelCount: 20, relation: 'addition' })],
      { access: { description: 'Scaffolding', cost: 2000, price: null }, ev: evOn });
    const r = priceCommercial(q, catalog, settings);
    const c = r.options[2];
    expect(c.relation).toBe('addition');
    expect(c.rows.some((x) => x.description === 'Scaffolding' || x.ev)).toBe(false);
    const data = commercialPdfData(q, r, settings);
    expect(data.comparison!.columns).toEqual(['Option A', 'Option B', 'Option C (in addition)']);
    const withC = data.comparison!.rows.find((x) => x.label === 'Total with Option C, inc. VAT')!;
    expect(withC.values[0]).toBe(`£${Math.round(r.options[0].gross + c.gross).toLocaleString('en-GB')}`);
    expect(withC.values[2]).toBe('—');
    expect(data.sections[0].scope.rows.included.join(' ')).toMatch(/EV charging: Easee 7 kW/);
  });
});

describe('panels, inverters and batteries entered by hand', () => {
  it('prices a typed-in panel, inverter and battery like price-list kit', () => {
    const o = option({
      panelSku: 'custom:a:panel', panelCount: 40, inverterSku: 'custom:a:inverter', batterySku: 'custom:a:battery',
      custom: { panel: { name: 'Aiko Neostar 500W', watts: 500, cost: 80 }, inverter: { name: 'Sungrow 20 kW', acKw: 20, hybrid: true, cost: 2100 }, battery: { name: 'Sungrow SBR 19.2', kWh: 19.2, cost: 5200 } },
    });
    const r = priceCommercial(quote([o]), catalog, settings).options[0];
    expect(r.kWp).toBe(20);
    expect(r.panel?.name).toBe('Aiko Neostar 500W');
    expect(r.inverter?.acKw).toBe(20);
    expect(r.batteryKwh).toBe(19.2);
    expect(r.costLines.find((l) => l.category === 'panel')!.cost).toBe(3200);
    expect(r.costLines.find((l) => l.category === 'inverter')!.cost).toBe(2100);
    expect(r.rows[0].amount).toBeGreaterThanOrEqual(commercialSolarPrice(20, cs));
    const data = commercialPdfData(quote([o]), priceCommercial(quote([o]), catalog, settings), settings);
    expect(data.sections[0].scope.rows.modules[0]).toBe('40 × Aiko Neostar 500W or equivalent');
  });
});

describe('savings from the client’s annual electricity use', () => {
  it('caps the solar used on site at what the building uses each month', () => {
    const big = priceCommercial(quote([option({ annualKwh: 24000, selfConsumptionPct: 90 })], { annualUsageKwh: 120000 }), catalog, settings).options[0].savings;
    const small = priceCommercial(quote([option({ annualKwh: 24000, selfConsumptionPct: 90 })], { annualUsageKwh: 12000 }), catalog, settings).options[0].savings;
    expect(big.usedKwh).toBe(21600); // never short of demand: 90% used
    expect(small.usedKwh).toBeLessThan(12000); // capped at 1,000 kWh a month
    expect(small.annualSaving).toBeLessThan(big.annualSaving);
    expect(small.monthly).toHaveLength(12);
    expect(small.monthly.reduce((t, m) => t + m.saving, 0)).toBeCloseTo(small.annualSaving, 0);
    expect(small.monthlySaving).toBeCloseTo(small.annualSaving / 12, 2);
    expect(big.bill).toMatchObject({ usageKwh: 120000, before: 120000 * 0.24 });
    expect(big.bill!.reductionPct).toBe(Math.round((21600 / 120000) * 100));
  });

  it('works as before without usage', () => {
    const s = priceCommercial(quote([option({ annualKwh: 20000, selfConsumptionPct: 75 })]), catalog, settings).options[0].savings;
    expect(s.bill).toBeNull();
    expect(s.usedKwh).toBe(15000);
  });
});

describe('optional battery upgrade within an option', () => {
  // ~10 kWp: a 10 kW string inverter without a battery, the 8 kW hybrid with one
  const small = (o: Partial<CommercialOptionInput> = {}) => option({ panelCount: Math.ceil(10000 / panel.watts!), ...o });

  it('prices the upgrade as the hybrid step-up plus the battery, outside the option total', () => {
    const plain = priceCommercial(quote([small()]), catalog, settings).options[0];
    const r = priceCommercial(quote([small({ batteryUpgrade: { batterySku: 'BAT-CL5', batteryQty: 1 } })]), catalog, settings).options[0];
    expect(r.gross).toBe(plain.gross);
    const u = r.upgrade!;
    expect(u.replaces?.sku).toBe('INV-VE10-3');
    expect(u.inverter?.sku).toBe('INV-HB8-3');
    // Battery + (hybrid − string inverter), plus the battery fitting
    expect(u.cost).toBe(1150 + (1450 - 980) + cs.batteryInstall);
    expect(r.optional).toEqual([{ description: 'Optional upgrade: 5.1 kWh battery storage, with hybrid inverter', amount: u.price, vat: u.vat, total: u.total }]);
    // The same as quoting the option with that battery
    const withBat = priceCommercial(quote([small({ batterySku: 'BAT-CL5' })]), catalog, settings).options[0];
    expect(u.price).toBe(withBat.rows.find((x) => x.description.startsWith('Battery'))!.amount);
  });

  it('adds only the battery cost for each extra module', () => {
    const up = (qty: number) => priceCommercial(quote([small({ batteryUpgrade: { batterySku: 'BAT-CL5', batteryQty: qty } })]), catalog, settings).options[0].upgrade!;
    expect(up(2).cost - up(1).cost).toBe(1150);
    expect(up(2).batteryKwh).toBe(10.2);
    expect(up(2).savings.annualSaving).toBeGreaterThan(priceCommercial(quote([small()]), catalog, settings).options[0].savings.annualSaving);
  });

  it('is ignored on an option that already has a battery, and shows in the PDF costing', () => {
    const r = priceCommercial(quote([small({ batterySku: 'BAT-CL5', batteryUpgrade: { batterySku: 'BAT-CL10', batteryQty: 1 } })]), catalog, settings).options[0];
    expect(r.upgrade).toBeNull();
    const q = quote([small({ batteryUpgrade: { batterySku: 'BAT-CL5', batteryQty: 1 } })]);
    const d = commercialPdfData(q, priceCommercial(q, catalog, settings), settings);
    expect(d.sections[0].optional![0].description).toMatch(/battery/);
    expect(d.notes.some((n) => n.includes('EV charging'))).toBe(false);
  });
});

describe('battery stacks: a master module, then cheaper slave modules', () => {
  const master: Product = { sku: 'FOX-M', category: 'battery', brand: 'Fox ESS', name: 'EQ4800-M 4.19kWh Master Battery', capacityKwh: 4.19, costPrice: 1127, supplier: 't' } as Product;
  const slave: Product = { sku: 'FOX-S', category: 'battery', brand: 'Fox ESS', name: 'EQ4800-S 4.19kWh Slave Battery', capacityKwh: 4.19, costPrice: 900, supplier: 't' } as Product;
  const other: Product = { sku: 'FOX-X', category: 'battery', brand: 'Fox ESS', name: 'EQ2900-S 2.59kWh Slave Battery', capacityKwh: 2.59, costPrice: 500, supplier: 't' } as Product;
  const cat: Catalog = { ...catalog, products: [...products, master, slave, other] };
  const small = (o: Partial<CommercialOptionInput> = {}) => option({ panelCount: Math.ceil(10000 / panel.watts!), ...o });

  it('finds the slave with the same model code', async () => {
    const { findExtension } = await import('../shared/batteries');
    expect(findExtension(cat.products, master)?.sku).toBe('FOX-S');
    expect(findExtension(cat.products, slave)).toBeNull();
  });

  it('costs the first module at the master price and the rest at the slave price', () => {
    const up = (extraSku?: string) => priceCommercial(quote([small({ batteryUpgrade: { batterySku: 'FOX-M', batteryQty: 3, extraSku } })]), cat, settings).options[0].upgrade!;
    const one = priceCommercial(quote([small({ batteryUpgrade: { batterySku: 'FOX-M', batteryQty: 1 } })]), cat, settings).options[0].upgrade!;
    expect(up().extension?.sku).toBe('FOX-S');
    expect(up().cost - one.cost).toBe(2 * 900);
    expect(up('same').cost - one.cost).toBe(2 * 1127);
    expect(up().batteryKwh).toBe(12.57);
    const q = quote([small({ batteryUpgrade: { batterySku: 'FOX-M', batteryQty: 3 } })]);
    const d = commercialPdfData(q, priceCommercial(q, cat, settings), settings);
    expect(d.sections[0].scope.rows.battery[0]).toMatch(/EQ4800-M.* \+ 2 × .*EQ4800-S/);
  });

  it('does the same for the option’s own battery', () => {
    const r = priceCommercial(quote([small({ batterySku: 'FOX-M', batteryQty: 2 })]), cat, settings).options[0];
    expect(r.costLines.filter((l) => l.category === 'battery').map((l) => [l.sku, l.qty])).toEqual([['FOX-M', 1], ['FOX-S', 1]]);
    expect(r.rows.find((x) => x.description.startsWith('Battery'))!.detail).toMatch(/Master.*\+ 1 × .*Slave/);
  });

  it('keeps the costing on one page with the optional battery and the estimate note', async () => {
    const q = quote([small({ batteryUpgrade: { batterySku: 'FOX-M', batteryQty: 3 } })], { estimate: true, discount: { type: 'percent', value: 5 }, vatRate: 0 });
    const data = commercialPdfData(q, priceCommercial(q, cat, settings), settings);
    const tpl = await PDFDocument.create();
    for (let i = 0; i < 11; i++) tpl.addPage([595.5, 842.25]);
    tpl.setSubject(TEMPLATE.id);
    const font = (w: string) => readFile(`node_modules/roboto-fontface/fonts/roboto/Roboto-${w}.woff`);
    const pdf = await PDFDocument.load(await buildQuotePdf(data, {
      template: await tpl.save(), regular: await font('Regular'), medium: await font('Medium'), bold: await font('Bold'),
    }));
    // cover, about, services, solar, scope, production, costing (one page), 2 notes pages, work
    expect(pdf.getPageCount()).toBe(10);
  });
});

describe('insurance-backed guarantee (domestic clients)', () => {
  it('follows the budget table: MAX(£110, 1.1%), over £50k price on application at 1.5%', async () => {
    const { ibgFor } = await import('../shared/commercial');
    expect(ibgFor(5000)).toEqual({ amount: 110, poa: false });
    expect(ibgFor(10000)).toEqual({ amount: 110, poa: false });
    expect(ibgFor(20000)).toEqual({ amount: 220, poa: false });
    expect(ibgFor(35000)).toEqual({ amount: 385, poa: false });
    expect(ibgFor(50000)).toEqual({ amount: 550, poa: false });
    expect(ibgFor(60000)).toEqual({ amount: 900, poa: true });
  });

  it('is off unless asked for', () => {
    const r = priceCommercial(quote([option()]), catalog, settings).options[0];
    expect(r.ibg).toBeNull();
    expect(r.rows.some((x) => x.ibg)).toBe(false);
  });

  it('adds a line at cost on each option, on the contract value incl. VAT, without cutting profit', () => {
    // No minimum-profit top-up here, so the price with and without the guarantee can be compared directly
    const noFloor: Settings = { ...settings, commercial: { ...cs, minProfit: 0, minProfitPct: 0 } };
    const plain = priceCommercial(quote([option(), option({ id: 'b', name: 'Option B', panelCount: 30 })], { vatRate: 0 }), catalog, noFloor);
    const r = priceCommercial(quote([option(), option({ id: 'b', name: 'Option B', panelCount: 30 })], { vatRate: 0, ibg: true }), catalog, noFloor);
    r.options.forEach((o, i) => {
      const before = plain.options[i];
      expect(o.ibg!.contractValue).toBe(before.net);
      expect(o.ibg!.amount).toBe(Math.round(Math.max(110, before.net * 0.011)));
      const row = o.rows.find((x) => x.ibg)!;
      expect(row.amount).toBe(o.ibg!.amount);
      expect(o.costLines.find((l) => l.key === 'ibg')!.cost).toBe(o.ibg!.amount);
      expect(o.net).toBe(before.net + o.ibg!.amount);
      expect(o.profit).toBeCloseTo(before.profit - (o.ibg!.amount * cs.contingencyPct) / 100, 1);
    });
    const vat = priceCommercial(quote([option()], { vatRate: 20, ibg: true }), catalog, settings).options[0];
    expect(vat.ibg!.contractValue).toBeCloseTo((vat.net - vat.ibg!.amount) * 1.2, 1);
  });

  it('includes a minimum-profit top-up in the contract value it covers', () => {
    const tight: Settings = { ...settings, commercial: { ...cs, minProfit: 20000 } };
    const o = priceCommercial(quote([option()], { vatRate: 0, ibg: true }), catalog, tight).options[0];
    expect(o.topUp).toBeGreaterThan(0);
    expect(o.ibg!.contractValue).toBeCloseTo(o.net - o.ibg!.amount, 2);
    expect(o.costLines.find((l) => l.key === 'ibg')!.cost).toBe(o.ibg!.amount);
  });

  it('flags contracts over £50k as price on application, and uses a cost entered for it', () => {
    const big = option({ panelCount: Math.ceil(45000 / panel.watts!), priceOverride: 60000 });
    const r = priceCommercial(quote([big], { vatRate: 0, ibg: true }), catalog, settings).options[0];
    expect(r.ibg!.poa).toBe(true);
    expect(r.ibg!.amount).toBe(Math.round(r.ibg!.contractValue * 0.015));
    expect(r.warnings.some((w) => /price on application/.test(w) && /provider/.test(w))).toBe(true);
    const quoted = priceCommercial(quote([{ ...big, costOverrides: { ibg: 640 } }], { vatRate: 0, ibg: true }), catalog, settings).options[0];
    expect(quoted.ibg!.amount).toBe(640);
    expect(quoted.rows.find((x) => x.ibg)!.amount).toBe(640);
  });

  it('keeps the guarantee at cost inside a typed-in final price', () => {
    const r = priceCommercial(quote([option({ priceOverride: 30000 })], { vatRate: 0, ibg: true }), catalog, settings).options[0];
    expect(r.net).toBe(30000);
    expect(r.ibg!.amount).toBe(330);
    expect(r.rows.find((x) => x.ibg)!.amount).toBe(330);
  });
});

describe('a discount for each option', () => {
  it('uses the quote discount unless an option has its own', () => {
    const q = quote([option(), option({ id: 'b', name: 'Option B', discount: { type: 'amount', value: 1000 } }), option({ id: 'c', name: 'Option C' })],
      { discount: { type: 'percent', value: 5 } });
    const r = priceCommercial(q, catalog, settings);
    const [a, b, c] = r.options;
    expect(a.discount).toBeCloseTo(a.subtotal * 0.05, 1);
    expect(c.discount).toBeCloseTo(c.subtotal * 0.05, 1);
    expect(b.discount).toBe(1000);
    expect(b.net).toBeCloseTo(b.subtotal - 1000, 2);
  });
});

describe('AC works by others', () => {
  it('takes the AC works cost off the price and out of our costs, and says so on the quote', () => {
    // No minimum-profit top-up, so only the AC works make the difference
    const st = { ...settings, commercial: { ...cs, minProfit: 0, minProfitPct: 0 } } as Settings;
    const on = priceCommercial(quote([option()]), catalog, st).options[0];
    const offQ = quote([option()], { acWorks: false });
    const off = priceCommercial(offQ, catalog, st).options[0];
    const ac = acWorksFor(on.kWp, cs).reduce((t, c) => t + c.cost, 0);
    expect(ac).toBeGreaterThan(0);
    const solar = (r: typeof on) => r.rows.find((x) => x.description.startsWith('Solar PV'))!.amount;
    expect(solar(on) - solar(off)).toBeCloseTo(ac, 0);
    expect(off.costLines.some((l) => /AC electrical/.test(l.description))).toBe(false);
    const pdf = commercialPdfData(offQ, priceCommercial(offQ, catalog, settings), settings);
    expect(JSON.stringify(pdf)).toMatch(/AC works by others/);
  });
});
