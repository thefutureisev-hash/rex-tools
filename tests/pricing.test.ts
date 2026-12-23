import { describe, expect, it } from 'vitest';
import catalogProducts from '../data/sample-catalog.json';
import settingsJson from '../data/settings.json';
import { arrayYield, labourFor, multiPlotDiscount, priceQuote, selectInverter, splitLabel } from '../shared/pricing';
import { developerPdfData, developerTextSummary, generationBasis } from '../shared/quoteDocs';
import type { Catalog, HouseTypeInput, Product, QuoteInput, Settings } from '../shared/types';

const settings = settingsJson as unknown as Settings;
/** The plain price formula: no volume discount and no per-unit minimum */
const plain: Settings = { ...settings, developerPricing: { ...settings.developerPricing, volumeDiscount: [], minUnitProfit: 0 } };
const products = (catalogProducts as Omit<Product, 'supplier'>[]).map((p) => ({ ...p, supplier: 'test' })) as Product[];
const catalog: Catalog = { source: 'test', live: true, fetchedAt: '', products };

const house = (o: Partial<HouseTypeInput> = {}): HouseTypeInput => ({
  id: 'h1', name: 'Type A', plots: 10, panelSku: 'PNL-HX430', panelCount: 8,
  roofType: 'pitched_slate', orientation: 'S', arrays: 1, phase: 1,
  batterySku: null, inverterSku: null, dcCableMetres: 20, scaffoldPerPlot: 0, ...o,
});

const quote = (houseTypes: HouseTypeInput[], o: Partial<QuoteInput> = {}): QuoteInput => ({
  projectType: 'developer',
  project: { clientName: '', siteName: '', siteAddress: '', reference: '' },
  houseTypes, extras: [], discount: { type: 'percent', value: 0 }, vatRate: 0, ...o,
});

describe('selectInverter', () => {
  it('picks the cheapest single-phase string inverter that fits', () => {
    // 8 × 430 W = 3.44 kWp → 3.0 kW × 1.3 = 3.9 ≥ 3.44
    const { inverter } = selectInverter(products, 3.44, 1, false, 'S', settings);
    expect(inverter?.sku).toBe('INV-VE3.0-1');
  });

  it('steps up when the array outgrows the smaller inverter', () => {
    const { inverter } = selectInverter(products, 5.16, 1, false, 'S', settings); // needs ≥ 3.97 kW AC
    expect(inverter?.sku).toBe('INV-VE5.0-1');
  });

  it('allows a higher DC:AC ratio for east/west arrays', () => {
    const { inverter } = selectInverter(products, 4.3, 1, false, 'E_W', settings); // 3.0 × 1.5 = 4.5
    expect(inverter?.sku).toBe('INV-VE3.0-1');
  });

  it('only uses hybrid inverters when a battery is fitted', () => {
    const { inverter } = selectInverter(products, 3.44, 1, true, 'S', settings);
    expect(inverter?.hybrid).toBe(true);
  });

  it('matches phase', () => {
    const { inverter } = selectInverter(products, 3.44, 3, false, 'S', settings);
    expect(inverter?.phase).toBe(3);
  });

  it('returns null when nothing fits', () => {
    const { inverter } = selectInverter(products, 30, 1, false, 'S', settings);
    expect(inverter).toBeNull();
  });
});

describe('priceQuote', () => {
  it('prices a plot and multiplies by plots', () => {
    const r = priceQuote(quote([house()]), catalog, settings);
    const h = r.houseTypes[0];
    expect(h.kWp).toBe(3.44);
    // 10 plots → automatic multi-plot labour discount
    const pct = multiPlotDiscount(10, settings);
    expect(r.totals.labourDiscountPct).toBe(pct);
    const expected =
      8 * 78 + 395 // panels + inverter (sample catalogue)
      + 8 * settings.mounting.pitched_slate.perPanel
      + settings.electrical.dcCablePer100m + settings.electrical.fixedPerPlot
      + labourFor(8, 'pitched_tile', settings) * (1 - pct / 100);
    expect(h.costPerPlot).toBeCloseTo(expected, 1);
    expect(h.costTotal).toBeCloseTo(h.costPerPlot * 10, 2);
    expect(r.totals.cost).toBe(h.costTotal);
    expect(r.totals.plots).toBe(10);
  });

  it('sells the solar system at £perUnit + £perPanel × panels', () => {
    const { perUnit, perPanel } = settings.developerPricing;
    for (const n of [2, 4, 7, 10]) {
      const h = priceQuote(quote([house({ panelCount: n })]), catalog, plain).houseTypes[0];
      expect(h.sellPerPlot).toBe(perUnit + perPanel * n);
      // component lines carry cost but no separate price
      expect(h.lines.filter((l) => l.category === 'panel' || l.category === 'labour').every((l) => l.sell === 0)).toBe(true);
    }
  });

  it('adds the flat-roof and in-roof uplifts to the pitched price', () => {
    const sell = (roofType: HouseTypeInput['roofType']) =>
      priceQuote(quote([house({ roofType, orientation: 'S' })]), catalog, settings).houseTypes[0].sellPerPlot;
    const adj = settings.developerPricing.roofAdjustmentPerPanel;
    const base = sell('pitched_slate');
    expect(sell('pitched_tile')).toBe(base + 8 * (adj.pitched_tile ?? 0));
    expect(sell('metal')).toBe(base + 8 * (adj.metal ?? 0));
    expect(sell('flat')).toBe(base + 8 * settings.developerPricing.flatAdjustmentPerPanel!.south);
    expect(sell('in_roof')).toBe(base + 8 * (adj.in_roof ?? 0));
  });

  it('prices battery and scaffolding on top of the package', () => {
    const base = priceQuote(quote([house()]), catalog, settings).houseTypes[0].sellPerPlot;
    const more = priceQuote(quote([house({ batterySku: 'BAT-CL5', scaffoldPerPlot: 500 })]), catalog, settings).houseTypes[0].sellPerPlot;
    expect(more).toBeGreaterThan(base + 500);
  });

  it('uses a fixed selling price for extras when given (MCS at £500)', () => {
    const r = priceQuote(quote([house({ plots: 4 })], {
      extras: [{ id: 'm', description: 'MCS certification', unitCost: 400, unitPrice: 500, qty: 1, per: 'plot' }],
    }), catalog, settings);
    expect(r.projectLines[0]).toMatchObject({ qty: 4, cost: 1600, sell: 2000 });
  });

  it('uses flat east/west ballast pricing', () => {
    const r = priceQuote(quote([house({ roofType: 'flat', orientation: 'E_W', arrays: 2 })]), catalog, settings);
    const descs = r.houseTypes[0].lines.map((l) => l.description);
    expect(descs).toContain('Flat-roof east/west mounting (back-to-back)');
    const ballast = r.houseTypes[0].lines.find((l) => l.description === 'Ballast blocks')!;
    expect(ballast.qty).toBe(Math.ceil(8 * settings.ballast.blocksPerPanelEW));
  });

  it('assumes 4 ballast blocks per panel on flat roofs, either layout', () => {
    const blocks = (orientation: 'S' | 'E_W') =>
      priceQuote(quote([house({ roofType: 'flat', orientation, panelCount: 8 })]), catalog, settings)
        .houseTypes[0].lines.find((l) => l.description === 'Ballast blocks')!.qty;
    expect(blocks('S')).toBe(32);
    expect(blocks('E_W')).toBe(32);
  });

  it('does not add ballast on pitched roofs', () => {
    const r = priceQuote(quote([house()]), catalog, settings);
    expect(r.houseTypes[0].lines.some((l) => l.description === 'Ballast blocks')).toBe(false);
  });

  it('asks for two arrays on a pitched east/west roof', () => {
    const r = priceQuote(quote([house({ orientation: 'E_W', arrays: 1 })]), catalog, settings);
    expect(r.houseTypes[0].warnings.some((w) => w.includes('two roof faces'))).toBe(true);
  });

  it('applies the multi-plot labour discount, or an override', () => {
    const labour = (q: QuoteInput) => priceQuote(q, catalog, settings).houseTypes[0].lines.find((l) => l.category === 'labour')!.cost;
    const single = labour(quote([house({ plots: 1 })]));
    expect(single).toBe(labourFor(8, 'pitched_tile', settings));
    expect(labour(quote([house({ plots: 30 })]))).toBeCloseTo(single * (1 - multiPlotDiscount(30, settings) / 100), 2);
    expect(labour(quote([house({ plots: 30 })], { labourDiscountPct: 0 }))).toBe(single);
  });

  it('only adds scaffolding when entered', () => {
    const none = priceQuote(quote([house()]), catalog, settings).houseTypes[0];
    expect(none.lines.some((l) => l.category === 'access')).toBe(false);
    const some = priceQuote(quote([house({ scaffoldPerPlot: 1000 })]), catalog, settings).houseTypes[0];
    expect(some.lines.find((l) => l.category === 'access')).toMatchObject({ cost: 1000, sell: 1150 });
  });

  it('buys DC cable in 100 m reels: one per 10 panels, or enough for a longer run', () => {
    const cable = (panelCount: number, m: number) => priceQuote(quote([house({ panelCount, dcCableMetres: m })]), catalog, settings)
      .houseTypes[0].lines.find((l) => l.key === 'dc-cable')!;
    expect(cable(8, 100)).toMatchObject({ qty: 1, cost: settings.electrical.dcCablePer100m, description: 'DC solar cable – 1 × 100 m reel' });
    expect(cable(10, 0).qty).toBe(1);
    expect(cable(13, 100).qty).toBe(2);
    expect(cable(28, 100)).toMatchObject({ qty: 3, cost: 3 * settings.electrical.dcCablePer100m });
    expect(cable(8, 250).qty).toBe(3);
  });

  it('charges additional arrays on pitched roofs', () => {
    const r = priceQuote(quote([house({ arrays: 3 })]), catalog, settings);
    const extra = r.houseTypes[0].lines.find((l) => l.description.startsWith('Additional array'));
    expect(extra?.qty).toBe(2);
  });

  it('adds a battery, hybrid inverter and battery install', () => {
    const r = priceQuote(quote([house({ batterySku: 'BAT-CL5' })]), catalog, settings);
    const h = r.houseTypes[0];
    expect(h.inverter?.hybrid).toBe(true);
    expect(h.lines.some((l) => l.description === 'Battery installation')).toBe(true);
  });

  it('flags G99 for large single-phase systems without charging for it', () => {
    const big = house({ panelCount: 12 }); // 5.16 kWp → 5 kW inverter
    const r = priceQuote(quote([big, { ...big, id: 'h2' }]), catalog, settings);
    expect(r.g99Required).toBe(true);
    expect(r.projectLines.some((l) => /g99/i.test(l.description))).toBe(false);
    expect(priceQuote(quote([house()]), catalog, settings).g99Required).toBe(false);
  });

  it('prices the AC connection per unit, lower on multi-unit sites', () => {
    const ac = settings.acConnection;
    const conn = (plots: number, kind: 'contractor' | 'existing_board' | 'new_board') =>
      priceQuote(quote([house({ plots, acConnection: kind })]), catalog, settings).houseTypes[0].lines.find((l) => l.category === 'connection');
    expect(conn(1, 'contractor')).toBeUndefined();
    expect(conn(1, 'existing_board')!.sell).toBe(ac.existing_board.single.price);
    expect(conn(3, 'existing_board')!.sell).toBe(ac.existing_board.multiple.price);
    expect(conn(1, 'new_board')!.sell).toBe(ac.new_board.single.price);
    expect(conn(3, 'new_board')!.sell).toBe(ac.new_board.multiple.price);
    const base = priceQuote(quote([house({ plots: 10 })]), catalog, settings).houseTypes[0].sellPerPlot;
    const withAc = priceQuote(quote([house({ plots: 10, acConnection: 'new_board' })]), catalog, settings).houseTypes[0].sellPerPlot;
    expect(withAc - base).toBe(ac.new_board.multiple.price);
  });

  it('never prices fewer than 2 panels', () => {
    for (const n of [0, 1]) {
      const h = priceQuote(quote([house({ plots: 10, panelCount: n })]), catalog, settings).houseTypes[0];
      const two = priceQuote(quote([house({ plots: 10, panelCount: 2 })]), catalog, settings).houseTypes[0];
      expect(h.sellPerPlot).toBe(two.sellPerPlot);
      expect(h.costPerPlot).toBe(two.costPerPlot);
      expect(h.warnings.some((w) => w.includes('Minimum 2 panels'))).toBe(true);
    }
  });

  describe('volume discount and minimum profit per unit', () => {
    const dp = settings.developerPricing;
    const unit = (plots: number, panelCount: number) =>
      priceQuote(quote([house({ plots, panelCount })]), catalog, settings);

    it('takes the volume discount off the unit price on large sites', () => {
      const [[n10, off10], [n25, off25]] = dp.volumeDiscount;
      const base = dp.perUnit + dp.perPanel * 8;
      expect(unit(n10 - 1, 8).houseTypes[0].sellPerPlot).toBe(base);
      expect(unit(n10, 8).houseTypes[0].sellPerPlot).toBe(base - off10);
      expect(unit(n25, 8).houseTypes[0].sellPerPlot).toBe(base - off25);
      expect(unit(n25, 8).totals.volumeDiscount).toBe(off25 * n25);
    });

    it('keeps every unit at the minimum profit, even after the volume discount', () => {
      for (const plots of [2, 10, 30]) {
        const r = unit(plots, 2);
        const h = r.houseTypes[0];
        const perUnitProfit = h.sellPerPlot - h.costPerPlot * (1 + dp.contingencyPct / 100);
        expect(perUnitProfit).toBeGreaterThanOrEqual(dp.minUnitProfit - 0.01);
        expect(perUnitProfit - dp.minUnitProfit).toBeLessThan(dp.topUpRounding);
        expect(h.unitTopUp).toBeGreaterThan(0);
      }
    });

    it('leaves larger systems alone', () => {
      expect(unit(10, 8).houseTypes[0].unitTopUp).toBe(0);
    });
  });

  describe('safety net and minimum profit', () => {
    const dp = plain.developerPricing;
    const base = (n: number) => dp.perUnit + dp.perPanel * n;

    it('measures profit after a safety net on all costs', () => {
      const r = priceQuote(quote([house({ plots: 10 })]), catalog, plain);
      expect(r.totals.contingency).toBeCloseTo((r.totals.cost * dp.contingencyPct) / 100, 1);
      expect(r.totals.profit).toBeCloseTo(r.totals.net - r.totals.cost - r.totals.contingency, 1);
    });

    it('adds the shortfall to the unit price of a small job, with no extra line', () => {
      const r = priceQuote(quote([house({ plots: 1, panelCount: 2 })]), catalog, plain);
      const h = r.houseTypes[0];
      expect(r.totals.topUp).toBeGreaterThan(0);
      expect(r.totals.topUp % dp.topUpRounding).toBe(0);
      expect(h.sellPerPlot).toBe(base(2) + r.totals.topUp);
      expect(h.lines.find((l) => l.category === 'package')!.sell).toBe(h.sellPerPlot);
      expect(r.projectLines).toHaveLength(0);
      expect(r.totals.profit).toBeGreaterThanOrEqual(dp.minProjectProfit);
      expect(r.totals.profit - dp.minProjectProfit).toBeLessThan(dp.topUpRounding);
    });

    it('spreads the shortfall evenly per unit', () => {
      // a tiny house type with only 1 panel on 2 units, made cheap to force a top-up
      const cheap = { ...plain, developerPricing: { ...dp, perUnit: 300, perPanel: 100 } };
      const r = priceQuote(quote([house({ plots: 2, panelCount: 2 })]), catalog, cheap);
      const h = r.houseTypes[0];
      expect(r.totals.topUp).toBe((h.sellPerPlot - (300 + 200)) * 2);
      expect(h.sellTotal).toBe(h.sellPerPlot * 2);
      expect(r.totals.profit).toBeGreaterThanOrEqual(dp.minProjectProfit);
    });

    it('adds nothing when the job already makes the minimum', () => {
      const r = priceQuote(quote([house({ plots: 10, panelCount: 6 })]), catalog, plain);
      expect(r.totals.topUp).toBe(0);
      expect(r.houseTypes[0].sellPerPlot).toBe(base(6));
      expect(r.totals.profit).toBeGreaterThanOrEqual(dp.minProjectProfit);
    });

    it('keeps the minimum even after a discount', () => {
      const r = priceQuote(quote([house({ plots: 1, panelCount: 4 })], { discount: { type: 'percent', value: 20 } }), catalog, plain);
      expect(r.totals.profit).toBeGreaterThanOrEqual(dp.minProjectProfit);
    });

    it('includes the top-up in VAT and the payment schedule', () => {
      const r = priceQuote(quote([house({ plots: 1, panelCount: 2 })], { vatRate: 20 }), catalog, plain);
      expect(r.totals.vat).toBeCloseTo(r.totals.net * 0.2, 2);
      expect(r.payments.reduce((t, p) => t + p.amount, 0)).toBeCloseTo(r.totals.gross, 1);
    });
  });

  it('multiplies per-plot extras by total plots', () => {
    const r = priceQuote(
      quote([house({ plots: 4 }), house({ id: 'h2', plots: 6 })], {
        extras: [
          { id: 'e1', description: 'Bird mesh', unitCost: 80, qty: 1, per: 'plot' },
          { id: 'e2', description: 'Site survey', unitCost: 300, qty: 1, per: 'project' },
        ],
      }),
      catalog, settings,
    );
    expect(r.projectLines.find((l) => l.description === 'Bird mesh')?.qty).toBe(10);
    expect(r.projectLines.find((l) => l.description === 'Site survey')?.qty).toBe(1);
  });

  it('applies discount then VAT', () => {
    const r = priceQuote(quote([house()], { discount: { type: 'percent', value: 10 }, vatRate: 20 }), catalog, settings);
    expect(r.totals.discount).toBeCloseTo(r.totals.subtotal * 0.1, 2);
    expect(r.totals.vat).toBeCloseTo(r.totals.net * 0.2, 2);
    expect(r.totals.gross).toBeCloseTo(r.totals.net * 1.2, 2);
  });

  it('flags stock shortfalls across all plots', () => {
    const r = priceQuote(quote([house({ plots: 50, panelSku: 'PNL-HX450' })]), catalog, settings);
    const panels = r.availability.find((a) => a.sku === 'PNL-HX450')!;
    expect(panels.required).toBe(400);
    expect(panels.status).toBe('partial'); // 340 in stock
    expect(r.warnings.some((w) => w.includes('short of stock'))).toBe(true);
  });

  it('uses a bundle in place of the inverter', () => {
    const bundle: Product = {
      sku: 'BUN-1', supplier: 'test', category: 'bundle', brand: 'Cellora', name: '3.6 kW hybrid + 5 kWh',
      acKw: 3.6, maxDcKw: 5.4, phase: 1, hybrid: true, capacityKwh: 5, costPrice: 1500, stock: null, leadTimeDays: 0,
    };
    const cat = { ...catalog, products: [...products, bundle] };
    const r = priceQuote(quote([house({ batterySku: 'BUN-1', inverterSku: 'INV-VE5.0-1' })]), cat, settings);
    const h = r.houseTypes[0];
    expect(h.inverter?.sku).toBe('BUN-1');
    expect(h.lines.filter((l) => l.category === 'inverter')).toHaveLength(0);
    expect(h.warnings.some((w) => w.includes('ignored'))).toBe(true);
    expect(r.availability.find((a) => a.sku === 'BUN-1')?.status).toBe('unknown');
    expect(r.warnings.some((w) => w.includes('stock levels'))).toBe(true);
  });

  it('warns when a bundle inverter is too small', () => {
    const bundle: Product = {
      sku: 'BUN-2', supplier: 'test', category: 'bundle', brand: 'X', name: '3 kW + 5 kWh',
      acKw: 3, maxDcKw: 4.5, phase: 1, hybrid: true, capacityKwh: 5, costPrice: 1400, stock: null, leadTimeDays: 0,
    };
    const r = priceQuote(quote([house({ panelCount: 14, batterySku: 'BUN-2' })]), { ...catalog, products: [...products, bundle] }, settings);
    expect(r.houseTypes[0].warnings.some((w) => w.includes('too small'))).toBe(true);
  });

  it('flags an oversized auto-selected inverter', () => {
    const only8: Product[] = products.filter((p) => p.category !== 'inverter').concat({
      sku: 'BIG', supplier: 't', category: 'inverter', brand: 'B', name: '8 kW', acKw: 8, maxDcKw: 12, phase: 1,
      hybrid: false, costPrice: 600, stock: null, leadTimeDays: 0,
    });
    const r = priceQuote(quote([house()]), { ...catalog, products: only8 }, settings);
    expect(r.houseTypes[0].warnings.some((w) => w.includes('oversized'))).toBe(true);
  });

  it('notes the price sheet date', () => {
    const r = priceQuote(quote([house()]), { ...catalog, live: false, priceDate: '2026-10-09' }, settings);
    expect(r.warnings.some((w) => w.includes('dated 2026-10-09'))).toBe(true);
  });
});

describe('selectInverter brand matching', () => {
  it('prefers a hybrid of the battery brand', () => {
    const other: Product = {
      sku: 'OTHER-HB', supplier: 't', category: 'inverter', brand: 'Cheapo', name: '5 kW hybrid', acKw: 5, maxDcKw: 7.5,
      phase: 1, hybrid: true, costPrice: 100, stock: 5, leadTimeDays: 0,
    };
    const { inverter } = selectInverter([...products, other], 3.44, 1, true, 'S', settings, 'VoltEdge');
    expect(inverter?.brand).toBe('VoltEdge');
  });
});

describe('labourFor', () => {
  const curve = settings.labour.flatCurve;

  it('returns the curve values at its points', () => {
    for (const [panels, cost] of curve) expect(labourFor(panels, 'flat', settings)).toBe(cost);
  });

  it('charges the first point as a minimum', () => {
    expect(labourFor(1, 'flat', settings)).toBe(curve[0][1]);
  });

  it('interpolates between points', () => {
    const [[n0, c0], [n1, c1]] = curve;
    const mid = (n0 + n1) / 2;
    expect(labourFor(mid, 'flat', settings)).toBeCloseTo((c0 + c1) / 2, 2);
  });

  it('adds a per-panel rate beyond the curve', () => {
    const [n, c] = curve[curve.length - 1];
    expect(labourFor(n + 10, 'flat', settings)).toBe(c + 10 * settings.labour.beyondPerPanel);
  });

  it('treats pitched and flat roofs the same', () => {
    expect(labourFor(10, 'pitched_tile', settings)).toBe(labourFor(10, 'flat', settings));
  });

  it('puts a single house in the £800–£1,000 range', () => {
    for (const n of [6, 8, 10, 12]) {
      expect(labourFor(n, 'pitched_tile', settings)).toBeGreaterThanOrEqual(800);
      expect(labourFor(n, 'pitched_tile', settings)).toBeLessThanOrEqual(1000);
    }
  });

  it('is zero with no panels', () => {
    expect(labourFor(0, 'flat', settings)).toBe(0);
  });
});

describe('multiPlotDiscount', () => {
  it('increases with plots', () => {
    expect(multiPlotDiscount(1, settings)).toBe(0);
    expect(multiPlotDiscount(4, settings)).toBeLessThanOrEqual(multiPlotDiscount(10, settings));
    expect(multiPlotDiscount(10, settings)).toBeLessThanOrEqual(multiPlotDiscount(100, settings));
  });
});

describe('manual cost overrides', () => {
  it('replaces a line cost per plot, keeps the standard for reference and feeds the totals', () => {
    const base = priceQuote(quote([house({ plots: 2 })]), catalog, settings);
    const labour = base.houseTypes[0].lines.find((l) => l.key === 'labour')!;
    const r = priceQuote(quote([house({ plots: 2, costOverrides: { labour: 2500 } })]), catalog, settings);
    const l = r.houseTypes[0].lines.find((x) => x.key === 'labour')!;
    expect(l.cost).toBe(2500);
    expect(l.overridden).toBe(true);
    expect(l.standardCost).toBe(labour.cost);
    expect(r.totals.cost).toBeCloseTo(base.totals.cost + (2500 - labour.cost) * 2, 2);
  });

  it('keeps the same key when the panel count changes, so the override sticks', () => {
    const a = priceQuote(quote([house({ panelCount: 6 })]), catalog, settings).houseTypes[0].lines.find((l) => l.category === 'labour')!;
    const b = priceQuote(quote([house({ panelCount: 12 })]), catalog, settings).houseTypes[0].lines.find((l) => l.category === 'labour')!;
    expect(a.description).not.toBe(b.description);
    expect(a.key).toBe(b.key);
  });
});

describe('final price typed in', () => {
  it('sets a developer quote to the price, adjusting unit prices instead of a discount', () => {
    const q = quote([house({ plots: 4 }), house({ id: 'h2', plots: 1, panelCount: 10 })], { discount: { type: 'percent', value: 10 }, priceOverride: 15000 });
    const r = priceQuote(q, catalog, settings);
    expect(r.totals.discount).toBe(0);
    expect(r.totals.net).toBeCloseTo(15000, 0);
    expect(r.houseTypes.reduce((t, h) => t + h.sellTotal, 0) + r.projectLines.reduce((t, l) => t + l.sell, 0)).toBeCloseTo(r.totals.net, 2);
    expect(r.totals.topUp).toBe(0);
  });
});

describe('panels split by direction', () => {
  it('uses the MCS-level south yield', () => {
    expect(settings.specificYield.S).toBe(980);
    expect(arrayYield('S', 16, null, settings)).toMatchObject({ perKwp: 980, split: false });
  });
  it('weights the yield by panels in each direction', () => {
    const y = arrayYield('S', 16, [{ orientation: 'S', panels: 8 }, { orientation: 'N', panels: 8 }], settings);
    expect(y.perKwp).toBe(Math.round((980 + 600) / 2));
    expect(splitLabel(y.parts)).toBe('8 south, 8 north facing');
  });
  it('puts panels with no direction on the main orientation, and flags too many', () => {
    const y = arrayYield('S', 12, [{ orientation: 'N', panels: 4 }], settings);
    expect(y.parts).toEqual([{ orientation: 'N', panels: 4 }, { orientation: 'S', panels: 8 }]);
    expect(y.perKwp).toBe(Math.round((4 * 600 + 8 * 980) / 12));
    expect(arrayYield('S', 4, [{ orientation: 'N', panels: 6 }], settings).over).toBe(true);
  });
  it('feeds the developer generation figure', () => {
    const split = priceQuote(quote([house({ split: [{ orientation: 'S', panels: 4 }, { orientation: 'N', panels: 4 }] })]), catalog, settings);
    const whole = priceQuote(quote([house()]), catalog, settings);
    expect(split.houseTypes[0].annualKwhPerPlot).toBeLessThan(whole.houseTypes[0].annualKwhPerPlot);
    expect(split.houseTypes[0].kWp).toBe(whole.houseTypes[0].kWp);
  });
});

describe('generation calculation basis', () => {
  it('cites the MCS method and the yields in use', () => {
    const b = generationBasis(settings, false, '768 kWh/kWp for 4 south, 4 north facing panels');
    expect(b).toContain('MIS 3002');
    expect(b).toContain('south 980');
    expect(b).toContain('This system: 768 kWh/kWp');
    expect(generationBasis(settings, true)).toContain('design software');
  });
});

describe('developer options (alternatives)', () => {
  it('prices each option on its own instead of adding them together', () => {
    const a = house({ id: 'a', name: 'With battery', plots: 10 });
    const b = house({ id: 'b', name: 'Solar only', plots: 10, option: 'B' });
    const both = priceQuote(quote([a, b]), catalog, settings);
    const onlyA = priceQuote(quote([a]), catalog, settings);
    const onlyB = priceQuote(quote([{ ...b, option: undefined }]), catalog, settings);
    expect(both.options?.map((o) => o.name)).toEqual(['Option A', 'Option B']);
    expect(both.options![0].result.totals.gross).toBe(onlyA.totals.gross);
    expect(both.options![1].result.totals.gross).toBe(onlyB.totals.gross);
    expect(both.options![1].result.totals.profit).toBe(onlyB.totals.profit);
    // The headline totals are Option A's, not the sum
    expect(both.totals.gross).toBe(onlyA.totals.gross);
    expect(both.houseTypes.map((h) => h.id)).toEqual(['a', 'b']);
  });

  it('adds house types together within an option', () => {
    const r = priceQuote(quote([house({ id: 'a', plots: 4 }), house({ id: 'c', plots: 6 }), house({ id: 'b', plots: 3, option: 'B' })]), catalog, settings);
    expect(r.options![0].result.totals.plots).toBe(10);
    expect(r.options![1].result.totals.plots).toBe(3);
  });

  it('has no options when every house type is in Option A', () => {
    expect(priceQuote(quote([house({ id: 'a' }), house({ id: 'b' })]), catalog, settings).options).toBeUndefined();
  });

  it('gives each option its own costing in the PDF, with a comparison', () => {
    const q = quote([house({ id: 'a', name: 'Type 1', plots: 5 }), house({ id: 'b', name: 'Type 1 + battery', plots: 5, option: 'B' })]);
    const r = priceQuote(q, catalog, settings);
    const d = developerPdfData(q, r, settings, catalog);
    expect(d.sections.map((s) => s.title)).toEqual(['Option A', 'Option B']);
    expect(d.sections[1].total).toBe(r.options![1].result.totals.gross);
    expect(d.comparison!.columns).toEqual(['Option A', 'Option B']);
    const text = developerTextSummary(q, r, settings, catalog);
    expect(text).toMatch(/2 ALTERNATIVE OPTIONS/);
    expect(text).toMatch(/OPTION B – SOLAR PV PROPOSAL/);
  });
});

describe('EV charging on developer quotes', () => {
  const chargerId = settings.ev.chargers[0].id;
  const ev = (o: Partial<NonNullable<QuoteInput['ev']>> = {}): NonNullable<QuoteInput['ev']> => ({
    mode: 'included', phase: 1, mounting: 'wall',
    chargers: [{ id: 'c1', chargerId, qty: 10 }],
    materials: [{ id: 'm1', materialId: '', name: 'Cable', unit: 'm', cost: 5, qty: 200 }],
    labour: [{ id: 'l1', description: 'Electrician', unit: 'day', qty: 5, rate: 250 }],
    other: [], groundworks: [],
    profit: { mode: 'perCharger', value: 100 }, priceOverride: null, ...o,
  });

  it('adds included EV charging to the totals, cost and profit', () => {
    const q = quote([house({ plots: 10 })]);
    const solar = priceQuote(q, catalog, settings);
    const r = priceQuote({ ...q, ev: ev() }, catalog, settings);
    const e = r.ev!.result;
    expect(e.chargers).toBe(10);
    expect(e.cost).toBe(settings.ev.chargers[0].cost * 10 + 1000 + 1250);
    expect(e.net).toBeCloseTo(e.cost + 1000, 2);
    expect(r.totals.net).toBeCloseTo(solar.totals.net + e.net, 2);
    expect(r.totals.cost).toBeCloseTo(solar.totals.cost + e.cost, 2);
    expect(r.totals.profit).toBeCloseTo(solar.totals.profit + e.profit, 2);
    expect(r.totals.solarNet).toBe(solar.totals.net);
    // VAT at the standard EV rate unless set
    expect(r.ev!.vatRate).toBe(settings.evCommercial.vatRate);
    const d = developerPdfData({ ...q, ev: ev() }, r, settings, catalog);
    const rows = d.sections[0].rows;
    expect(rows.some((x) => /^EV charger:/.test(x.description))).toBe(true);
    expect(rows.reduce((t, x) => t + x.amount, 0)).toBeCloseTo(d.sections[0].subtotal, 2);
    expect(d.sections[0].scope.rows.included[1]).toMatch(/EV charging/);
  });

  it('shows optional EV charging separately, outside the total', () => {
    const q = quote([house({ plots: 10 })]);
    const solar = priceQuote(q, catalog, settings);
    const r = priceQuote({ ...q, ev: ev({ mode: 'optional', vatRate: 20 }) }, catalog, settings);
    expect(r.totals.gross).toBe(solar.totals.gross);
    const d = developerPdfData({ ...q, ev: ev({ mode: 'optional', vatRate: 20 }) }, r, settings, catalog);
    expect(d.sections[0].optional?.[0].total).toBe(r.ev!.result.gross);
    expect(r.ev!.result.vat).toBeCloseTo(r.ev!.result.net * 0.2, 2);
    const text = developerTextSummary({ ...q, ev: ev({ mode: 'optional' }) }, r, settings, catalog);
    expect(text).toMatch(/OPTIONAL EXTRA/);
  });

  it('splits the VAT when EV is at a different rate, and applies to each option', () => {
    const q = quote([house({ id: 'a', plots: 4 }), house({ id: 'b', plots: 4, option: 'B' })], { vatRate: 0, ev: ev({ vatRate: 20 }) });
    const r = priceQuote(q, catalog, settings);
    expect(r.options).toHaveLength(2);
    for (const o of r.options!) expect(o.result.ev?.result.net).toBe(r.options![0].result.ev?.result.net);
    const d = developerPdfData(q, r, settings, catalog);
    expect(d.sections[0].vatLines?.map((v) => v.label)).toEqual(['VAT 0% (solar)', 'VAT 20% (EV charging)']);
    expect(d.sections[0].vat).toBeCloseTo(r.options![0].result.ev!.result.vat, 2);
  });
});

describe('flat-roof mounting', () => {
  const lines = (orientation: HouseTypeInput['orientation']) =>
    priceQuote(quote([house({ roofType: 'flat', orientation, panelCount: 10 })]), catalog, settings).houseTypes[0].lines;
  it('costs £50 a panel east/west and £75 south, with ballast on top', () => {
    const ew = lines('E_W');
    expect(ew.find((l) => /east\/west mounting/.test(l.description))!.cost).toBe(500);
    const s = lines('S');
    expect(s.find((l) => /south-facing mounting/.test(l.description))!.cost).toBe(750);
    for (const ls of [ew, s]) expect(ls.find((l) => l.description === 'Ballast blocks')!.cost).toBeCloseTo(40 * settings.ballast.blockCost, 2);
  });
  it('adds £25 a panel to the price east/west and £50 south', () => {
    const pkg = (roofType: HouseTypeInput['roofType'], orientation: HouseTypeInput['orientation']) =>
      priceQuote(quote([house({ roofType, orientation, panelCount: 10, plots: 1 })]), catalog, plain).houseTypes[0].lines.find((l) => l.category === 'package')!.sell;
    expect(pkg('flat', 'E_W') - pkg('pitched_slate', 'E_W')).toBe(250);
    expect(pkg('flat', 'S') - pkg('pitched_slate', 'S')).toBe(500);
  });
});

describe('developer options from house type names', () => {
  it('reads the option letter from a name like "Option B – …" unless one is chosen', () => {
    const r = priceQuote(quote([house({ id: 'a', name: 'Option A – 6 kWp base', plots: 1 }), house({ id: 'b', name: 'Option B – 13 kWp alternative', plots: 1, panelCount: 28 })]), catalog, settings);
    expect(r.options?.map((o) => o.name)).toEqual(['Option A', 'Option B']);
    expect(r.options![1].result.totals.plots).toBe(1);
    const chosen = priceQuote(quote([house({ id: 'a', plots: 1 }), house({ id: 'b', name: 'Option B', plots: 1, option: 'A' })]), catalog, settings);
    expect(chosen.options).toBeUndefined();
  });
  it('warns when an option has no plots', () => {
    const r = priceQuote(quote([house({ id: 'a', plots: 1 }), house({ id: 'b', name: 'Option B', plots: 0 })]), catalog, settings);
    expect(r.warnings).toContain('Option B has no plots, so it is priced at £0: set its number of plots.');
  });
});

describe('a price per plot typed in for a house type', () => {
  it('sets that house type to the price, leaving the others calculated', () => {
    const base = priceQuote(quote([house(), house({ id: 'h2', name: 'Type B', panelCount: 12 })]), catalog, settings);
    const r = priceQuote(quote([house({ pricePerPlot: 5000 }), house({ id: 'h2', name: 'Type B', panelCount: 12 })]), catalog, settings);
    expect(r.houseTypes[0].sellPerPlot).toBeCloseTo(5000, 2);
    expect(r.houseTypes[0].sellTotal).toBeCloseTo(50000, 2);
    expect(r.houseTypes[1].sellPerPlot).toBeCloseTo(base.houseTypes[1].sellPerPlot, 2);
  });
  it('includes a battery in the price per plot and warns when below the minimum', () => {
    const bat = products.find((p) => p.category === 'battery')!;
    const r = priceQuote(quote([house({ batterySku: bat.sku, pricePerPlot: 1000 })]), catalog, settings);
    expect(r.houseTypes[0].sellPerPlot).toBeCloseTo(1000, 2);
    expect(r.houseTypes[0].warnings.join(' ')).toMatch(/below the minimum/);
  });
});

describe('AC works on a developer quote', () => {
  const sec = (q: QuoteInput) => developerPdfData(q, priceQuote(q, catalog, settings), settings, catalog).sections[0].scope!.rows;
  it('connects house types to the existing board when AC works are on, and says so on the PDF', () => {
    const q = quote([house(), house({ id: 'h2', name: 'Type B' })], { acWorks: true });
    expect(sec(q).electrical[0]).toMatch(/existing fuse board by REX/);
    const r = priceQuote(q, catalog, settings);
    expect(r.houseTypes[0].lines.some((l) => l.key === 'ac-connection')).toBe(true);
  });
  it('says AC works are by others only when they are switched off', () => {
    expect(sec(quote([house({ acConnection: 'new_board' })], { acWorks: false })).electrical[0]).toMatch(/AC works by others/);
    expect(sec(quote([house({ acConnection: 'new_board' })], { acWorks: true })).electrical[0]).toMatch(/New fuse board/);
  });
});
