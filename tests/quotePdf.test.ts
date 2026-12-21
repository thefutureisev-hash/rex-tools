import { readFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import catalogProducts from '../data/sample-catalog.json';
import settingsJson from '../data/settings.json';
import { priceQuote } from '../shared/pricing';
import { developerPdfData, developerTextSummary, residentialPdfData } from '../shared/quoteDocs';
import { buildQuotePdf, TEMPLATE, type PdfAssets } from '../shared/quotePdf';
import { priceResidential, type ResidentialInput } from '../shared/residential';
import type { Catalog, HouseTypeInput, Product, QuoteInput, Settings } from '../shared/types';

const settings = settingsJson as unknown as Settings;
const products = (catalogProducts as Omit<Product, 'supplier'>[]).map((p) => ({ ...p, supplier: 'test' })) as Product[];
const catalog: Catalog = { source: 'test', live: true, fetchedAt: '', products };

async function assets(): Promise<PdfAssets> {
  // An 11-page stand-in for the Canva template
  const tpl = await PDFDocument.create();
  for (let i = 0; i < 11; i++) tpl.addPage([595.5, 842.25]);
  tpl.setSubject(TEMPLATE.id);
  const font = (w: string) => readFile(`node_modules/roboto-fontface/fonts/roboto/Roboto-${w}.woff`);
  return { template: await tpl.save(), regular: await font('Regular'), medium: await font('Medium'), bold: await font('Bold') };
}

const house = (o: Partial<HouseTypeInput> = {}): HouseTypeInput => ({
  id: 'h1', name: 'Type A', plots: 8, panelSku: 'PNL-HX430', panelCount: 4, roofType: 'flat', orientation: 'S',
  arrays: 1, phase: 1, batterySku: null, inverterSku: null, dcCableMetres: 30, scaffoldPerPlot: 0, ...o,
});
const devQuote = (houseTypes: HouseTypeInput[]): QuoteInput => ({
  projectType: 'developer',
  project: { clientName: 'Example Homes Ltd', siteName: 'Example Court', siteAddress: '1 Example Road', reference: 'Q-001' },
  houseTypes, extras: [{ id: 'm', description: 'MCS certification', unitCost: 400, unitPrice: 500, qty: 1, per: 'plot' }],
  discount: { type: 'percent', value: 0 }, vatRate: 0,
});

describe('quote PDF', () => {
  it('builds a developer quote without the production page, with a 60/30/10 schedule', async () => {
    const q = devQuote([house()]);
    const r = priceQuote(q, catalog, settings);
    expect(r.payments.map((p) => p.pct)).toEqual([60, 30, 10]);
    const data = developerPdfData(q, r, settings, catalog);
    expect(data.sections[0].rows[0]).toMatchObject({ qty: 8, unit: 3500, amount: 28000 });
    expect(data.sections[0].scope.heading).toBe(`${r.houseTypes[0].kWp.toFixed(2)} kWp Solar PV system × 8`);
    expect(data.terms.payment).toContain('60/30/10%');
    expect(data.sections[0].scope.rows.modules[0]).toMatch(/or equivalent$/);
    expect(data.sections[0].scope.rows.inverter[0]).toMatch(/or equivalent$/);
    expect(data.notes.some((n) => n.includes('equivalent of equal or greater specification'))).toBe(true);
    // cover, about, services, solar, scope, costing, 2 notes pages, recent work
    const pdf = await PDFDocument.load(await buildQuotePdf(data, await assets()));
    expect(pdf.getPageCount()).toBe(9);
  });

  it('adds the satellite layout page when an image is given', async () => {
    const q = devQuote([house()]);
    const r = priceQuote(q, catalog, settings);
    // a 1×1 PNG
    const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
    const data = developerPdfData(q, r, settings, catalog, { bytes, type: 'png' });
    const pdf = await PDFDocument.load(await buildQuotePdf(data, await assets()));
    expect(pdf.getPageCount()).toBe(10);
  });

  it('adds costing pages when there are many lines', async () => {
    const many = Array.from({ length: 30 }, (_, i) => house({ id: `h${i}`, name: `Type ${i}` }));
    const q = devQuote(many);
    const r = priceQuote(q, catalog, settings);
    const pdf = await PDFDocument.load(await buildQuotePdf(developerPdfData(q, r, settings, catalog), await assets()));
    expect(pdf.getPageCount()).toBeGreaterThan(8);
  });

  it('builds a residential quote with the production page and estimated generation', async () => {
    const input: ResidentialInput = {
      client: { name: 'Example Client', address: '1 Example Street', phone: '', email: '' }, reference: 'R-001',
      panelSku: 'PNL-HX450', panelCount: 10, roof: 'pitched', orientation: 'S', systemTypeId: 'standard',
      batteryKwh: 10, scaffoldNeeded: true, extras: [], discount: { type: 'percent', value: 0 }, vatRate: 0,
    };
    const r = priceResidential(input, catalog, settings);
    expect(r.annualKwh).toBe(Math.round(4.5 * settings.specificYield.S));
    const data = residentialPdfData(input, r, settings, catalog);
    expect(data.sections[0].payments.map((p) => p.pct)).toEqual([20, 50, 25, 5]);
    expect(data.sections[0].production!.monthlyKwh.reduce((a, b) => a + b, 0)).toBeCloseTo(r.annualKwh, 0);
    expect(data.terms.payment.length).toBeLessThan(110);
    // cover, about, services, solar, scope, production, costing, 2 notes pages, recent work
    const pdf = await PDFDocument.load(await buildQuotePdf(data, await assets()));
    expect(pdf.getPageCount()).toBe(10);
  });

  it('refuses a template that is not the prepared one', async () => {
    const wrong = await PDFDocument.create();
    for (let i = 0; i < 11; i++) wrong.addPage([595.5, 842.25]);
    const q = devQuote([house()]);
    const r = priceQuote(q, catalog, settings);
    await expect(buildQuotePdf(developerPdfData(q, r, settings, catalog), { ...(await assets()), template: await wrong.save() }))
      .rejects.toThrow(/out of date or wrong/);
  });

  it('can build the discount into the line prices instead of showing it', () => {
    const q = { ...devQuote([house()]), discount: { type: 'percent' as const, value: 10 }, vatRate: 20 };
    const r = priceQuote(q, catalog, settings);
    const shown = developerPdfData(q, r, settings, catalog).sections[0];
    const hidden = developerPdfData({ ...q, hideDiscount: true }, r, settings, catalog).sections[0];
    expect(shown.discount).toBeGreaterThan(0);
    expect(hidden.discount).toBe(0);
    expect(hidden.subtotal).toBeCloseTo(r.totals.net, 0);
    expect(hidden.rows.reduce((t, x) => t + x.amount, 0)).toBeCloseTo(hidden.subtotal, 2);
    expect(hidden.total).toBeCloseTo(hidden.subtotal * 1.2, 2);
    expect(hidden.payments.reduce((t, p) => t + p.amount, 0)).toBeCloseTo(hidden.total, 1);
  });

  it('only says it was prepared without a site visit when marked as an estimate', () => {
    const q = devQuote([house()]);
    const r = priceQuote(q, catalog, settings);
    const normal = developerPdfData(q, r, settings, catalog);
    expect(normal.notes[0]).toMatch(/final, subject to DNO approval/);
    expect(normal.notes.join(' ')).not.toMatch(/without a site visit/);
    const estimate = developerPdfData({ ...q, estimate: true }, r, settings, catalog);
    expect(estimate.notes[0]).toMatch(/without a site visit/);
  });

  it('adds the team scope notes to every scope page', async () => {
    const q = { ...devQuote([house()]), scopeNotes: '  Cable route via the loft, client to clear access.  ' };
    const r = priceQuote(q, catalog, settings);
    const data = developerPdfData(q, r, settings, catalog);
    expect(data.sections[0].scope.notes).toBe('Cable route via the loft, client to clear access.');
    expect(developerPdfData(devQuote([house()]), r, settings, catalog).sections[0].scope.notes).toBeUndefined();
    await buildQuotePdf({ ...data, sections: [{ ...data.sections[0], scope: { ...data.sections[0].scope, notes: 'word '.repeat(400) } }] }, await assets());
  });

  it('uses a custom payment schedule when agreed', () => {
    const q = { ...devQuote([house()]), paymentSchedule: [{ pct: 100, label: 'On completion' }] };
    const r = priceQuote(q, catalog, settings);
    expect(r.payments).toEqual([{ pct: 100, label: 'On completion', amount: r.totals.gross }]);
  });
});

describe('developer text summary', () => {
  it('lists what is included and the final price, without line or unit prices', () => {
    const q = devQuote([house()]);
    const r = priceQuote(q, catalog, settings);
    const text = developerTextSummary(q, r, settings, catalog);
    expect(text).toContain('Example Court');
    expect(text).toContain('Type A × 8 units');
    expect(text).toContain('MCS certification');
    expect(text).toContain('Roof & mounting');
    expect(text).toContain(`Total inc. VAT: £${r.totals.gross.toLocaleString('en-GB', { minimumFractionDigits: 2 })}`);
    // No per-plot or line prices
    expect(text).not.toContain('3,300');
    expect(text.match(/£/g)!.length).toBe(3);
  });
});
