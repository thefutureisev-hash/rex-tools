/**
 * Builds public/rex-price-list-template.xlsx: the sheet staff fill in with a
 * supplier's prices and upload on Team & data. Run after changing the columns:
 *   npx tsx scripts/make-price-template.mts
 */
import ExcelJS from 'exceljs';

const wb = new ExcelJS.Workbook();
wb.creator = 'REX Quote Builder';

const cols = [
  { header: 'Supplier', key: 'supplier', width: 22 },
  { header: 'Supplier code', key: 'code', width: 16 },
  { header: 'Category', key: 'category', width: 12 },
  { header: 'Brand', key: 'brand', width: 14 },
  { header: 'Model', key: 'model', width: 40 },
  { header: 'Cost ex VAT (£)', key: 'cost', width: 15 },
  { header: 'Watts (panels)', key: 'watts', width: 14 },
  { header: 'AC kW (inverters)', key: 'ackw', width: 16 },
  { header: 'Max DC kW (inverters, optional)', key: 'maxdc', width: 18 },
  { header: 'Phase (1 or 3)', key: 'phase', width: 13 },
  { header: 'Hybrid (Y/N)', key: 'hybrid', width: 12 },
  { header: 'Battery kWh', key: 'kwh', width: 12 },
  { header: 'In stock (optional)', key: 'stock', width: 14 },
  { header: 'Lead time days (optional)', key: 'lead', width: 14 },
  { header: 'Price date (YYYY-MM-DD)', key: 'date', width: 16 },
  { header: 'Notes', key: 'notes', width: 40 },
];

const ws = wb.addWorksheet('Products', { views: [{ state: 'frozen', ySplit: 1 }] });
ws.columns = cols;
const head = ws.getRow(1);
head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF00281F' } };
head.height = 32;
head.alignment = { vertical: 'middle', wrapText: true };

const ex = 'EXAMPLE – delete this row';
ws.addRows([
  { supplier: ex, code: 'PNL-450', category: 'Panel', brand: 'Brand', model: 'Example 450W mono panel', cost: 62.5, watts: 450, date: '2026-12-01' },
  { supplier: ex, code: 'INV-5', category: 'Inverter', brand: 'Brand', model: 'Example 5kW single-phase string inverter', cost: 410, ackw: 5, phase: 1, hybrid: 'N', date: '2026-12-01' },
  { supplier: ex, code: 'INV-10H', category: 'Inverter', brand: 'Brand', model: 'Example 10kW three-phase hybrid inverter', cost: 1450, ackw: 10, phase: 3, hybrid: 'Y', date: '2026-12-01' },
  { supplier: ex, code: 'BAT-5', category: 'Battery', brand: 'Brand', model: 'Example 5kWh battery module', cost: 1100, kwh: 5, date: '2026-12-01' },
  { supplier: ex, code: 'KIT-5-10', category: 'Bundle', brand: 'Brand', model: 'Example 5kW hybrid + 10kWh battery kit', cost: 3200, ackw: 5, phase: 1, kwh: 10, date: '2026-12-01', notes: 'Bundle = inverter and battery sold together' },
]);
for (let r = 2; r <= 6; r++) ws.getRow(r).font = { italic: true, color: { argb: 'FF808080' } };

// Drop-downs for the columns with fixed answers, down to row 2000
for (let r = 2; r <= 2000; r++) {
  ws.getCell(`C${r}`).dataValidation = { type: 'list', allowBlank: true, formulae: ['"Panel,Inverter,Battery,Bundle"'] };
  ws.getCell(`J${r}`).dataValidation = { type: 'list', allowBlank: true, formulae: ['"1,3"'] };
  ws.getCell(`K${r}`).dataValidation = { type: 'list', allowBlank: true, formulae: ['"Y,N"'] };
  ws.getCell(`F${r}`).numFmt = '£#,##0.00';
}

const help = wb.addWorksheet('How to fill in');
help.columns = [{ width: 110 }];
const lines = [
  ['REX price list template', true],
  ['This one sheet is the whole solar price list: put every supplier on it, Midsummer included.', false],
  ['', false],
  ['1. One row per product on the "Products" sheet. Delete the grey EXAMPLE rows.', false],
  ['2. Supplier: the supplier\'s name, the same on every row for that supplier (e.g. "City Plumbing" or "Segen").', false],
  ['   Uploading it replaces ALL solar supplier prices with what is in the file (the previous list can be restored with Undo on Team & data).', false],
  ['3. Category: Panel, Inverter, Battery or Bundle (an inverter and battery sold together as one price).', false],
  ['4. Cost ex VAT: our trade price per item, excluding VAT.', false],
  ['5. Fill in the size column for the category:', false],
  ['   Panel: Watts.   Inverter: AC kW, Phase (1 or 3), Hybrid (Y if it can take a battery).   Battery: Battery kWh.   Bundle: AC kW, Phase and Battery kWh.', false],
  ['6. Optional: Supplier code (keeps products distinct), In stock, Lead time, Price date, Notes (shown as a warning when the product is chosen).', false],
  ['7. Save as .xlsx and upload it on Team & data → "Supplier price list". The upload summary lists any rows that were skipped and why.', false],
  ['', false],
  ['Tip: paste the supplier\'s product list into Brand / Model / Cost first, then fill the size columns. Keep the first row (headings) as it is.', false],
] as const;
lines.forEach(([text, bold], i) => {
  const c = help.getCell(`A${i + 1}`);
  c.value = text;
  c.font = { bold, size: bold ? 14 : 11 };
  c.alignment = { wrapText: true };
});

await wb.xlsx.writeFile('public/rex-price-list-template.xlsx');
console.log('Wrote public/rex-price-list-template.xlsx');

// ---------- EV charger price list ----------
const ev = new ExcelJS.Workbook();
ev.creator = 'REX Quote Builder';
const evs = ev.addWorksheet('Chargers', { views: [{ state: 'frozen', ySplit: 1 }] });
evs.columns = [
  { header: 'Supplier', key: 'supplier', width: 22 },
  { header: 'Supplier code', key: 'code', width: 16 },
  { header: 'Brand', key: 'brand', width: 14 },
  { header: 'Model', key: 'model', width: 40 },
  { header: 'Power kW', key: 'power', width: 11 },
  { header: 'Cost ex VAT (£)', key: 'cost', width: 15 },
  { header: 'Price date (YYYY-MM-DD)', key: 'date', width: 16 },
  { header: 'Notes', key: 'notes', width: 40 },
];
const evHead = evs.getRow(1);
evHead.font = { bold: true, color: { argb: 'FFFFFFFF' } };
evHead.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF00281F' } };
evHead.height = 32;
evHead.alignment = { vertical: 'middle', wrapText: true };
evs.addRows([
  { supplier: ex, code: 'EV-7', brand: 'Brand', model: 'Example 7kW smart charger, tethered', power: 7, cost: 385, date: '2026-12-01' },
  { supplier: ex, code: 'EV-22', brand: 'Brand', model: 'Example 22kW three-phase smart charger', power: 22, cost: 580, date: '2026-12-01' },
]);
for (let r = 2; r <= 3; r++) evs.getRow(r).font = { italic: true, color: { argb: 'FF808080' } };
for (let r = 2; r <= 1000; r++) {
  evs.getCell(`E${r}`).dataValidation = { type: 'list', allowBlank: true, formulae: ['"3.7,7,7.4,11,22"'] };
  evs.getCell(`F${r}`).numFmt = '£#,##0.00';
}
const mat = ev.addWorksheet('Materials', { views: [{ state: 'frozen', ySplit: 1 }] });
mat.columns = [
  { header: 'Supplier', key: 'supplier', width: 22 },
  { header: 'Supplier code', key: 'code', width: 16 },
  { header: 'Category', key: 'category', width: 18 },
  { header: 'Item', key: 'item', width: 46 },
  { header: 'Unit', key: 'unit', width: 10 },
  { header: 'Cost ex VAT (£)', key: 'cost', width: 15 },
  { header: 'Notes', key: 'notes', width: 40 },
];
const matHead = mat.getRow(1);
matHead.font = { bold: true, color: { argb: 'FFFFFFFF' } };
matHead.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF00281F' } };
matHead.height = 32;
matHead.alignment = { vertical: 'middle', wrapText: true };
mat.addRows([
  { supplier: ex, code: 'SWA6-3', category: 'Cable', item: '6mm² 3-core SWA cable', unit: 'm', cost: 3.2 },
  { supplier: ex, code: 'SWA10-5', category: 'Cable', item: '10mm² 5-core SWA cable', unit: 'm', cost: 7.8 },
  { supplier: ex, code: 'TRAY100', category: 'Containment', item: '100mm cable tray, 3m length', unit: 'each', cost: 14 },
  { supplier: ex, code: 'RCBO40', category: 'Protection', item: '40A Type A RCBO', unit: 'each', cost: 28 },
  { supplier: ex, code: 'ISO40', category: 'Protection', item: '40A outdoor isolator', unit: 'each', cost: 18 },
  { supplier: ex, code: 'TPN-8', category: 'Boards', item: '8-way TP&N distribution board', unit: 'each', cost: 220 },
  { supplier: ex, code: 'POST-D', category: 'Posts', item: 'Double charger post', unit: 'each', cost: 250 },
  { supplier: ex, code: 'GLAND20', category: 'Fixings & sundries', item: '20mm SWA gland kit', unit: 'each', cost: 4.5 },
]);
for (let r = 2; r <= 9; r++) mat.getRow(r).font = { italic: true, color: { argb: 'FF808080' } };
for (let r = 2; r <= 1000; r++) {
  mat.getCell(`E${r}`).dataValidation = { type: 'list', allowBlank: true, formulae: ['"each,m,pack,box,set"'] };
  mat.getCell(`F${r}`).numFmt = '£#,##0.00';
}

const evHelp = ev.addWorksheet('How to fill in');
evHelp.columns = [{ width: 110 }];
([
  ['REX EV charger price list', true],
  ['Once uploaded, these chargers replace the built-in list on EV quotes and on solar quotes with EV charging.', false],
  ['', false],
  ['1. One row per charger on the "Chargers" sheet. Delete the grey EXAMPLE rows.', false],
  ['2. Supplier: the supplier\'s name, the same on every row for that supplier. Several suppliers can share one file.', false],
  ['   Uploading replaces the chargers of each supplier in the file; other suppliers stay as they are.', false],
  ['3. Power kW: up to 7.4 kW counts as single-phase and uses the 7 kW standard install (materials, labour, profit);', false],
  ['   above 7.4 kW (11, 22 kW) counts as three-phase and uses the 22 kW standard install.', false],
  ['4. Cost ex VAT: our trade price for the charger only, excluding VAT. Materials, labour and profit are added by the app.', false],
  ['5. Materials tab: the items to pick from on commercial EV quotes and itemised residential ones (cable per metre, tray, RCBOs, boards, posts…).', false],
  ['   Item, Unit (each, m…) and Cost ex VAT per unit. Category (optional, e.g. Cable, Containment, Protection, Boards, Posts) groups the list on the quote.', false],
  ['   A file can have chargers, materials or both; a supplier\'s other list is kept.', false],
  ['   On the quote, itemised materials appear as one "Installation materials" line; the items are not listed on the PDF.', false],
  ['6. Save as .xlsx and upload it on Team & data → "EV charger price lists".', false],
] as const).forEach(([text, bold], i) => {
  const c = evHelp.getCell(`A${i + 1}`);
  c.value = text;
  c.font = { bold, size: bold ? 14 : 11 };
  c.alignment = { wrapText: true };
});
await ev.xlsx.writeFile('public/rex-ev-price-list-template.xlsx');
console.log('Wrote public/rex-ev-price-list-template.xlsx');
