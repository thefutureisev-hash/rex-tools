import ExcelJS from 'exceljs';
import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import type { Product, ProductCategory } from '../../shared/types';
import { PRIVATE_DIR, readPrivateJson, writePrivateJson } from '../storage';
import type { SupplierProvider } from './types';

/**
 * Price lists from any supplier, filled in on the REX price list template
 * (public/rex-price-list-template.xlsx). One file can hold one or several
 * suppliers; uploading replaces the products of each supplier named in the file,
 * and leaves the other suppliers as they are. Each supplier is kept in
 * PRICE_DATA_DIR/suppliers/<name>.json.
 */

export interface SupplierFile {
  name: string;
  priceDate?: string;
  importedAt: string;
  products: Omit<Product, 'supplier'>[];
}

export type Row = Record<string, unknown>;

const DIR = 'suppliers';
export const supplierSlug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'supplier';

export function cellValue(v: ExcelJS.CellValue): unknown {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (v && typeof v === 'object') {
    if ('result' in v) return v.result;
    if ('text' in v) return v.text;
    if ('richText' in v) return v.richText.map((t) => t.text).join('');
  }
  return v;
}
export const str = (v: unknown) => (v == null ? '' : String(v).trim());
export const num = (v: unknown) => {
  const n = typeof v === 'number' ? v : parseFloat(str(v).replace(/[£,\s]/g, ''));
  return Number.isFinite(n) ? n : null;
};
/** Value of the first column whose header starts with any of the names (case-insensitive) */
export const col = (r: Row, ...names: string[]) => {
  const key = Object.keys(r).find((k) => names.some((n) => k.toLowerCase().startsWith(n.toLowerCase())));
  return key ? r[key] : undefined;
};

const CATEGORIES: Record<string, ProductCategory> = {
  panel: 'panel', panels: 'panel', module: 'panel', modules: 'panel',
  inverter: 'inverter', inverters: 'inverter',
  battery: 'battery', batteries: 'battery',
  bundle: 'bundle', 'inverter + battery': 'bundle', 'inverter and battery': 'bundle',
};

export interface ParsedPriceList {
  suppliers: { name: string; priceDate?: string; products: Omit<Product, 'supplier'>[] }[];
  skipped: string[];
}

export async function parsePriceList(data: Buffer): Promise<ParsedPriceList> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(data as unknown as ArrayBuffer);
  const ws = wb.getWorksheet('Products') ?? wb.worksheets[0];
  if (!ws) throw new Error('The file has no sheets.');
  const header = (ws.getRow(1).values as ExcelJS.CellValue[]).map((v) => str(cellValue(v)));
  if (!header.some((h) => /^category/i.test(h)) || !header.some((h) => /^cost/i.test(h))) {
    throw new Error('This isn\'t the REX price list template: the first row needs the column headings (Supplier, Category, Brand, Model, Cost…). Download the template from Team & data.');
  }

  const bySupplier = new Map<string, { name: string; priceDate?: string; products: Omit<Product, 'supplier'>[] }>();
  const skipped: string[] = [];
  const seen = new Set<string>();
  ws.eachRow((row, n) => {
    if (n === 1) return;
    const r: Row = {};
    (row.values as ExcelJS.CellValue[]).forEach((v, i) => { if (header[i]) r[header[i]] = cellValue(v); });
    const supplier = str(col(r, 'supplier'));
    const brand = str(col(r, 'brand', 'make', 'manufacturer'));
    const model = str(col(r, 'model', 'product', 'description'));
    const catText = str(col(r, 'category', 'type')).toLowerCase();
    if (!supplier && !brand && !model) return; // blank row
    const where = `Row ${n}${model ? ` (${model})` : ''}`;
    if (/^example/i.test(supplier) || /^example/i.test(str(col(r, 'notes')))) return; // the template's example rows
    const category = CATEGORIES[catText];
    const cost = num(col(r, 'cost'));
    if (!supplier) { skipped.push(`${where}: no supplier`); return; }
    if (!category) { skipped.push(`${where}: category must be Panel, Inverter, Battery or Bundle`); return; }
    if (!model) { skipped.push(`${where}: no model`); return; }
    if (cost == null || cost <= 0) { skipped.push(`${where}: no cost`); return; }

    const watts = num(col(r, 'watts', 'panel w'));
    const acKw = num(col(r, 'ac kw', 'inverter kw', 'kw ac'));
    const maxDc = num(col(r, 'max dc'));
    const phase = num(col(r, 'phase'));
    const hybridText = str(col(r, 'hybrid')).toLowerCase();
    const kwh = num(col(r, 'battery kwh', 'kwh'));
    const stock = num(col(r, 'stock', 'in stock'));
    const lead = num(col(r, 'lead'));
    if (category === 'panel' && !watts) { skipped.push(`${where}: panels need Watts`); return; }
    if ((category === 'inverter' || category === 'bundle') && !acKw) { skipped.push(`${where}: inverters need AC kW`); return; }
    if ((category === 'battery' || category === 'bundle') && !kwh) { skipped.push(`${where}: batteries need kWh`); return; }

    const code = str(col(r, 'supplier code', 'sku', 'code'));
    let sku = `${supplierSlug(supplier)}:${code || supplierSlug(`${brand} ${model}`)}`;
    for (let i = 2; seen.has(sku); i++) sku = `${sku.replace(/~\d+$/, '')}~${i}`;
    seen.add(sku);

    const p: Omit<Product, 'supplier'> = {
      sku, category, brand, name: brand && model.toLowerCase().startsWith(brand.toLowerCase()) ? model.slice(brand.length).trim() : model,
      costPrice: Math.round(cost * 100) / 100,
      stock: stock == null ? null : Math.max(0, Math.round(stock)),
      leadTimeDays: lead ?? 0,
    };
    if (category === 'panel') p.watts = watts!;
    if (category === 'inverter' || category === 'bundle') {
      p.acKw = acKw!;
      p.maxDcKw = maxDc ?? acKw! * 1.5;
      p.phase = phase === 3 ? 3 : 1;
      p.hybrid = category === 'bundle' || /^(y|yes|true|1|hybrid)/.test(hybridText);
    }
    if (category === 'battery' || category === 'bundle') p.capacityKwh = kwh!;
    const notes = str(col(r, 'notes'));
    if (notes) p.notes = notes;

    const key = supplier.toLowerCase();
    if (!bySupplier.has(key)) bySupplier.set(key, { name: supplier, products: [] });
    const s = bySupplier.get(key)!;
    s.products.push(p);
    const date = str(col(r, 'price date', 'date'));
    if (/^\d{4}-\d{2}-\d{2}/.test(date) && (!s.priceDate || date < s.priceDate)) s.priceDate = date.slice(0, 10);
  });
  return { suppliers: [...bySupplier.values()], skipped };
}

/** The Midsummer sheet's entry in the supplier list (its own format, uploaded as it comes) */
export const MIDSUMMER_SLUG = 'midsummer-sheet';

/**
 * The REX template holds the whole solar price list (every supplier, Midsummer
 * included), so uploading it replaces all supplier prices, including a
 * Midsummer sheet uploaded in Midsummer's own format.
 */
export async function importPriceList(data: Buffer, o: { replaceAll?: boolean } = {}) {
  const parsed = await parsePriceList(data);
  if (!parsed.suppliers.length) throw new Error(`No products found.${parsed.skipped.length ? ` ${parsed.skipped.slice(0, 5).join('; ')}` : ''}`);
  if (o.replaceAll) {
    await rm(path.join(PRIVATE_DIR, DIR), { recursive: true, force: true });
    await rm(path.join(PRIVATE_DIR, 'midsummer.json'), { force: true });
  }
  const importedAt = new Date().toISOString();
  for (const s of parsed.suppliers) {
    await writePrivateJson(`${DIR}/${supplierSlug(s.name)}.json`, { ...s, priceDate: s.priceDate ?? importedAt.slice(0, 10), importedAt } satisfies SupplierFile);
  }
  return parsed;
}

export async function listSupplierFiles(): Promise<(SupplierFile & { slug: string })[]> {
  let names: string[] = [];
  try {
    names = (await readdir(path.join(PRIVATE_DIR, DIR))).filter((n) => n.endsWith('.json'));
  } catch { /* none yet */ }
  const files = await Promise.all(names.map(async (n) => {
    const f = await readPrivateJson<SupplierFile>(`${DIR}/${n}`);
    return f ? { ...f, slug: n.replace(/\.json$/, '') } : null;
  }));
  return files.filter((f): f is SupplierFile & { slug: string } => !!f).sort((a, b) => a.name.localeCompare(b.name));
}

export async function removeSupplier(slug: string) {
  if (!/^[a-z0-9-]+$/.test(slug)) throw new Error('Unknown supplier.');
  if (slug === MIDSUMMER_SLUG) {
    await rm(path.join(PRIVATE_DIR, 'midsummer.json'), { force: true });
    return;
  }
  await rm(path.join(PRIVATE_DIR, DIR, `${slug}.json`), { force: true });
}

/** One provider per supplier price list uploaded on the template */
export async function priceListProviders(): Promise<SupplierProvider[]> {
  return (await listSupplierFiles()).map((f) => ({
    name: f.name,
    live: false,
    load: async () => ({ products: f.products, priceDate: f.priceDate }),
  }));
}
