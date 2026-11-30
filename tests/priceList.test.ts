import ExcelJS from 'exceljs';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

let mod: typeof import('../server/suppliers/priceList');
let suppliers: typeof import('../server/suppliers');
beforeAll(async () => {
  process.env.PRICE_DATA_DIR = await mkdtemp(path.join(tmpdir(), 'rex-prices-'));
  mod = await import('../server/suppliers/priceList');
  suppliers = await import('../server/suppliers');
});

async function sheet(rows: Record<string, unknown>[]) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await readFile('public/rex-price-list-template.xlsx'));
  const ws = wb.getWorksheet('Products')!;
  ws.spliceRows(2, 5); // the example rows
  const keys = (ws.getRow(1).values as string[]).slice(1);
  rows.forEach((r, i) => { ws.getRow(2 + i).values = keys.map((k) => r[k] ?? null) as ExcelJS.CellValue[]; });
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe('supplier price lists on the REX template', () => {
  it('skips the template example rows', async () => {
    const parsed = await mod.parsePriceList(await readFile('public/rex-price-list-template.xlsx'));
    expect(parsed.suppliers).toHaveLength(0);
    expect(parsed.skipped.every((s) => /example row/.test(s))).toBe(true);
  });

  it('reads several suppliers from one file, checks each row, and adds them to the price list', async () => {
    const buf = await sheet([
      { Supplier: 'Segen', Category: 'Panel', Brand: 'Aiko', Model: 'Aiko Neostar 2P 475W', 'Cost ex VAT (£)': 71.2, 'Watts (panels)': 475, 'Price date (YYYY-MM-DD)': '2026-12-01' },
      { Supplier: 'Segen', Category: 'Inverter', Brand: 'Sungrow', Model: 'SH10RT 10kW hybrid', 'Cost ex VAT (£)': 1390, 'AC kW (inverters)': 10, 'Phase (1 or 3)': 3, 'Hybrid (Y/N)': 'Y' },
      { Supplier: 'City Plumbing', Category: 'Battery', Brand: 'GivEnergy', Model: 'All in One 13.5', 'Cost ex VAT (£)': '£4,150.00', 'Battery kWh': 13.5, 'In stock (optional)': 4 },
      { Supplier: 'City Plumbing', Category: 'Panel', Brand: 'X', Model: 'No watts panel', 'Cost ex VAT (£)': 50 },
    ]);
    const r = await mod.importPriceList(buf);
    expect(r.suppliers.map((s) => [s.name, s.products.length])).toEqual([['Segen', 2], ['City Plumbing', 1]]);
    expect(r.skipped).toEqual([expect.stringMatching(/Row 5 .*panels need Watts/)]);
    const seg = r.suppliers[0].products;
    expect(seg[0]).toMatchObject({ category: 'panel', brand: 'Aiko', name: 'Neostar 2P 475W', watts: 475, costPrice: 71.2 });
    expect(seg[1]).toMatchObject({ category: 'inverter', acKw: 10, phase: 3, hybrid: true });
    expect(r.suppliers[1].products[0]).toMatchObject({ costPrice: 4150, capacityKwh: 13.5, stock: 4 });

    suppliers.clearCatalogCache();
    const cat = await suppliers.getCatalog(true);
    expect(cat.products.filter((p) => p.supplier === 'Segen')).toHaveLength(2);
    expect(cat.source).toMatch(/City Plumbing/);
  });

  it('replaces only the suppliers in the new file', async () => {
    await mod.importPriceList(await sheet([{ Supplier: 'Segen', Category: 'Panel', Brand: 'Aiko', Model: 'New 480W', 'Cost ex VAT (£)': 70, 'Watts (panels)': 480 }]));
    const list = await mod.listSupplierFiles();
    expect(list.map((s) => [s.name, s.products.length])).toEqual([['City Plumbing', 1], ['Segen', 1]]);
    await mod.removeSupplier('segen');
    expect((await mod.listSupplierFiles()).map((s) => s.name)).toEqual(['City Plumbing']);
  });

  it('refuses a file that is not the template', async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('Sheet1').addRow(['Name', 'Price']);
    await expect(mod.parsePriceList(Buffer.from(await wb.xlsx.writeBuffer()))).rejects.toThrow(/REX price list template/);
  });
});

describe('EV charger price lists', () => {
  async function evSheet(rows: Record<string, unknown>[]) {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await readFile('public/rex-ev-price-list-template.xlsx'));
    const ws = wb.getWorksheet('Chargers')!;
    const keys = (ws.getRow(1).values as string[]).slice(1);
    ws.spliceRows(2, 2);
    rows.forEach((r, i) => { ws.getRow(2 + i).values = keys.map((k) => r[k] ?? null) as ExcelJS.CellValue[]; });
    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  it('skips the template examples', async () => {
    const { parseEvPriceList } = await import('../server/suppliers/evPriceList');
    const r = await parseEvPriceList(await readFile('public/rex-ev-price-list-template.xlsx'));
    expect(r.suppliers).toHaveLength(0);
  });

  it('loads chargers, which then replace the built-in list, and bands them 7 / 22 kW', async () => {
    const { importEvPriceList } = await import('../server/suppliers/evPriceList');
    const { getSettings } = await import('../server/settings');
    const { chargerBand, priceEv } = await import('../shared/ev');
    const r = await importEvPriceList(await evSheet([
      { Supplier: 'EV Wholesale', Brand: 'Ohme', Model: 'Ohme Home Pro', 'Power kW': 7.4, 'Cost ex VAT (£)': 420 },
      { Supplier: 'EV Wholesale', Brand: 'Zappi', Model: 'Zappi 22kW', 'Power kW': 22, 'Cost ex VAT (£)': 690 },
      { Supplier: 'EV Wholesale', Brand: 'X', Model: 'No price', 'Power kW': 7 },
    ]));
    expect(r.suppliers[0].chargers.map((c) => [c.brand, c.name, c.power])).toEqual([['Ohme', 'Home Pro', 7.4], ['Zappi', '22kW', 22]]);
    expect(r.skipped).toEqual([expect.stringMatching(/no cost/)]);
    const s = await getSettings();
    expect(s.ev.chargers.map((c) => c.brand)).toEqual(['Ohme', 'Zappi']);
    expect(s.ev.chargers.map((c) => chargerBand(c))).toEqual(['7', '22']);
    const q = { client: { name: '', address: '', phone: '', email: '' }, reference: '', chargerId: s.ev.chargers[1].id, qty: 1, extras: [], discount: { type: 'percent' as const, value: 0 }, vatRate: 20 };
    expect(priceEv(q, s.ev).net).toBe(690 + 200 + 220 + 350);
  });
});

describe('EV materials list', () => {
  it('reads the Materials tab and keeps a supplier’s chargers when only materials are uploaded', async () => {
    const { importEvPriceList, uploadedChargers, uploadedMaterials } = await import('../server/suppliers/evPriceList');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await readFile('public/rex-ev-price-list-template.xlsx'));
    wb.getWorksheet('Chargers')!.spliceRows(2, 2);
    const m = wb.getWorksheet('Materials')!;
    const keys = (m.getRow(1).values as string[]).slice(1);
    m.spliceRows(2, 4);
    [{ Supplier: 'EV Wholesale', Item: '6mm² 3-core SWA cable', Unit: 'm', 'Cost ex VAT (£)': 3.4 }, { Supplier: 'EV Wholesale', Item: 'Type A RCBO 40A', 'Cost ex VAT (£)': 27 }]
      .forEach((r, i) => { m.getRow(2 + i).values = keys.map((k) => (r as Record<string, unknown>)[k] ?? null) as ExcelJS.CellValue[]; });
    const before = (await uploadedChargers()).length;
    const r = await importEvPriceList(Buffer.from(await wb.xlsx.writeBuffer()));
    expect(r.suppliers[0].materials.map((x) => [x.name, x.unit, x.cost])).toEqual([['6mm² 3-core SWA cable', 'm', 3.4], ['Type A RCBO 40A', 'each', 27]]);
    expect((await uploadedChargers()).length).toBe(before);
    expect((await uploadedMaterials()).map((x) => x.name)).toEqual(['6mm² 3-core SWA cable', 'Type A RCBO 40A']);
  });
});

describe('one combined supplier price list', () => {
  it('replaces every solar supplier, including a Midsummer sheet, when uploaded as the whole list', async () => {
    const { writePrivateJson, readPrivateJson } = await import('../server/storage');
    await writePrivateJson('midsummer.json', { products: [{ sku: 'MS-1' }] });
    await mod.importPriceList(await sheet([{ Supplier: 'Old Supplier', Category: 'Panel', Brand: 'A', Model: 'Old 400W', 'Cost ex VAT (£)': 50, 'Watts (panels)': 400 }]));
    await mod.importPriceList(await sheet([
      { Supplier: 'Midsummer Wholesale', Category: 'Panel', Brand: 'Trina', Model: 'Vertex S+ 455W', 'Cost ex VAT (£)': 49, 'Watts (panels)': 455 },
      { Supplier: 'Segen', Category: 'Panel', Brand: 'Aiko', Model: 'Neostar 480W', 'Cost ex VAT (£)': 60, 'Watts (panels)': 480 },
    ]), { replaceAll: true });
    expect((await mod.listSupplierFiles()).map((s) => s.name)).toEqual(['Midsummer Wholesale', 'Segen']);
    expect(await readPrivateJson('midsummer.json')).toBeNull();
  });
});
