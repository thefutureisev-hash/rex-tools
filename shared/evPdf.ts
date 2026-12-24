import fontkit from '@pdf-lib/fontkit';
import { discountLabel } from './discountLabel';
import { PDFDocument, type PDFPage, rgb } from 'pdf-lib';
import {
  accentBar, C, drawCosting as drawSolarCosting, drawNotesBlock, type Fonts, hex, hline, money, pageTop, type PdfAssets, roundRect, text, wrap,
} from './quotePdf';

/**
 * Builds the residential EV quote from REX's Canva "EV Quotation Template".
 * Fixed pages are copied as they are; the cover, scope of works, site plan (when
 * an image is given) and costing pages are filled in, and page numbers are redrawn.
 * The template is prepared first with scripts/prepare-template.mts (kind "ev"),
 * which hides its placeholder text. Coordinates are points from the top-left.
 */

type Box = [number, number, number, number];

/**
 * The current EV template (v3): built from the solar proposal's pages by
 * scripts/make_ev_template.py, so EV quotes share the solar look. The app draws the
 * scope, site plan, costing and comparison pages, and all page numbers from page 4.
 */
export const EV_TEMPLATE = {
  id: 'rex-template:ev-master:v3',
  /** Earlier EV templates still work, in their own layout */
  olderIds: ['rex-template:ev-master:v2', 'rex-template:ev-master:v1'],
  file: 'templates/ev-quote-template.pdf',
  pageCount: 10,
  pages: { cover: 0, about: 1, services: 2, scope: 3, blank: 4, costing: 5, nextSteps: 6, work: [7, 8, 9] },
};

/** The earlier EV template, from REX's Canva "EV Quotation Template" (prepared by scripts/prepare-template.mts) */
export const EV_TEMPLATE_V2 = {
  id: 'rex-template:ev-master:v2',
  file: 'templates/ev-quote-template.pdf',
  pageCount: 11,
  pages: { cover: 0, about: 1, services: 2, scaled: 3, scope: 4, sitePlan: 5, costing: 6, nextSteps: 7, work1: 8, work2: 9, work3: 10 },
  patches: {
    0: { address: [57, 227, 288, 250], prepared: [60, 709, 540, 729] },
    4: { intro: [58, 185, 525, 311], middle: [58, 344, 528, 488], works: [56, 530, 545, 702] },
    5: { plan: [53, 146, 561, 750], title: [50, 97, 300, 127] },
    6: { project: [57, 203, 540, 222], rows: [44, 371, 471, 590], notes: [56, 640, 300, 672], totals: [364, 606, 545, 677], total: [462, 688, 545, 707], num: [545, 804, 557, 818] },
    7: { num: [545, 804, 557, 818] },
    8: { num: [540, 780, 557, 794] },
    9: { num: [540, 780, 557, 794] },
    10: { num: [535, 780, 557, 794] },
  } as Record<number, Record<string, Box>>,
  /** Placeholder text to remove where no patch is needed (e.g. a sample row half under a box) */
  removeText: { 6: [[42, 583, 330, 604]] } as Record<number, Box[]>,
};

export interface EvPdfData {
  clientName: string;
  address: string;
  date: string;
  reference: string;
  scope: {
    intro: string[];
    summary: { heading: string; text: string }[];
    works: string[];
    assumptions: string;
    /** Free text typed by the team */
    notes?: string;
  };
  sitePlan?: { bytes: Uint8Array; type: 'png' | 'jpg' };
  rows: { description: string; detail?: string; qty: number | string; amount: number }[];
  subtotal: number;
  discount: number;
  discountPct?: number | null;
  vatRate: number;
  vat: number;
  total: number;
  pricingNotes: string[];
  payments: { pct: number; label: string; amount: number }[];
  /** List the items without a price on each; only the totals are priced */
  listOnly?: boolean;
  /** A battery quote (not EV): leaves out the EV-only brochure pages (scaled EV, EV project photos) */
  battery?: boolean;
  /** Large heading on the cost page when there are several options, e.g. "Option B" */
  costingTitle?: string;
  /** Under the heading, e.g. "Alternative to Option A" */
  costingSubtitle?: string;
  /** Shown in the project box when the quote has several options, e.g. "Option A" */
  costingLabel?: string;
  /** Further options, each on its own cost summary page */
  moreCostings?: EvCosting[];
  /** All options side by side, when there's more than one */
  comparison?: { columns: string[]; rows: { label: string; values: string[]; strong?: boolean }[]; notes: string[] };
}

export type EvCosting = Pick<EvPdfData, 'rows' | 'subtotal' | 'discount' | 'discountPct' | 'vatRate' | 'vat' | 'total' | 'payments' | 'costingTitle' | 'costingSubtitle'> & { costingLabel: string };

const grey = hex('#5c6b64');
const pageGreen = rgb(27 / 255, 123 / 255, 52 / 255);

export async function checkEvTemplate(bytes: Uint8Array): Promise<string | null> {
  try {
    const doc = await PDFDocument.load(bytes, { updateMetadata: false });
    const subject = doc.getSubject() ?? '';
    if (subject !== EV_TEMPLATE.id && !EV_TEMPLATE.olderIds.includes(subject)) return 'This is not the prepared EV quotation template. Upload "REX EV template (prepared).pdf".';
    const pages = subject === EV_TEMPLATE.id ? EV_TEMPLATE.pageCount : EV_TEMPLATE_V2.pageCount;
    if (doc.getPageCount() !== pages) return `The EV template should have ${pages} pages but has ${doc.getPageCount()}.`;
    return null;
  } catch {
    return 'That file could not be read as a PDF.';
  }
}

export async function buildEvPdf(d: EvPdfData, assets: PdfAssets): Promise<Uint8Array> {
  const problem = await checkEvTemplate(assets.template);
  if (problem) throw new Error(`The EV quotation template on the server is out of date or wrong. An admin needs to upload the prepared EV template on Team & data. (${problem})`);
  const tpl = await PDFDocument.load(assets.template);
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const f: Fonts = {
    regular: await doc.embedFont(assets.regular, { subset: true }),
    medium: await doc.embedFont(assets.medium, { subset: true }),
    bold: await doc.embedFont(assets.bold, { subset: true }),
  };
  doc.setTitle(`${d.address || d.clientName || 'EV charging'} – REX quotation`);
  doc.setAuthor('REX Renewable Energy Experts');
  doc.setCreationDate(new Date());

  const copy = async (i: number) => {
    const [p] = await doc.copyPages(tpl, [i]);
    return doc.addPage(p);
  };
  const number = (page: PDFPage, top: number) => {
    text(page, String(doc.getPageCount() - 1), 553.3, top, 9.5, f.medium, pageGreen, { align: 'right' });
  };

  if (tpl.getSubject() === EV_TEMPLATE.id) {
    await buildV3(d, f, doc, copy);
    return doc.save();
  }

  const P = EV_TEMPLATE_V2.pages;
  drawCover(await copy(P.cover), d, f);
  for (const i of d.battery ? [P.about, P.services] : [P.about, P.services, P.scaled]) await copy(i);
  drawScope(await copy(P.scope), d, f);
  // The current template has the site plan page's title removed, so it can also hold the options summary
  const current = tpl.getSubject() === EV_TEMPLATE_V2.id;
  if (d.sitePlan) {
    const page = await copy(P.sitePlan);
    if (current) text(page, 'Site plan', 52.2, 101.5, 17, f.bold, C.ink);
    await drawSitePlan(page, d.sitePlan, doc);
  }
  for (const c of [d, ...(d.moreCostings ?? [])]) {
    const costing = await copy(P.costing);
    drawCosting(costing, { ...d, ...c }, f);
    number(costing, 806.5);
  }
  if (current && d.comparison?.columns.length) {
    for (let start = 0; start < d.comparison.columns.length; start += 4) drawEvComparison(await copy(P.sitePlan), d, d.comparison, start, f);
  }
  number(await copy(P.nextSteps), 806.5);
  for (const i of d.battery ? [P.work3] : [P.work1, P.work2, P.work3]) number(await copy(i), 783);
  return doc.save();
}

function drawCover(page: PDFPage, d: EvPdfData, f: Fonts) {
  const lines = wrap(d.address || d.clientName || 'EV charging proposal', f.medium, 7.5, 222).slice(0, 2);
  lines.forEach((l, i) => text(page, l, 59.5, (lines.length > 1 ? 229 : 234) + i * 10, 7.5, f.medium, C.white));
  if (d.clientName) text(page, d.clientName, 62.1, 713, 10.5, f.regular, C.white, { max: 300 });
  // The document date, labelled on the right of the "Prepared for" box
  if (d.date) {
    text(page, 'Date of issue', 535, 693, 10.5, f.regular, C.limeText, { align: 'right' });
    text(page, d.date, 535, 713, 10.5, f.medium, C.white, { align: 'right' });
  }
}

function paragraphs(page: PDFPage, items: { text: string; font: Fonts[keyof Fonts]; size: number; color: typeof C.ink; gap?: number }[], x: number, top: number, width: number, bottom: number) {
  let y = top;
  for (const it of items) {
    for (const l of wrap(it.text, it.font, it.size, width)) {
      if (y + it.size > bottom) return y;
      text(page, l, x, y, it.size, it.font, it.color);
      y += it.size * 1.32;
    }
    y += it.gap ?? 5;
  }
  return y;
}

function drawScope(page: PDFPage, d: EvPdfData, f: Fonts) {
  const s = d.scope;
  paragraphs(page, s.intro.map((t) => ({ text: t, font: f.medium, size: 8, color: hex('#3f4f47'), gap: 6 })), 61, 190, 458, 308);
  // Typed notes go after the warranty if they fit there, otherwise under the "Works Included" box
  const note = s.notes?.trim();
  const height = (items: { text: string }[]) => items.reduce((n, x) => n + 10.6 + wrap(x.text, f.regular, 7.8, 460).length * 10.3 + 8, 0);
  const inMiddle = !!note && 348 + height([...s.summary, { text: note }]) <= 486;
  paragraphs(page, [...s.summary, ...(inMiddle ? [{ heading: 'Additional notes', text: note! }] : [])].flatMap((x) => [
    { text: x.heading, font: f.medium, size: 8, color: C.ink, gap: 2 },
    { text: x.text, font: f.regular, size: 7.8, color: grey, gap: 8 },
  ]), 61, 348, 460, 486);
  if (note && !inMiddle) drawNotesBlock(page, note, f, 61, 716, 470, 798);
  let y = paragraphs(page, s.works.map((t) => ({ text: t, font: f.regular, size: 8, color: grey, gap: 6 })), 61, 534, 470, 640);
  y += 2;
  text(page, 'Assumptions / Exclusions', 61, y, 8, f.medium, C.ink);
  hline(page, 61, 61 + f.medium.widthOfTextAtSize('Assumptions / Exclusions', 8), y + 9.5, C.ink, 0.5);
  paragraphs(page, [{ text: s.assumptions, font: f.regular, size: 7.6, color: grey }], 61, y + 15, 470, 700);
}

async function drawSitePlan(page: PDFPage, image: { bytes: Uint8Array; type: 'png' | 'jpg' }, doc: PDFDocument) {
  const img = image.type === 'png' ? await doc.embedPng(image.bytes) : await doc.embedJpg(image.bytes);
  const [x0, y0, x1, y1] = [62, 152, 552, 744];
  const scale = Math.min((x1 - x0) / img.width, (y1 - y0) / img.height);
  const w = img.width * scale;
  const h = img.height * scale;
  page.drawImage(img, { x: x0 + (x1 - x0 - w) / 2, y: pageTop(page) - y0 - h, width: w, height: h });
}

function drawCosting(page: PDFPage, d: EvPdfData, f: Fonts) {
  text(page, d.address || d.clientName || '—', 58.9, 206.5, 9.5, f.medium, C.ink, { max: 470 });
  if (d.costingLabel) text(page, d.costingLabel, 58.9, 221, 9.5, f.bold, C.green, { max: 470 });
  // With several options, a large "Option A / B…" beside the Cost summary heading
  if (d.costingTitle) {
    text(page, d.costingTitle, 520, 300, 22, f.bold, C.green, { align: 'right', max: 300 });
    if (d.costingSubtitle) text(page, d.costingSubtitle, 520, 326, 9, f.medium, C.muted, { align: 'right', max: 300 });
  }

  // Table rows, in the template's columns
  const [X0, Y0, X1, Y1] = [42.5, 371, 473.5, 590];
  // A clean table body (the template's sample rows have a different height)
  page.drawRectangle({ x: 42, y: pageTop(page) - 591.5, width: 478.5 - 42, height: 591.5 - Y0, color: C.white });
  // The sample table's bottom edge shows between the notes and totals boxes
  page.drawRectangle({ x: 335, y: pageTop(page) - 614, width: 15, height: 14, color: C.white });
  const n = Math.max(1, d.rows.length);
  const h = Math.min(34, (Y1 - Y0) / n);
  d.rows.slice(0, Math.floor((Y1 - Y0) / 20)).forEach((r, i) => {
    const y = Y0 + i * h;
    if (i % 2 === 1) page.drawRectangle({ x: X0, y: pageTop(page) - y - h, width: X1 - X0, height: h, color: C.tint });
    const two = !!r.detail && h >= 26;
    const ty = y + (two ? h / 2 - 9 : h / 2 - 4.5);
    text(page, String(i + 1), 51, ty, 8, f.regular, C.muted);
    text(page, r.description, 86, ty, 8.5, f.medium, C.ink, { max: 250 });
    if (two) text(page, r.detail!, 86, ty + 11.5, 7, f.regular, C.muted, { max: 250 });
    text(page, String(r.qty), 348, ty, 8.5, f.regular, C.ink, { align: 'center' });
    text(page, d.listOnly ? 'Included' : money(r.amount), 468, ty, 8.5, d.listOnly ? f.regular : f.medium, d.listOnly ? C.muted : C.ink, { align: 'right' });
    hline(page, X0, X1, y + h, hex('#cfe3d3'), 0.6);
  });
  // Side borders down to the last row
  const shown = Math.min(d.rows.length, Math.floor((Y1 - Y0) / 20));
  const H = pageTop(page);
  for (const x of [X0, X1]) page.drawLine({ start: { x, y: H - Y0 }, end: { x, y: H - Y0 - shown * h }, thickness: 0.8, color: hex('#cfe3d3') });

  // Pricing notes
  const notes = d.pricingNotes.flatMap((x) => wrap(x, f.regular, 7.3, 232));
  notes.slice(0, 5).forEach((l, i) => text(page, l, 58, 642 + i * 9.6, 7.3, f.regular, C.ink));

  // Totals
  const rows: [string, string][] = [
    ['Subtotal ex VAT', money(d.subtotal)],
    [discountLabel(d.discountPct), d.discount ? `−${money(d.discount)}` : 'N/A'],
    [`VAT ${d.vatRate}%`, money(d.vat)],
  ];
  rows.forEach(([l, v], i) => {
    text(page, l, 366.3, 611 + i * 26, 8, f.regular, C.ink);
    text(page, v, 540, 611 + i * 26, 8, f.medium, C.ink, { align: 'right' });
  });
  text(page, money(d.total), 540, 692.5, 9.5, f.bold, C.limeText, { align: 'right' });

  // Payment schedule, under the totals
  if (d.payments.length) {
    let y = 722;
    text(page, 'Payment schedule', 42, y, 9.5, f.bold, C.ink);
    y += 15;
    for (const p of d.payments.slice(0, 4)) {
      text(page, `${p.pct}%`, 42, y, 8, f.bold, C.green);
      text(page, p.label, 72, y, 8, f.regular, C.ink, { max: 380 });
      text(page, money(p.amount), 553, y, 8, f.medium, C.ink, { align: 'right' });
      hline(page, 42, 553, y + 11, C.rowLine);
      y += 14;
    }
  }
}

/** "Options at a glance": every option side by side (up to four per page), on the site plan page's blank panel */
function drawEvComparison(page: PDFPage, d: EvPdfData, c: NonNullable<EvPdfData['comparison']>, start: number, f: Fonts, v3 = false) {
  if (v3) pageTitle(page, 'Options at a glance', f);
  else text(page, 'Options at a glance', 52.2, 101.5, 17, f.bold, C.ink);
  const [X0, X1] = v3 ? [42, 553] : [70, 538];
  let y = v3 ? 186 : 165;
  text(page, [d.address || d.clientName, d.reference].filter(Boolean).join(' · '), X0, y, 9, f.regular, C.muted, { max: X1 - X0 });
  y += 22;
  const cols = c.columns.slice(start, start + 4);
  const labelW = 140;
  const colW = (X1 - X0 - labelW) / cols.length;
  const cx = (i: number) => X0 + labelW + colW * i + colW / 2;
  roundRect(page, X0, y, X1, y + 30, { fill: C.dark, r: 6 });
  cols.forEach((name, i) => {
    const ls = wrap(name, f.bold, 8, colW - 8).slice(0, 2);
    ls.forEach((l, j) => text(page, l, cx(i), y + (ls.length > 1 ? 6 : 11) + j * 10, 8, f.bold, C.white, { align: 'center', max: colW - 8 }));
  });
  y += 30;
  c.rows.forEach((r, ri) => {
    const vals = r.values.slice(start, start + 4);
    const lines = vals.map((v) => wrap(v, f.regular, 8.5, colW - 10).slice(0, 3));
    const h = 12 + Math.max(1, ...lines.map((l) => l.length)) * 11;
    if (r.strong) roundRect(page, X0, y + 2, X1, y + h - 2, { fill: C.tint, border: C.border, r: 6 });
    else if (ri % 2 === 1) page.drawRectangle({ x: X0, y: pageTop(page) - y - h, width: X1 - X0, height: h, color: C.tint });
    text(page, r.label, X0 + 8, y + 7, 8.5, r.strong ? f.bold : f.medium, C.ink, { max: labelW - 12 });
    lines.forEach((ls, i) => ls.forEach((l, j) =>
      text(page, l, cx(i), y + 7 + j * 11, 8.5, r.strong ? f.bold : f.regular, r.strong ? C.green : C.ink, { align: 'center', max: colW - 10 })));
    y += h;
    if (!r.strong) hline(page, X0, X1, y, C.rowLine);
  });
  y += 16;
  for (const n of c.notes) {
    for (const l of wrap(n, f.regular, 8, X1 - X0)) {
      text(page, l, X0, y, 8, f.regular, C.muted);
      y += 11;
    }
    y += 3;
  }
}

// ---------- v3: the solar proposal's layout ----------

const TITLE = hex('#153a2d');
/** A page title as on the solar template's pages (28.5 pt, same baseline) */
function pageTitle(page: PDFPage, title: string, f: Fonts) {
  text(page, title, 42, 108.6, 28.5, f.bold, TITLE, { max: 510 });
  accentBar(page, 42, 164);
}

async function buildV3(d: EvPdfData, f: Fonts, doc: PDFDocument, copy: (i: number) => Promise<PDFPage>) {
  const P = EV_TEMPLATE.pages;
  drawCoverV3(await copy(P.cover), d, f);
  for (const i of [P.about, P.services]) await copy(i);
  drawScopeV3(await copy(P.scope), d, f);
  if (d.sitePlan) {
    const page = await copy(P.blank);
    pageTitle(page, 'Site plan', f);
    await drawImageIn(page, d.sitePlan, doc, [42, 186, 553, 790]);
  }
  const project = {
    projectName: d.address || d.clientName || 'EV charging',
    contact: '',
    clientName: d.address ? d.clientName : '',
    address: '',
    reference: d.reference,
    date: d.date,
    notes: d.pricingNotes,
  };
  for (const c of [d, ...(d.moreCostings ?? [])]) {
    await drawSolarCosting(project, {
      rows: c.rows.map((r) => ({ ...r, unit: typeof r.qty === 'number' && r.qty > 0 ? r.amount / r.qty : r.amount })),
      subtotal: c.subtotal, discount: c.discount, discountPct: c.discountPct, vatRate: c.vatRate, vat: c.vat, total: c.total, payments: c.payments,
      option: c.costingTitle ? { title: c.costingTitle, subtitle: c.costingSubtitle } : undefined,
      listOnly: d.listOnly,
    }, f, () => copy(P.costing));
  }
  if (d.comparison?.columns.length) {
    for (let start = 0; start < d.comparison.columns.length; start += 4) drawEvComparison(await copy(P.blank), d, d.comparison, start, f, true);
  }
  await copy(P.nextSteps);
  const higher = new Set<PDFPage>();
  for (const i of d.battery ? P.work.slice(-1) : P.work) {
    const page = await copy(i);
    if (i === P.work[P.work.length - 1]) higher.add(page); // the solar photo page's footer sits higher
  }
  // Page numbers from the scope page on, where the solar footer has them
  doc.getPages().forEach((page, i) => {
    if (i >= P.scope) text(page, String(i + 1), 553, higher.has(page) ? 781.5 : 806.6, 7.8, f.medium, hex('#0b8a45'), { align: 'right' });
  });
}

function drawCoverV3(page: PDFPage, d: EvPdfData, f: Fonts) {
  text(page, d.address || d.clientName || 'EV charging proposal', 63, 233.5, 8.5, f.medium, C.white, { max: 215 });
  if (d.clientName) text(page, d.clientName, 58, 720, 10.5, f.regular, C.white, { max: 300 });
  if (d.date) {
    text(page, 'Date of issue', 535, 700, 10.5, f.regular, C.limeText, { align: 'right' });
    text(page, d.date, 535, 720, 10.5, f.medium, C.white, { align: 'right' });
  }
}

/**
 * Same text sizes and widths as the earlier template, so the limits in shared/evScope.ts
 * (which stop typing once a box is full) still hold.
 */
function drawScopeV3(page: PDFPage, d: EvPdfData, f: Fonts) {
  const s = d.scope;
  const X = 58;
  // Introduction, in a tinted box
  roundRect(page, 42, 182, 553, 312, { fill: C.tint, border: C.border, r: 10 });
  paragraphs(page, s.intro.map((t) => ({ text: t, font: f.medium, size: 8, color: hex('#3f4f47'), gap: 6 })), X, 192, 458, 310);
  // Project summary, electrical works and warranty; typed notes join them if they fit
  const top = 330;
  const bottom = top + 138;
  const note = s.notes?.trim();
  const height = (items: { text: string }[]) => items.reduce((n, x) => n + 10.6 + wrap(x.text, f.regular, 7.8, 460).length * 10.3 + 8, 0);
  const inMiddle = !!note && top + height([...s.summary, { text: note }]) <= bottom;
  paragraphs(page, [...s.summary, ...(inMiddle ? [{ heading: 'Additional notes', text: note! }] : [])].flatMap((x) => [
    { text: x.heading, font: f.medium, size: 8, color: C.ink, gap: 2 },
    { text: x.text, font: f.regular, size: 7.8, color: grey, gap: 8 },
  ]), X, top, 460, bottom);
  // Works included, then assumptions
  roundRect(page, 42, 478, 553, 694, { fill: C.white, border: C.border, r: 10 });
  text(page, 'Works included', X, 490, 11, f.bold, C.ink);
  accentBar(page, X, 507);
  let y = paragraphs(page, s.works.map((t) => ({ text: t, font: f.regular, size: 8, color: grey, gap: 6 })), X, 518, 470, 624);
  y += 2;
  text(page, 'Assumptions / Exclusions', X, y, 8, f.medium, C.ink);
  hline(page, X, X + f.medium.widthOfTextAtSize('Assumptions / Exclusions', 8), y + 9.5, C.ink, 0.5);
  paragraphs(page, [{ text: s.assumptions, font: f.regular, size: 7.6, color: grey }], X, y + 15, 470, 688);
  if (note && !inMiddle) drawNotesBlock(page, note, f, 42, 708, 511, 792);
}

async function drawImageIn(page: PDFPage, image: { bytes: Uint8Array; type: 'png' | 'jpg' }, doc: PDFDocument, [x0, y0, x1, y1]: Box) {
  const img = image.type === 'png' ? await doc.embedPng(image.bytes) : await doc.embedJpg(image.bytes);
  const scale = Math.min((x1 - x0) / img.width, (y1 - y0) / img.height);
  const w = img.width * scale;
  const h = img.height * scale;
  page.drawImage(img, { x: x0 + (x1 - x0 - w) / 2, y: pageTop(page) - y0 - h, width: w, height: h });
}
