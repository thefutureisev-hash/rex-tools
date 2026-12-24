import ExcelJS from 'exceljs';
import { discountLabel } from '../shared/discountLabel';
import type { EvCharger } from '../shared/ev';
import type { Line } from '../shared/types';
import type { PricedQuote } from './quotePdfs';
import type { SavedQuote } from './quotes';

/**
 * The internal costing for a quote as a spreadsheet: every cost line, the price,
 * margin and profit, per option. Saved in the project's Drive folder (converted
 * to a Google Sheet). Internal only: never sent to a client.
 */

type Row = { item: string; qty?: number | null; unitCost?: number | null; cost?: number | null; sell?: number | null };
type Figure = [label: string, value: number | null | undefined, format?: 'money' | 'pct' | 'num'];
interface Section { title: string; note?: string; rows: Row[]; figures: Figure[] }

const chargerName = (c: EvCharger | null) => (c ? `${c.brand} ${c.name}`.trim() : 'Charger');
const pct = (part: number, whole: number) => (whole ? (part / whole) * 100 : 0);
const lineRow = (l: Line): Row => ({
  item: l.description + (l.overridden ? ' (cost entered by hand)' : ''),
  qty: l.qty, unitCost: l.category === 'package' ? null : l.unitCost, cost: l.category === 'package' ? null : l.cost,
  // Items included in a package price have no price of their own
  sell: l.sell || null,
});

function developer(p: Extract<PricedQuote, { kind: 'developer' }>): Section[] {
  const options = p.result.options?.length ? p.result.options : [{ key: 'A', name: '', result: p.result }];
  const out: Section[] = [];
  for (const o of options) {
    const r = o.result;
    const prefix = options.length > 1 ? `${o.name}: ` : '';
    for (const h of r.houseTypes) {
      out.push({
        title: `${prefix}${h.name} – ${h.plots} plot${h.plots === 1 ? '' : 's'}, ${h.kWp.toFixed(2)} kWp each`,
        note: 'Quantities, costs and prices are per plot',
        rows: h.lines.map(lineRow),
        figures: [
          ['Cost per plot', h.costPerPlot], ['Price per plot', h.sellPerPlot],
          ['Cost, all plots', h.costTotal], ['Price, all plots', h.sellTotal],
          ...(h.volumeDiscount ? [['Volume discount per plot', h.volumeDiscount] as Figure] : []),
          ...(h.unitTopUp ? [['Added per plot to reach minimum profit', h.unitTopUp] as Figure] : []),
        ],
      });
    }
    if (r.projectLines.length) out.push({ title: `${prefix}Project items (whole site)`, rows: r.projectLines.map(lineRow), figures: [] });
    if (r.ev) {
      const e = r.ev.result;
      out.push({
        title: `${prefix}EV charging (${r.ev.mode === 'included' ? 'included in the total' : 'optional extra'})`,
        rows: [
          ...e.chargerLines.map((c) => ({ item: chargerName(c.charger), qty: c.qty, cost: c.cost })),
          { item: 'Materials', cost: e.costs.materials }, { item: 'Labour', cost: e.costs.labour },
          { item: 'Groundworks', cost: e.costs.groundworks }, { item: 'Other costs', cost: e.costs.other },
        ].filter((x) => x.cost),
        figures: [['Cost', e.cost], ['Price ex VAT', e.net], ['Profit', e.profit], ['Profit %', e.profitPct, 'pct']],
      });
    }
    const t = r.totals;
    out.push({
      title: `${prefix}Totals`,
      rows: [],
      figures: [
        ['Plots', t.plots, 'num'], ['System size, kWp', t.kWp, 'num'], ['Annual generation, kWh', t.annualKwh, 'num'],
        ['Cost', t.cost], ['Safety net on costs', t.contingency],
        ['Price before discount', t.subtotal], [discountLabel(t.discountPct), t.discount ? -t.discount : 0],
        ...(t.solarNet !== undefined && t.solarNet !== t.net ? [['Solar price ex VAT', t.solarNet] as Figure] : []),
        ['Price ex VAT', t.net], ['VAT', t.vat], ['Total inc VAT', t.gross],
        ['Margin (price less cost)', t.margin], ['Margin %', t.marginPct, 'pct'],
        ['Profit (after safety net)', t.profit], ['Profit %', t.profitPct, 'pct'],
        ...(t.topUp ? [['Set-up charge added to reach minimum profit', t.topUp] as Figure] : []),
      ],
    });
  }
  return out;
}

function residential(p: Extract<PricedQuote, { kind: 'residential' }>): Section[] {
  const all = [{ name: '', r: p.result }, ...p.result.options.map((o) => ({ name: o.name, r: o }))];
  return all.map(({ name, r }) => ({
    title: name ? `${name} (${r.kWp.toFixed(2)} kWp)` : `Main quote (${r.kWp.toFixed(2)} kWp)`,
    rows: [
      ...(r.cost?.breakdown ?? []).map((l) => ({ item: l.description, qty: l.qty ?? null, unitCost: l.unit ?? null, cost: l.amount })),
      ...(r.ev?.costLines ?? []).map((l) => ({ item: `EV: ${l.description}`, cost: l.amount })),
    ],
    figures: [
      ['Cost', r.cost?.total ?? null], ...(r.ev ? [['EV charging cost', r.ev.cost] as Figure] : []),
      ['Price before discount', r.subtotal], [discountLabel(r.discountPct), r.discount ? -r.discount : 0],
      ['Price ex VAT', r.net], ['VAT', r.vat], ['Total inc VAT', r.gross],
      ['Margin (price less cost)', r.margin], ['Margin %', r.marginPct, 'pct'],
    ],
  }));
}

function commercial(p: Extract<PricedQuote, { kind: 'commercial' }>): Section[] {
  return p.result.options.map((o) => ({
    title: `${o.name} – ${o.kWp.toFixed(2)} kWp${o.relation === 'addition' ? ' (addition)' : ''}`,
    rows: [
      ...o.costLines.map(lineRow),
      ...(o.ev?.costLines ?? []).map((l) => ({ item: `EV: ${l.description}`, cost: l.amount })),
    ],
    figures: [
      ['Cost', o.cost], ['Safety net on costs', o.contingency],
      ...(o.ibg ? [['Insurance-backed guarantee', o.ibg.amount] as Figure] : []),
      ['Price before discount', o.subtotal], [discountLabel(o.discountPct), o.discount ? -o.discount : 0],
      ['Price ex VAT', o.net], ['VAT', o.vat], ['Total inc VAT', o.gross],
      ['Margin (price less cost)', o.net - o.cost], ['Margin %', pct(o.net - o.cost, o.net), 'pct'],
      ['Profit (after safety net)', o.profit], ['Profit %', o.profitPct, 'pct'],
      ...(o.topUp ? [['Added to reach minimum profit', o.topUp] as Figure] : []),
    ],
  }));
}

function ev(p: Extract<PricedQuote, { kind: 'ev' }>): Section[] {
  const r = p.result;
  return [{
    title: `EV charging – ${r.qty} charger${r.qty === 1 ? '' : 's'}`,
    note: 'Cost lines are per charger',
    rows: [
      ...r.costLines.map((l) => ({ item: l.description + (l.overridden ? ' (cost entered by hand)' : ''), qty: r.qty, unitCost: l.amount, cost: l.amount * r.qty })),
      ...(r.materialsTotal ? [{ item: 'Materials (itemised, whole job)', cost: r.materialsTotal }] : []),
    ],
    figures: [
      ['Cost', r.cost], ['Price before discount', r.subtotal], [discountLabel(r.discountPct), r.discount ? -r.discount : 0],
      ['Price ex VAT', r.net], ['VAT', r.vat], ['Total inc VAT', r.gross],
      ['Profit per charger', r.profitPerCharger], ['Profit', r.profit], ['Profit %', r.profitPct, 'pct'],
    ],
  }];
}

function evCommercial(p: Extract<PricedQuote, { kind: 'ev-commercial' }>): Section[] {
  const { input: q, result: r } = p;
  return [{
    title: `EV charging – ${r.chargers} charger${r.chargers === 1 ? '' : 's'}`,
    rows: [
      ...r.chargerLines.map((c) => ({ item: chargerName(c.charger), qty: c.qty, unitCost: c.charger?.cost ?? null, cost: c.cost })),
      ...q.materials.filter((m) => m.name || m.cost).map((m) => ({ item: `Material: ${m.name}`, qty: m.qty, unitCost: m.cost, cost: (m.cost || 0) * (m.qty || 0) })),
      ...q.labour.filter((l) => l.description || l.rate).map((l) => ({ item: `Labour: ${l.description}${l.unit ? ` (per ${l.unit})` : ''}`, qty: l.qty, unitCost: l.rate, cost: (l.rate || 0) * (l.qty || 0) })),
      ...(r.costs.groundworks ? [{ item: 'Groundworks', cost: r.costs.groundworks }] : []),
      ...q.other.filter((o) => o.description || o.cost).map((o) => ({ item: o.description || 'Other', cost: o.cost })),
    ],
    figures: [
      ['Cost', r.cost], ['Price before discount', r.subtotal], [discountLabel(r.discountPct), r.discount ? -r.discount : 0],
      ['Price ex VAT', r.net], ['VAT', r.vat], ['Total inc VAT', r.gross],
      ['Profit', r.profit], ['Profit %', r.profitPct, 'pct'], ['Uplift on cost %', r.upliftPct, 'pct'], ['Profit per charger', r.profitEach],
    ],
  }];
}

function plugIn(p: Extract<PricedQuote, { kind: 'plug-in' }>): Section[] {
  const r = p.result;
  return [{
    title: 'Plug-in battery',
    rows: r.lines.map((l) => ({
      item: `${l.kind === 'labour' ? 'Labour' : 'Material'}: ${l.description || '—'}${l.unit && l.unit !== 'each' ? ` (per ${l.unit})` : ''} – price ${l.priceTyped ? 'typed' : 'cost + markup'} £${l.unitPrice.toFixed(2)} each`,
      qty: l.qty, unitCost: l.cost, cost: l.totalCost,
    })),
    figures: [
      ['Cost', r.cost], ['Price before discount', r.subtotal], [discountLabel(r.discountPct), r.discount ? -r.discount : 0],
      ['Price ex VAT', r.net], ['VAT', r.vat], ['Total inc VAT', r.gross],
      ['Margin (price less cost)', r.profit], ['Margin %', r.profitPct, 'pct'],
    ],
  }];
}

const KIND_LABEL: Record<string, string> = {
  'plug-in': 'Plug-in battery',
  developer: 'Developer solar', residential: 'Residential solar', commercial: 'Commercial solar', ev: 'EV charging', 'ev-commercial': 'Commercial EV charging',
};

/** The costing workbook (.xlsx) for a priced quote */
export async function buildCostingSheet(qt: SavedQuote, p: PricedQuote): Promise<Uint8Array> {
  const sections = p.kind === 'developer' ? developer(p)
    : p.kind === 'residential' ? residential(p)
      : p.kind === 'commercial' ? commercial(p)
        : p.kind === 'ev' ? ev(p) : p.kind === 'plug-in' ? plugIn(p) : evCommercial(p);
  const wb = new ExcelJS.Workbook();
  wb.creator = 'REX quote builder';
  const ws = wb.addWorksheet('Costing', { views: [{ state: 'frozen', ySplit: 0 }] });
  ws.columns = [{ width: 62 }, { width: 10 }, { width: 14 }, { width: 14 }, { width: 14 }];
  const MONEY = '£#,##0.00;[Red]-£#,##0.00';
  const green = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0B3D2E' } } as const;
  const pale = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEAF5EC' } } as const;

  const title = ws.addRow([`${qt.title} – costing`]);
  title.font = { bold: true, size: 16 };
  ws.addRow(['INTERNAL – costs and margins. Not for clients.']).font = { italic: true, color: { argb: 'FFB00020' } };
  const info: [string, string][] = [
    ['Client', qt.client], ['Reference', qt.reference], ['Type', KIND_LABEL[qt.kind] ?? qt.kind],
    ['Status', qt.status === 'issued' ? 'Issued' : 'Draft'],
    ['Quote date', new Date(qt.pdfAt ?? qt.updatedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })],
    ['Last saved by', qt.updatedBy], ['Sheet made', new Date().toLocaleString('en-GB', { timeZone: 'Europe/London' })],
  ];
  for (const [k, v] of info) if (v) { const r = ws.addRow([k, v]); r.getCell(1).font = { bold: true }; ws.mergeCells(r.number, 2, r.number, 5); }

  for (const s of sections) {
    ws.addRow([]);
    const h = ws.addRow([s.title]);
    h.font = { bold: true, size: 13, color: { argb: 'FFFFFFFF' } };
    for (let c = 1; c <= 5; c++) h.getCell(c).fill = green;
    if (s.note) ws.addRow([s.note]).font = { italic: true, color: { argb: 'FF666666' } };
    if (s.rows.length) {
      const head = ws.addRow(['Item', 'Qty', 'Unit cost', 'Cost', 'Price']);
      head.font = { bold: true };
      for (let c = 1; c <= 5; c++) head.getCell(c).fill = pale;
      for (const r of s.rows) {
        const row = ws.addRow([r.item, r.qty ?? null, r.unitCost ?? null, r.cost ?? null, r.sell ?? null]);
        for (const c of [3, 4, 5]) row.getCell(c).numFmt = MONEY;
        row.getCell(1).alignment = { wrapText: true, vertical: 'top' };
      }
    }
    for (const [label, value, fmt = 'money'] of s.figures) {
      if (value === null || value === undefined) continue;
      const row = ws.addRow([label, null, null, null, fmt === 'pct' ? value / 100 : value]);
      row.getCell(1).font = { bold: /^(Price ex VAT|Total inc VAT|Profit|Margin)/.test(label) };
      row.getCell(5).numFmt = fmt === 'pct' ? '0.0%' : fmt === 'num' ? '#,##0.##' : MONEY;
      row.getCell(5).font = { bold: /^(Total inc VAT|Profit \(|Margin \()/.test(label) };
    }
  }
  return new Uint8Array(await wb.xlsx.writeBuffer());
}
