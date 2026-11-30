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
