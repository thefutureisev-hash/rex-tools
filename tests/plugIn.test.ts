import { describe, expect, it } from 'vitest';
import settingsJson from '../data/settings.json';
import { pdfFileName } from '../shared/fileName';
import { plugInSystemText, pricePlugIn, type PlugInInput } from '../shared/plugIn';
import { plugInPdfData } from '../shared/plugInDocs';
import type { Settings } from '../shared/types';

const settings = settingsJson as unknown as Settings;
const s = { ...settings.plugIn, labourMarkupPct: 35, materialsMarkupPct: 25 };
const input = (o: Partial<PlugInInput> = {}): PlugInInput => ({
  client: { name: 'Sam Client', address: '1 Test Road, London', phone: '', email: '' },
  reference: 'REX-1', brand: 'ecoflow', system: 'STREAM Ultra', capacityKwh: 3.84, panels: 2,
  labour: [{ id: 'l1', description: 'Installation, set-up and commissioning', unit: 'job', qty: 1, cost: 0, price: 300 }],
  materials: [
    { id: 'm1', description: 'EcoFlow STREAM battery', unit: 'each', qty: 1, cost: 1000, price: null },
    { id: 'm2', description: 'Outdoor 13A socket or fused spur', unit: 'each', qty: 2, cost: 20, price: 45 },
  ],
  discount: { type: 'percent', value: 0 }, vatRate: 20,
  ...o,
});

describe('plug-in battery pricing', () => {
  it('prices materials at cost plus markup unless a price is typed, and labour at its rate', () => {
    const r = pricePlugIn(input(), s);
    expect(r.clientLines.map((l) => [l.description, l.qty, l.amount])).toEqual([
      ['EcoFlow STREAM battery', 1, 1250],
      ['Outdoor 13A socket or fused spur', 2, 90],
      ['Installation, set-up and commissioning', 1, 300],
    ]);
    expect(r.subtotal).toBe(1640);
    expect(r.vat).toBe(328);
    expect(r.gross).toBe(1968);
    expect(r.cost).toBe(1040);
    expect(r.profit).toBe(600);
    expect(r.payments.map((p) => p.amount)).toEqual([984, 984]);
    expect(r.warnings).toEqual([]);
  });

  it('labour with only a cost is charged at cost plus the labour markup', () => {
    const r = pricePlugIn(input({ labour: [{ id: 'l', description: 'Installation', unit: 'hour', qty: 3, cost: 40, price: null }] }), s);
    expect(r.clientLines.at(-1)!.amount).toBe(162);
    expect(r.costs.labour).toBe(120);
  });

  it('applies a discount, a final price and warns about missing parts', () => {
    expect(pricePlugIn(input({ discount: { type: 'amount', value: 140 } }), s).net).toBe(1500);
    const o = pricePlugIn(input({ priceOverride: 2000 }), s);
    expect(o.net).toBe(2000);
    expect(o.discount).toBe(0);
    const w = pricePlugIn(input({ labour: [], materials: [] }), s).warnings.join(' ');
    expect(w).toMatch(/No labour/);
    expect(w).toMatch(/supplied by REX/);
    expect(pricePlugIn(input({ labour: [], materials: [], clientSupplied: true }), s).warnings.join(' ')).not.toMatch(/supplied by REX/);
    expect(pricePlugIn(input({ priceOverride: 500 }), s).warnings.join(' ')).toMatch(/below cost/);
  });

  it('describes the system and builds the PDF data', () => {
    expect(plugInSystemText(input())).toBe('EcoFlow STREAM Ultra (3.84 kWh) with 2 solar panels');
    expect(plugInSystemText(input({ brand: 'anker', system: 'Anker SOLIX Solarbank 3', capacityKwh: null, panels: null }))).toBe('Anker SOLIX Solarbank 3');
    const q = input({ discount: { type: 'percent', value: 10 }, hideDiscount: true });
    const r = pricePlugIn(q, s);
    const d = plugInPdfData(q, r, settings);
    expect(d.scope.intro[0]).toMatch(/^Sam Client is looking to have EcoFlow STREAM Ultra \(3\.84 kWh\) with 2 solar panels supplied and installed at 1 Test Road/);
    expect(d.discount).toBe(0);
    expect(d.rows.reduce((t, x) => t + x.amount, 0)).toBeCloseTo(r.net, 2);
    expect(d.total).toBe(r.gross);
    expect(d.scope.works).toContain('Outdoor 13A socket or fused spur × 2.');
    const own = plugInPdfData(input({ clientSupplied: true }), pricePlugIn(input({ clientSupplied: true }), s), settings);
    expect(own.scope.works[0]).toMatch(/^Installation of /);
    expect(own.scope.works.some((w) => /STREAM battery\./.test(w))).toBe(false);
  });

  it('names the PDF as a plug-in battery quotation', () => {
    expect(pdfFileName('1 Test Road', 'battery', new Date('2026-12-21'))).toBe('REX Plug-In Battery Quotation - 1 Test Road - 2026-12-21.pdf');
  });
});

describe('plug-in battery PDF on the current template (v3)', () => {
  it('leaves out the EV project pages', async () => {
    const { readFile } = await import('node:fs/promises');
    const { PDFDocument } = await import('pdf-lib');
    const { buildEvPdf, EV_TEMPLATE } = await import('../shared/evPdf');
    const tpl = await PDFDocument.create();
    for (let i = 0; i < 10; i++) tpl.addPage([595.5, 842.25]);
    tpl.setSubject(EV_TEMPLATE.id);
    const font = (w: string) => readFile(`node_modules/roboto-fontface/fonts/roboto/Roboto-${w}.woff`);
    const fonts = { regular: await font('Regular'), medium: await font('Medium'), bold: await font('Bold') };
    const q = input();
    const pdf = await PDFDocument.load(await buildEvPdf(plugInPdfData(q, pricePlugIn(q, s), settings), { template: await tpl.save(), ...fonts }));
    // cover, about, services, scope, costing, next steps, 1 × project work (solar and battery)
    expect(pdf.getPageCount()).toBe(7);
  });
});
