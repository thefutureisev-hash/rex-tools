import { stackLabel } from './batteries';
import { productName, withCustom } from './custom';
import { acConnectionOf, arrayYield, effectivePanels, optionKey, ORIENTATION_LABELS, ROOF_LABELS, splitLabel, type DirectionSplit } from './pricing';
import type { QuotePdfData, QuoteSection, ScopeRow } from './quotePdf';
import { notesAndExclusions, type TermsKind } from './terms';
import type { CommercialInput, CommercialResult } from './commercial';
import { isThreePhase, priceEvOptions, type EvAddOnResult, type EvInput, type EvResult } from './ev';
import { SUMMARY_HEADINGS } from './evScope';
import type { EvPdfData } from './evPdf';
import { priceEvCommercialOptions, type EvCommercialInput, type EvCommercialParts, type EvCommercialResult } from './evCommercial';
import { roofLabel, RESIDENTIAL_SAVINGS, type ResidentialInput, type ResidentialResult } from './residential';
import type { Catalog, Orientation, PaymentStage, Product, QuoteInput, QuoteResult, RoofType, Settings } from './types';

/** Turns priced quotes into the content of the customer PDF. */

type Image = { bytes: Uint8Array; type: 'png' | 'jpg' };

export const longDate = (d = new Date()) =>
  d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

const num = (n: number, dp = 0) => n.toLocaleString('en-GB', { minimumFractionDigits: dp, maximumFractionDigits: dp });
const uniq = <T,>(xs: T[]) => [...new Set(xs)];
const range = (xs: number[], unit: string, dp = 0) => {
  const lo = Math.min(...xs);
  const hi = Math.max(...xs);
  return lo === hi ? `${num(lo, dp)}${unit}` : `${num(lo, dp)}–${num(hi, dp)}${unit}`;
};
const name = (p?: Product | null) => (p ? `${productName(p)}` : '');

/** Panel name with its wattage, unless the name already says it */
const panelLabel = (p?: Product | null) => {
  const n = name(p);
  return p?.watts && !new RegExp(`\\b${p.watts}\\s?W\\b`, 'i').test(n) ? `${n} ${p.watts}W` : n;
};

/** Third line for the "Included works" scope row when EV charging is on the quote */
const evScopeLine = (ev: EvAddOnResult | null | undefined): string[] =>
  !ev ? [] : ev.mode === 'included' ? [`EV charging: ${ev.summary}`] : [`Optional extra: ${ev.summary} (priced separately)`];

/** Mounting system we price for each roof (see data/settings.json mounting rates) */
function mountingSystem(roof: RoofType, orientation: Orientation): string {
  if (roof === 'flat') return orientation === 'E_W' ? 'East/west ballasted flat-roof frames' : 'South-facing ballasted flat-roof frames with windbreakers';
  if (roof === 'in_roof') return 'In-roof (integrated) mounting kit';
  if (roof === 'metal') return 'Mini-rail mounting for metal roofs';
  if (roof === 'pitched_slate') return 'Rail system with slate hooks';
  return 'Rail system with tile roof hooks';
}

const vatBasis = (rate: number) =>
  rate === 0 ? '0% (zero-rated: new-build / energy-saving materials)' : rate === 5 ? '5% (reduced rate)' : `${rate}% (standard rate)`;
/** Short enough for one line on the Notes page; long schedules point to the costing page */
const paymentTerms = (ps: { pct: number; label: string }[] | PaymentStage[]) => {
  const full = ps.map((p) => `${p.pct}% ${p.label.charAt(0).toLowerCase()}${p.label.slice(1)}`).join('; ');
  return full.length <= 70 ? full : `${ps.map((p) => p.pct).join('/')}% (see payment schedule)`;
};

function commonNotes(vatRate: number, settings: Settings, date: Date, extra: string[]) {
  const until = new Date(date.getTime() + settings.pdf.validityDays * 86_400_000);
  return [
    settings.pdf.vatNotes[String(vatRate)] ?? `VAT charged at ${vatRate}%.`,
    `Quotation valid for ${settings.pdf.validityDays} days, until ${longDate(until)}.`,
    ...extra,
  ];
}

/** The Notes & Exclusions pages for a solar quotation */
function termsPage(kind: TermsKind, settings: Settings, date: Date, o: { acByOthers?: boolean; g99?: boolean }) {
  const until = new Date(date.getTime() + settings.pdf.validityDays * 86_400_000);
  return notesAndExclusions({ kind, validityDays: settings.pdf.validityDays, validUntil: longDate(until), ...o });
}

const approvals = (g99: boolean): [string, string] => [
  g99 ? 'G99 application to the DNO by REX' : 'G98 notification to the DNO by REX',
  'Planning and landlord permissions by the client, where needed',
];

const round2 = (n: number) => Math.round(n * 100) / 100;
/** Technical reference for the generation figure, printed under the production chart */
export function generationBasis(settings: Pick<Settings, 'specificYield'>, fromDesign = false, applied?: string): string {
  if (fromDesign) {
    return 'Annual generation is taken from the system design software model for this roof (panel layout, pitch, orientation and the shading recorded at design). ' +
      'A full MCS performance estimate is issued with the final design.';
  }
  const y = settings.specificYield;
  return 'MCS method (MCS installation standard MIS 3002): annual kWh = array size (kWp) × specific yield (kWh/kWp) × shade factor. ' +
    `Yields typical of London and the south-east at a 30–40° pitch: south ${num(y.S)}, south-east/south-west ${num(y.SE_SW)}, east/west split ${num(y.E_W)}, east or west ${num(y.E)}, north ${num(y.N)} kWh/kWp; ` +
    'panels facing different ways are worked out per direction and added together. ' +
    (applied ? `This system: ${applied}. ` : '') +
    'Shade factor 1 (no shading) until surveyed; monthly split follows a typical UK solar profile. A full MCS performance estimate is issued with the final design.';
}

/** "south facing", or "8 south, 8 north facing" when the panels are split */
const optFacing = (o: { orientation: Orientation; panelCount: number; split?: DirectionSplit[] | null }) => {
  const y = arrayYield(o.orientation, o.panelCount, o.split, { specificYield: { S: 0, SE_SW: 0, E_W: 0, E: 0, W: 0, N: 0 } });
  return y.split ? splitLabel(y.parts) : `${ORIENTATION_LABELS[o.orientation].toLowerCase()} facing`;
};

/**
 * "Hide discount": the discount is built into each line's price instead of being shown
 * as a separate line. VAT and payments are worked out again from the reduced lines.
 */
export function hideDiscount(s: QuoteSection): QuoteSection {
  if (!s.discount || !s.subtotal) return s;
  const factor = (s.subtotal - s.discount) / s.subtotal;
  const rows = s.rows.map((r) => {
    const unit = round2(r.unit * factor);
    return { ...r, unit, amount: round2(unit * r.qty) };
  });
  const subtotal = round2(rows.reduce((t, r) => t + r.amount, 0));
  // VAT was worked out on the discounted price already, so it stays the same
  const total = round2(subtotal + s.vat);
  return { ...s, rows, subtotal, discount: 0, total, payments: s.payments.map((p) => ({ ...p, amount: round2((total * p.pct) / 100) })) };
}

export const SITE_VISIT_NOTES = {
  pending: 'This quotation has been prepared without a site visit, using assumptions about the roof, access and electrical installation. The price may vary slightly once a site visit has been carried out.',
  done: 'This quotation is final, subject to DNO approval.',
};

function finish(raw: QuotePdfData, o: { hideDiscount?: boolean; estimate?: boolean; scopeNotes?: string }): QuotePdfData {
  const evVat = raw.sections.some((s) => (s.vatLines?.length ?? 0) > 1 || s.optional?.some((o) => o.ev));
  const d: QuotePdfData = {
    ...raw,
    notes: [
      o.estimate ? SITE_VISIT_NOTES.pending : SITE_VISIT_NOTES.done,
      ...raw.notes,
      ...(evVat ? ['EV charging is charged at the standard rate of VAT (20%).'] : []),
    ],
    sections: raw.sections.map((s) => ({ ...s, scope: { ...s.scope, notes: o.scopeNotes?.trim() || undefined } })),
  };
  if (!o.hideDiscount) return d;
  const sections = d.sections.map(hideDiscount);
  const comparison = d.comparison && {
    ...d.comparison,
    rows: d.comparison.rows.map((r) =>
      r.label === 'Price ex VAT' ? { ...r, values: sections.map((s) => `£${num(Math.round(s.subtotal))}`) }
        : r.strong ? { ...r, values: sections.map((s) => `£${num(Math.round(s.total))}`) } : r),
  };
  return { ...d, sections, comparison };
}

export function developerPdfData(
  rawInput: QuoteInput, result: QuoteResult, settings: Settings, catalog: Catalog, layoutImage?: Image, date = new Date(),
): QuotePdfData {
  const options = result.options ?? [];
  if (options.length < 2) return developerOne(rawInput, result, settings, catalog, layoutImage, date);
  // Alternative options: a scope and costing for each (each with its own total), then a comparison
  const parts = options.map((o) => ({
    o,
    d: developerOne({ ...rawInput, houseTypes: rawInput.houseTypes.filter((h) => optionKey(h) === o.key) }, o.result, settings, catalog, layoutImage, date),
  }));
  const sections = parts.map(({ o, d }) => ({
    ...d.sections[0], title: o.name,
    scope: { ...d.sections[0].scope, heading: `${o.name}: ${d.sections[0].scope.heading}` },
  }));
  const col = <T,>(f: (x: (typeof parts)[number], i: number) => T) => parts.map(f);
  return {
    ...parts[0].d,
    sections,
    comparison: {
      columns: col(({ o }) => o.name),
      rows: [
        { label: 'House types', values: col(({ o }) => o.result.houseTypes.map((h) => h.name || 'House type').join(', ')) },
        { label: 'Units', values: col(({ o }) => num(o.result.totals.plots)) },
        { label: 'Total system size', values: col(({ o }) => `${num(o.result.totals.kWp, 2)} kWp`) },
        { label: 'Battery', values: col((_x, i) => sections[i].scope.rows.battery[0].replace(/ or equivalent$/, '')) },
        { label: 'Annual generation', values: col(({ o }) => `${num(o.result.totals.annualKwh)} kWh`) },
        { label: 'Price ex VAT', values: col((_x, i) => gbp0(sections[i].subtotal - sections[i].discount)) },
        { label: `Total inc. VAT (${rawInput.vatRate}%)`, values: col((_x, i) => gbp0(sections[i].total)), strong: true },
      ],
      notes: ['The options are alternatives: the client chooses one. Each option is priced on its own, as shown on its cost summary.'],
    },
  };
}

/** EV charging on a developer quote: its rows on the cost summary and a one-line summary for the scope */
function developerEv(result: QuoteResult) {
  const ev = result.ev;
  if (!ev || !ev.result.chargers) return null;
  const r = ev.result;
  const chargers = r.chargerLines.filter((l) => l.charger);
  const short = `${chargers.map((l) => `${l.qty} × ${l.charger!.brand} ${l.charger!.power} kW`).join(', ') || r.chargers} smart charger${r.chargers === 1 ? '' : 's'}`;
  const summary = `${short}, supplied and installed`;
  const nChargerRows = chargers.length;
  const rows: QuoteSection['rows'] = r.lines.map((l, i) => ({
    ...l,
    description: i < nChargerRows ? `EV charger: ${l.description}` : /^(Installation|Groundworks)/.test(l.description) ? `EV ${l.description.charAt(0).toLowerCase()}${l.description.slice(1)}` : `EV charging: ${l.description}`,
  }));
  return { ev, rows, summary, short };
}

function developerOne(
  rawInput: QuoteInput, result: QuoteResult, settings: Settings, catalog: Catalog, layoutImage?: Image, date = new Date(),
): QuotePdfData {
  const input: QuoteInput = { ...rawInput, houseTypes: rawInput.houseTypes.map((h) => ({ ...h, panelCount: effectivePanels(h.panelCount) })) };
  const all = withCustom(catalog, input.houseTypes.map((h) => ({ id: h.id, custom: h.custom, phase: h.phase })));
  const bySku = new Map(all.products.map((p) => [p.sku, p]));
  const t = result.totals;
  const houseTypes = result.houseTypes.filter((h) => h.plots > 0);
  const inputs = houseTypes.map((h) => input.houseTypes.find((x) => x.id === h.id)!)
    // As priced: AC works off = by others for every house type; on = existing board unless set
    .map((h) => ({ ...h, acConnection: acConnectionOf(input, h) }));
  const acByOthers = inputs.every((ht) => (ht.acConnection ?? 'contractor') === 'contractor');

  const rows: QuoteSection['rows'] = houseTypes.map((h, i) => {
    const ht = inputs[i];
    const panel = bySku.get(ht.panelSku);
    const battery = ht.batterySku ? bySku.get(ht.batterySku) : null;
    const detail = [
      `${ht.panelCount} × ${panel?.watts ?? ''}W panels (${num(h.kWp, 2)} kWp)`,
      ROOF_LABELS[ht.roofType],
      name(h.inverter),
      battery ? `${battery.capacityKwh ?? ''} kWh battery` : '',
      ht.scaffoldPerPlot ? 'scaffolding' : '',
      ht.acConnection === 'existing_board' ? 'AC connection to existing fuse board' : ht.acConnection === 'new_board' ? 'new fuse board and AC connection' : '',
    ].filter(Boolean).join(', ');
    return { description: `${h.name || 'House type'} – solar PV system`, detail, qty: h.plots, unit: h.sellPerPlot, amount: h.sellTotal };
  });
  for (const l of result.projectLines) {
    rows.push({ description: l.description, qty: l.qty, unit: l.qty ? Math.round((l.sell / l.qty) * 100) / 100 : l.sell, amount: l.sell });
  }
  const ev = developerEv(result);
  const evIncluded = ev?.ev.mode === 'included' ? ev : null;
  if (evIncluded) rows.push(...evIncluded.rows);
  const solarVat = round2(t.vat - (evIncluded?.ev.result.vat ?? 0));
  const vatLines = evIncluded && evIncluded.ev.vatRate !== input.vatRate
    ? [{ label: `VAT ${input.vatRate}% (solar)`, amount: solarVat }, { label: `VAT ${evIncluded.ev.vatRate}% (EV charging)`, amount: evIncluded.ev.result.vat }]
    : undefined;
  const optional = ev?.ev.mode === 'optional'
    ? [{ description: `Optional: EV charging, ${ev.short}`, amount: ev.ev.result.net, vat: ev.ev.result.vat, total: ev.ev.result.gross, ev: true }]
    : undefined;

  const panels = inputs.map((ht) => bySku.get(ht.panelSku));
  const watts = uniq(panels.map((p) => p?.watts ?? 0));
  const kwps = houseTypes.map((h) => h.kWp);
  const single = houseTypes.length === 1;
  const batteries = inputs.map((ht) => (ht.batterySku ? bySku.get(ht.batterySku) : null)).filter(Boolean) as Product[];
  const phases = uniq(inputs.map((ht) => ht.phase));
  const scaffold = inputs.some((ht) => ht.scaffoldPerPlot > 0) || result.projectLines.some((l) => /scaffold/i.test(l.description));
  const mcs = result.projectLines.some((l) => /mcs/i.test(l.description));
  const g99 = result.g99Required;
  const address = input.project.siteAddress;

  const scopeRows: Record<ScopeRow, [string, string]> = {
    address: [address || input.project.siteName || '—', input.project.siteName && address ? input.project.siteName : ''],
    roof: [
      uniq(inputs.map((ht) => ROOF_LABELS[ht.roofType])).join(', '),
      uniq(inputs.map((ht) => mountingSystem(ht.roofType, ht.orientation))).join('; '),
    ],
    modules: [
      `${range(inputs.map((ht) => ht.panelCount), '')} × ${uniq(panels.map(panelLabel)).join(' / ')} or equivalent`,
      `${range(kwps, ' kWp', 2)} DC per system (${num(t.kWp, 2)} kWp in total)`,
    ],
    inverter: [
      `One per unit: ${uniq(houseTypes.map((h) => name(h.inverter))).filter(Boolean).join(' / ') || '—'} or equivalent`,
      `${range(houseTypes.map((h) => h.inverter?.acKw ?? 0), ' kW', 1)}, ${phases.map((p) => (p === 3 ? 'three' : 'single')).join('/')} phase`,
    ],
    battery: batteries.length
      ? [`${uniq(batteries.map(name)).join(' / ')} or equivalent`, `${uniq(batteries.map((b) => b.capacityKwh ?? 0)).join('/')} kWh capacity`]
      : ['Not included', ''],
    included: [
      acByOthers
        ? 'PV equipment, mounting, DC cabling, isolators, generation meter and a wired data cable for monitoring'
        : 'PV equipment, mounting, DC and AC cabling, isolators, generation meter and a wired data cable for monitoring',
      `Installation, testing, commissioning and handover${mcs ? ', MCS certification' : ''}${ev ? (ev.ev.mode === 'included' ? `; EV charging: ${ev.summary}` : `; optional extra: EV charging (${ev.summary}), priced separately`) : ''}`,
    ],
    electrical: (() => {
      const kinds = uniq(inputs.map((ht) => ht.acConnection ?? 'contractor'));
      if (kinds.length === 1 && kinds[0] === 'new_board') return ['New fuse board (mini consumer unit) and AC connection by REX', 'For each unit, as priced'] as [string, string];
      if (kinds.length === 1 && kinds[0] === 'existing_board') return ['AC connection to the existing fuse board by REX', 'For each unit, as priced'] as [string, string];
      if (acByOthers) return ['AC works by others: REX\'s work ends at the AC isolator next to each inverter', 'AC cable to the fuse board, connection and any board works by the client\'s electrician'] as [string, string];
      return ['AC connection by REX where priced; otherwise by the main contractor', 'See the cost summary for each house type'] as [string, string];
    })(),
    access: scaffold ? ['Scaffolding included as priced', 'Roof access by REX'] : ['Scaffolding / roof access provided by the client', ''],
    approvals: approvals(g99),
  };

  const totalPanels = inputs.reduce((s, ht, i) => s + ht.panelCount * houseTypes[i].plots, 0);
  return finish({
    kind: 'developer',
    projectName: input.project.siteName || input.project.clientName,
    contact: input.project.contactName ?? '',
    clientName: input.project.clientName,
    address: address || input.project.siteName,
    date: longDate(date),
    reference: input.project.reference,
    sections: [{
    scope: {
      heading: single
        ? `${num(houseTypes[0]?.kWp ?? 0, 2)} kWp Solar PV system × ${houseTypes[0]?.plots ?? 0}${evIncluded ? ' with EV charging' : ''}`
        : `Solar PV for ${t.plots} units (${num(t.kWp, 2)} kWp in total)${evIncluded ? ' with EV charging' : ''}`,
      rows: scopeRows,
      footnote: 'subject to site survey, roof condition, final layout and DNO acceptance.',
    },
    layout: layoutImage
      ? {
          line1: address || input.project.siteName,
          line2: `${num(totalPanels)} × ${watts.join('/')} W panels | ${num(t.kWp, 2)} kWp`,
          image: layoutImage,
        }
      : undefined,
    rows,
    subtotal: t.subtotal,
    discount: t.discount, discountPct: t.discountPct,
    vatRate: input.vatRate,
    vat: t.vat,
    vatLines,
    total: t.gross,
    payments: result.payments,
    optional,
    }],
    notes: commonNotes(input.vatRate, settings, date, settings.pdf.developer.notes),
    terms: {
      exclusions: acByOthers ? 'AC works from the AC isolator onwards (AC cable, connection and fuse board works) are by others.' : 'None. Only the items described in the Scope of Works and Cost Summary are included.',
      vat: vatBasis(input.vatRate),
      payment: paymentTerms(result.payments),
      page: termsPage('developer', settings, date, { acByOthers, g99 }),
    },
  }, input);
}

export function residentialPdfData(
  rawInput: ResidentialInput, result: ResidentialResult, settings: Settings, catalog: Catalog,
  /** The main option's layout image, or images by key: "layout" for the main option and each option's id for its own */
  layoutImages?: Image | Record<string, Image | undefined>, date = new Date(),
): QuotePdfData {
  const input: ResidentialInput = { ...rawInput, panelCount: effectivePanels(rawInput.panelCount) };
  const images: Record<string, Image | undefined> = !layoutImages ? {} : 'bytes' in layoutImages ? { layout: layoutImages as Image } : layoutImages;
  const products = withCustom(catalog, [{ id: 'r', custom: input.custom }]).products;
  const system = settings.residential.systemTypes.find((t) => t.id === input.systemTypeId);
  const inv = input.custom?.inverter;
  const bat = input.custom?.battery;
  const roof: RoofType = input.roof === 'flat' ? 'flat' : 'pitched_tile';
  const arrangement = (a: { panelSku: string; panelCount: number; orientation?: Orientation; split?: DirectionSplit[] | null }) => {
    const orientation = a.orientation ?? 'S';
    const y = arrayYield(orientation, a.panelCount, a.split, settings);
    return {
      panel: products.find((p) => p.sku === a.panelSku), panelCount: a.panelCount, orientation,
      facing: y.split ? splitLabel(y.parts) : `${ORIENTATION_LABELS[orientation].toLowerCase()} facing`,
    };
  };
  const mainPanels = arrangement(input);
  const extras = input.extras.filter((x) => x.description).map((x) => x.description);
  const rsv = { ...RESIDENTIAL_SAVINGS, ...(settings.residential.savings ?? {}) };

  type Panels = ReturnType<typeof arrangement>;
  /** One option's pages. Generation is shown for the main option and for options with their own panels. */
  const section = (r: Omit<ResidentialResult, 'options' | 'mainName'>, batteryKwh: number, title: string | undefined, first: boolean, a: Panels, image: Image | undefined, showProduction: boolean): QuoteSection => ({
    title,
    scope: {
      heading: `${title ? `${title}: ` : ''}${num(r.kWp, 2)} kWp Solar PV${batteryKwh ? ` + ${num(batteryKwh)} kWh battery` : ' system'}${r.ev?.mode === 'included' ? ' with EV charging' : ''}`,
      rows: {
        address: [input.client.address || '—', ''],
        roof: input.roof === 'mixed'
          ? [`${(() => { const l = roofLabel({ ...input, panelCount: a.panelCount }); return l.charAt(0).toUpperCase() + l.slice(1); })()}, ${a.facing}`,
              `${mountingSystem('pitched_tile', a.orientation)}; ${mountingSystem('flat', input.flatOrientation || 'S').charAt(0).toLowerCase()}${mountingSystem('flat', input.flatOrientation || 'S').slice(1)}`]
          : [`${input.roof === 'flat' ? 'Flat' : 'Pitched'} roof, ${a.facing}`, mountingSystem(roof, a.orientation)],
        modules: [`${a.panelCount} × ${panelLabel(a.panel)} or equivalent`, `${num(r.kWp, 2)} kWp DC`],
        inverter: inv
          ? [`${inv.name || 'Inverter'} or equivalent`, `${num(inv.acKw, 1)} kW${inv.hybrid ? ' hybrid' : ''}, single phase`]
          : r.inverter && r.inverterChosen
            ? [`${productName(r.inverter)} or equivalent`, `${num(r.inverter.acKw ?? 0, 1)} kW${r.inverter.hybrid ? ' hybrid' : ''}, ${(r.inverter.phase ?? 1) === 3 ? 'three' : 'single'} phase`]
          : r.inverter
            ? [`${productName(r.inverter)} or equivalent`, `${num(r.inverter.acKw ?? 0, 1)} kW${r.inverter.hybrid ? ' hybrid' : ''}, single phase, ${batteryKwh ? 'matched to the battery' : 'sized to the array, ready for a battery'}`]
            : [`${system?.label ?? ''} inverter or equivalent`, 'Single phase, sized to the array'],
        battery: batteryKwh
          ? [`${(first && bat?.name) || system?.batteryName || `${system?.label ?? 'Battery'} storage`} or equivalent`, `${num(batteryKwh, 1)} kWh capacity`]
          : ['Not included', 'Can be added later'],
        included: [
          'PV equipment, mounting, DC and AC cabling, isolators and generation meter',
          'Installation, testing, commissioning, monitoring app (wired data cable to the router) and handover',
          ...evScopeLine(r.ev),
        ] as [string, string],
        electrical: ['Connection to the existing consumer unit', extras.length ? `Also: ${extras.join(', ')}` : 'Consumer unit upgrades excluded unless itemised'],
        access: input.scaffoldNeeded ? ['Scaffolding included', 'Roof access by REX'] : ['Scaffolding not required', ''],
        approvals: ['G98/G99 notification to the DNO and MCS certification by REX', 'Planning permission is not normally needed for home solar'],
      },
      footnote: 'subject to site survey, roof condition, final layout and DNO acceptance.',
    },
    layout: image
      ? { line1: input.client.address, line2: `${a.panelCount} × ${a.panel?.watts ?? ''} W panels | ${num(r.kWp, 2)} kWp`, image }
      : undefined,
    production: !showProduction ? undefined : (() => {
      const sv = r.savings;
      const imp = input.importRate ?? rsv.importRate;
      const exp = input.exportRate ?? rsv.exportRate;
      return {
        heading: `${num(r.annualKwh)} kWh estimated annual generation`,
        line: `${num(r.kWp, 2)} kWp, ${a.facing} | ${num(sv.selfConsumptionPct)}% used at home | import £${+imp.toFixed(3)}, export £${+exp.toFixed(3)}/kWh`,
        monthlyKwh: settings.monthlyShare.map((x) => r.annualKwh * x),
        monthlyLabels: sv.monthly.map((m) => gbp0(m.saving)),
        stats: [
          { label: 'Used at home', value: `${num(sv.usedKwh)} kWh/yr` },
          { label: 'Exported', value: `${num(sv.exportedKwh)} kWh/yr` },
          { label: 'Estimated annual saving', value: gbp0(sv.annualSaving) },
          { label: 'Average monthly saving', value: gbp0(sv.monthlySaving) },
          { label: 'Simple payback', value: sv.paybackYears ? `${num(sv.paybackYears, 1)} years` : '—' },
          sv.bill
            ? { label: 'Electricity bill reduced by', value: `${sv.bill.reductionPct}%` }
            : { label: 'Estimated 25-year saving', value: gbp0(sv.saving25) },
        ],
        notes: [
          sv.bill
            ? sv.method === 'daily' ? dailyNote(sv, 'the home', batteryKwh) : `Savings are worked out month by month from the home's annual use of ${num(sv.bill.usageKwh)} kWh: up to ${num(sv.selfConsumptionPct)}% of each month's generation is used at home, but never more than the home uses that month; the rest is exported. That takes about ${gbp0(sv.bill.before - sv.bill.after)} a year off an electricity cost of ${gbp0(sv.bill.before)} (energy only, excluding standing charges).`
            : `Savings assume ${num(sv.selfConsumptionPct)}% of generation is used at home${batteryKwh ? ` (with the ${num(batteryKwh)} kWh battery)` : ''} at the electricity rate shown, and the rest is exported under the Smart Export Guarantee.`,
          `Figures under each month are that month's estimated saving. Payback uses the price of the solar${batteryKwh ? ' and battery' : ''} including VAT; the 25-year figure allows ${rsv.degradationPct}% panel degradation a year at today's energy prices.`,
          'Estimates depend on final design, site conditions, how the home uses electricity and future energy prices, and are not guaranteed.',
        ],
        basis: generationBasis(settings),
      };
    })(),
    rows: r.lines.map((l) => ({ description: l.description, detail: l.detail, qty: l.qty ?? 1, unit: l.unit ?? l.amount, amount: l.amount, included: l.included })),
    vatLines: r.vatLines.length > 1 ? r.vatLines : undefined,
    optional: r.optional,
    subtotal: r.subtotal,
    discount: r.discount, discountPct: r.discountPct,
    vatRate: input.vatRate,
    vat: r.vat,
    total: r.gross,
    payments: r.payments,
  });
  const many = result.options.length > 0;
  const sections = [
    section(result, input.batteryKwh, many ? result.mainName : undefined, true, mainPanels, images.layout, true),
    // The first option of each panel arrangement shows its layout image (if given) and generation; its battery options share them
    // An addition (AND) has its layout page but no generation page of its own (its savings are for Option A with it)
    ...result.options.map((o) => {
      const add = o.relation === 'addition';
      const sec = section(o, o.batteryKwh, add ? `${o.name} (in addition)` : o.name, false, arrangement(o), o.first ? images[o.group] : undefined, o.first && !add);
      if (!add) return sec;
      return {
        ...sec,
        scope: {
          ...sec.scope,
          heading: `${o.name} (in addition to ${result.mainName.split(' – ')[0]}): + ${num(o.kWp, 2)} kWp Solar PV`,
          rows: {
            ...sec.scope.rows,
            inverter: (o.inverter
              ? [`Upgraded to ${productName(o.inverter)} or equivalent`, `${num(o.inverter.acKw ?? 0, 1)} kW${o.inverter.hybrid ? ' hybrid' : ''}, for the option with the extra panels`]
              : ['As the option it is added to', 'Checked and resized if needed at design stage']) as [string, string],
            battery: ['As the option it is added to', ''] as [string, string],
          },
        },
      };
    }),
  ];
  const mainRow = { ...result, name: sections[0].title ?? '', batteryKwh: input.batteryKwh, panelCount: input.panelCount, panelSku: input.panelSku, ownPanels: false, group: 'main', relation: undefined };
  const all = [mainRow, ...result.options];
  const adds = result.options.filter((o) => o.relation === 'addition');
  // An addition is priced on top of Option A, so its "Total with" figure is for Option A's choices only
  const withAdd = (o: (typeof all)[number], a: (typeof adds)[number]) => (o.relation === 'addition' || o.group !== 'main' ? '—' : `£${num(Math.round(o.gross + a.gross))}`);
  const panelsDiffer = result.options.some((o) => o.group !== 'main');
  const comparison = many ? {
    columns: all.map((o) => (o.relation === 'addition' ? `${o.name} (in addition)` : o.name)),
    rows: [
      { label: 'Solar PV', values: all.map((o) => `${num(o.kWp, 2)} kWp`) },
      ...(panelsDiffer ? [
        { label: 'Panels', values: all.map((o) => `${o.panelCount} × ${products.find((p) => p.sku === o.panelSku)?.watts ?? ''}W`) },
        { label: 'Annual generation', values: all.map((o) => `${num(o.annualKwh)} kWh`) },
      ] : []),
      { label: 'Battery', values: all.map((o) => (o.batteryKwh ? `${num(o.batteryKwh)} kWh` : 'None')) },
      { label: 'Inverter', values: all.map((o) => (o.inverter?.acKw ? `${num(o.inverter.acKw, 1)} kW${o.inverter.hybrid ? ' hybrid' : ''}` : 'Sized to the array')) },
      { label: 'Price ex VAT', values: all.map((o) => `£${num(Math.round(o.subtotal - o.discount))}`) },
      { label: 'Total inc. VAT', values: all.map((o) => `£${num(Math.round(o.gross))}`), strong: true },
      ...adds.map((a) => ({ label: `Total with ${a.name}, inc. VAT`, values: all.map((o) => withAdd(o, a)), strong: true })),
      { label: 'Used at home', values: all.map((o) => `${num(o.savings.selfConsumptionPct)}% · ${num(o.savings.usedKwh)} kWh/yr`) },
      { label: 'Estimated annual saving', values: all.map((o) => gbp0(o.savings.annualSaving)) },
      ...(all.some((o) => o.savings.bill) ? [{ label: 'Electricity bill reduced by', values: all.map((o) => (o.savings.bill ? `${o.savings.bill.reductionPct}%` : '—')) }] : []),
      { label: 'Simple payback', values: all.map((o) => (o.savings.paybackYears ? `${num(o.savings.paybackYears, 1)} years` : '—')) },
      { label: 'Estimated 25-year saving', values: all.map((o) => gbp0(o.savings.saving25)) },
    ],
    notes: [
      panelsDiffer
        ? 'The options differ in their panel arrangement and/or battery; each option’s own pages show its layout, generation and price.'
        : 'Each option uses the same panels and roof layout; only the battery and the inverter it needs change.',
      ...(adds.length ? [`${adds.map((a) => a.name).join(' and ')} ${adds.length > 1 ? 'are additions' : 'is an addition'} to ${mainRow.name.split(' – ')[0]}: extra panels at the price shown, on top of the option chosen. Savings shown for an addition are for the system with it added.`] : []),
      'A bigger battery stores more of the daytime generation for the evening, so more is used at home and less exported. Savings and payback are estimates on the assumptions on the generation page.',
    ],
  } : undefined;

  return finish({
    kind: 'residential',
    projectName: input.client.address || input.client.name,
    contact: input.client.name,
    clientName: '',
    address: input.client.address,
    date: longDate(date),
    reference: input.reference,
    sections,
    comparison,
    notes: commonNotes(input.vatRate, settings, date, settings.pdf.residential.notes),
    terms: {
      exclusions: `${extras.length ? `Additional works included: ${extras.join(', ')}. ` : ''}No other departures: only the items described in the Scope of Works and Cost Summary are included.`,
      vat: vatBasis(input.vatRate),
      payment: paymentTerms(result.payments),
      page: termsPage('residential', settings, date, {}),
    },
  }, input);
}

const gbp0 = (n: number) => `£${num(Math.round(n))}`;

/** How savings were worked out from the client's usage, day by day, for the generation page */
function dailyNote(sv: import('./savings').Savings, place: string, batteryKwh: number): string {
  const b = sv.bill!;
  return `Savings are estimated from an annual use of ${num(b.usageKwh)} kWh, about ${num(sv.daytimePct ?? 0)}% of it in the daytime. On an average day each month, solar supplies ${place}'s daytime use first`
    + (batteryKwh > 0 ? `; the surplus charges the ${num(batteryKwh, 2)} kWh battery (about ${num(sv.usableBatteryKwh ?? 0, 1)} kWh usable), which supplies evening and night use` : '')
    + `; the rest is exported. In all, about ${num(sv.selfConsumptionPct)}% of the generation is used on site, taking about ${gbp0(b.before - b.after)} a year off an electricity cost of ${gbp0(b.before)} (energy only, excluding standing charges). Real use varies from day to day, so this is a guide rather than a guarantee.`;
}

export function commercialPdfData(
  input: CommercialInput, result: CommercialResult, settings: Settings,
  images: Record<string, Image | undefined> = {}, date = new Date(),
): QuotePdfData {
  const options = result.options.filter((o) => o.kWp > 0);
  const many = options.length > 1;
  const address = input.project.siteAddress;
  const phase = input.phase === 3 ? 'three phase' : 'single phase';
  // An option without its own site plan uses the first one given
  const fallbackImage = input.options.map((o) => images[o.id]).find(Boolean);

  const sections: QuoteSection[] = options.map((r) => {
    const o = input.options.find((x) => x.id === r.id)!;
    const sv = r.savings;
    const image = images[o.id] ?? fallbackImage;
    const accessRow = r.rows.find((x) => x.description === (input.access.description || 'Scaffolding / access'));
    // Access included in the price rather than shown as a line
    const accessIncluded = r.relation !== 'addition' && !accessRow && (input.access.cost > 0 || (input.access.price ?? 0) > 0);
    const extras = o.extras.filter((x) => x.description).map((x) => x.description);
    return {
      title: many ? r.name : undefined,
      scope: {
        heading: `${many ? `${r.name}${r.relation === 'addition' ? ' (in addition)' : ''}: ` : ''}${num(r.kWp, 2)} kWp Solar PV${r.battery ? ` with ${num(r.batteryKwh, 2)} kWh battery` : ''}${r.ev?.mode === 'included' ? ' and EV charging' : ''}`,
        rows: {
          address: [address || input.project.siteName || '—', input.project.siteName && address ? input.project.siteName : ''],
          roof: [`${ROOF_LABELS[o.roofType]}, ${optFacing(o)}`, mountingSystem(o.roofType, o.orientation)],
          modules: [`${r.panelCount} × ${panelLabel(r.panel)} or equivalent`, `${num(r.kWp, 2)} kWp DC`],
          inverter: [`${name(r.inverter) || 'Inverter sized to the array'} or equivalent`, `${r.inverter?.acKw ? `${num(r.inverter.acKw, 1)} kW AC, ` : ''}${phase}`],
          battery: r.battery
            ? [`${stackLabel(r.battery, r.batteryQty, r.batteryExtension, name)} or equivalent`, `${num(r.batteryKwh, 2)} kWh capacity`]
            : r.upgrade
              ? [`Optional: ${stackLabel(r.upgrade.battery, r.upgrade.batteryQty, r.upgrade.extension, name)} or equivalent (${num(r.upgrade.batteryKwh, 2)} kWh)`,
                  `${r.upgrade.inverter ? `With a ${num(r.upgrade.inverter.acKw ?? 0, 1)} kW hybrid inverter in place of the inverter above; ` : ''}priced separately, not in the total`]
              : ['Not included', 'The system can be made battery-ready on request'],
          included: [
            input.acWorks === false ? 'PV equipment, mounting, DC cabling, AC isolator and generation metering' : 'PV equipment, mounting, DC and AC cabling, protection and generation metering',
            'Structural survey, installation, testing, commissioning, monitoring (wired data cable) and handover',
            ...evScopeLine(r.ev),
          ] as [string, string],
          electrical: input.acWorks === false
            ? ['AC works by others: REX\'s work ends at the AC isolator next to the inverter', `AC cabling, protection and connection to the distribution board by the client\'s electrician${extras.length ? `; also: ${extras.join(', ')}` : ''}`]
            : [
              'Connection to the existing distribution board, with AC isolation and protection',
              extras.length ? `Also: ${extras.join(', ')}` : 'Board upgrades or submains excluded unless itemised',
            ],
          access: accessRow
            ? [`${accessRow.description} included as priced`, 'Arranged by REX']
            : accessIncluded
              ? [`${input.access.description || 'Scaffolding / access'} included in the price`, 'Arranged by REX']
              : ['Access arrangements confirmed after the site survey', 'Scaffolding / MEWP excluded unless itemised'],
          approvals: ['G99 application to the DNO and MCS certification by REX', 'Planning, landlord and building-owner consents by the client'],
        },
        footnote: 'subject to the structural survey, roof condition, final layout and DNO acceptance.',
      },
      layout: image
        ? { line1: address || input.project.siteName, line2: `${r.panelCount} × ${r.panel?.watts ?? ''} W panels | ${num(r.kWp, 2)} kWp`, image }
        : undefined,
      production: sv.annualKwh > 0
        ? {
            heading: `${num(sv.annualKwh)} kWh estimated annual generation`,
            line: `${num(r.kWp, 2)} kWp | ${sv.bill ? `client uses ${num(sv.bill.usageKwh)} kWh a year | ` : `${num(sv.selfConsumptionPct)}% used on site | `}electricity £${input.importRate.toFixed(3)}/kWh, export £${input.exportRate.toFixed(3)}/kWh`,
            monthlyKwh: sv.monthly.map((m) => m.kwh),
            monthlyLabels: sv.monthly.map((m) => gbp0(m.saving)),
            stats: [
              { label: 'Used on site', value: `${num(sv.usedKwh)} kWh/yr` },
              { label: 'Exported', value: `${num(sv.exportedKwh)} kWh/yr` },
              { label: 'Estimated annual saving', value: gbp0(sv.annualSaving) },
              { label: 'Average monthly saving', value: gbp0(sv.monthlySaving) },
              { label: 'Simple payback', value: sv.paybackYears ? `${num(sv.paybackYears, 1)} years` : '—' },
              sv.bill
                ? { label: 'Electricity bill reduced by', value: `${sv.bill.reductionPct}%` }
                : { label: 'Estimated 25-year saving', value: gbp0(sv.saving25) },
            ],
            notes: [
              sv.bill
                ? sv.method === 'daily' ? `${dailyNote(sv, 'the building', r.batteryKwh)} Figures under each month are that month's estimated saving.` : `Savings are worked out month by month from the client's annual use of ${num(sv.bill.usageKwh)} kWh: up to ${num(sv.selfConsumptionPct)}% of each month's generation is used on site, but never more than the building uses that month; the rest is exported. That takes about ${gbp0(sv.bill.before - sv.bill.after)} a year off an electricity cost of ${gbp0(sv.bill.before)} (energy only, excluding standing charges). Figures under each month are that month's estimated saving.`
                : `Savings assume ${num(sv.selfConsumptionPct)}% of generation is used on site at the electricity rate shown, the rest exported; figures under each month are that month's estimated saving.`,
              sv.bill
                ? 'Payback uses the price ex VAT.'
                : `Payback uses the price ex VAT; the 25-year figure allows ${settings.commercial.degradationPct}% panel degradation a year at today's prices.`,
              ...(r.upgrade
                ? [`With the optional ${num(r.upgrade.batteryKwh, 2)} kWh battery: about ${num(r.upgrade.savings.selfConsumptionPct)}% of generation used on site, an estimated ${gbp0(r.upgrade.savings.annualSaving)} a year (${gbp0(r.upgrade.savings.annualSaving - sv.annualSaving)} more) and a simple payback of ${r.upgrade.savings.paybackYears ? `${num(r.upgrade.savings.paybackYears, 1)} years` : '—'} on the price including the battery.`]
                : []),
              'Estimates depend on final design, site conditions and future energy prices, and are not guaranteed.',
            ],
            basis: generationBasis(settings, sv.annualKwhEntered, `${num(arrayYield(o.orientation, o.panelCount, o.split, settings).perKwp)} kWh/kWp for ${optFacing(o)} panels`),
          }
        : undefined,
      rows: r.rows.map((x) => ({ description: x.description, detail: x.detail, qty: x.qty ?? 1, unit: x.unit ?? x.amount, amount: x.amount })),
      vatLines: r.vatLines.length > 1 ? r.vatLines : undefined,
      optional: r.optional,
      subtotal: r.subtotal,
      discount: r.discount, discountPct: r.discountPct,
      vatRate: input.vatRate,
      vat: r.vat,
      total: r.gross,
      payments: r.payments,
    };
  });

  // Main options (alternatives) side by side; additions shown as "+ Option C" and the total with it
  const mains = options.filter((r) => r.relation !== 'addition');
  const adds = options.filter((r) => r.relation === 'addition');
  const optionalEv = mains[0]?.optional.find((o) => o.ev);
  const mixedVat = mains.some((r) => r.vatLines.length > 1);
  // Every option side by side; additions are marked and also shown as "Total with" each main option
  const all = [...mains, ...adds];
  const col = <T,>(f: (r: (typeof all)[number]) => T) => all.map(f);
  const forMain = (r: (typeof all)[number], v: string) => (r.relation === 'addition' ? '—' : v);
  const comparison = many
    ? {
        columns: col((r) => (r.relation === 'addition' ? `${r.name} (in addition)` : r.name)),
        rows: [
          { label: 'System size', values: col((r) => `${num(r.kWp, 2)} kWp`) },
          { label: 'Panels', values: col((r) => `${r.panelCount} × ${r.panel?.watts ?? ''}W`) },
          { label: 'Inverter', values: col((r) => (r.inverter?.acKw ? `${num(r.inverter.acKw, 1)} kW${r.inverter.hybrid ? ' hybrid' : ''}` : '—')) },
          { label: 'Battery', values: col((r) => (r.battery ? `${num(r.batteryKwh, 2)} kWh` : 'None')) },
          ...(mains.some((r) => r.ev?.mode === 'included') ? [{ label: 'EV charging', values: col((r) => (r.ev?.mode === 'included' ? 'Included' : '—')) }] : []),
          { label: 'Annual generation', values: col((r) => `${num(r.savings.annualKwh)} kWh`) },
          { label: 'Estimated annual saving', values: col((r) => gbp0(r.savings.annualSaving)) },
          { label: 'Average monthly saving', values: col((r) => gbp0(r.savings.monthlySaving)) },
          ...(all.some((r) => r.savings.bill) ? [{ label: 'Electricity bill reduced by', values: col((r) => (r.savings.bill ? `${r.savings.bill.reductionPct}%` : '—')) }] : []),
          { label: 'Simple payback', values: col((r) => (r.savings.paybackYears ? `${num(r.savings.paybackYears, 1)} years` : '—')) },
          { label: 'Estimated 25-year saving', values: col((r) => gbp0(r.savings.saving25)) },
          { label: 'Price ex VAT', values: col((r) => gbp0(r.net)) },
          { label: mixedVat ? 'Total inc. VAT' : `Total inc. VAT (${input.vatRate}%)`, values: col((r) => gbp0(r.gross)), strong: true },
          ...adds.map((a) => ({ label: `Total with ${a.name}, inc. VAT`, values: col((r) => forMain(r, gbp0(r.gross + a.gross))), strong: true })),
          ...(all.some((r) => r.upgrade)
            ? [
                { label: 'Optional battery upgrade', values: col((r) => (r.upgrade ? `${num(r.upgrade.batteryKwh, 2)} kWh, ${gbp0(r.upgrade.total)} inc. VAT` : '—')) },
                { label: 'Saving a year with the battery', values: col((r) => (r.upgrade ? gbp0(r.upgrade.savings.annualSaving) : '—')) },
              ]
            : []),
          ...(optionalEv ? [{ label: 'Optional EV charging, inc. VAT', values: col((r) => forMain(r, gbp0(optionalEv.total))) }] : []),
        ],
        notes: [
          'Savings and payback are estimates on the assumptions stated on each option’s generation page.',
          ...(adds.length ? [`${adds.map((a) => a.name).join(' and ')} ${adds.length > 1 ? 'are additions that can' : 'is an addition that can'} be added to any of the main options; the "Total with" rows show the combined price.`] : []),
        ],
      }
    : undefined;

  const payments = options[0]?.payments ?? [];
  return finish({
    kind: 'commercial',
    projectName: input.project.siteName || input.project.clientName,
    contact: input.project.contactName,
    clientName: input.project.clientName,
    address: address || input.project.siteName,
    date: longDate(date),
    reference: input.project.reference,
    sections,
    comparison,
    notes: commonNotes(input.vatRate, settings, date, settings.commercial.pdf.notes),
    terms: {
      exclusions: input.acWorks === false
        ? 'AC works from the AC isolator onwards (AC cabling, protection, connection and any distribution board works) are by others.'
        : 'None. Only the items described in the Scope of Works and Cost Summary are included.',
      vat: vatBasis(input.vatRate),
      payment: paymentTerms(payments),
      page: termsPage('commercial', settings, date, { g99: true, acByOthers: input.acWorks === false }),
    },
  }, input);
}

export function evPdfData(input: EvInput, result: EvResult, settings: Settings, sitePlan?: Image, date = new Date()): EvPdfData {
  const c = result.charger;
  const qty = result.qty;
  const phase = isThreePhase(c) ? 'three-phase' : 'single-phase';
  const chargers = c ? `${qty > 1 ? `${qty} × ` : ''}${c.brand} ${c.power} kW smart charger${qty > 1 ? 's' : ''}` : 'EV charger';
  const extras = input.extras.filter((x) => x.description).map((x) => x.description);
  const address = input.client.address;
  // The top of the Scope of Works page, written by hand when chosen
  const custom = input.scopeText ?? null;
  const until = new Date(date.getTime() + settings.pdf.validityDays * 86_400_000);

  // One line for the charger, materials and installation at the full price; extras as their own lines
  const itemRows = (r: EvResult) => {
    const extras = r.lines.filter((l) => !l.description.endsWith('– supplied and installed') && l.description !== 'Installation materials');
    const core = round2(r.lines.filter((l) => !extras.includes(l)).reduce((s, l) => s + l.amount, 0));
    return [
      ...(r.charger ? [{
        description: `${productName(r.charger)} – supplied and installed`,
        detail: 'Including all materials, installation, testing and commissioning',
        qty: r.qty as number | string, amount: core,
      }] : []),
      ...extras.map((l) => ({ description: l.description, detail: l.detail, qty: l.qty as number | string, amount: l.amount })),
    ];
  };
  const costing = (r: EvResult) => {
    let rows = itemRows(r);
    let { subtotal, discount, vat, gross: total } = r;
    let payments = r.payments;
    if (input.hideDiscount && discount && subtotal) {
      const factor = (subtotal - discount) / subtotal;
      rows = rows.map((x) => ({ ...x, amount: round2(x.amount * factor) }));
      subtotal = round2(subtotal - discount);
      // Keep the lines adding up to the subtotal exactly
      const diff = round2(subtotal - rows.reduce((s, x) => s + x.amount, 0));
      if (diff && rows[0]) rows[0] = { ...rows[0], amount: round2(rows[0].amount + diff) };
      discount = 0;
      total = round2(subtotal + vat);
      payments = payments.map((p) => ({ ...p, amount: Math.round(total * p.pct) / 100 }));
    }
    return { rows, subtotal, discount, discountPct: discount ? r.discountPct ?? null : null, vatRate: input.vatRate, vat, total, payments };
  };
  const { rows, subtotal, discount, discountPct, vat, total, payments } = costing(result);
  // Further options, each on its own cost page
  const mainName = input.name || 'Option A';
  const others = priceEvOptions(input, settings.ev);
  const chargerName = (r: EvResult) => (r.charger ? `${r.qty > 1 ? `${r.qty} × ` : ''}${productName(r.charger)}` : 'EV charger');
  // All options side by side; additions are marked and shown as "Total with" each other option
  const evComparison = () => {
    if (!others.length) return undefined;
    const all = [{ name: mainName, relation: 'main' as const, r: result }, ...others.map((o) => ({ name: o.name, relation: o.relation, r: o as EvResult }))];
    const totals = all.map((x) => costing(x.r));
    const adds = all.map((x, i) => ({ ...x, total: totals[i] })).filter((x) => x.relation === 'addition');
    const gbp2 = (n: number) => `£${n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    return {
      columns: all.map((x) => (x.relation === 'addition' ? `${x.name} (in addition)` : x.name)),
      rows: [
        { label: 'Charger', values: all.map((x) => chargerName(x.r)) },
        { label: 'Power', values: all.map((x) => (x.r.charger ? `${x.r.charger.power} kW, ${isThreePhase(x.r.charger) ? 'three' : 'single'}-phase` : '—')) },
        { label: 'Materials', values: all.map((x) => (x.r.materialsTotal > 0 ? 'Itemised for this job' : 'Standard installation')) },
        { label: 'Price ex VAT', values: totals.map((c) => gbp2(c.subtotal - c.discount)) },
        { label: `VAT (${input.vatRate}%)`, values: totals.map((c) => gbp2(c.vat)) },
        { label: 'Total inc. VAT', values: totals.map((c) => gbp2(c.total)), strong: true },
        ...adds.map((a) => ({
          label: `Total with ${a.name}, inc. VAT`,
          values: all.map((x, i) => (x.relation === 'addition' ? '—' : gbp2(totals[i].total + a.total.total))),
          strong: true,
        })),
      ],
      notes: adds.length ? [`${adds.map((a) => a.name).join(' and ')} can be added to any of the other options; the "Total with" rows show the combined price.`] : [],
    };
  };
  const moreCostings = others.map((o) => ({
    ...costing(o),
    costingTitle: o.name,
    costingSubtitle: o.relation === 'addition' ? 'In addition to your chosen option' : `Alternative to ${mainName}`,
    costingLabel: `${o.name}${o.relation === 'addition' ? ` (in addition): ${chargerName(o)}` : ` (alternative to ${mainName}): ${chargerName(o)}`}`,
  }));

  return {
    clientName: input.client.name,
    address,
    date: longDate(date),
    reference: input.reference,
    scope: {
      intro: custom ? custom.intro.split(/\n+/).map((x) => x.trim()).filter(Boolean) : [
        `The client is looking to install ${chargers} at ${address || 'their property'}.`,
        `The proposed ${c ? `${c.brand} ${c.power} kW` : ''} ${phase} charger is a smart charger with app control and scheduling, so charging can be timed for cheaper off-peak electricity.`,
        `The charger will be connected to the property’s ${isThreePhase(c) ? 'three-phase ' : ''}supply, with the installation including the required cabling, protection, testing, commissioning and certification.`,
        ...(others.length ? [`This describes ${mainName}; ${others.map((o) => `${o.name} (${o.relation === 'addition' ? 'in addition' : 'alternative'})`).join(' and ')} ${others.length > 1 ? 'are' : 'is'} priced on the following cost pages.`] : []),
      ],
      summary: custom
        ? SUMMARY_HEADINGS.map((heading, k) => ({ heading, text: (custom.summary[k] ?? '').trim() })).filter((x) => x.text)
        : [
        { heading: 'Project summary', text: `Supply & install of ${chargers}, wall mounted at the agreed location${extras.length ? `, plus: ${extras.join('; ')}` : ''}.` },
        { heading: 'Electrical works', text: 'A dedicated circuit from the consumer unit with the required protection, cabling to the charger location, testing and commissioning.' },
        { heading: 'Warranty', text: 'All our works are guaranteed for 2 years from date of completion of installation; EV charging units covered by 3 years manufacturer warranty.' },
      ],
      works: [
        `Supply and installation of ${chargers}.`,
        'Dedicated circuit, cabling and protection from the consumer unit to the charger.',
        ...extras.map((x) => `${x}.`),
        'Testing, commissioning, certification, app set-up and handover.',
        'DNO notification.',
      ],
      assumptions: [
        input.estimate ? SITE_VISIT_NOTES.pending : SITE_VISIT_NOTES.done,
        ...settings.ev.pdf.notes,
      ].join(' '),
      notes: input.scopeNotes?.trim() || undefined,
    },
    sitePlan,
    rows,
    subtotal,
    discount,
    discountPct,
    vatRate: input.vatRate,
    vat,
    total,
    costingTitle: others.length ? mainName : undefined,
    costingLabel: others.length ? `${mainName}: ${chargerName(result)}` : undefined,
    moreCostings,
    comparison: evComparison(),
    pricingNotes: [
      `This quotation is valid for ${settings.pdf.validityDays} days, until ${longDate(until)}.`,
      input.estimate ? 'Prepared without a site visit; the price may vary slightly once a visit has been carried out.' : 'Final price, subject to DNO approval.',
    ],
    payments,
  };
}

/** Commercial EV: a costing per option, on the EV template; items listed, only the totals priced */
export function evCommercialPdfData(input: EvCommercialInput, result: EvCommercialResult, settings: Settings, sitePlan?: Image, date = new Date()): EvPdfData {
  const ev = settings.ev;
  const phase = input.phase === 3 ? 'three-phase' : 'single-phase';
  const list = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}` : xs[0] ?? '');
  const chargersText = (r: EvCommercialResult) => list(r.chargerLines.filter((l) => l.charger).map((l) => `${l.qty} × ${l.charger!.brand} ${l.charger!.power} kW smart charger${l.qty > 1 ? 's' : ''}`)) || 'EV chargers';
  const mounting = input.mounting === 'post' ? 'post mounted' : input.mounting === 'mixed' ? 'wall and post mounted' : 'wall mounted';
  const address = input.client.address;
  const until = new Date(date.getTime() + settings.pdf.validityDays * 86_400_000);
  const others = priceEvCommercialOptions(input, ev, settings.evCommercial);
  const mainName = input.name || 'Option A';
  const optionParts = (id: string | null): EvCommercialParts => {
    const o = id ? (input.options ?? []).find((x) => x.id === id) : null;
    return o ?? input;
  };

  // Rows: each charger, each material (with its quantity), labour, groundworks and other costs
  const MAX_ROWS = 10;
  type Row = { description: string; detail?: string; qty: number | string; amount: number };
  const itemRows = (r: EvCommercialResult, parts: EvCommercialParts): Row[] => {
    const rows: Row[] = r.lines.map((l) => ({ description: l.description, detail: l.detail, qty: l.qty, amount: l.amount }));
    const items = parts.materials.filter((m) => m.name && m.qty);
    const at = rows.findIndex((x) => x.description === 'Installation materials');
    if (at < 0 || !items.length) return rows;
    const room = MAX_ROWS - (rows.length - 1);
    const fmt = (m: (typeof items)[number]): Row => ({ description: m.name, qty: !m.unit || m.unit === 'each' ? m.qty : `${m.qty} ${m.unit}`, amount: 0 });
    const listed = items.length <= room
      ? items.map(fmt)
      : [...items.slice(0, Math.max(0, room - 1)).map(fmt), {
          description: 'Further installation materials',
          detail: items.slice(Math.max(0, room - 1)).map((m) => m.name).join(', '),
          qty: 1, amount: 0,
        }];
    return [...rows.slice(0, at), ...listed, ...rows.slice(at + 1)];
  };
  const costing = (r: EvCommercialResult, parts: EvCommercialParts) => {
    let { subtotal, discount, vat, gross: total, payments } = r;
    // Rows show no prices, so a hidden discount just comes off the subtotal
    if (input.hideDiscount && discount && subtotal) {
      subtotal = Math.round((subtotal - discount) * 100) / 100;
      discount = 0;
      total = Math.round((subtotal + vat) * 100) / 100;
      payments = payments.map((p) => ({ ...p, amount: Math.round(total * p.pct) / 100 }));
    }
    return { rows: itemRows(r, parts), subtotal, discount, discountPct: discount ? r.discountPct ?? null : null, vatRate: input.vatRate, vat, total, payments };
  };
  const main = costing(result, input);
  const label = (name: string, relation: 'alternative' | 'addition') => (relation === 'addition' ? `${name} (in addition)` : `${name} (alternative to ${mainName})`);
  const moreCostings = others.map((o) => ({
    ...costing(o, optionParts(o.id)),
    costingLabel: `${label(o.name, o.relation)}: ${chargersText(o)}`,
    costingTitle: o.name,
    costingSubtitle: o.relation === 'addition' ? 'In addition to your chosen option' : `Alternative to ${mainName}`,
  }));

  const comparison = () => {
    if (!others.length) return undefined;
    const all = [{ name: mainName, relation: 'main' as const, r: result as EvCommercialResult, parts: input as EvCommercialParts }, ...others.map((o) => ({ name: o.name, relation: o.relation, r: o as EvCommercialResult, parts: optionParts(o.id) }))];
    const totals = all.map((x) => costing(x.r, x.parts));
    const adds = all.map((x, i) => ({ ...x, total: totals[i] })).filter((x) => x.relation === 'addition');
    const gbp2 = (n: number) => `£${n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    return {
      columns: all.map((x) => (x.relation === 'addition' ? `${x.name} (in addition)` : x.name)),
      rows: [
        { label: 'Chargers', values: all.map((x) => chargersText(x.r)) },
        { label: 'Groundworks', values: all.map((x) => (x.r.costs.groundworks ? 'Included' : '—')) },
        { label: 'Price ex VAT', values: totals.map((c) => gbp2(c.subtotal - c.discount)) },
        { label: `VAT (${input.vatRate}%)`, values: totals.map((c) => gbp2(c.vat)) },
        { label: 'Total inc. VAT', values: totals.map((c) => gbp2(c.total)), strong: true },
        ...adds.map((a) => ({
          label: `Total with ${a.name}, inc. VAT`,
          values: all.map((x, i) => (x.relation === 'addition' ? '—' : gbp2(totals[i].total + a.total.total))),
          strong: true,
        })),
      ],
      notes: adds.length ? [`${adds.map((a) => a.name).join(' and ')} can be added to any of the other options; the "Total with" rows show the combined price.`] : [],
    };
  };

  const chargers = chargersText(result);
  const ground = result.costs.groundworks ? result.lines.find((l) => l.description === 'Groundworks')?.detail : undefined;
  const otherWorks = input.other.filter((o) => o.description).map((o) => o.description);
  return {
    clientName: input.client.company || input.client.contact,
    address,
    date: longDate(date),
    reference: input.reference,
    scope: {
      intro: [
        `${input.client.company || 'The client'} is looking to install ${chargers} at ${address || 'their site'}.`,
        `The proposed chargers are smart chargers with app control, load management and scheduling, ${mounting}, and connected to the site’s ${phase} supply on dedicated circuits.`,
        input.newBoard
          ? `A new ${phase} distribution board will be installed to serve the charging circuits.`
          : 'The circuits will be served from the existing distribution board, which is assumed to have the capacity and space required.',
        ...(others.length ? [`This describes ${mainName}; ${others.map((o) => `${o.name} (${o.relation === 'addition' ? 'in addition' : 'alternative'})`).join(' and ')} ${others.length > 1 ? 'are' : 'is'} priced on the following cost pages.`] : []),
      ],
      summary: [
        { heading: 'Project summary', text: `Supply & install of ${chargers}, ${mounting}${ground ? ', with groundworks' : ''}${otherWorks.length ? `, plus: ${otherWorks.join('; ')}` : ''}.` },
        { heading: 'Electrical works', text: `Dedicated circuits with cabling, containment, protection and isolation${input.newBoard ? `, a new ${phase} distribution board` : ''}, testing, commissioning, certification and notification to the DNO.` },
        { heading: 'Warranty', text: 'All our works are guaranteed for 2 years from date of completion of installation; EV charging units covered by 3 years manufacturer warranty.' },
      ],
      works: [
        `Supply and installation of ${chargers}, ${mounting}.`,
        'Dedicated circuits with cabling, containment, protection and isolation.',
        ...(input.newBoard ? [`New ${phase} distribution board.`] : []),
        ...(ground ? [`Groundworks: ${ground}.`] : []),
        ...otherWorks.map((x) => `${x}.`),
        `Testing, commissioning, certification, app set-up and handover of ${result.chargers === 1 ? 'the charger' : `all ${result.chargers} chargers`}.`,
        'DNO notification.',
      ],
      assumptions: [input.estimate ? SITE_VISIT_NOTES.pending : SITE_VISIT_NOTES.done, ...settings.evCommercial.pdf.notes].join(' '),
      notes: input.scopeNotes?.trim() || undefined,
    },
    sitePlan,
    ...main,
    listOnly: true,
    costingTitle: others.length ? mainName : undefined,
    costingLabel: others.length ? `${mainName}: ${chargers}` : undefined,
    moreCostings,
    comparison: comparison(),
    pricingNotes: [
      `This quotation is valid for ${settings.pdf.validityDays} days, until ${longDate(until)}.`,
      input.estimate ? 'Prepared without a site visit; the price may vary slightly once a visit has been carried out.' : 'Final price, subject to DNO approval.',
    ],
  };
}

const SCOPE_LABELS: Record<ScopeRow, string> = {
  address: 'Project address', roof: 'Roof & mounting', modules: 'Solar modules', inverter: 'Inverter(s)',
  battery: 'Battery storage', included: 'Included works', electrical: 'Electrical connection', access: 'Site access', approvals: 'Approvals',
};

/**
 * Plain-text summary of a developer quote, to paste into an email or tender portal: what's included
 * and the final price only (no line or unit prices).
 */
export function developerTextSummary(input: QuoteInput, result: QuoteResult, settings: Settings, catalog: Catalog, date = new Date()): string {
  const options = result.options ?? [];
  if (options.length > 1) {
    const gbp = (n: number) => `£${n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const parts = options.map((o) => developerTextOne({ ...input, houseTypes: input.houseTypes.filter((h) => optionKey(h) === o.key) }, o.result, settings, catalog, date)
      .replace(/^SOLAR PV PROPOSAL/, `${o.name.toUpperCase()} – SOLAR PV PROPOSAL`));
    return [
      `${options.length} ALTERNATIVE OPTIONS (the client chooses one):`,
      ...options.map((o) => `- ${o.name}: ${o.result.houseTypes.map((h) => h.name || 'House type').join(', ')}, ${gbp(o.result.totals.gross)} inc. VAT`),
      '', ...parts.flatMap((p) => [p, '', '----------------------------------------', '']),
    ].join('\n').trim();
  }
  return developerTextOne(input, result, settings, catalog, date);
}

function developerTextOne(input: QuoteInput, result: QuoteResult, settings: Settings, catalog: Catalog, date = new Date()): string {
  const d = developerPdfData(input, result, settings, catalog, undefined, date);
  const s = d.sections[0];
  const t = result.totals;
  const gbp = (n: number) => `£${n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const out: string[] = [];
  out.push(`SOLAR PV PROPOSAL${d.projectName ? ` – ${d.projectName}` : ''}`);
  const head = [
    d.clientName && `Client: ${d.clientName}`,
    d.contact && `Contact: ${d.contact}`,
    d.address && `Site: ${d.address}`,
    d.reference && `Reference: ${d.reference}`,
    `Date: ${d.date}`,
  ].filter(Boolean) as string[];
  out.push(...head, '');

  out.push(s.scope.heading, '');
  out.push('SYSTEMS');
  result.houseTypes.filter((h) => h.plots > 0).forEach((h, i) => {
    const row = s.rows[i];
    out.push(`- ${h.name || 'House type'} × ${h.plots} ${h.plots === 1 ? 'unit' : 'units'}: ${row?.detail ?? ''}`);
  });
  out.push(`Total: ${num(t.plots)} ${t.plots === 1 ? "unit" : "units"}, ${num(t.kWp, 2)} kWp`);
  const ev = developerEv(result);
  const project = [
    ...result.projectLines.map((l) => l.description).filter(Boolean),
    ...(ev?.ev.mode === 'included' ? [`EV charging: ${ev.summary}`] : []),
  ];
  if (project.length) {
    out.push('', 'ALSO INCLUDED');
    for (const p of project) out.push(`- ${p}`);
  }

  out.push('', 'SCOPE OF WORKS');
  for (const k of Object.keys(SCOPE_LABELS) as ScopeRow[]) {
    if (k === 'address') continue;
    const [a, b] = s.scope.rows[k];
    out.push(`- ${SCOPE_LABELS[k]}: ${[a, b].filter(Boolean).join('; ')}`);
  }
  if (s.scope.notes) out.push(`- Notes: ${s.scope.notes}`);

  out.push('', 'PRICE');
  out.push(`Total ex VAT: ${gbp(t.subtotal - t.discount)}`);
  if (s.vatLines) for (const v of s.vatLines) out.push(`${v.label}: ${gbp(v.amount)}`);
  else out.push(`VAT (${input.vatRate}%): ${gbp(t.vat)}`);
  out.push(`Total inc. VAT: ${gbp(t.gross)}`);
  if (ev?.ev.mode === 'optional') {
    out.push('', 'OPTIONAL EXTRA (not included in the price above)');
    out.push(`- EV charging: ${ev.summary}`);
    out.push(`  ${gbp(ev.ev.result.net)} ex VAT, ${gbp(ev.ev.result.gross)} inc. VAT (${ev.ev.vatRate}%)`);
  }
  out.push('', 'PAYMENT');
  for (const p of result.payments) out.push(`- ${num(p.pct)}%: ${p.label}`);
  out.push('', `VAT: ${d.terms.vat}`);
  out.push('', ...d.notes.map((n) => `Note: ${n}`));
  return out.join('\n');
}

/**
 * Plain-text summary of a residential quote, to paste into an email: what's included, the estimated
 * generation and savings, and the final price of each option (no line or unit prices).
 */
export function residentialTextSummary(input: ResidentialInput, result: ResidentialResult, settings: Settings, catalog: Catalog, date = new Date()): string {
  const d = residentialPdfData(input, result, settings, catalog, undefined, date);
  const gbp = (n: number) => `£${n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const all: Omit<ResidentialResult, 'options' | 'mainName'>[] = [result, ...result.options];
  const many = d.sections.length > 1;
  const out: string[] = [];
  out.push(`RESIDENTIAL SOLAR PV PROPOSAL${d.projectName ? ` – ${d.projectName}` : ''}`);
  out.push(...[
    d.contact && `Client: ${d.contact}`,
    d.address && d.address !== d.projectName && `Site: ${d.address}`,
    d.reference && `Reference: ${d.reference}`,
    `Date: ${d.date}`,
  ].filter(Boolean) as string[], '');
  if (many) {
    const addN = result.options.filter((o) => o.relation === 'addition').length;
    out.push(addN
      ? `${d.sections.length - addN} OPTIONS (the client chooses one), and ${addN} that can be added to Option A:`
      : `${d.sections.length} OPTIONS (the client chooses one):`);
    d.sections.forEach((s, i) => out.push(`- ${s.scope.heading}, ${gbp(all[i].gross)} inc. VAT`));
    out.push('', '----------------------------------------', '');
  }
  d.sections.forEach((s, i) => {
    const r = all[i];
    out.push(s.scope.heading, ...(many ? ['='.repeat(Math.min(60, s.scope.heading.length))] : []), '');
    out.push('WHAT’S INCLUDED');
    for (const row of s.rows) out.push(`- ${row.description}${row.detail ? ` (${row.detail})` : ''}`);
    out.push('', 'SCOPE OF WORKS');
    for (const k of Object.keys(SCOPE_LABELS) as ScopeRow[]) {
      if (k === 'address') continue;
      const [a, b] = s.scope.rows[k];
      out.push(`- ${SCOPE_LABELS[k]}: ${[a, b].filter(Boolean).join('; ')}`);
    }
    if (s.scope.notes) out.push(`- Notes: ${s.scope.notes}`);
    const sv = r.savings;
    out.push('', 'ESTIMATED GENERATION AND SAVINGS');
    out.push(`- About ${num(r.annualKwh)} kWh a year, ${num(sv.selfConsumptionPct)}% used at home`);
    out.push(`- Estimated saving ${gbp0(sv.annualSaving)} a year${sv.paybackYears ? `, simple payback about ${num(sv.paybackYears, 1)} years` : ''}`);
    out.push('', 'PRICE');
    if (r.discount > 0 && !input.hideDiscount) out.push(`Subtotal: ${gbp(r.subtotal)}`, `Discount: −${gbp(r.discount)}`);
    out.push(`Total ex VAT: ${gbp(r.net)}`);
    if (r.vatLines.length > 1) for (const v of r.vatLines) out.push(`${v.label}: ${gbp(v.amount)}`);
    else out.push(`VAT (${input.vatRate}%): ${gbp(r.vat)}`);
    out.push(`Total inc. VAT: ${gbp(r.gross)}`);
    for (const o of r.optional) out.push('', 'OPTIONAL EXTRA (not included in the price above)', `- ${o.description}: ${gbp(o.amount)} ex VAT, ${gbp(o.total)} inc. VAT`);
    if (many) out.push('', '----------------------------------------');
    out.push('');
  });
  out.push('PAYMENT');
  for (const p of result.payments) out.push(`- ${num(p.pct)}%: ${p.label}`);
  out.push('', `VAT: ${d.terms.vat}`);
  out.push('', ...d.notes.map((n) => `Note: ${n}`));
  return out.join('\n');
}
