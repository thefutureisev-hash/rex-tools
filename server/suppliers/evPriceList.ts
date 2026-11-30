import ExcelJS from 'exceljs';
import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import type { EvCharger, EvMaterial } from '../../shared/ev';
import { PRIVATE_DIR, readPrivateJson, writePrivateJson } from '../storage';
import { cellValue, col, num, str, supplierSlug, type Row } from './priceList';

/**
 * EV charger prices from any supplier, on the REX EV price list template
 * (public/rex-ev-price-list-template.xlsx). Once any are uploaded they replace the
 * built-in charger list. Uploading replaces the chargers of each supplier in the
 * file; others are kept. Stored in PRICE_DATA_DIR/ev-suppliers/<name>.json.
 */

const DIR = 'ev-suppliers';

export interface EvSupplierFile { name: string; priceDate?: string; importedAt: string; chargers: EvCharger[]; materials?: EvMaterial[] }

export async function parseEvPriceList(data: Buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(data as unknown as ArrayBuffer);
  const ws = wb.getWorksheet('Chargers') ?? wb.worksheets[0];
  if (!ws) throw new Error('The file has no sheets.');
  const header = (ws.getRow(1).values as ExcelJS.CellValue[]).map((v) => str(cellValue(v)));
  const matSheet = wb.getWorksheet('Materials');
  if (!matSheet && (!header.some((h) => /^power/i.test(h)) || !header.some((h) => /^cost/i.test(h)))) {
    throw new Error('This isn\'t the REX EV price list template: the first row needs the column headings (Supplier, Brand, Model, Power kW, Cost…). Download it from Team & data.');
  }
  const bySupplier = new Map<string, { name: string; priceDate?: string; chargers: EvCharger[]; materials: EvMaterial[] }>();
  const supplierEntry = (name: string) => {
    const key = name.toLowerCase();
    if (!bySupplier.has(key)) bySupplier.set(key, { name, chargers: [], materials: [] });
    return bySupplier.get(key)!;
  };
  const skipped: string[] = [];
  const seen = new Set<string>();
  ws.eachRow((row, n) => {
    if (n === 1) return;
    const r: Row = {};
    (row.values as ExcelJS.CellValue[]).forEach((v, i) => { if (header[i]) r[header[i]] = cellValue(v); });
    const supplier = str(col(r, 'supplier'));
    const brand = str(col(r, 'brand', 'make'));
    const model = str(col(r, 'model', 'product'));
    if (!supplier && !brand && !model) return;
    const where = `Row ${n}${model ? ` (${model})` : ''}`;
    if (/^example/i.test(supplier)) return; // the template's example rows
    const power = num(col(r, 'power'));
    const cost = num(col(r, 'cost'));
    if (!supplier) { skipped.push(`${where}: no supplier`); return; }
    if (!brand && !model) { skipped.push(`${where}: no brand or model`); return; }
    if (!power || power <= 0) { skipped.push(`${where}: no power (kW)`); return; }
    if (cost == null || cost <= 0) { skipped.push(`${where}: no cost`); return; }
    const code = str(col(r, 'supplier code', 'code', 'sku'));
    let id = `${supplierSlug(supplier)}:${code || supplierSlug(`${brand} ${model}`)}`;
    for (let i = 2; seen.has(id); i++) id = `${id.replace(/~\d+$/, '')}~${i}`;
    seen.add(id);
    const s = supplierEntry(supplier);
    s.chargers.push({
      id, brand, supplier,
      name: model ? (brand && model.toLowerCase().startsWith(brand.toLowerCase()) ? model.slice(brand.length).trim() : model) : `${power}kW charger`,
      power, cost: Math.round(cost * 100) / 100,
    });
    const date = str(col(r, 'price date', 'date'));
    if (/^\d{4}-\d{2}-\d{2}/.test(date) && (!s.priceDate || date < s.priceDate)) s.priceDate = date.slice(0, 10);
  });

  // Materials tab: Supplier, Supplier code, Category (optional), Item, Unit, Cost
  if (matSheet) {
    const mh = (matSheet.getRow(1).values as ExcelJS.CellValue[]).map((v) => str(cellValue(v)));
    matSheet.eachRow((row, n) => {
      if (n === 1) return;
      const r: Row = {};
      (row.values as ExcelJS.CellValue[]).forEach((v, i) => { if (mh[i]) r[mh[i]] = cellValue(v); });
      const supplier = str(col(r, 'supplier'));
      const item = str(col(r, 'item', 'description', 'name'));
      if (!supplier && !item) return;
      const where = `Materials row ${n}${item ? ` (${item})` : ''}`;
      if (/^example/i.test(supplier)) return; // the template's example rows
      const cost = num(col(r, 'cost'));
      if (!supplier) { skipped.push(`${where}: no supplier`); return; }
      if (!item) { skipped.push(`${where}: no item`); return; }
      if (cost == null || cost <= 0) { skipped.push(`${where}: no cost`); return; }
      const code = str(col(r, 'supplier code', 'code', 'sku'));
      let id = `${supplierSlug(supplier)}:m:${code || supplierSlug(item)}`;
      for (let i = 2; seen.has(id); i++) id = `${id.replace(/~\d+$/, '')}~${i}`;
      seen.add(id);
      const category = str(col(r, 'category', 'type'));
      supplierEntry(supplier).materials.push({ id, supplier, name: item, unit: str(col(r, 'unit')) || 'each', cost: Math.round(cost * 100) / 100, ...(category ? { category } : {}) });
    });
  }
  return { suppliers: [...bySupplier.values()], skipped };
}

export async function importEvPriceList(data: Buffer) {
  const parsed = await parseEvPriceList(data);
  if (!parsed.suppliers.length) throw new Error(`No chargers or materials found.${parsed.skipped.length ? ` ${parsed.skipped.slice(0, 5).join('; ')}` : ''}`);
  const importedAt = new Date().toISOString();
  for (const s of parsed.suppliers) {
    // A file with only chargers (or only materials) for a supplier keeps that supplier's other list
    const file = `${DIR}/${supplierSlug(s.name)}.json`;
    const old = await readPrivateJson<EvSupplierFile>(file);
    await writePrivateJson(file, {
      ...s,
      chargers: s.chargers.length ? s.chargers : old?.chargers ?? [],
      materials: s.materials.length ? s.materials : old?.materials ?? [],
      priceDate: s.priceDate ?? importedAt.slice(0, 10), importedAt,
    } satisfies EvSupplierFile);
  }
  return parsed;
}

export async function listEvSupplierFiles(): Promise<(EvSupplierFile & { slug: string })[]> {
  let names: string[] = [];
  try {
    names = (await readdir(path.join(PRIVATE_DIR, DIR))).filter((n) => n.endsWith('.json'));
  } catch { /* none yet */ }
  const files = await Promise.all(names.map(async (n) => {
    const f = await readPrivateJson<EvSupplierFile>(`${DIR}/${n}`);
    return f ? { ...f, slug: n.replace(/\.json$/, '') } : null;
  }));
  return files.filter((f): f is EvSupplierFile & { slug: string } => !!f).sort((a, b) => a.name.localeCompare(b.name));
}

export async function removeEvSupplier(slug: string) {
  if (!/^[a-z0-9-]+$/.test(slug)) throw new Error('Unknown supplier.');
  await rm(path.join(PRIVATE_DIR, DIR, `${slug}.json`), { force: true });
}

/** All uploaded EV materials, by name */
export async function uploadedMaterials(): Promise<EvMaterial[]> {
  return (await listEvSupplierFiles()).flatMap((f) => f.materials ?? []).sort((a, b) => a.name.localeCompare(b.name));
}

/** All uploaded chargers, cheapest first within each power; empty when none uploaded */
export async function uploadedChargers(): Promise<EvCharger[]> {
  return (await listEvSupplierFiles()).flatMap((f) => f.chargers).sort((a, b) => a.power - b.power || a.cost - b.cost);
}
