import { describe, expect, it } from 'vitest';
import catalogProducts from '../data/sample-catalog.json';
import settingsJson from '../data/settings.json';
import { batterySizes, priceResidential, solarPrice, systemBatteries, withRoofDefaults, type ResidentialInput } from '../shared/residential';
import { residentialPdfData, residentialTextSummary } from '../shared/quoteDocs';
import { inverterFits } from '../shared/pricing';
import type { Catalog, Product, Settings } from '../shared/types';

const settings = settingsJson as unknown as Settings;
const s = settings.residential;
const products = (catalogProducts as Omit<Product, 'supplier'>[]).map((p) => ({ ...p, supplier: 'test' })) as Product[];
const catalog: Catalog = { source: 'test', live: true, fetchedAt: '', products };

describe('solarPrice matches the residential spreadsheet', () => {
  it('pitched roof guide prices', () => {
    const expected: [number, number][] = [
      [2, 5895], [2.5, 6095], [3, 6395], [3.5, 6695], [4, 6895], [4.5, 7195], [5, 7495],
      [6, 8195], [7, 8795], [8, 9395], [9, 10095], [10, 10695],
    ];
    for (const [kWp, price] of expected) expect(solarPrice(kWp, 'pitched', s)).toBe(price);
  });

  it('flat roof adds 10% before rounding (as the enquiry sheet does)', () => {
    expect(solarPrice(5.5, 'flat', s)).toBe(8595);
    expect(solarPrice(3.24, 'flat', s)).toBe(7195);
    expect(solarPrice(5.4, 'flat', s)).toBe(8595);
    expect(solarPrice(8.1, 'flat', s)).toBe(10495);
  });

  it('extends beyond 6 kWp at £625 per kWp', () => {
    expect(solarPrice(44, 'pitched', s)).toBe(31895);
  });
});

const input = (o: Partial<ResidentialInput> = {}): ResidentialInput => ({
  client: { name: '', address: '', phone: '', email: '' }, reference: '',
  panelSku: 'PNL-HX450', panelCount: 8, roof: 'pitched', systemTypeId: 'standard',
  batteryKwh: 0, scaffoldNeeded: true, extras: [], discount: { type: 'percent', value: 0 }, vatRate: 0, ...o,
});

describe('priceResidential', () => {
  it('prices solar from panels × watts', () => {
    const r = priceResidential(input(), catalog, settings); // 8 × 450 W = 3.6 kWp
    expect(r.kWp).toBe(3.6);
    expect(r.lines[0].amount).toBe(solarPrice(3.6, 'pitched', s));
    expect(r.net).toBe(r.lines[0].amount);
  });

  it('adds the battery at £1,500 per 5 kWh into the solar line, listed underneath without a price', () => {
    const r = priceResidential(input({ batteryKwh: 10 }), catalog, settings);
    const plain = priceResidential(input(), catalog, settings);
    expect(r.lines[0].amount).toBe(plain.lines[0].amount + 3000);
    expect(r.lines[1]).toMatchObject({ description: '10 kWh battery storage', amount: 0, included: true });
    expect(r.net).toBe(plain.net + 3000);
  });

  it('extras: own priced line or included in the solar line, with our cost in the internal cost', () => {
    const plain = priceResidential(input(), catalog, settings);
    const r = priceResidential(input({ extras: [
      { id: 'a', description: 'Bird protection', price: 400, cost: 150 },
      { id: 'b', description: 'EPS / backup', price: 600, cost: 350, included: true },
    ] }), catalog, settings);
    expect(r.lines[0].amount).toBe(plain.lines[0].amount + 600);
    expect(r.lines.find((l) => l.description === 'EPS / backup')).toMatchObject({ amount: 0, included: true });
    expect(r.lines.find((l) => l.description === 'Bird protection')).toMatchObject({ amount: 400 });
    expect(r.net).toBe(plain.net + 1000);
    expect(r.cost!.total).toBe(plain.cost!.total + 500);
    expect(r.cost!.breakdown.find((l) => l.key === 'extra:b')?.amount).toBe(350);
    expect(r.warnings.some((w) => /no cost/.test(w))).toBe(false);
    const noCost = priceResidential(input({ extras: [{ id: 'a', description: 'Bird protection', price: 400 }] }), catalog, settings);
    expect(noCost.warnings.some((w) => /no cost entered/.test(w))).toBe(true);
  });

  it('takes scaffolding off the solar price when not needed, without a line for the client', () => {
    const r = priceResidential(input({ scaffoldNeeded: false }), catalog, settings);
    const full = priceResidential(input(), catalog, settings);
    expect(r.lines.some((l) => /scaffold/i.test(l.description))).toBe(false);
    expect(r.lines).toHaveLength(full.lines.length);
    expect(r.lines[0].amount).toBe(full.lines[0].amount - s.scaffoldDeduction);
    expect(r.net).toBe(full.net - s.scaffoldDeduction);
  });

  it('adds extras at selling price, then discount and VAT', () => {
    const r = priceResidential(input({
      extras: [{ id: 'x', description: 'Nicholson Rooftrak fixings', price: 1600 }],
      discount: { type: 'amount', value: 500 }, vatRate: 20,
    }), catalog, settings);
    const solar = solarPrice(3.6, 'pitched', s);
    expect(r.subtotal).toBe(solar + 1600);
    expect(r.net).toBe(solar + 1100);
    expect(r.gross).toBeCloseTo((solar + 1100) * 1.2, 2);
  });

  it('applies the Sigenergy uplift and warns while unconfirmed', () => {
    const std = priceResidential(input({ batteryKwh: 10 }), catalog, settings);
    const sig = priceResidential(input({ batteryKwh: 10, systemTypeId: 'sigenergy' }), catalog, settings);
    expect(sig.net).toBeGreaterThan(std.net);
    expect(sig.warnings.some((w) => w.includes('placeholders'))).toBe(true);
  });

  it('splits the payment schedule 20/50/25/5', () => {
    const r = priceResidential(input(), catalog, settings);
    expect(r.payments.map((p) => p.pct)).toEqual([20, 50, 25, 5]);
    expect(r.payments.reduce((t, p) => t + p.amount, 0)).toBeCloseTo(r.gross, 2);
  });

  it('estimates cost and margin internally', () => {
    const r = priceResidential(input(), catalog, settings);
    expect(r.cost?.total).toBeGreaterThan(0);
    expect(r.margin).toBeCloseTo(r.net - r.cost!.total, 2);
  });

  it('never prices fewer than 2 panels', () => {
    const one = priceResidential(input({ panelCount: 1 }), catalog, settings);
    const two = priceResidential(input({ panelCount: 2 }), catalog, settings);
    expect(one.kWp).toBe(two.kWp);
    expect(one.net).toBe(two.net);
    expect(one.warnings.some((w) => w.includes('Minimum 2 panels'))).toBe(true);
  });

  it('warns outside the 2–10 kWp range', () => {
    const r = priceResidential(input({ panelCount: 30 }), catalog, settings);
    expect(r.warnings.some((w) => w.includes('outside'))).toBe(true);
  });
});

describe('residential cost overrides', () => {
  it('itemises the cost and lets a line be overridden', () => {
    const r0 = priceResidential(input(), catalog, settings);
    const labour = r0.cost!.breakdown.find((l) => l.key === 'labour')!;
    const r = priceResidential(input({ costOverrides: { labour: 1500 } }), catalog, settings);
    expect(r.cost!.breakdown.find((l) => l.key === 'labour')!.amount).toBe(1500);
    expect(r.cost!.total).toBeCloseTo(r0.cost!.total + 1500 - labour.amount, 2);
    expect(r.net).toBe(r0.net);
  });
});

describe('residential solar with EV charging', () => {
  it('adds the charger at 20% VAT while the solar stays at 0%', () => {
    const r0 = priceResidential(input(), catalog, settings);
    const r = priceResidential(input({ ev: { pricing: 'standard', mode: 'included', chargerId: 'nexblue-7', qty: 1, lines: [] } }), catalog, settings);
    expect(r.net).toBe(r0.net + 920);
    expect(r.vat).toBeCloseTo(184, 2);
    expect(r.gross).toBeCloseTo(r0.gross + 920 * 1.2, 2);
    expect(r.cost!.breakdown.some((l) => l.key === 'ev:charger')).toBe(true);
  });
});

describe('residential final price', () => {
  it('scales the lines to the price typed in, keeping EV VAT separate', () => {
    const r = priceResidential(input({ priceOverride: 9000, discount: { type: 'amount', value: 500 }, ev: { pricing: 'standard', mode: 'included', chargerId: 'easee-7', qty: 1, lines: [] } }), catalog, settings);
    expect(r.net).toBe(9000);
    expect(r.discount).toBe(0);
    expect(r.lines.reduce((t, l) => t + l.amount, 0)).toBeCloseTo(9000, 2);
    const evLine = r.lines.find((l) => l.ev)!;
    expect(r.vat).toBeCloseTo(evLine.amount * 0.2, 2);
  });
});

describe('battery options', () => {
  it('matches a hybrid inverter to each battery, sized to the storage', () => {
    const r = priceResidential(input({ batteryKwh: 5, batteryOptions: [{ id: 'b', batteryKwh: 10 }, { id: 'c', batteryKwh: 20 }] }), catalog, settings);
    expect(r.inverter?.hybrid).toBe(true);
    expect(r.inverter?.acKw).toBe(3.6);
    expect(r.options.map((o) => o.inverter?.acKw)).toEqual([5, 5]); // 20 kWh wants 10 kW: the largest that fits is used
    expect(r.mainName).toBe('Option A – 5 kWh battery');
    expect(r.options.map((o) => o.name)).toEqual(['Option A – 10 kWh battery', 'Option A – 20 kWh battery']);
    // The hybrid is costed in the inverter line, so the flat hybrid allowance isn't added as well
    expect(r.cost!.breakdown.find((l) => l.key === 'battery-package')!.description).not.toMatch(/hybrid/);
  });

  it('prices each option on the same panels, with only the battery changing', () => {
    const r = priceResidential(input({ batteryOptions: [{ id: 'b', name: 'Big battery', batteryKwh: 10 }] }), catalog, settings);
    const o = r.options[0];
    expect(o.name).toBe('Big battery');
    // The battery is in the solar line, so only that line changes
    expect(o.lines[0].amount - r.lines[0].amount).toBe(3000);
    expect(o.lines[1]).toMatchObject({ description: '10 kWh battery storage', included: true });
    expect(o.net - r.net).toBe(3000);
    expect(r.inverter).toBeNull();
    expect(o.inverter?.acKw).toBe(5);
  });

  it('gives each option its own scope and costing in the PDF, with one layout and generation page', () => {
    const q = input({ client: { name: 'A', address: '1 Road', phone: '', email: '' }, batteryKwh: 5, batteryOptions: [{ id: 'b', batteryKwh: 10 }] });
    const d = residentialPdfData(q, priceResidential(q, catalog, settings), settings, catalog);
    expect(d.sections.map((x) => x.title)).toEqual(['Option A – 5 kWh battery', 'Option A – 10 kWh battery']);
    expect(d.sections[1].production).toBeUndefined();
    expect(d.sections[1].scope.rows.battery[1]).toBe('10.0 kWh capacity');
    expect(d.sections[1].scope.rows.inverter[1]).toMatch(/5.0 kW hybrid/);
    expect(d.comparison!.columns).toEqual(['Option A – 5 kWh battery', 'Option A – 10 kWh battery']);
  });
});

describe('panel arrangement options', () => {
  const img = (n: number) => ({ bytes: new Uint8Array([n]), type: 'png' as const });

  it('prices an option with more panels facing another way on its own panels', () => {
    const q = input({ orientation: 'S', batteryOptions: [{ id: 'b', batteryKwh: 0, panelCount: 12, orientation: 'E_W' }] });
    const r = priceResidential(q, catalog, settings);
    const o = r.options[0];
    expect(o.ownPanels).toBe(true);
    expect(o.panelCount).toBe(12);
    expect(o.kWp).toBe(5.4);
    expect(o.lines[0].description).toMatch(/12 × 450W/);
    expect(o.net).toBeGreaterThan(r.net);
    expect(o.annualKwh).toBe(Math.round(5.4 * settings.specificYield.E_W));
    expect(o.cost!.total).toBeGreaterThan(r.cost!.total);
  });

  it('keeps the main panels for a battery-only option', () => {
    const r = priceResidential(input({ panelCount: 10, batteryOptions: [{ id: 'b', batteryKwh: 10 }] }), catalog, settings);
    expect(r.options[0]).toMatchObject({ ownPanels: false, panelCount: 10, panelSku: 'PNL-HX450' });
  });

  it('groups options as Option A and its batteries, then Option B and its batteries, like commercial', () => {
    const q = input({ client: { name: 'A', address: '1 Road', phone: '', email: '' }, batteryKwh: 0,
      batteryOptions: [{ id: 'a2', batteryKwh: 10 }],
      arrangements: [{ id: 'B', panelCount: 14, orientation: 'E_W', batteryKwh: 5, batteryOptions: [{ id: 'b2', batteryKwh: 15 }] }] });
    const r = priceResidential(q, catalog, settings);
    expect([r.mainName, ...r.options.map((o) => o.name)]).toEqual([
      'Option A – no battery', 'Option A – 10 kWh battery', 'Option B – 5 kWh battery', 'Option B – 15 kWh battery',
    ]);
    expect(r.options.map((o) => [o.group, o.first, o.panelCount])).toEqual([['main', false, 8], ['B', true, 14], ['B', false, 14]]);
    const d = residentialPdfData(q, r, settings, catalog, { layout: img(1), B: img(2) });
    const [a, a2, b, b2] = d.sections;
    expect(a.layout!.image.bytes[0]).toBe(1);
    expect(a.production).toBeDefined();
    // Battery options share their arrangement's layout and generation pages
    expect(a2.layout).toBeUndefined();
    expect(a2.production).toBeUndefined();
    expect(b.layout!.image.bytes[0]).toBe(2);
    expect(b.layout!.line2).toMatch(/^14 × 450 W panels \| 6\.30 kWp/);
    expect(b.scope.rows.modules[0]).toMatch(/^14 ×/);
    expect(b.scope.rows.roof[0]).toMatch(/east \/ west/i);
    expect(b.production).toBeDefined();
    expect(b2.layout).toBeUndefined();
    expect(b2.scope.rows.battery[1]).toBe('15.0 kWh capacity');
    const panels = d.comparison!.rows.find((x) => x.label === 'Panels')!;
    expect(panels.values).toEqual(['8 × 450W', '8 × 450W', '14 × 450W', '14 × 450W']);
  });

  it('prices an AND option as the extra panels on top of Option A', () => {
    const q = input({ client: { name: 'A', address: '1 Road', phone: '', email: '' }, panelCount: 8, orientation: 'S', batteryKwh: 5,
      batteryOptions: [{ id: 'a2', batteryKwh: 10 }],
      arrangements: [{ id: 'G', name: 'Garage roof', relation: 'addition', panelCount: 4, orientation: 'W', batteryKwh: 0 }] });
    const r = priceResidential(q, catalog, settings);
    const both = priceResidential(input({ panelCount: 12, batteryKwh: 5, split: [{ orientation: 'S', panels: 8 }, { orientation: 'W', panels: 4 }] }), catalog, settings);
    const g = r.options.find((o) => o.id === 'G')!;
    expect(g).toMatchObject({ relation: 'addition', panelCount: 4, kWp: 1.8 });
    // 12 panels need a bigger hybrid than 8 (3.6 → 5 kW): the difference is charged as an inverter upgrade
    const up = Math.round((920 - 780) * (1 + settings.markup.inverter / 100) * 100) / 100;
    expect(g.gross).toBeCloseTo(both.gross - r.gross + up * (1 + q.vatRate / 100), 2);
    expect(g.gross).toBeGreaterThan(0);
    expect(g.lines).toEqual([
      expect.objectContaining({ description: expect.stringMatching(/^Additional 1\.8 kWp solar PV, 4 × 450W panels/) }),
      expect.objectContaining({ description: expect.stringMatching(/^Inverter upgrade to 5 kW /), amount: 0, included: true }),
    ]);
    expect(g.cost!.total).toBeCloseTo(both.cost!.total - r.cost!.total, 2);
    const d = residentialPdfData(q, r, settings, catalog);
    const sec = d.sections.find((x) => x.title === 'Garage roof (in addition)')!;
    expect(sec.scope.heading).toMatch(/^Garage roof \(in addition to Option A\): \+ 1\.80 kWp/);
    expect(sec.production).toBeUndefined();
    expect(d.comparison!.columns).toContain('Garage roof (in addition)');
    const totalWith = d.comparison!.rows.find((x) => x.label === 'Total with Garage roof, inc. VAT')!;
    expect(totalWith.values[0]).toBe(`£${Math.round(r.gross + g.gross).toLocaleString('en-GB')}`);
    expect(totalWith.values[2]).toBe('—');
    expect(residentialTextSummary(q, r, settings, catalog)).toContain('2 OPTIONS (the client chooses one), and 1 that can be added to Option A:');
  });

  it('moves an older option with its own panels into a panel arrangement', () => {
    const r = priceResidential(input({ batteryOptions: [{ id: 'x', batteryKwh: 5, panelCount: 12 }, { id: 'y', batteryKwh: 10 }] }), catalog, settings);
    expect(r.options.map((o) => [o.name, o.group])).toEqual([['Option A – 10 kWh battery', 'main'], ['Option B', 'x']]);
  });

  it('still takes a single layout image for the main option', () => {
    const q = input({ client: { name: 'A', address: '1 Road', phone: '', email: '' } });
    const d = residentialPdfData(q, priceResidential(q, catalog, settings), settings, catalog, img(7));
    expect(d.sections[0].layout!.image.bytes[0]).toBe(7);
  });
});

describe('residential text summary', () => {
  it('lists what is included and the price, without line prices', () => {
    const q = input({ client: { name: 'Jo Bloggs', address: '1 Road, London', phone: '', email: '' }, reference: 'Q-1', batteryKwh: 5,
      extras: [{ id: 'e', description: 'Bird protection', price: 0, included: true }] });
    const r = priceResidential(q, catalog, settings);
    const t = residentialTextSummary(q, r, settings, catalog);
    expect(t).toMatch(/^RESIDENTIAL SOLAR PV PROPOSAL – 1 Road, London/);
    expect(t).toContain('Client: Jo Bloggs');
    expect(t).toContain('Reference: Q-1');
    expect(t).toContain('- 5 kWh battery storage');
    expect(t).toContain('- Bird protection');
    expect(t).toContain(`Total inc. VAT: £${r.gross.toLocaleString('en-GB', { minimumFractionDigits: 2 })}`);
    expect(t).toMatch(/Estimated saving £[\d,]+ a year/);
    // Only totals carry prices: the solar line's own price isn't listed
    expect(t.split('\n').filter((l) => l.startsWith('- ') && /£/.test(l))).toEqual([expect.stringMatching(/Estimated saving/)]);
    expect(t).not.toMatch(/margin|cost/i);
  });

  it('summarises each option and its total', () => {
    const q = input({ arrangements: [{ id: 'b', batteryKwh: 10, panelCount: 12 }] });
    const r = priceResidential(q, catalog, settings);
    const t = residentialTextSummary(q, r, settings, catalog);
    expect(t).toContain('2 OPTIONS (the client chooses one):');
    expect(t).toMatch(/- Option A: 3\.60 kWp Solar PV system, £[\d,.]+ inc\. VAT/);
    expect(t).toMatch(/- Option B: 5\.40 kWp Solar PV \+ 10 kWh battery, £[\d,.]+ inc\. VAT/);
    expect(t).toContain('Option B: 5.40 kWp Solar PV + 10 kWh battery\n=====');
    expect(t.match(/Total inc\. VAT/g)).toHaveLength(2);
  });
});

describe('choosing the inverter', () => {
  const inverters = products.filter((p) => p.category === 'inverter' && (p.phase ?? 1) === 1);

  it('uses the chosen inverter in the cost and on the quote, and matches battery options automatically', () => {
    const inv = inverters.find((p) => p.hybrid && (p.acKw ?? 0) >= 5)!;
    const q = input({ batteryKwh: 5, inverterSku: inv.sku, batteryOptions: [{ id: 'b', batteryKwh: 10 }] });
    const r = priceResidential(q, catalog, settings);
    expect(r.inverter?.sku).toBe(inv.sku);
    expect(r.inverterChosen).toBe(true);
    expect(r.cost!.breakdown.some((l) => l.description.includes(inv.name))).toBe(true);
    expect(r.options[0].inverterChosen).toBe(false);
    const d = residentialPdfData(q, r, settings, catalog);
    expect(d.sections[0].scope.rows.inverter[1]).not.toMatch(/matched to the battery/);
  });

  it('warns when the chosen inverter does not suit a battery or the array', () => {
    const plain = inverters.find((p) => !p.hybrid)!;
    const r = priceResidential(input({ batteryKwh: 5, inverterSku: plain.sku }), catalog, settings);
    expect(r.warnings.join(' ')).toMatch(/not a hybrid/);
    expect(r.cost!.breakdown.find((l) => l.key === 'battery-package')!.description).toMatch(/hybrid inverter extra/);
    const tiny = [...inverters].sort((a, b) => (a.acKw ?? 0) - (b.acKw ?? 0))[0];
    expect(priceResidential(input({ panelCount: 30, inverterSku: tiny.sku }), catalog, settings).warnings.join(' ')).toMatch(/not sized for/);
  });
});

describe('inverters for each option', () => {
  const products = catalog.products;
  const inverters = products.filter((p) => p.category === 'inverter' && (p.phase ?? 1) === 1).sort((a, b) => (a.acKw ?? 0) - (b.acKw ?? 0) || a.costPrice - b.costPrice);

  it('uses the inverter chosen for Option B and for a battery option', () => {
    const big = inverters.filter((p) => p.hybrid).at(-1)!;
    const other = inverters.filter((p) => p.hybrid).at(-2)!;
    const r = priceResidential(input({
      batteryKwh: 5, batteryOptions: [{ id: 'a10', batteryKwh: 10, inverterSku: other.sku }],
      arrangements: [{ id: 'B', panelCount: 14, batteryKwh: 5, inverterSku: big.sku, batteryOptions: [{ id: 'b10', batteryKwh: 10 }] }],
    }), catalog, settings);
    const by = (id: string) => r.options.find((o) => o.id === id)!;
    expect(by('a10').inverter?.sku).toBe(other.sku);
    expect(by('a10').inverterChosen).toBe(true);
    expect(by('B').inverter?.sku).toBe(big.sku);
    expect(by('B').inverterChosen).toBe(true);
    expect(by('b10').inverterChosen).toBe(false);
  });

  it('charges an AND addition for the bigger inverter its extra panels need', () => {
    const small = inverters[0];
    const watts = products.find((p) => p.sku === input({}).panelSku!)!.watts!;
    // Option A as big as the smallest inverter takes; the extra panels need a bigger one
    let n = 2;
    while (inverterFits(small, ((n + 1) * watts) / 1000, 'S', settings)) n++;
    const q = input({ panelCount: n, inverterSku: small.sku, arrangements: [{ id: 'G', relation: 'addition', panelCount: 3, batteryKwh: 0 }] });
    const r = priceResidential(q, catalog, settings);
    const g = r.options[0];
    expect(g.inverter).not.toBeNull();
    expect(g.inverter!.sku).not.toBe(small.sku);
    // The upgrade is listed as included: its price is in the addition's line, not shown on its own
    expect(g.lines.find((l) => /^Inverter upgrade/.test(l.description))).toMatchObject({ amount: 0, included: true });
    const up = { amount: Math.round((g.inverter!.costPrice - small.costPrice) * (1 + settings.markup.inverter / 100) * 100) / 100 };
    expect(g.lines[0].amount).toBe(g.subtotal);
    expect(g.cost!.breakdown.find((l) => l.key === 'addition-inverter')!.amount).toBe(Math.round((g.inverter!.costPrice - small.costPrice) * 100) / 100);
    expect(g.warnings.join(' ')).toMatch(/too small with the extra panels/);
    // Without the upgrade, the addition costs less
    const noUp = priceResidential({ ...q, arrangements: [{ id: 'G', relation: 'addition', panelCount: 3, batteryKwh: 0, inverterSku: small.sku }] }, catalog, settings).options[0];
    expect(noUp.lines.some((l) => /^Inverter upgrade/.test(l.description))).toBe(false);
    expect(g.subtotal - noUp.subtotal).toBeCloseTo(up.amount, 1);
    // The PDF says the inverter is upgraded for the addition
    const d = residentialPdfData(q, r, settings, catalog);
    expect(d.sections.find((x) => /in addition/.test(x.title ?? ""))!.scope.rows.inverter[0]).toMatch(/^Upgraded to /);
  });

  it('keeps Option A\'s inverter for a small addition that still fits', () => {
    const big = inverters.at(-1)!;
    const r = priceResidential(input({ panelCount: 8, inverterSku: big.sku, arrangements: [{ id: 'G', relation: 'addition', panelCount: 2, batteryKwh: 0 }] }), catalog, settings);
    expect(r.options[0].lines).toHaveLength(1);
    expect(r.options[0].inverter).toBeNull();
  });
});

describe('a discount for each option', () => {
  it('gives battery options, other arrangements and additions their own discount', () => {
    const q = input({ panelCount: 10, batteryKwh: 5, discount: { type: 'percent', value: 10 },
      batteryOptions: [{ id: 'a10', batteryKwh: 10, discount: { type: 'amount', value: 500 } }, { id: 'a0', batteryKwh: 0 }],
      arrangements: [
        { id: 'B', panelCount: 14, batteryKwh: 5, discount: { type: 'percent', value: 0 }, batteryOptions: [{ id: 'b10', batteryKwh: 10, discount: { type: 'percent', value: 15 } }] },
        { id: 'G', relation: 'addition', panelCount: 4, batteryKwh: 0, discount: { type: 'amount', value: 100 } },
      ] });
    const r = priceResidential(q, catalog, settings);
    const by = (id: string) => r.options.find((o) => o.id === id)!;
    expect(r.discount).toBeCloseTo(r.subtotal * 0.1, 1);
    expect(by('a10').discount).toBe(500);
    expect(by('a0').discount).toBeCloseTo(by('a0').subtotal * 0.1, 1);
    expect(by('B').discount).toBe(0);
    expect(by('b10').discount).toBeCloseTo(by('b10').subtotal * 0.15, 1);
    const g = by('G');
    expect(g.discount).toBe(100);
    expect(g.net).toBeCloseTo(g.subtotal - 100, 2);
    expect(g.gross).toBeCloseTo(g.net * (1 + q.vatRate / 100), 2);
  });
});

describe('a final price for each option', () => {
  it('prices battery options, other arrangements and additions at the price typed in', () => {
    const q = input({ panelCount: 10, batteryKwh: 0, priceOverride: 6000,
      batteryOptions: [{ id: 'a5', batteryKwh: 5, priceOverride: 9000 }, { id: 'a10', batteryKwh: 10 }],
      arrangements: [
        { id: 'B', panelCount: 14, batteryKwh: 0, priceOverride: 7500, batteryOptions: [{ id: 'b5', batteryKwh: 5, priceOverride: 10500 }] },
        { id: 'G', relation: 'addition', panelCount: 4, batteryKwh: 0, priceOverride: 1200 },
      ] });
    const r = priceResidential(q, catalog, settings);
    const by = (id: string) => r.options.find((o) => o.id === id)!;
    expect(r.net).toBeCloseTo(6000, 2);
    expect(by('a5').net).toBeCloseTo(9000, 2);
    expect(by('a5').discount).toBe(0);
    expect(by('a10').net).not.toBeCloseTo(9000, 0);
    expect(by('B').net).toBeCloseTo(7500, 2);
    expect(by('b5').net).toBeCloseTo(10500, 2);
    const g = by('G');
    expect(g.net).toBeCloseTo(1200, 2);
    expect(g.lines[0].amount).toBeCloseTo(1200, 2);
    expect(g.gross).toBeCloseTo(1200 * (1 + q.vatRate / 100), 2);
  });
});

describe('a price and a discount together', () => {
  it('takes the discount off a price typed in (higher than calculated), for Option A and each option', () => {
    const calc = priceResidential(input({ panelCount: 10, batteryKwh: 0 }), catalog, settings);
    const up = Math.round(calc.subtotal + 1000);
    const q = input({ panelCount: 10, batteryKwh: 0, priceOverride: up, discount: { type: 'percent', value: 10 }, discountAfterPrice: true,
      batteryOptions: [{ id: 'a5', batteryKwh: 5, priceOverride: 9000, discount: { type: 'amount', value: 500 } }, { id: 'a10', batteryKwh: 10, priceOverride: 12000 }],
      arrangements: [
        { id: 'G', relation: 'addition', panelCount: 4, batteryKwh: 0, priceOverride: 1200 },
        { id: 'H', relation: 'addition', panelCount: 6, batteryKwh: 0, priceOverride: 2000, discount: { type: 'amount', value: 200 } },
      ] });
    const r = priceResidential(q, catalog, settings);
    const by = (id: string) => r.options.find((o) => o.id === id)!;
    expect(r.subtotal).toBeCloseTo(up, 2);
    expect(r.discount).toBeCloseTo(up * 0.1, 2);
    expect(r.net).toBeCloseTo(up * 0.9, 2);
    expect(by('a5').subtotal).toBeCloseTo(9000, 2);
    expect(by('a5').net).toBeCloseTo(8500, 2);
    expect(by('a10').net).toBeCloseTo(10800, 2); // the quote's 10%
    expect(by('G').subtotal).toBeCloseTo(1200, 2);
    expect(by('G').net).toBeCloseTo(1080, 2);
    expect(by('H').net).toBeCloseTo(1800, 2);
    expect(by('H').gross).toBeCloseTo(1800 * (1 + q.vatRate / 100), 2);
  });
  it('gives the discount percentage for the costing, only when the discount is a percentage', () => {
    const q = input({ panelCount: 10, batteryKwh: 0, discount: { type: 'percent', value: 12.5 },
      batteryOptions: [{ id: 'a5', batteryKwh: 5, discount: { type: 'amount', value: 300 } }, { id: 'a10', batteryKwh: 10 }],
      arrangements: [{ id: 'G', relation: 'addition', panelCount: 4, batteryKwh: 0, discount: { type: 'percent', value: 5 } }] });
    const r = priceResidential(q, catalog, settings);
    const by = (id: string) => r.options.find((o) => o.id === id)!;
    expect(r.discountPct).toBe(12.5);
    expect(by('a5').discountPct).toBeNull();
    expect(by('a10').discountPct).toBe(12.5);
    expect(by('G').discountPct).toBe(5);
    expect(priceResidential(input({ panelCount: 10, discount: { type: 'amount', value: 100 } }), catalog, settings).discountPct).toBeNull();
    expect(priceResidential(input({ panelCount: 10 }), catalog, settings).discountPct).toBeNull();
  });
  it('passes the percentage to every costing page of the PDF', () => {
    const q = input({ panelCount: 10, batteryKwh: 0, discount: { type: 'percent', value: 10 },
      batteryOptions: [{ id: 'a5', batteryKwh: 5, discount: { type: 'amount', value: 300 } }] });
    const data = residentialPdfData(q, priceResidential(q, catalog, settings), settings, catalog);
    expect(data.sections.map((x) => x.discountPct ?? null)).toEqual([10, null]);
  });
  it('keeps older quotes (no discountAfterPrice) at the price typed in, ignoring the discount', () => {
    const r = priceResidential(input({ panelCount: 10, priceOverride: 7000, discount: { type: 'percent', value: 10 } }), catalog, settings);
    expect(r.net).toBeCloseTo(7000, 2);
    expect(r.discount).toBe(0);
  });
});

describe('DC cable length', () => {
  it('costs the cable typed in, in whole reels, and adds reels over the standard to the price', () => {
    const base = priceResidential(input({ panelCount: 10 }), catalog, settings);
    const longer = priceResidential(input({ panelCount: 10, dcCableMetres: 250 }), catalog, settings);
    const cable = (r: typeof base) => r.cost!.breakdown.find((l) => l.key === 'dc-cable')!;
    expect(cable(longer).description).toBe('DC solar cable – 250 m, 3 × 100 m reels');
    const autoReels = Math.round(cable(base).amount / settings.electrical.dcCablePer100m);
    const extra = 3 - autoReels;
    expect(cable(longer).amount).toBe(3 * settings.electrical.dcCablePer100m);
    expect(longer.lines[0].amount - base.lines[0].amount).toBeCloseTo(extra * settings.electrical.dcCablePer100m * (1 + settings.markup.electrical / 100), 2);
    // Less than the standard: costed as typed, price unchanged
    const shorter = priceResidential(input({ panelCount: 20, dcCableMetres: 80 }), catalog, settings);
    expect(cable(shorter).description).toBe('DC solar cable – 80 m, 1 × 100 m reel');
    expect(shorter.lines[0].amount).toBe(priceResidential(input({ panelCount: 20 }), catalog, settings).lines[0].amount);
  });
});

describe('mixed pitched and flat roofs', () => {
  it('puts the flat-roof uplift on the flat share and mounts each part on its own roof', () => {
    const pitched = priceResidential(input({ panelCount: 12, roof: 'pitched' }), catalog, settings);
    const flat = priceResidential(input({ panelCount: 12, roof: 'flat' }), catalog, settings);
    const r = priceResidential(input({ panelCount: 12, roof: 'mixed', flatPanels: 4, flatOrientation: 'E_W' }), catalog, settings);
    expect(r.lines[0].amount).toBeGreaterThan(pitched.lines[0].amount);
    expect(r.lines[0].amount).toBeLessThan(flat.lines[0].amount);
    expect(r.lines[0].description).toMatch(/pitched and flat roofs \(4 panels on the flat roof\)/);
    const mounting = r.cost!.breakdown.filter((l) => /\((pitched|flat) roof\)$/.test(l.description));
    expect(mounting.some((l) => /pitched roof\)$/.test(l.description))).toBe(true);
    expect(mounting.some((l) => /^Flat-roof east\/west/.test(l.description) && l.key!.startsWith('flat:'))).toBe(true);
    // Keys stay unique, so each cost can be changed on its own
    const keys = r.cost!.breakdown.map((l) => l.key);
    expect(new Set(keys).size).toBe(keys.length);
    // Generation: 8 facing south and 4 east/west
    expect(r.annualKwh).toBe(Math.round(r.kWp * Math.round((8 * settings.specificYield.S + 4 * settings.specificYield.E_W) / 12)));
    const d = residentialPdfData(input({ panelCount: 12, roof: 'mixed', flatPanels: 4 }), r, settings, catalog);
    expect(d.sections[0].scope.rows.roof[0]).toMatch(/^Pitched and flat roofs \(4 panels on the flat roof\)/);
    expect(d.sections[0].scope.rows.roof[1]).toMatch(/tile roof hooks; south-facing ballasted flat-roof frames/);
  });

  it('keeps bird protection for the pitched part', () => {
    const q = withRoofDefaults(input({ roof: 'mixed', flatPanels: 2, extras: [] }), settings.residential, () => 'x');
    expect(q.extras).toHaveLength(1);
  });
});

describe('residential savings', () => {
  it('works out savings and payback with the standard home figures', () => {
    const r = priceResidential(input(), catalog, settings);
    const sv = r.savings;
    expect(sv.selfConsumptionPct).toBe(40);
    expect(sv.usedKwh).toBe(Math.round(r.annualKwh * 0.4));
    expect(sv.annualSaving).toBeCloseTo(sv.usedKwh * 0.27 + sv.exportedKwh * 0.15, 0);
    expect(sv.paybackYears).toBeCloseTo(r.gross / sv.annualSaving, 1);
  });

  it('uses more at home with a bigger battery, up to the battery figure', () => {
    const none = priceResidential(input(), catalog, settings);
    const r = priceResidential(input({ batteryKwh: 5, batteryOptions: [{ id: 'b', batteryKwh: 20 }] }), catalog, settings);
    expect(r.savings.selfConsumptionPct).toBeGreaterThan(40);
    expect(r.savings.selfConsumptionPct).toBeLessThan(80);
    expect(r.options[0].savings.selfConsumptionPct).toBe(80);
    expect(r.options[0].savings.annualSaving).toBeGreaterThan(r.savings.annualSaving);
    expect(r.savings.annualSaving).toBeGreaterThan(none.savings.annualSaving);
  });

  it('takes the client rates, and caps the solar used at home by their usage', () => {
    const r = priceResidential(input({ importRate: 0.3, exportRate: 0.1, annualUsageKwh: 1200, selfConsumptionPct: 90 }), catalog, settings);
    expect(r.savings.usedKwh).toBeLessThanOrEqual(1200);
    expect(r.savings.bill!.before).toBe(360);
  });

  it('puts the savings on the generation page and in the options comparison', () => {
    const q = input({ batteryKwh: 5, batteryOptions: [{ id: 'b', batteryKwh: 10 }] });
    const d = residentialPdfData(q, priceResidential(q, catalog, settings), settings, catalog);
    const p = d.sections[0].production!;
    expect(p.stats!.map((x) => x.label)).toEqual(['Used at home', 'Exported', 'Estimated annual saving', 'Average monthly saving', 'Simple payback', 'Estimated 25-year saving']);
    expect(p.monthlyLabels).toHaveLength(12);
    expect(d.comparison!.rows.map((x) => x.label)).toContain('Simple payback');
  });
});

describe('bird protection on pitched roofs', () => {
  let n = 0;
  const id = () => `x${++n}`;
  const rs = settings.residential;

  it('is listed as included on a pitched roof, priced into the solar line', () => {
    const q = withRoofDefaults(input({ roof: 'pitched', extras: [] }), rs, id);
    expect(q.extras).toEqual([expect.objectContaining({ description: 'Bird protection', included: true, auto: true })]);
    const r = priceResidential(q, catalog, settings);
    expect(r.lines.find((l) => l.description === 'Bird protection')).toMatchObject({ amount: 0, included: true });
    // Nothing added to the price (its preset price is £0)
    expect(r.net).toBe(priceResidential(input({ roof: 'pitched', extras: [] }), catalog, settings).net);
  });

  it('is not added on a flat roof, and the automatic one goes when the roof changes to flat', () => {
    expect(withRoofDefaults(input({ roof: 'flat', extras: [] }), rs, id).extras).toEqual([]);
    const pitched = withRoofDefaults(input({ roof: 'pitched', extras: [] }), rs, id);
    expect(withRoofDefaults({ ...pitched, roof: 'flat' }, rs, id).extras).toEqual([]);
  });

  it('keeps one the team has changed or added themselves, and never adds a second', () => {
    const own = { id: 'b', description: 'Bird protection (mesh)', price: 350, cost: 150, included: false };
    expect(withRoofDefaults(input({ roof: 'pitched', extras: [own] }), rs, id).extras).toEqual([own]);
    expect(withRoofDefaults(input({ roof: 'flat', extras: [own] }), rs, id).extras).toEqual([own]);
  });
});

describe('Eleven Energy system', () => {
  const eleven = (sku: string, acKw: number, cost: number): Product => ({
    sku, category: 'inverter', brand: 'Eleven Energy', name: `North Sea ${acKw} kW Hybrid`, acKw, maxDcKw: acKw * 1.5, phase: 1, hybrid: true, costPrice: cost, supplier: 'test',
  } as Product);
  const bat = (sku: string, name: string, cost: number): Product => ({ sku, category: 'battery', brand: 'Eleven Energy', name, capacityKwh: 4.5, costPrice: cost, supplier: 'test' } as Product);
  const withEleven: Catalog = { ...catalog, products: [...products, eleven('EL-3.6', 3.6, 900), eleven('EL-5', 5, 1100), eleven('EL-6', 6, 1300),
    bat('VOLTA', 'Volta ELB-4.5 Sodium Ion Battery', 1000), bat('GALVANI', 'Galvani ELB-4.5-02 Stackable', 1200), bat('BRK', 'Volta 4.5 kWh Wall Mount Brackets', 50)] };
  const el = (o: Partial<ResidentialInput> = {}) => input({ systemTypeId: 'eleven', ...o });

  it('standard (Fox / SolaX / Growatt) stays first; Eleven Energy is a choice with 4.5 kWh modules', () => {
    expect(s.systemTypes.map((t) => t.id)).toEqual(['standard', 'eleven', 'sigenergy']);
    expect(s.systemTypes[0].label).toMatch(/Fox/);
    expect(batterySizes(s.systemTypes[1], 18)).toEqual([0, 4.5, 9, 13.5, 18]);
    expect(batterySizes(s.systemTypes[0], 20)).toEqual([0, 5, 10, 15, 20]);
  });

  it('standard does not prefer Eleven Energy', () => {
    const r = priceResidential(input({ batteryKwh: 10 }), withEleven, settings);
    expect(r.lines[1].description).toBe('10 kWh battery storage');
  });

  it('Eleven Energy: the right-sized Eleven hybrid, and the battery model in modules', () => {
    const r = priceResidential(el({ batteryKwh: 9 }), withEleven, settings);
    expect(r.inverter?.brand).toBe('Eleven Energy');
    expect(r.inverter?.acKw).toBe(5); // 9 kWh × 0.5 kW per kWh → at least 4.5 kW
    expect(r.lines[1].description).toBe('9 kWh Eleven Energy sodium-ion battery (2 × Eleven Energy Volta ELB-4.5 Sodium Ion Battery)');
    expect(r.cost!.breakdown.find((l) => l.key === 'battery-package')!.amount).toBe(2000 + settings.labour.batteryInstall);
    expect(systemBatteries(withEleven.products, s.systemTypes[1]).map((p) => p.sku)).toEqual(['VOLTA', 'GALVANI']); // not the brackets
  });

  it('Eleven Energy: another battery model can be chosen', () => {
    const r = priceResidential(el({ batteryKwh: 13.5, batterySku: 'GALVANI' }), withEleven, settings);
    expect(r.lines[1].description).toMatch(/3 × Eleven Energy Galvani/);
  });

  it('Eleven Energy: an inverter can still be chosen by hand', () => {
    const r = priceResidential(el({ batteryKwh: 9, inverterSku: 'EL-6' }), withEleven, settings);
    expect(r.inverter?.sku).toBe('EL-6');
  });

  it('Eleven Energy solar only gets the Eleven hybrid (battery-ready)', () => {
    const r = priceResidential(el(), withEleven, settings); // 3.6 kWp
    expect(r.inverter?.sku).toBe('EL-3.6');
    expect(residentialPdfData(el(), r, settings, withEleven).sections[0].scope.rows.inverter[1]).toMatch(/ready for a battery/);
  });

  it('warns when the battery is not a whole number of 4.5 kWh modules', () => {
    const r = priceResidential(el({ batteryKwh: 10 }), withEleven, settings);
    expect(r.warnings.join(' ')).toMatch(/4.5 kWh modules: 10 kWh .*try 9 kWh/);
  });
});

describe('Eleven Energy battery price', () => {
  it('is £250 per 5 kWh more than standard, with the same solar price', () => {
    const base = { client: { name: '', address: '', phone: '', email: '' }, reference: '', panelSku: 'PNL-HX450', panelCount: 12, roof: 'pitched' as const,
      batteryKwh: 9, scaffoldNeeded: true, extras: [], discount: { type: 'percent' as const, value: 0 }, vatRate: 0 };
    const std = priceResidential({ ...base, systemTypeId: 'standard' }, catalog, settings);
    const el = priceResidential({ ...base, systemTypeId: 'eleven' }, catalog, settings);
    expect(el.net - std.net).toBe(450); // 9 kWh × £250 / 5 kWh
    expect(el.warnings.join(' ')).not.toMatch(/placeholder/);
  });
});
