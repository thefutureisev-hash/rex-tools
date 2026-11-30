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
    const { buildEvPdf, EV_TEMPLATE } = await import('../shared/evPdf');
    const { evPdfData } = await import('../shared/quoteDocs');
    const settings = settingsJson as unknown as Settings;
    const tpl = await PDFDocument.create();
    for (let i = 0; i < 11; i++) tpl.addPage([595.28, 841.89]);
    tpl.setSubject(EV_TEMPLATE.id);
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
    const { buildEvPdf, EV_TEMPLATE } = await import('../shared/evPdf');
    const { evPdfData } = await import('../shared/quoteDocs');
    const tpl = await PDFDocument.create();
    for (let i = 0; i < 11; i++) tpl.addPage([595.28, 841.89]);
    tpl.setSubject(EV_TEMPLATE.id);
    const font = (w: string) => readFile(`node_modules/roboto-fontface/fonts/roboto/Roboto-${w}.woff`);
    const q = input({ options: [{ id: 'b', name: 'Option B', chargerId: 'easee-22', qty: 2, relation: 'alternative' }] });
    const data = evPdfData(q, priceEv(q, ev), settingsJson as unknown as Settings);
    expect(data.costingLabel).toBe('Option A: Easee 7kW smart charger');
    expect(data.moreCostings![0].costingLabel).toBe('Option B (alternative to Option A): 2 × Easee 22kW smart charger');
    const bytes = await buildEvPdf(data, { template: await tpl.save(), regular: await font('Regular'), medium: await font('Medium'), bold: await font('Bold') });
    expect((await PDFDocument.load(bytes)).getPageCount()).toBe(11);
  });
});
