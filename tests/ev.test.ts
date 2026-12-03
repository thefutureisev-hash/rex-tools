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

describe('EV quote PDF', () => {
  const build = async (o: Partial<EvInput>, sitePlan?: { bytes: Uint8Array; type: 'png' }) => {
    const { readFile } = await import('node:fs/promises');
    const { PDFDocument } = await import('pdf-lib');
    const { buildEvPdf } = await import('../shared/evPdf');
    const { evPdfData } = await import('../shared/quoteDocs');
    const settings = settingsJson as unknown as Settings;
    const tpl = await PDFDocument.create();
    for (let i = 0; i < 11; i++) tpl.addPage([595.28, 841.89]);
    tpl.setSubject('rex-template:ev-master:v2'); // the earlier layout
    const font = (w: string) => readFile(`node_modules/roboto-fontface/fonts/roboto/Roboto-${w}.woff`);
    const inp = input(o);
    const data = evPdfData(inp, priceEv(inp, ev), settings, sitePlan);
    const bytes = await buildEvPdf(data, { template: await tpl.save(), regular: await font('Regular'), medium: await font('Medium'), bold: await font('Bold') });
    return { data, pages: (await PDFDocument.load(bytes)).getPageCount() };
  };

  it('builds the quote, with the site plan page only when there is one', async () => {
    const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
    expect((await build({}, { bytes: png, type: 'png' })).pages).toBe(11);
    const { data, pages } = await build({ client: { name: 'A', address: '1 Road', phone: '', email: '' } });
    expect(pages).toBe(10);
    expect(data.scope.intro[0]).toContain('1 Road');
    expect(data.scope.assumptions).not.toMatch(/without a site visit/);
    expect((await build({ estimate: true })).data.scope.assumptions).toMatch(/without a site visit/);
    expect(data.total).toBe(1146);
  });

  it('can hide the discount in the line prices', async () => {
    const { data } = await build({ discount: { type: 'percent', value: 10 }, hideDiscount: true });
    expect(data.discount).toBe(0);
    expect(data.subtotal).toBeCloseTo(955 * 0.9, 2);
    expect(data.total).toBeCloseTo(955 * 0.9 * 1.2, 2);
  });
});

describe('EV quote options', () => {
  it('prices an alternative with the same extras, and an addition as just its chargers', async () => {
    const { priceEvOptions } = await import('../shared/ev');
    const q = input({
      extras: [{ id: 'x', description: 'Extra cable', cost: 50, price: 120 }],
      options: [
        { id: 'b', name: 'Option B', chargerId: 'easee-22', qty: 1, relation: 'alternative' },
        { id: 'c', name: 'Option C', chargerId: 'nexblue-7', qty: 1, relation: 'addition' },
      ],
    });
    const [b, c] = priceEvOptions(q, ev);
    expect(b.net).toBe(580 + 200 + 220 + 350 + 120);
    expect(c.net).toBe(350 + 100 + 220 + 250);
    expect(c.relation).toBe('addition');
  });

  it('adds a cost page per option to the PDF', async () => {
    const { readFile } = await import('node:fs/promises');
    const { PDFDocument } = await import('pdf-lib');
    const { buildEvPdf } = await import('../shared/evPdf');
    const { evPdfData } = await import('../shared/quoteDocs');
    const tpl = await PDFDocument.create();
    for (let i = 0; i < 11; i++) tpl.addPage([595.28, 841.89]);
    tpl.setSubject('rex-template:ev-master:v2'); // the earlier layout
    const font = (w: string) => readFile(`node_modules/roboto-fontface/fonts/roboto/Roboto-${w}.woff`);
    const q = input({ options: [{ id: 'b', name: 'Option B', chargerId: 'easee-22', qty: 2, relation: 'alternative' }] });
    const data = evPdfData(q, priceEv(q, ev), settingsJson as unknown as Settings);
    expect(data.costingLabel).toBe('Option A: Easee 7kW smart charger');
    expect(data.moreCostings![0].costingLabel).toBe('Option B (alternative to Option A): 2 × Easee 22kW smart charger');
    expect(data.comparison!.columns).toEqual(['Option A', 'Option B']);
    expect(data.comparison!.rows.find((r) => r.label === 'Total inc. VAT')!.values).toEqual(['£1,146.00', '£3,240.00']);
    const fonts = { regular: await font('Regular'), medium: await font('Medium'), bold: await font('Bold') };
    const bytes = await buildEvPdf(data, { template: await tpl.save(), ...fonts });
    // cover, about, services, scaled, scope, 2 × costing, options at a glance, next steps, 3 × work
    expect((await PDFDocument.load(bytes)).getPageCount()).toBe(12);
    // An older template still works, without the summary page
    tpl.setSubject('rex-template:ev-master:v1');
    expect((await PDFDocument.load(await buildEvPdf(data, { template: await tpl.save(), ...fonts }))).getPageCount()).toBe(11);
  });
});

describe('EV quote PDF on the solar layout (template v3)', () => {
  it('fills the solar-style pages and numbers them', async () => {
    const { readFile } = await import('node:fs/promises');
    const { PDFDocument } = await import('pdf-lib');
    const { buildEvPdf, checkEvTemplate, EV_TEMPLATE } = await import('../shared/evPdf');
    const { evPdfData } = await import('../shared/quoteDocs');
    const tpl = await PDFDocument.create();
    for (let i = 0; i < 10; i++) tpl.addPage([595.5, 842.25]);
    tpl.setSubject(EV_TEMPLATE.id);
    const template = await tpl.save();
    expect(await checkEvTemplate(template)).toBeNull();
    const font = (w: string) => readFile(`node_modules/roboto-fontface/fonts/roboto/Roboto-${w}.woff`);
    const fonts = { regular: await font('Regular'), medium: await font('Medium'), bold: await font('Bold') };
    const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
    const q = input({ options: [{ id: 'b', name: 'Option B', chargerId: 'easee-22', qty: 2, relation: 'alternative' }] });
    const data = evPdfData(q, priceEv(q, ev), settingsJson as unknown as Settings, { bytes: png, type: 'png' });
    const pdf = await PDFDocument.load(await buildEvPdf(data, { template, ...fonts }));
    // cover, about, services, scope, site plan, 2 × costing, options at a glance, next steps, 3 × work
    expect(pdf.getPageCount()).toBe(12);
    // A v3 file with the wrong number of pages is refused
    tpl.removePage(9);
    expect(await checkEvTemplate(await tpl.save())).toMatch(/10 pages/);
  });
});

describe('EV materials', () => {
  const lines = [
    { id: '1', materialId: null, name: '6mm SWA', unit: 'm', cost: 3.2, qty: 25 },
    { id: '2', materialId: null, name: 'RCBO', unit: 'each', cost: 28, qty: 1 },
  ];
  it('replaces the standard allowance with an itemised list for the whole job, shown as one line', () => {
    const r = priceEv(input({ qty: 2, materials: { mode: 'itemised', lines } }), ev);
    expect(r.materialsTotal).toBe(108);
    expect(r.costLines.some((l) => l.key === 'materials')).toBe(false);
    expect(r.lines.map((l) => l.description)).toEqual(['Easee 7kW smart charger – supplied and installed', 'Installation materials']);
    expect(r.net).toBe((385 + 220 + 250) * 2 + 108);
    expect(r.cost).toBe((385 + 220) * 2 + 108);
  });

  it('options use the main materials, their own, or the standard allowance', async () => {
    const { priceEvOptions } = await import('../shared/ev');
    const q = input({
      materials: { mode: 'itemised', lines },
      options: [
        { id: 'b', name: 'B', chargerId: 'easee-7', qty: 1, relation: 'alternative' },
        { id: 'c', name: 'C', chargerId: 'easee-7', qty: 1, relation: 'alternative', materials: { mode: 'standard' } },
        { id: 'd', name: 'D', chargerId: 'easee-7', qty: 1, relation: 'addition' },
      ],
    });
    const [b, c, d] = priceEvOptions(q, ev);
    expect(b.materialsTotal).toBe(108);
    expect(c.net).toBe(955);
    expect(d.net).toBe(955);
  });
});

describe('EV final price', () => {
  it('sets the quote and each option to the prices typed in', async () => {
    const { priceEvOptions } = await import('../shared/ev');
    const q = input({ priceOverride: 900, options: [{ id: 'b', name: 'B', chargerId: 'easee-22', qty: 1, relation: 'alternative', priceOverride: 1300 }] });
    expect(priceEv(q, ev).net).toBe(900);
    expect(priceEv(q, ev).warnings.some((w) => /below the standard/.test(w))).toBe(true);
    expect(priceEvOptions(q, ev)[0].net).toBe(1300);
  });
});

describe('residential EV PDF', () => {
  it('shows the charger, materials and installation as one line at the full price, extras on their own', async () => {
    const { evPdfData } = await import('../shared/quoteDocs');
    const settings = settingsJson as unknown as Settings;
    const q = input({
      qty: 2,
      materials: { mode: 'itemised', lines: [
        { id: 'a', materialId: null, name: '6mm² 3-core SWA', unit: 'm', cost: 3.2, qty: 15 },
        { id: 'b', materialId: null, name: '40A Type A RCBO', unit: 'each', cost: 28, qty: 1 },
      ] },
      extras: [{ id: 'x', description: 'Extra 10 m of cable', cost: 40, price: 90 }],
      discount: { type: 'amount', value: 50 }, hideDiscount: true,
    });
    const r = priceEv(q, settings.ev);
    const d = evPdfData(q, r, settings);
    expect(d.listOnly).toBeFalsy();
    expect(d.rows).toHaveLength(2);
    expect(d.rows[0].description).toContain('supplied and installed');
    expect(d.rows[0].qty).toBe(2);
    expect(d.rows[1].description).toBe('Extra 10 m of cable');
    expect(d.rows.reduce((s, x) => s + x.amount, 0)).toBeCloseTo(r.net, 2);
    expect(d.subtotal).toBe(r.net);
    expect(d.discount).toBe(0);
    expect(d.total).toBe(r.gross);
  });

  it('uses the scope written by hand, and marks each option on its cost page', async () => {
    const { evPdfData } = await import('../shared/quoteDocs');
    const settings = settingsJson as unknown as Settings;
    const q = input({
      scopeText: { intro: 'First paragraph.\n\nSecond paragraph.', summary: ['Our summary.', '', 'Two years.'] },
      options: [{ id: 'o', name: 'Option B', chargerId: 'nexblue-7', qty: 1, relation: 'alternative' }],
    });
    const d = evPdfData(q, priceEv(q, settings.ev), settings);
    expect(d.scope.intro).toEqual(['First paragraph.', 'Second paragraph.']);
    expect(d.scope.summary).toEqual([{ heading: 'Project summary', text: 'Our summary.' }, { heading: 'Warranty', text: 'Two years.' }]);
    expect(d.costingTitle).toBe('Option A');
    expect(d.moreCostings![0].costingTitle).toBe('Option B');
    expect(d.moreCostings![0].costingSubtitle).toBe('Alternative to Option A');
  });

  it('knows how much scope text fits', async () => {
    const { introUse, summaryLines, notesLines } = await import('../shared/evScope');
    expect(introUse('x'.repeat(200))).toBeLessThan(1);
    expect(introUse('x'.repeat(1400))).toBeGreaterThan(1);
    expect(introUse(Array(12).fill('short').join('\n'))).toBeGreaterThan(1);
    expect(summaryLines(['x'.repeat(130), 'y', ''])).toBe(3);
    expect(notesLines('a\nb\nc')).toBe(3);
  });
});
