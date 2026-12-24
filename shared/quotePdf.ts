import fontkit from '@pdf-lib/fontkit';
import { discountLabel } from './discountLabel';
import { PDFDocument, type PDFFont, type PDFPage, rgb, type RGB } from 'pdf-lib';

/**
 * Builds the customer quote PDF from REX's Canva "Commercial Solar Quotation"
 * master template. Fixed pages are copied as they are; the cover, scope of works,
 * satellite layout (when an image is given), solar production (residential),
 * costing and notes pages are filled in. The finance page is left out until
 * finance is offered. The template must first be prepared with
 * scripts/prepare-template.mts, which hides its placeholder text.
 *
 * Coordinates are PDF points from the top-left corner of an A4 page.
 */

type Box = [number, number, number, number];

export const TEMPLATE = {
  /** Written into the prepared template's metadata, so the app can tell it is the right file */
  id: 'rex-template:commercial-solar-master:v1',
  pages: {
    cover: 0, about: 1, services: 2, solar: 3, scope: 4, layout: 5, production: 6,
    costing: 7, finance: 8, notes: 9, work: 10,
  },
  /** Areas rebuilt from their surroundings by prepare-template, by page index */
  patches: {
    0: { address: [60, 229, 150, 246], prepared: [92, 715, 556, 737] },
    4: { heading: [40, 201, 445, 228], values: [174, 244, 450, 617], footnote: [40, 648, 400, 664] },
    5: { line1: [40, 168, 180, 190], line2: [40, 189, 470, 211], foot: [55, 743, 460, 761] },
    6: { heading: [40, 196, 512, 224], line: [34, 254, 472, 274], body: [34, 292, 550, 424] },
    7: { region: [34, 170, 562, 662] },
    9: { project: [40, 662, 556, 689] },
  } as Record<number, Record<string, Box>>,
};

export const hex = (h: string): RGB => rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255);
export const C = {
  ink: hex('#0b2419'),
  dark: hex('#00281f'),
  lime: hex('#59c923'),
  limeText: hex('#94dc00'),
  green: hex('#1c8a3e'),
  heading: hex('#24784a'),
  value: hex('#263d34'),
  body: hex('#233d33'),
  navy: hex('#243447'),
  faint: hex('#9aa8a1'),
  tint: hex('#f1f8f2'),
  border: hex('#d6e8da'),
  rowLine: hex('#e3efe5'),
  muted: hex('#6b7a72'),
  white: hex('#ffffff'),
};

/** Rows of the "Scope of Works" page, in the template's order */
export const SCOPE_ROWS = ['address', 'roof', 'modules', 'inverter', 'battery', 'included', 'electrical', 'access', 'approvals'] as const;
export type ScopeRow = (typeof SCOPE_ROWS)[number];
export const SCOPE_LABEL: Record<ScopeRow, string> = {
  address: 'Project address', roof: 'Roof & mounting', modules: 'Solar modules', inverter: 'Inverter(s)', battery: 'Battery storage',
  included: 'Included works', electrical: 'Electrical connection', access: 'Site access', approvals: 'Approvals',
};

/** One priced system: its scope, optional layout and production pages, and its costing */
export interface QuoteSection {
  /** e.g. "Option A – no battery"; shown on its pages when a quote has several options */
  title?: string;
  scope: {
    heading: string;
    /** Two lines per row */
    rows: Record<ScopeRow, [string, string]>;
    /** Follows "Final design and pricing: " */
    footnote: string;
    /** Free text typed by the team, shown under the scope */
    notes?: string;
  };
  layout?: { line1: string; line2: string; image: { bytes: Uint8Array; type: 'png' | 'jpg' } };
  production?: {
    heading: string;
    line: string;
    monthlyKwh: number[];
    /** A second label under each month, e.g. the saving that month */
    monthlyLabels?: string[];
    /** Key figures shown as tiles under the chart */
    stats?: { label: string; value: string }[];
    notes: string[];
    /** Technical reference for how the generation was worked out, in small print */
    basis?: string;
  };
  /** included: listed without a price (it is in another line's price) */
  rows: { description: string; detail?: string; qty: number; unit: number; amount: number; included?: boolean }[];
  subtotal: number;
  discount: number;
  /** The discount as a percentage, when given as one: shown next to the word Discount */
  discountPct?: number | null;
  vatRate: number;
  vat: number;
  /** VAT by rate, when parts of the quote are at different rates (e.g. EV charging at 20%) */
  vatLines?: { label: string; amount: number }[];
  total: number;
  payments: { pct: number; label: string; amount: number }[];
  /** Priced separately and not in the total */
  optional?: { description: string; amount: number; vat: number; total: number; ev?: boolean }[];
}

export interface QuotePdfData {
  kind: 'developer' | 'residential' | 'commercial';
  projectName: string;
  /** Person the quote is for */
  contact: string;
  /** Company or client name */
  clientName: string;
  address: string;
  /** Display date, e.g. "25 November 2026" */
  date: string;
  reference: string;
  /** One per option; developer and residential quotes have one */
  sections: QuoteSection[];
  /** Side-by-side summary after the options (several options only) */
  comparison?: { columns: string[]; rows: { label: string; values: string[]; strong?: boolean }[]; notes: string[] };
  notes: string[];
  terms: {
    exclusions: string; vat: string; payment: string;
    /** The Notes & Exclusions page text (replaces the template's printed text) */
    page?: import('./terms').TermsSection[];
  };
}

export interface PdfAssets {
  template: Uint8Array;
  regular: Uint8Array;
  medium: Uint8Array;
  bold: Uint8Array;
}

export const money = (n: number) =>
  `${n < 0 ? '−' : ''}£${Math.abs(n).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export interface Fonts { regular: PDFFont; medium: PDFFont; bold: PDFFont }

/** Checks that a PDF is the prepared template this generator was written for. */
export async function checkTemplate(bytes: Uint8Array): Promise<string | null> {
  try {
    const doc = await PDFDocument.load(bytes, { updateMetadata: false });
    if (doc.getSubject() !== TEMPLATE.id) {
      return 'This is not the prepared Commercial Solar quotation template. Upload "REX commercial solar template (prepared).pdf".';
    }
    if (doc.getPageCount() !== 11) return `The template should have 11 pages but has ${doc.getPageCount()}.`;
    return null;
  } catch {
    return 'That file could not be read as a PDF.';
  }
}

export async function buildQuotePdf(data: QuotePdfData, assets: PdfAssets): Promise<Uint8Array> {
  const problem = await checkTemplate(assets.template);
  if (problem) {
    throw new Error(`The quotation template on the server is out of date or wrong. An admin needs to upload the prepared Commercial Solar template on Team & data. (${problem})`);
  }
  const tpl = await PDFDocument.load(assets.template);
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const f: Fonts = {
    regular: await doc.embedFont(assets.regular, { subset: true }),
    medium: await doc.embedFont(assets.medium, { subset: true }),
    bold: await doc.embedFont(assets.bold, { subset: true }),
  };
  doc.setTitle(`${data.projectName || 'Quotation'} – REX quotation`);
  doc.setAuthor('REX Renewable Energy Experts');
  doc.setCreationDate(new Date());

  const P = TEMPLATE.pages;
  const copy = async (i: number) => {
    const [p] = await doc.copyPages(tpl, [i]);
    return doc.addPage(p);
  };

  drawCover(await copy(P.cover), data, f);
  for (const i of [P.about, P.services, P.solar]) await copy(i);
  for (const s of data.sections) {
    drawScope(await copy(P.scope), s, f);
    if (s.layout) await drawLayout(await copy(P.layout), s.layout, f, doc);
    if (s.production) drawProduction(await copy(P.production), s.production, f);
    await drawCosting(data, s, f, () => copy(P.costing));
  }
  if (data.comparison && data.comparison.columns.length) await drawComparison(data, data.comparison, f, () => copy(P.costing));
  if (data.terms.page?.length) await drawTermsPages(data, data.terms.page, f, () => copy(P.notes));
  else drawNotes(await copy(P.notes), data, f);
  await copy(P.work);

  return doc.save();
}

// ---------- drawing helpers (top-left coordinates) ----------

/** Top edge of the page in PDF units (Canva pages' media box doesn't start at 0) */
export const pageTop = (page: PDFPage) => page.getMediaBox().y + page.getHeight();

export function fit(s: string, font: PDFFont, size: number, max?: number) {
  if (!max || font.widthOfTextAtSize(s, size) <= max) return s;
  let t = s;
  while (t.length > 1 && font.widthOfTextAtSize(`${t}…`, size) > max) t = t.slice(0, -1);
  return `${t.trimEnd()}…`;
}

export function text(
  page: PDFPage, s: string, x: number, top: number, size: number, font: PDFFont, color: RGB,
  o: { align?: 'left' | 'right' | 'center'; max?: number } = {},
) {
  const str = fit(s, font, size, o.max);
  const w = font.widthOfTextAtSize(str, size);
  const dx = o.align === 'right' ? x - w : o.align === 'center' ? x - w / 2 : x;
  page.drawText(str, { x: dx, y: pageTop(page) - top - size * 0.8, size, font, color });
}

export function wrap(s: string, font: PDFFont, size: number, width: number): string[] {
  const out: string[] = [];
  for (const para of s.split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) > width && line) {
        out.push(line);
        line = word;
      } else line = next;
    }
    out.push(line);
  }
  return out;
}

export function roundRect(
  page: PDFPage, x0: number, y0: number, x1: number, y1: number,
  o: { fill?: RGB; border?: RGB; r?: number; borderWidth?: number },
) {
  const w = x1 - x0;
  const h = y1 - y0;
  const r = Math.min(o.r ?? 0, w / 2, h / 2);
  const path = r
    ? `M ${r} 0 H ${w - r} A ${r} ${r} 0 0 1 ${w} ${r} V ${h - r} A ${r} ${r} 0 0 1 ${w - r} ${h} H ${r} A ${r} ${r} 0 0 1 0 ${h - r} V ${r} A ${r} ${r} 0 0 1 ${r} 0 Z`
    : `M 0 0 H ${w} V ${h} H 0 Z`;
  page.drawSvgPath(path, {
    x: x0, y: pageTop(page) - y0,
    color: o.fill, borderColor: o.border, borderWidth: o.border ? (o.borderWidth ?? 0.75) : 0,
  });
}

export function hline(page: PDFPage, x0: number, x1: number, y: number, color: RGB, thickness = 0.6) {
  const H = pageTop(page);
  page.drawLine({ start: { x: x0, y: H - y }, end: { x: x1, y: H - y }, thickness, color });
}

export function accentBar(page: PDFPage, x: number, top: number) {
  roundRect(page, x, top, x + 42, top + 4, { fill: C.lime, r: 2 });
}

// ---------- pages ----------

/** The template's cover says "Commercial Solar PV Proposal": other quote types get their own title, in the same place and style */
const COVER_TITLE: Partial<Record<QuotePdfData['kind'], string[]>> = {
  residential: ['Residential Solar', 'PV Proposal'],
  developer: ['Solar PV Proposal'],
};

function drawCover(page: PDFPage, d: QuotePdfData, f: Fonts) {
  const title = COVER_TITLE[d.kind];
  if (title) {
    // Cover the printed title with the cover's own background (clear of the green underline below it and the circle on the right)
    page.drawRectangle({ x: 38, y: pageTop(page) - 389, width: 362, height: 107, color: hex('#061912') });
    title.forEach((line, i) => text(page, line, 42, 291.3 + i * 49.5, 43, f.regular, C.white, { max: 500 }));
  }
  text(page, d.address || d.projectName || 'Solar PV proposal', 63, 233.5, 8.5, f.medium, C.white, { max: 215 });
  const who = [d.contact, d.clientName].filter(Boolean).join('   |   ');
  text(page, who, 95.9, 720, 10.5, f.regular, C.white, { max: 300 });
  // The document date, labelled on the right of the "Prepared for" box
  if (d.date) {
    text(page, 'Date of issue', 535, 700, 10.5, f.regular, C.limeText, { align: 'right' });
    text(page, d.date, 535, 720, 10.5, f.medium, C.white, { align: 'right' });
  }
}

function drawScope(page: PDFPage, d: QuoteSection, f: Fonts) {
  text(page, d.scope.heading, 42, 205.5, 16, f.bold, C.heading, { max: 505 });
  const tops = [246.2, 289.0, 331.7, 374.5, 417.3, 460.0, 502.8, 545.6, 588.3];
  // The template prints the row labels in a heavy bold font, underlined, which looks too strong next to
  // the rest of the quote: cover them with the page background and set them in the quote's own font
  SCOPE_ROWS.forEach((key, i) => {
    page.drawRectangle({ x: 39, y: pageTop(page) - tops[i] - 14, width: 134, height: 16, color: rgb(245 / 255, 247 / 255, 244 / 255) });
    text(page, SCOPE_LABEL[key], 42, tops[i] + 1, 9.5, f.medium, C.heading, { max: 128 });
  });
  SCOPE_ROWS.forEach((key, i) => {
    // Each row has room for three lines before the next one starts
    const lines = (d.scope.rows[key] as string[]).filter(Boolean).flatMap((x) => wrap(x, f.regular, 9.5, 375)).slice(0, 3);
    lines.forEach((l, j) => text(page, l, 176.3, tops[i] + 1 + j * 13.2, 9.5, f.regular, C.value, { max: 375 }));
  });
  const foot = wrap(`Final design and pricing: ${d.scope.footnote}`, f.regular, 8, 505);
  foot.slice(0, 2).forEach((l, i) => text(page, l, 42, 652 + i * 11, 8, f.regular, C.faint));
  if (d.scope.notes?.trim()) drawNotesBlock(page, d.scope.notes, f, 42, 680, 511, 796);
}

/** "Additional notes" typed by the team: shrinks the text to fit the space, then trims */
export function drawNotesBlock(page: PDFPage, notes: string, f: Fonts, x: number, top: number, width: number, bottom: number, title = 'Additional notes') {
  text(page, title, x, top, 9.5, f.bold, C.heading);
  const y0 = top + 15;
  for (const size of [8.5, 8, 7.5, 7]) {
    const lh = size * 1.35;
    const lines = wrap(notes.trim(), f.regular, size, width);
    const fits = Math.floor((bottom - y0) / lh);
    if (lines.length <= fits || size === 7) {
      const shown = lines.slice(0, fits);
      if (lines.length > fits) shown[fits - 1] = `${shown[fits - 1].replace(/\s*\S*$/, '')} …`;
      shown.forEach((l, i) => text(page, l, x, y0 + i * lh, size, f.regular, C.value));
      return;
    }
  }
}

async function drawLayout(page: PDFPage, l: NonNullable<QuoteSection['layout']>, f: Fonts, doc: PDFDocument) {
  text(page, l.line1, 42, 171.5, 13, f.regular, C.body, { max: 505 });
  text(page, l.line2, 42, 192.5, 13, f.regular, C.body, { max: 505 });
  const img = l.image.type === 'png' ? await doc.embedPng(l.image.bytes) : await doc.embedJpg(l.image.bytes);
  const [x0, y0, x1, y1] = [42, 228, 553, 732];
  const scale = Math.min((x1 - x0) / img.width, (y1 - y0) / img.height);
  const w = img.width * scale;
  const h = img.height * scale;
  page.drawImage(img, { x: x0 + (x1 - x0 - w) / 2, y: pageTop(page) - y0 - h, width: w, height: h });
  text(page, 'Indicative panel layout – final setting-out subject to site checks.', 57.8, 747, 9.5, f.regular, C.body, { max: 495 });
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function drawProduction(page: PDFPage, p: NonNullable<QuoteSection['production']>, f: Fonts) {
  text(page, p.heading, 42, 200.5, 16, f.bold, C.heading, { max: 505 });
  text(page, p.line, 36.3, 257.5, 10.5, f.regular, C.body, { max: 510 });

  // Monthly production chart: bars with kWh labels
  const x0 = 50;
  const x1 = 545;
  const top = 300;
  // A shorter chart when the page also carries the figure tiles and the calculation basis
  const base = p.stats?.length && p.basis ? 465 : 500;
  const max = Math.max(...p.monthlyKwh, 1);
  const step = (x1 - x0) / 12;
  const bw = step * 0.62;
  text(page, 'Estimated monthly generation (kWh/month)', 36.3, 285, 9, f.medium, C.body);
  hline(page, x0 - 6, x1, base, C.border, 0.8);
  p.monthlyKwh.forEach((v, i) => {
    const h = (v / max) * (base - top - 16);
    const bx = x0 + i * step + (step - bw) / 2;
    roundRect(page, bx, base - h, bx + bw, base, { fill: i >= 3 && i <= 8 ? C.lime : C.heading, r: 2 });
    text(page, Math.round(v).toLocaleString('en-GB'), bx + bw / 2, base - h - 12, 7.5, f.medium, C.body, { align: 'center' });
    text(page, MONTHS[i], bx + bw / 2, base + 6, 8, f.regular, C.muted, { align: 'center' });
    if (p.monthlyLabels?.[i]) text(page, p.monthlyLabels[i], bx + bw / 2, base + 16, 7, f.medium, C.green, { align: 'center' });
  });

  let y = base + 32;
  if (p.stats?.length) {
    // Key figures as tiles, up to three per row
    const per = Math.min(3, p.stats.length);
    const gap = 10;
    const w = (509 - gap * (per - 1)) / per;
    p.stats.forEach((s, i) => {
      const col = i % per;
      const row = Math.floor(i / per);
      const tx = 36.3 + col * (w + gap);
      const ty = y + row * 58;
      roundRect(page, tx, ty, tx + w, ty + 48, { fill: C.tint, border: C.border, r: 8 });
      text(page, s.label.toUpperCase(), tx + 12, ty + 10, 7, f.medium, C.muted, { max: w - 24 });
      text(page, s.value, tx + 12, ty + 23, 14, f.bold, C.ink, { max: w - 24 });
    });
    y += Math.ceil(p.stats.length / per) * 58 + 8;
  }
  // Small-print technical reference in a tinted box, kept above the page footer
  const basis = p.basis ? wrap(p.basis, f.regular, 7.5, 489) : [];
  const h = basis.length ? 22 + basis.length * 10 : 0;
  const room = (basis.length ? BASIS_BOTTOM - h - 8 : BASIS_BOTTOM) - y;
  // Notes at the usual size, smaller when they would run into the box
  const sized = [9.5, 8.5, 7.5].map((size) => ({ size, lead: size * 1.45, lines: p.notes.map((n) => wrap(n, f.regular, size, 505)) }));
  const height = (x: (typeof sized)[number]) => x.lines.reduce((t, ls) => t + ls.length * x.lead + 6, 0);
  const notes = sized.find((x) => height(x) <= room) ?? sized[sized.length - 1];
  for (const ls of notes.lines) {
    for (const l of ls) {
      text(page, l, 36.3, y, notes.size, f.regular, C.body);
      y += notes.lead;
    }
    y += 6;
  }
  if (basis.length) {
    const lines = basis;
    const top = Math.min(y + 2, BASIS_BOTTOM - h);
    roundRect(page, 36.3, top, 545.3, top + h, { fill: C.tint, border: C.border, r: 6 });
    text(page, 'CALCULATION BASIS', 44.3, top + 7, 6.5, f.medium, C.muted);
    lines.forEach((l, i) => text(page, l, 44.3, top + 18 + i * 10, 7.5, f.regular, C.body));
  }
}
/** Lowest point for the calculation-basis box on the production page */
const BASIS_BOTTOM = 782;

function drawNotes(page: PDFPage, d: QuotePdfData, f: Fonts) {
  const line1 = `PROJECT-SPECIFIC EXCLUSIONS / DEPARTURES: ${d.terms.exclusions}`;
  const line2 = `VAT: ${d.terms.vat}   |   Payment terms: ${d.terms.payment}`;
  text(page, line1, 42, 665, 8.5, f.regular, C.navy, { max: 510 });
  text(page, line2, 42, 677, 8.5, f.regular, C.navy, { max: 510 });
}

/**
 * The Notes & Exclusions pages: the template's printed text is covered and replaced with the
 * quotation's own, flowing onto further pages as needed, with the project-specific box at the end.
 */
async function drawTermsPages(d: QuotePdfData, sections: import('./terms').TermsSection[], f: Fonts, newPage: () => Promise<PDFPage>) {
  const X = 42, W = 511, TOP = 152, BOTTOM = 788;
  const size = 7.6, lead = 9.6, hSize = 8.6;
  const fresh = async () => {
    const pg = await newPage();
    // Cover the template's text (the title above stays)
    pg.drawRectangle({ x: pg.getMediaBox().x, y: pageTop(pg) - 796, width: 570, height: 796 - 146, color: C.white });
    return pg;
  };
  let page = await fresh();
  let y = TOP;
  const need = (h: number) => y + h > BOTTOM;
  for (const sec of sections) {
    const paras = sec.paragraphs.map((p) => wrap(p, f.regular, size, W));
    // Keep a heading with at least its first three lines
    if (need(hSize + 6 + Math.min(3, paras[0]?.length ?? 0) * lead)) { page = await fresh(); y = TOP; }
    text(page, sec.heading, X, y, hSize, f.medium, C.navy);
    y += hSize + 5;
    for (const lines of paras) {
      for (const l of lines) {
        if (need(lead)) { page = await fresh(); y = TOP; }
        text(page, l, X, y, size, f.regular, C.body);
        y += lead;
      }
      y += 3;
    }
    y += 5;
  }
  // Project-specific box
  const rows = [
    ['PROJECT-SPECIFIC EXCLUSIONS / DEPARTURES', d.terms.exclusions],
    ['VAT', d.terms.vat],
    ['PAYMENT TERMS', d.terms.payment],
  ].map(([h, v]) => ({ h, lines: wrap(v, f.regular, 8, W - 20) }));
  const boxH = rows.reduce((t, x) => t + 10 + x.lines.length * 10 + 4, 0) + 12;
  if (need(boxH + 4)) { page = await fresh(); y = TOP; }
  roundRect(page, X, y, X + W, y + boxH, { fill: C.tint, border: C.border, r: 6 });
  let yy = y + 8;
  for (const x of rows) {
    text(page, x.h, X + 10, yy, 6.5, f.medium, C.muted);
    yy += 10;
    for (const l of x.lines) { text(page, l, X + 10, yy, 8, f.regular, C.navy); yy += 10; }
    yy += 4;
  }
}

/** What the cost summary pages need from a section (EV quotes use them too) */
export type CostingSection = Pick<QuoteSection, 'title' | 'subtotal' | 'discount' | 'discountPct' | 'vatRate' | 'vat' | 'vatLines' | 'total' | 'payments' | 'optional'> & {
  rows: { description: string; detail?: string; qty: number | string; unit: number; amount: number; included?: boolean }[];
  /** A large option name beside the heading, e.g. "Option B", with a line under it */
  option?: { title: string; subtitle?: string };
  /** List the items without prices; only the totals are priced */
  listOnly?: boolean;
};

export async function drawCosting(d: Pick<QuotePdfData, 'projectName' | 'contact' | 'clientName' | 'address' | 'reference' | 'date' | 'notes'>, s: CostingSection, f: Fonts, newPage: () => Promise<PDFPage>) {
  const X0 = 42;
  const X1 = 553;
  const BOTTOM = 725;
  const col = { item: 50, desc: 76, qty: 372, unit: 456, amount: 545 };

  let page = await newPage();
  let y = 176;

  // Project box
  roundRect(page, X0, y, X1, y + 58, { fill: C.tint, border: C.border, r: 10 });
  text(page, 'PROJECT', 58, y + 11, 7, f.medium, C.muted);
  text(page, d.projectName || '—', 58, y + 23, 12, f.bold, C.ink, { max: 280 });
  text(page, [d.contact, d.clientName, d.address].filter(Boolean).join(' · '), 58, y + 41, 8.5, f.regular, C.muted, { max: 290 });
  text(page, 'REFERENCE', 365, y + 11, 7, f.medium, C.muted);
  text(page, d.reference || '—', 365, y + 25, 9.5, f.medium, C.ink, { max: 95 });
  text(page, 'DATE', 465, y + 11, 7, f.medium, C.muted);
  text(page, d.date, 465, y + 25, 9.5, f.medium, C.ink, { max: 85 });
  y += 78;

  text(page, s.title ? `Cost summary – ${s.title}` : 'Cost summary', X0, y, 20, f.regular, C.ink, { max: s.option ? 250 : X1 - X0 });
  if (s.option) {
    text(page, s.option.title, X1, y - 4, 24, f.bold, C.green, { align: 'right', max: 250 });
    if (s.option.subtitle) text(page, s.option.subtitle, X1, y + 22, 9, f.medium, C.muted, { align: 'right', max: 250 });
  }
  accentBar(page, X0, y + 30);
  y += 44;

  const header = () => {
    roundRect(page, X0, y, X1, y + 22, { fill: C.dark, r: 6 });
    text(page, 'ITEM', col.item, y + 7.5, 7, f.bold, C.white);
    text(page, 'DESCRIPTION', col.desc, y + 7.5, 7, f.bold, C.white);
    text(page, 'QTY', col.qty, y + 7.5, 7, f.bold, C.white, { align: 'right' });
    if (!s.listOnly) text(page, 'UNIT PRICE', col.unit, y + 7.5, 7, f.bold, C.white, { align: 'right' });
    text(page, s.listOnly ? 'PRICE' : 'AMOUNT EX VAT', col.amount, y + 7.5, 7, f.bold, C.white, { align: 'right' });
    y += 22;
  };
  header();

  // Rows (continue on further costing pages if needed)
  for (const [i, r] of s.rows.entries()) {
    const detail = r.detail ? wrap(r.detail, f.regular, 8, 270) : [];
    const h = 22 + detail.length * 10;
    if (y + h > BOTTOM) {
      page = await newPage();
      y = 176;
      header();
    }
    if (i % 2 === 1) page.drawRectangle({ x: X0, y: pageTop(page) - y - h, width: X1 - X0, height: h, color: C.tint });
    text(page, String(i + 1), col.item, y + 7, 8.5, f.regular, C.muted);
    text(page, r.description, col.desc, y + 7, 9, f.medium, C.ink, { max: 270 });
    detail.forEach((l, j) => text(page, l, col.desc, y + 19 + j * 10, 8, f.regular, C.muted));
    text(page, String(r.qty), col.qty, y + 7, 9, f.regular, C.ink, { align: 'right' });
    if (s.listOnly || r.included) text(page, 'Included', col.amount, y + 7, 9, f.regular, C.muted, { align: 'right' });
    else {
      text(page, money(r.unit), col.unit, y + 7, 9, f.regular, C.ink, { align: 'right' });
      text(page, money(r.amount), col.amount, y + 7, 9, f.medium, C.ink, { align: 'right' });
    }
    y += h;
    hline(page, X0, X1, y, C.rowLine);
  }

  // Notes + totals block, optional extras, then the payment schedule. They stay on this page when
  // they fit, tightened a little if need be; otherwise only the parts that don't fit move on.
  const totals: [string, number][] = [['Subtotal ex VAT', s.subtotal]];
  if (s.discount) totals.push([discountLabel(s.discountPct), -s.discount]);
  if (s.vatLines?.length) for (const v of s.vatLines) totals.push([v.label, v.amount]);
  else totals.push([`VAT (${s.vatRate}%)`, s.vat]);
  const optional = s.optional ?? [];
  const layout = (tight: boolean) => {
    const noteSize = tight ? 7.2 : 8;
    const noteLead = tight ? 9.4 : 11;
    const notes = d.notes.flatMap((n) => wrap(n, f.regular, noteSize, 255));
    const notesH = 44 + notes.length * noteLead;
    const totalsH = totals.length * 24 + 34;
    const payRow = tight ? 15 : 18;
    const parts = {
      main: Math.max(notesH, totalsH) + 16,
      optional: optional.length ? 26 + optional.length * (tight ? 22 : 26) + 12 : 0,
      payments: s.payments.length ? 24 + s.payments.length * payRow : 0,
    };
    return { tight, noteSize, noteLead, notes, notesH, totalsH, payRow, optRow: tight ? 22 : 26, parts, total: parts.main + parts.optional + parts.payments };
  };
  const roomy = layout(false);
  const L = y + 16 + roomy.total <= BOTTOM ? roomy : layout(true);
  y += 16;
  const room = async (h: number) => {
    if (y + h > BOTTOM) {
      page = await newPage();
      y = 176;
    }
  };
  await room(L.parts.main);

  // Pricing notes
  roundRect(page, X0, y, 335, y + L.notesH, { fill: C.white, border: C.border, r: 10 });
  text(page, 'Pricing notes', 56, y + 12, 11, f.bold, C.ink);
  accentBar(page, 56, y + 29);
  L.notes.forEach((l, i) => text(page, l, 56, y + 40 + i * L.noteLead, L.noteSize, f.regular, C.ink));

  // Totals
  const tx0 = 350;
  roundRect(page, tx0, y, X1, y + L.totalsH, { fill: C.tint, border: C.border, r: 10 });
  totals.forEach(([label, v], i) => {
    const ty = y + 9 + i * 24;
    text(page, label, tx0 + 14, ty, 8.5, f.regular, C.ink);
    text(page, money(v), X1 - 14, ty, 8.5, f.medium, C.ink, { align: 'right' });
    hline(page, tx0 + 12, X1 - 12, ty + 17, C.border);
  });
  const by = y + totals.length * 24 + 2;
  roundRect(page, tx0, by, X1, by + 32, { fill: C.dark, r: 8 });
  text(page, 'TOTAL INC. VAT', tx0 + 14, by + 11, 9, f.bold, C.white);
  text(page, money(s.total), X1 - 14, by + 10, 11, f.bold, C.limeText, { align: 'right' });
  y += L.parts.main;

  // Optional extras, priced separately
  if (optional.length) {
    await room(L.parts.optional);
    roundRect(page, X0, y, X1, y + L.parts.optional - 12, { fill: C.white, border: C.border, r: 8 });
    text(page, 'Optional extras (not included in the total above)', X0 + 12, y + 9, 9, f.bold, C.ink);
    optional.forEach((o, i) => {
      const oy = y + 26 + i * L.optRow;
      text(page, o.description, X0 + 12, oy, 8.5, f.medium, C.ink, { max: 290 });
      text(page, `${money(o.amount)} + VAT ${money(o.vat)}`, 455, oy, 8, f.regular, C.muted, { align: 'right' });
      text(page, money(o.total), X1 - 12, oy, 9, f.bold, C.green, { align: 'right' });
    });
    y += L.parts.optional;
  }

  // Payment schedule
  if (s.payments.length) {
    await room(L.parts.payments);
    text(page, 'Payment schedule', X0, y, 11, f.bold, C.ink);
    y += 18;
    for (const p of s.payments) {
      text(page, `${p.pct}%`, X0, y, 9, f.bold, C.green);
      text(page, p.label, X0 + 36, y, 9, f.regular, C.ink, { max: 400 });
      text(page, money(p.amount), X1, y, 9, f.medium, C.ink, { align: 'right' });
      y += L.payRow - 4;
      hline(page, X0, X1, y - 2, C.rowLine);
      y += 4;
    }
  }
}

/** "Options at a glance": the options side by side, up to four per page */
async function drawComparison(
  d: QuotePdfData, c: NonNullable<QuotePdfData['comparison']>, f: Fonts, newPage: () => Promise<PDFPage>,
) {
  const X0 = 42;
  const X1 = 553;
  const labelW = 150;
  for (let start = 0; start < c.columns.length; start += 4) {
    const cols = c.columns.slice(start, start + 4);
    const page = await newPage();
    let y = 176;
    text(page, 'Options at a glance', X0, y, 20, f.regular, C.ink);
    accentBar(page, X0, y + 30);
    y += 44;
    text(page, [d.projectName, d.reference].filter(Boolean).join(' · '), X0, y, 9, f.regular, C.muted, { max: X1 - X0 });
    y += 22;

    const colW = (X1 - X0 - labelW) / cols.length;
    const cx = (i: number) => X0 + labelW + colW * i + colW / 2;
    roundRect(page, X0, y, X1, y + 26, { fill: C.dark, r: 6 });
    cols.forEach((name, i) => text(page, name, cx(i), y + 9, 8.5, f.bold, C.white, { align: 'center', max: colW - 10 }));
    y += 26;
    c.rows.forEach((r, ri) => {
      const vals = r.values.slice(start, start + 4);
      const lines = vals.map((v) => wrap(v, f.regular, 8.5, colW - 12).slice(0, 3));
      const h = 12 + Math.max(1, ...lines.map((l) => l.length)) * 11;
      if (r.strong) roundRect(page, X0, y + 2, X1, y + h - 2, { fill: C.tint, border: C.border, r: 6 });
      else if (ri % 2 === 1) page.drawRectangle({ x: X0, y: pageTop(page) - y - h, width: X1 - X0, height: h, color: C.tint });
      text(page, r.label, X0 + 10, y + 7, 8.5, r.strong ? f.bold : f.medium, C.ink, { max: labelW - 16 });
      lines.forEach((ls, i) => ls.forEach((l, j) =>
        text(page, l, cx(i), y + 7 + j * 11, 8.5, r.strong ? f.bold : f.regular, r.strong ? C.green : C.ink, { align: 'center', max: colW - 12 })));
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
}
