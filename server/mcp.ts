import { randomBytes } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import type { Request, Response } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import * as z from 'zod';
import { priceCommercial, type CommercialInput, type CommercialOptionInput } from '../shared/commercial';
import { lineKey, priceQuote } from '../shared/pricing';
import { withRoofDefaults, priceResidential, type ResidentialInput } from '../shared/residential';
import { priceEv, priceEvOptions, type EvAddOn, type EvInput } from '../shared/ev';
import { priceEvCommercial, priceEvCommercialOptions, type EvCommercialInput, type EvCommercialOption } from '../shared/evCommercial';
import type { Catalog, HouseTypeInput, Line, Product, QuoteInput, Settings } from '../shared/types';
import type { PublicUser } from './auth';
import { baseUrl, bearerUser, resourceMetadataUrl, type Grant } from './oauth';
import type { SavedQuote } from './quotes';
import { getSettings } from './settings';
import { PRIVATE_DIR, readPrivateJson, writePrivateJson } from './storage';
import { getCatalog } from './suppliers';

/**
 * The quote builder as an MCP server, for Claude and ChatGPT ("connectors").
 *
 * An assistant reading a project (drawings, emails, a design report) can look up products,
 * check prices and save the quote as a DRAFT marked "from AI – needs review". It never sees
 * cost prices, margins or profit, cannot issue a quote, make a PDF or take a quote number,
 * and can only change its own drafts until a person opens and saves them.
 */

type Kind = 'residential' | 'commercial' | 'developer' | 'ev' | 'ev-commercial';
export interface AiDraftMark { by: string; for: string; at: string; notes: string; grantId: string }

const INSTRUCTIONS = `Rexperts (REX) installs solar PV, batteries and EV chargers in London. This connects to REX's quote builder.
Use it to turn project information (drawings, roof plans, design reports such as Pylon/OpenSolar, emails) into a DRAFT quote for a REX team member to review.
- Quote types:
  - "residential": solar (and battery) for a home owner; can include an EV charger ("ev" field). Option A is the panels given; "batteryOptions" offers Option A with other batteries. "options" adds Option B, C…: other panel arrangements (panel, number of panels, facing), each with its own battery and battery options
  - "commercial": solar for a business site, up to several options A/B/C; can include EV chargers
  - "developer": solar for new-build plots for a housebuilder, by house type; can include EV chargers for the site ("ev" field, costed like ev-commercial, included in the total or as an optional extra)
  - "ev": EV charger(s) only, for a home owner (standard installation pricing)
  - "ev-commercial": EV chargers only, for a business site. Give the chargers and the quantities of materials, labour days and groundworks; REX's reviewer sets any costs not in the price list, so the price is provisional.
- Use search_products to find SKUs: panels, inverters, batteries, bundles, EV chargers (category "ev_charger") and EV installation materials (category "ev_material"). Leave a SKU out to let the quote builder choose (it picks a sensible panel and inverter).
- Use price_draft to check the result before saving, then create_draft_quote. Only fill in what the project information supports; put assumptions and anything uncertain in notesForReviewer.
- Never invent client contact details. Prices come from REX's pricing rules. Only when the user tells you to (or the project information states an agreed price) set a discount ("discount", or per option), a price ex VAT ("priceOverride", which replaces the calculated price; on residential quotes the discount then comes off it, so both can be set; on other quote types it also replaces the discount), a price per plot for a developer house type ("pricePerPlot"), our cost for individual lines ("costOverrides", by line key) or the price of an extra; never invent one, and say what you set in notesForReviewer.
- Drafts are not sent to anyone. A person reviews, edits and issues the quote.`;

// ---------- input schemas (a simplified version of the quote builder's form) ----------

const orientation = z.enum(['S', 'SE_SW', 'E_W', 'E', 'W', 'N']).describe('S south, SE_SW south-east or south-west, E_W east/west split, E, W, N');
const notes = z.string().max(4000).optional().describe('For the REX reviewer: sources used, assumptions, anything to check. Not shown to the client.');
const scopeNotes = z.string().max(2000).optional().describe('Extra scope of works text printed on the quote (client-facing). Leave out unless the project clearly needs it.');
const estimate = z.boolean().optional().describe('true (default) when there has been no site visit yet, so the quote says assumptions were made');

const discount = z.object({
  type: z.enum(['percent', 'amount']).describe('percent off, or £ off (ex VAT)'),
  value: z.number().min(0).max(1_000_000),
}).describe('A discount, only when the user asks for one');
const hideDiscount = z.boolean().optional().describe('true: the PDF shows prices already reduced instead of a separate discount line');
const priceOverride = z.number().min(1).max(100_000_000).optional()
  .describe('A final price ex VAT the user has agreed: the lines are adjusted to add up to it, instead of the calculated price and any discount');
/** A battery size, or a battery size with its own discount */
const batteryOption = z.union([z.number().min(0).max(100), z.object({ batteryKwh: z.number().min(0).max(100), discount: discount.optional(), priceOverride })]);
const bk = (b: number | { batteryKwh: number }) => (typeof b === 'number' ? b : b.batteryKwh);
const bd = (b: number | { discount?: { type: 'percent' | 'amount'; value: number } }) => (typeof b === 'number' ? undefined : b.discount);
const bp = (b: number | { priceOverride?: number }) => (typeof b === 'number' ? null : b.priceOverride ?? null);

const COST_KEYS = 'panels, inverter, battery, mounting, arrays (extra arrays), ballast, dc-cable, electrical, labour, battery-install, access, ac-connection';
const costOverrides = z.record(z.string().max(80), z.number().min(0).max(10_000_000)).optional()
  .describe(`Our cost for individual lines, only when the user gives one, by line key: ${COST_KEYS}. Replaces REX's standard cost for that line; priced lines are re-priced at REX's markup. A key that does not apply is reported in warnings`);

const evChargerId = z.string().max(120).describe('EV charger id from search_products (category ev_charger)');
const evAddOn = z.object({
  chargerId: evChargerId.optional().describe('Leave out for the default 7 kW charger'),
  qty: z.number().int().min(1).max(20).default(1),
  mode: z.enum(['included', 'optional']).default('included').describe('included in the total, or offered as an optional extra'),
}).optional().describe('EV charging on this solar quote');

const residential = z.object({
  client: z.object({
    name: z.string().max(120).default(''),
    address: z.string().max(300).default(''),
    phone: z.string().max(40).default(''),
    email: z.string().max(120).default(''),
  }),
  panelSku: z.string().max(120).optional().describe('From search_products (category panel); leave out for the default panel'),
  panelCount: z.number().int().min(2).max(100),
  roof: z.enum(['pitched', 'flat', 'mixed']).default('pitched').describe('mixed: some panels on a pitched roof and some on a flat roof (give flatPanels)'),
  flatPanels: z.number().int().min(0).max(100).optional().describe('Mixed roof: how many of the panels are on the flat roof'),
  flatOrientation: z.enum(['S', 'E_W']).optional().describe('Mixed roof: flat-roof panels facing south (default) or east/west'),
  dcCableMetres: z.number().int().min(10).max(2000).optional().describe('DC cable needed in metres, only if the design or survey gives it; leave out for the standard allowance'),
  orientation: orientation.optional(),
  batteryKwh: z.number().min(0).max(100).default(0).describe('Battery size in kWh; 0 for none. For the Eleven Energy system, in 4.5 kWh modules: 4.5, 9, 13.5, 18…'),
  systemTypeId: z.string().max(40).optional().describe('System: "standard" (Fox / SolaX / Growatt, the default), "eleven" (Eleven Energy hybrid inverter, sized automatically, and Eleven Energy batteries) or "sigenergy"'),
  batterySku: z.string().max(200).optional().describe('Eleven Energy system only: the battery model (search_products, category battery, brand Eleven Energy); leave out for the first one'),
  inverterSku: z.string().max(120).optional().describe('An inverter from search_products (category inverter), only if the project specifies one; leave out to match automatically'),
  optionName: z.string().max(80).optional().describe('Name of Option A (the panels above) when there are options, e.g. "Option A – front roof"'),
  batteryOptions: z.array(batteryOption).max(4).optional().describe('Option A with other battery sizes (kWh), each priced separately, e.g. [5, 10]; give {batteryKwh, discount} for one with its own discount'),
  options: z.array(z.object({
    name: z.string().max(80).optional().describe('e.g. "Option B – front and rear roofs"; default Option B, C…'),
    relation: z.enum(['alternative', 'addition']).optional().describe('alternative (default): a separate option (OR). addition: extra panels added to Option A (AND), priced as the extra; give the number of extra panels and their facing, no panel or battery'),
    panelSku: z.string().max(120).optional().describe('Another panel (from search_products); leave out for the same panel as Option A'),
    panelCount: z.number().int().min(2).max(100).optional().describe('Number of panels; leave out for the same as Option A'),
    orientation: orientation.optional().describe('Facing; leave out for the same as Option A'),
    batteryKwh: z.number().min(0).max(100).optional().describe('Battery size in kWh, 0 for none; leave out for the same as Option A'),
    batteryOptions: z.array(batteryOption).max(4).optional().describe('This arrangement with other battery sizes (kWh); {batteryKwh, discount} for one with its own discount'),
    discount: discount.optional().describe('This option\'s own discount (for an addition, off the extra price); leave out to use the quote\'s discount'),
    priceOverride: priceOverride.describe('A price ex VAT for this option the user has agreed, before its discount (for an addition, the price of the extra); higher or lower than calculated'),
    inverterSku: z.string().max(120).optional().describe('An inverter for this option (search_products, category inverter), only if the project specifies one; for an addition, the inverter for Option A with the extra panels. Leave out to match automatically'),
  })).max(3).optional().describe('Option B, C…: other panel arrangements (e.g. a second roof layout from the design), each priced separately with its own battery options'),
  scaffoldNeeded: z.boolean().default(true),
  extras: z.array(z.object({ description: z.string().max(200), price: z.number().min(0).max(1_000_000).optional().describe('Price ex VAT, only if the user gives one; leave out for REX to price') })).max(10).optional().describe('Extras the project asks for (e.g. bird protection)'),
  discount: discount.optional().describe('Discount on Option A (and every option without its own)'),
  hideDiscount, priceOverride: priceOverride.describe('A price ex VAT for Option A the user has agreed, before discount: replaces the calculated price (higher or lower), and the discount comes off it'),
  annualUsageKwh: z.number().min(0).max(100000).optional().describe("The household's annual electricity use, if known"),
  importRate: z.number().min(0).max(2).optional().describe('Their electricity price, £/kWh, if known'),
  exportRate: z.number().min(0).max(2).optional().describe('Their export rate, £/kWh, if known'),
  ev: evAddOn,
  estimate, scopeNotes,
});

const commercialOption = z.object({
  name: z.string().max(80).optional().describe('e.g. "Option A – roof array"'),
  panelSku: z.string().max(120).optional(),
  panelCount: z.number().int().min(2).max(5000),
  roofType: z.enum(['pitched_tile', 'pitched_slate', 'in_roof', 'flat', 'metal']).default('flat'),
  orientation: orientation.default('S'),
  arrays: z.number().int().min(1).max(50).default(1).describe('Number of separate roof faces / arrays'),
  inverterSku: z.string().max(120).optional().describe('Leave out to let the quote builder size the inverter'),
  batterySku: z.string().max(120).optional(),
  batteryQty: z.number().int().min(1).max(40).optional(),
  annualKwh: z.number().min(0).max(10_000_000).optional().describe('Annual generation from a design report (e.g. Pylon), if given'),
  dcCableMetres: z.number().min(0).max(5000).optional(),
  relation: z.enum(['alternative', 'addition']).optional().describe('After the first option: an alternative to it (default) or an addition to it'),
  discount: discount.optional().describe('This option\'s own discount; leave out to use the quote\'s discount'),
  priceOverride: priceOverride.describe('A final price ex VAT for this option the user has agreed'),
  costOverrides,
  extras: z.array(z.object({ description: z.string().max(200), price: z.number().min(0).max(10_000_000).optional().describe('Price ex VAT if the user gives one; leave out for REX to price') })).max(10).optional()
    .describe('Extra works on this option'),
});

const commercial = z.object({
  project: z.object({
    clientName: z.string().max(120).default(''),
    contactName: z.string().max(120).default(''),
    siteName: z.string().max(200).default(''),
    siteAddress: z.string().max(300).default(''),
  }),
  phase: z.union([z.literal(1), z.literal(3)]).default(3),
  options: z.array(commercialOption).min(1).max(6),
  accessNotes: z.string().max(300).optional().describe('Scaffolding / access needs, for the reviewer to price'),
  accessPrice: z.number().min(0).max(1_000_000).optional().describe('Price ex VAT for scaffolding / access, only if the user gives one'),
  discount: discount.optional().describe('Discount on every option without its own'),
  hideDiscount,
  acWorks: z.boolean().optional().describe('false: AC works by others (REX stops at the AC isolator), and their cost comes off the price. Leave out when REX does the AC works'),
  ibg: z.boolean().optional().describe('Domestic client (a large home system priced as commercial): add an insurance-backed guarantee. Leave out for business clients'),
  annualUsageKwh: z.number().min(0).max(100_000_000).optional(),
  importRate: z.number().min(0).max(2).optional(),
  exportRate: z.number().min(0).max(2).optional(),
  ev: evAddOn,
  estimate, scopeNotes,
});

const houseType = z.object({
  name: z.string().max(120).describe('e.g. "The Ashford – 3 bed semi"'),
  plots: z.number().int().min(0).max(2000),
  panelSku: z.string().max(120).optional(),
  panelCount: z.number().int().min(1).max(100),
  roofType: z.enum(['pitched_tile', 'pitched_slate', 'in_roof', 'flat', 'metal']).default('pitched_tile'),
  orientation: orientation.default('S'),
  arrays: z.number().int().min(1).max(10).default(1),
  phase: z.union([z.literal(1), z.literal(3)]).default(1),
  batterySku: z.string().max(120).optional(),
  inverterSku: z.string().max(120).optional(),
  acConnection: z.enum(['existing_board', 'new_board', 'contractor']).optional()
    .describe('AC connection for this house type when REX does the AC works: existing_board (default), new_board (new fuse board), or contractor (by others at the AC isolator)'),
  pricePerPlot: z.number().min(1).max(1_000_000).optional()
    .describe('A selling price per plot ex VAT for this house type the user has agreed (system, battery and scaffolding together), instead of the calculated price'),
  costOverrides: costOverrides.describe(`Our cost per plot for individual lines of this house type, only when the user gives one, by line key: ${COST_KEYS}. The system price per plot comes from REX's developer rates, so change it with pricePerPlot`),
  option: z.enum(['A', 'B', 'C', 'D', 'E', 'F']).optional()
    .describe('Option letter (default A). House types with the same letter are added together; different letters are alternatives the client chooses between, each with its own total.'),
});

const ev = z.object({
  client: z.object({
    name: z.string().max(120).default(''),
    address: z.string().max(300).default(''),
    phone: z.string().max(40).default(''),
    email: z.string().max(120).default(''),
  }),
  chargerId: evChargerId.optional().describe('Leave out for the default charger'),
  qty: z.number().int().min(1).max(20).default(1),
  extras: z.array(z.object({ description: z.string().max(200), price: z.number().min(0).max(1_000_000).optional().describe('Price ex VAT if the user gives one') })).max(10).optional().describe('Extra works (e.g. longer cable run, groundworks); standard REX extras are priced, others are left for the reviewer unless a price is given'),
  discount: discount.optional(), hideDiscount, priceOverride,
  alternatives: z.array(z.object({ chargerId: evChargerId, qty: z.number().int().min(1).max(20).optional(), name: z.string().max(80).optional(), priceOverride })).max(4).optional()
    .describe('Other chargers to offer instead of the main one, as Option B, C…'),
  estimate, scopeNotes,
});

const evCommercialJob = {
  chargers: z.array(z.object({ chargerId: evChargerId, qty: z.number().int().min(1).max(200) })).min(1).max(10),
  materials: z.array(z.object({ materialId: z.string().max(120).describe('From search_products (category ev_material)'), qty: z.number().min(0).max(100000) })).max(60).optional(),
  labour: z.array(z.object({
    description: z.string().max(120).describe('e.g. "Electrician" or "Electrician\'s mate"'),
    unit: z.string().max(20).default('day'),
    qty: z.number().min(0).max(1000),
    rate: z.number().min(0).max(100_000).optional().describe('Rate per unit, only if the user gives one; leave out for REX\'s standard rate'),
  })).max(10).optional(),
  groundworks: z.array(z.object({
    surface: z.string().max(40).describe('grass, tarmac, concrete, block paving…'),
    metres: z.number().min(0).max(10000),
    description: z.string().max(200).optional(),
    ratePerMetre: z.number().min(0).max(100_000).optional().describe('Only if the user gives one'),
  })).max(10).optional(),
  otherWorks: z.array(z.object({ description: z.string().max(200), cost: z.number().min(0).max(10_000_000).optional().describe('Only if the user gives one; otherwise the reviewer prices it') })).max(10).optional().describe('Other works (e.g. new supply, DNO application)'),
  priceOverride,
};
const evCommercial = z.object({
  client: z.object({
    company: z.string().max(120).default(''),
    contact: z.string().max(120).default(''),
    address: z.string().max(300).default(''),
    phone: z.string().max(40).default(''),
    email: z.string().max(120).default(''),
  }),
  phase: z.union([z.literal(1), z.literal(3)]).default(3),
  mounting: z.enum(['wall', 'post', 'mixed']).default('wall'),
  newBoard: z.boolean().default(false).describe('A new distribution board is needed'),
  ...evCommercialJob,
  options: z.array(z.object({
    name: z.string().max(80).optional(),
    relation: z.enum(['alternative', 'addition']).default('alternative'),
    ...evCommercialJob,
  })).max(4).optional().describe('Further options: instead of the main job (alternative) or on top of it (addition)'),
  discount: discount.optional(), hideDiscount,
  estimate, scopeNotes,
});

const developer = z.object({
  project: z.object({
    clientName: z.string().max(120).default(''),
    contactName: z.string().max(120).default(''),
    siteName: z.string().max(200).default(''),
    siteAddress: z.string().max(300).default(''),
  }),
  houseTypes: z.array(houseType).min(1).max(30),
  ev: z.object({
    mode: z.enum(['included', 'optional']).default('included').describe('included: in the quote total; optional: priced separately as an optional extra'),
    phase: z.union([z.literal(1), z.literal(3)]).default(1),
    mounting: z.enum(['wall', 'post', 'mixed']).default('wall'),
    newBoard: z.boolean().default(false),
    ...evCommercialJob,
  }).optional().describe('EV chargers for the site, costed like a commercial EV job (applies to every option)'),
  acWorks: z.boolean().optional()
    .describe('true (default): REX does the AC works, connecting each house type to its fuse board. false only when the user says the AC works are by others (REX stops at the AC isolator)'),
  discount: discount.optional(), hideDiscount, priceOverride,
  estimate, scopeNotes,
});

const quoteShape = {
  kind: z.enum(['residential', 'commercial', 'developer', 'ev', 'ev-commercial']),
  residential: residential.optional().describe('Fill when kind is residential'),
  commercial: commercial.optional().describe('Fill when kind is commercial'),
  developer: developer.optional().describe('Fill when kind is developer'),
  ev: ev.optional().describe('Fill when kind is ev (residential EV charger quote)'),
  evCommercial: evCommercial.optional().describe('Fill when kind is ev-commercial'),
};
const quoteSchema = z.object(quoteShape);
type QuoteArgs = z.infer<typeof quoteSchema>;

// ---------- building the quote builder's own input ----------

class InputError extends Error {}
const uid = () => randomBytes(5).toString('hex');
const LETTERS = 'ABCDEFGH';

/** The same default panel as the form: the cheapest per watt without caveats */
function defaultPanel(products: Product[]) {
  const panels = products.filter((p) => p.category === 'panel' && p.watts);
  const pool = panels.filter((p) => !p.notes).length ? panels.filter((p) => !p.notes) : panels;
  return [...pool].sort((a, b) => a.costPrice / a.watts! - b.costPrice / b.watts!)[0]?.sku ?? '';
}

function checkSku(products: Product[], sku: string | undefined, cats: Product['category'][], what: string): string | null {
  if (!sku) return null;
  const p = products.find((x) => x.sku === sku);
  if (!p) throw new InputError(`${what} "${sku}" is not in the price list. Use search_products to find a valid SKU, or leave it out.`);
  if (!cats.includes(p.category)) throw new InputError(`${what} "${sku}" is a ${p.category}, not a ${cats.join(' or ')}.`);
  return sku;
}

type Field = 'residential' | 'commercial' | 'developer' | 'ev' | 'evCommercial';
const pick = <K extends Field>(a: QuoteArgs, k: K): NonNullable<QuoteArgs[K]> => {
  const v = a[k];
  if (!v) throw new InputError(`kind is "${a.kind}", so fill in the "${k}" object.`);
  return v as NonNullable<QuoteArgs[K]>;
};

function checkCharger(settings: Settings, id: string | undefined): string | null {
  if (!id) return null;
  if (!settings.ev.chargers.some((c) => c.id === id)) {
    throw new InputError(`EV charger "${id}" is not in the price list. Use search_products with category ev_charger.`);
  }
  return id;
}

function buildEvAddOn(settings: Settings, e: { chargerId?: string; qty: number; mode: 'included' | 'optional' } | undefined): EvAddOn | null {
  if (!e) return null;
  return { pricing: 'standard', mode: e.mode, chargerId: checkCharger(settings, e.chargerId) ?? settings.ev.chargers[0]?.id ?? '', qty: e.qty, lines: [] };
}

type EvJob = { chargers: { chargerId: string; qty: number }[]; materials?: { materialId: string; qty: number }[];
  labour?: { description: string; unit: string; qty: number; rate?: number }[]; groundworks?: { surface: string; metres: number; description?: string; ratePerMetre?: number }[];
  otherWorks?: { description: string; cost?: number }[]; priceOverride?: number };
const NO_DISCOUNT = { type: 'percent' as const, value: 0 };

/** A commercial EV job from quantities: costs come from the price list and settings, anything else is left at 0 for the reviewer */
function buildEvJob(settings: Settings, j: EvJob) {
  const mats = settings.ev.materials ?? [];
  const s = settings.evCommercial;
  return {
    chargers: j.chargers.map((c) => ({ id: uid(), chargerId: checkCharger(settings, c.chargerId)!, qty: c.qty })),
    materials: (j.materials ?? []).map((m) => {
      const x = mats.find((y) => y.id === m.materialId);
      if (!x) throw new InputError(`EV material "${m.materialId}" is not in the materials list. Use search_products with category ev_material.`);
      return { id: uid(), materialId: x.id, name: x.name, unit: x.unit, cost: x.cost, qty: m.qty };
    }),
    labour: (j.labour ?? []).map((l) => {
      const preset = s.labourPresets.find((p) => p.description.toLowerCase() === l.description.trim().toLowerCase());
      return { id: uid(), description: l.description, unit: l.unit, qty: l.qty, rate: l.rate ?? preset?.rate ?? 0 };
    }),
    groundworks: (j.groundworks ?? []).map((g) => {
      const surf = s.surfaces.find((x) => x.id === g.surface.toLowerCase() || x.label.toLowerCase().includes(g.surface.toLowerCase()));
      return { id: uid(), surface: surf?.id ?? g.surface, description: g.description, method: 'perMetre' as const, metres: g.metres, rate: g.ratePerMetre ?? surf?.ratePerMetre ?? 0, cost: 0 };
    }),
    other: (j.otherWorks ?? []).map((o) => ({ id: uid(), description: o.description, cost: o.cost ?? 0 })),
    profit: { mode: 'perCharger' as const, value: s.profitPerCharger },
    priceOverride: j.priceOverride ?? null,
  };
}

export function buildInput(a: QuoteArgs, catalog: Catalog, settings: Settings): { kind: Kind; input: ResidentialInput | CommercialInput | QuoteInput | EvInput | EvCommercialInput } {
  const products = catalog.products;
  const est = (e: boolean | undefined) => e ?? true;
  if (a.kind === 'residential') {
    const r = pick(a, 'residential');
    const types = settings.residential.systemTypes;
    if (r.systemTypeId && !types.some((t) => t.id === r.systemTypeId)) {
      throw new InputError(`systemTypeId must be one of: ${types.map((t) => `${t.id} (${t.label})`).join(', ')}.`);
    }
    const input: ResidentialInput = {
      client: r.client, reference: '', referenceAuto: true,
      panelSku: checkSku(products, r.panelSku, ['panel'], 'Panel') ?? defaultPanel(products),
      panelCount: r.panelCount, roof: r.roof, flatPanels: r.roof === 'mixed' ? r.flatPanels ?? null : null, flatOrientation: r.roof === 'mixed' ? r.flatOrientation ?? null : null, dcCableMetres: r.dcCableMetres ?? null, orientation: r.orientation ?? 'S', systemTypeId: r.systemTypeId ?? types[0]?.id ?? 'standard', batterySku: r.batterySku ?? null,
      batteryKwh: r.batteryKwh, scaffoldNeeded: r.scaffoldNeeded,
      inverterSku: checkSku(products, r.inverterSku, ['inverter'], 'Inverter'),
      extras: (r.extras ?? []).map((e) => ({ id: uid(), description: e.description, price: e.price ?? 0 })),
      discount: r.discount ?? NO_DISCOUNT, hideDiscount: r.hideDiscount, priceOverride: r.priceOverride ?? null, discountAfterPrice: true,
      vatRate: 0, estimate: est(r.estimate), scopeNotes: r.scopeNotes ?? '',
      optionName: r.optionName,
      batteryOptions: (r.batteryOptions ?? []).filter((b) => bk(b) !== r.batteryKwh).map((b) => ({ id: uid(), batteryKwh: bk(b), discount: bd(b) ?? null, priceOverride: bp(b) })),
      arrangements: (r.options ?? []).map((o) => {
        const batteryKwh = o.batteryKwh ?? r.batteryKwh;
        if (o.relation === 'addition') {
          return { id: uid(), name: o.name, relation: 'addition' as const, batteryKwh: 0, panelSku: null, panelCount: o.panelCount ?? null, orientation: o.orientation ?? null, batteryOptions: [], inverterSku: checkSku(products, o.inverterSku, ['inverter'], 'Option inverter'), discount: o.discount ?? null, priceOverride: o.priceOverride ?? null };
        }
        return {
          id: uid(), name: o.name, batteryKwh,
          panelSku: checkSku(products, o.panelSku, ['panel'], 'Option panel'), panelCount: o.panelCount ?? null, orientation: o.orientation ?? null,
          inverterSku: checkSku(products, o.inverterSku, ['inverter'], 'Option inverter'), discount: o.discount ?? null, priceOverride: o.priceOverride ?? null,
          batteryOptions: (o.batteryOptions ?? []).filter((b) => bk(b) !== batteryKwh).map((b) => ({ id: uid(), batteryKwh: bk(b), discount: bd(b) ?? null, priceOverride: bp(b) })),
        };
      }),
      annualUsageKwh: r.annualUsageKwh ?? null, importRate: r.importRate ?? null, exportRate: r.exportRate ?? null,
      ev: buildEvAddOn(settings, r.ev),
    };
    // Pitched roofs: bird protection listed as included
    return { kind: 'residential', input: withRoofDefaults(input, settings.residential, uid) };
  }
  if (a.kind === 'commercial') {
    const c = pick(a, 'commercial');
    const firstPanel = defaultPanel(products);
    const options: CommercialOptionInput[] = c.options.map((o, i) => {
      const batterySku = checkSku(products, o.batterySku, ['battery', 'bundle'], 'Battery');
      return {
        id: uid(), name: o.name?.trim() || `Option ${LETTERS[i] ?? i + 1}`,
        panelSku: checkSku(products, o.panelSku, ['panel'], 'Panel') ?? firstPanel,
        panelCount: o.panelCount, roofType: o.roofType, orientation: o.orientation, arrays: o.arrays,
        batterySku, batteryQty: batterySku ? o.batteryQty ?? 1 : 1,
        inverterSku: checkSku(products, o.inverterSku, ['inverter'], 'Inverter'),
        dcCableMetres: o.dcCableMetres ?? 150, annualKwh: o.annualKwh ?? null, selfConsumptionPct: null,
        extras: (o.extras ?? []).map((x) => ({ id: uid(), description: x.description, cost: 0, price: x.price ?? 0 })),
        ...(i > 0 && o.relation ? { relation: o.relation } : {}),
        ...(i > 0 && o.discount ? { discount: o.discount } : {}),
        ...(o.priceOverride ? { priceOverride: o.priceOverride } : {}),
        ...(o.costOverrides ? { costOverrides: o.costOverrides } : {}),
      };
    });
    const input: CommercialInput = {
      project: { ...c.project, reference: '' }, referenceAuto: true, phase: c.phase, options,
      access: { description: 'Scaffolding / access', cost: 0, price: c.accessPrice ?? null, separate: false },
      importRate: c.importRate ?? settings.commercial.importRate, exportRate: c.exportRate ?? settings.commercial.exportRate,
      annualUsageKwh: c.annualUsageKwh ?? null, ev: buildEvAddOn(settings, c.ev),
      // Option A's own discount is the quote's discount
      discount: c.options[0]?.discount ?? c.discount ?? NO_DISCOUNT, hideDiscount: c.hideDiscount,
      vatRate: 20, estimate: est(c.estimate), scopeNotes: c.scopeNotes ?? '',
      ...(c.ibg ? { ibg: true } : {}),
      ...(c.acWorks === false ? { acWorks: false } : {}),
    };
    return { kind: 'commercial', input };
  }
  if (a.kind === 'ev') {
    const e = pick(a, 'ev');
    const presets = settings.ev.extrasPresets;
    const input: EvInput = {
      client: e.client, reference: '', referenceAuto: true,
      chargerId: checkCharger(settings, e.chargerId) ?? settings.ev.chargers[0]?.id ?? '', qty: e.qty,
      extras: (e.extras ?? []).map((x) => {
        const p = presets.find((y) => y.description.toLowerCase() === x.description.trim().toLowerCase());
        return { id: uid(), description: x.description, cost: p?.cost ?? 0, price: x.price ?? p?.price ?? 0 };
      }),
      discount: e.discount ?? NO_DISCOUNT, hideDiscount: e.hideDiscount, priceOverride: e.priceOverride ?? null,
      vatRate: settings.ev.vatRate, estimate: est(e.estimate), scopeNotes: e.scopeNotes ?? '',
      options: (e.alternatives ?? []).map((o, i) => ({
        id: uid(), name: o.name?.trim() || `Option ${LETTERS[i + 1] ?? i + 2}`, chargerId: checkCharger(settings, o.chargerId)!, qty: o.qty ?? e.qty, relation: 'alternative' as const,
        priceOverride: o.priceOverride ?? null,
      })),
    };
    return { kind: 'ev', input };
  }
  if (a.kind === 'ev-commercial') {
    const e = pick(a, 'evCommercial');
    const main = buildEvJob(settings, e);
    const input: EvCommercialInput = {
      client: e.client, reference: '', referenceAuto: true, phase: e.phase, mounting: e.mounting, newBoard: e.newBoard,
      ...main,
      discount: e.discount ?? NO_DISCOUNT, hideDiscount: e.hideDiscount,
      vatRate: settings.evCommercial.vatRate, estimate: est(e.estimate), scopeNotes: e.scopeNotes ?? '',
      options: (e.options ?? []).map((o, i): EvCommercialOption => ({
        id: uid(), name: o.name?.trim() || `Option ${LETTERS[i + 1] ?? i + 2}`, relation: o.relation, ...buildEvJob(settings, o),
      })),
    };
    return { kind: 'ev-commercial', input };
  }
  const d = pick(a, 'developer');
  const firstPanel = defaultPanel(products);
  const houseTypes: HouseTypeInput[] = d.houseTypes.map((h) => ({
    id: uid(), name: h.name, plots: h.plots,
    panelSku: checkSku(products, h.panelSku, ['panel'], 'Panel') ?? firstPanel,
    panelCount: h.panelCount, roofType: h.roofType, orientation: h.orientation, arrays: h.arrays, phase: h.phase,
    batterySku: checkSku(products, h.batterySku, ['battery', 'bundle'], 'Battery'),
    inverterSku: checkSku(products, h.inverterSku, ['inverter'], 'Inverter'),
    dcCableMetres: 100, scaffoldPerPlot: 0, ...(h.option ? { option: h.option } : {}),
    ...(h.acConnection ? { acConnection: h.acConnection } : {}),
    ...(h.pricePerPlot ? { pricePerPlot: h.pricePerPlot } : {}), ...(h.costOverrides ? { costOverrides: h.costOverrides } : {}),
  }));
  const input: QuoteInput = {
    projectType: 'developer', project: { ...d.project, reference: '' }, referenceAuto: true, houseTypes, extras: [],
    acWorks: d.acWorks ?? true,
    discount: d.discount ?? NO_DISCOUNT, hideDiscount: d.hideDiscount, priceOverride: d.priceOverride ?? null,
    vatRate: 0, estimate: est(d.estimate), scopeNotes: d.scopeNotes ?? '',
    ev: d.ev ? { mode: d.ev.mode, phase: d.ev.phase, mounting: d.ev.mounting, newBoard: d.ev.newBoard, vatRate: null, ...buildEvJob(settings, d.ev) } : null,
  };
  return { kind: 'developer', input };
}

// ---------- client-facing price summaries (no costs, margins or profit) ----------

const INTERNAL = /internal|cost|profit|margin|safety net/i;
const BELOW_MIN = 'The price or discount set is below REX\'s minimum for this job (or an option): the reviewer must approve it.';
const clean = (w: string[]) => {
  const out = w.filter((x) => !INTERNAL.test(x));
  return w.some((x) => /below the minimum|minimum profit/i.test(x)) ? [...out, BELOW_MIN] : out;
};
const r0 = (n: number) => Math.round(n);

/** Cost line keys given that match no line (only the keys and line names, no amounts) */
function unknownKeys(ov: Record<string, number> | undefined, lines: Line[]): string[] {
  if (!ov) return [];
  const keys = new Set(lines.map(lineKey));
  const bad = Object.keys(ov).filter((k) => !keys.has(k));
  return bad.length ? [`Line key ${bad.map((k) => `"${k}"`).join(', ')} not found; keys here: ${[...keys].map((k) => `"${k}"`).join(', ')}.`] : [];
}

export function summarise(kind: Kind, input: unknown, catalog: Catalog, settings: Settings) {
  const name = (sku: string | null | undefined) => (sku ? catalog.products.find((p) => p.sku === sku)?.name ?? sku : null);
  if (kind === 'residential') {
    const i = input as ResidentialInput;
    const r = priceResidential(i, catalog, settings);
    const sv = (x: { savings: typeof r.savings }) => ({ annualSaving: r0(x.savings.annualSaving), paybackYears: x.savings.paybackYears });
    return {
      title: i.client.address || i.client.name || 'Residential quote', client: i.client.name, total: r.gross,
      summary: {
        panel: name(i.panelSku), panelCount: i.panelCount, kWp: r.kWp, annualKwh: r0(r.annualKwh), batteryKwh: i.batteryKwh,
        lines: r.lines.map((l) => ({ description: l.description, amount: l.amount })),
        discount: r.discount || undefined, net: r.net, vat: r.vat, total: r.gross, ...sv(r),
        mainOption: r.mainName,
        options: r.options.map((o) => ({
          name: o.name, arrangement: o.groupName, inAddition: o.relation === 'addition' || undefined, panel: name(o.panelSku), panelCount: o.panelCount, orientation: o.orientation, kWp: o.kWp, annualKwh: r0(o.annualKwh),
          batteryKwh: o.batteryKwh, discount: o.discount || undefined, net: o.net, total: o.gross, ...sv(o),
        })),
        optionalExtras: r.optional.map((o) => ({ description: o.description, total: o.total })),
        // A price or discount that leaves the job at a loss is flagged, with no figures
        warnings: [...clean(r.warnings), ...([r, ...r.options].some((o) => o.margin != null && o.margin < 0) ? [BELOW_MIN] : [])],
      },
    };
  }
  if (kind === 'commercial') {
    const i = input as CommercialInput;
    const r = priceCommercial(i, catalog, settings);
    return {
      title: i.project.siteName || i.project.siteAddress || i.project.clientName || 'Commercial quote', client: i.project.clientName,
      total: r.options[0]?.gross ?? 0,
      summary: {
        options: r.options.map((o) => ({
          name: o.name, relation: o.relation, kWp: o.kWp, panelCount: o.panelCount, panel: o.panel?.name ?? null,
          inverter: o.inverter?.name ?? null, battery: o.battery ? `${o.batteryQty} × ${o.battery.name}` : null,
          annualKwh: r0(o.savings.annualKwh), annualSaving: r0(o.savings.annualSaving), paybackYears: o.savings.paybackYears,
          rows: o.rows.map((x) => ({ description: x.description, amount: x.amount })),
          lineKeyWarnings: unknownKeys(i.options.find((x) => x.id === o.id)?.costOverrides, o.costLines),
          discount: o.discount || undefined, net: o.net, vat: o.vat, total: o.gross,
          optionalExtras: o.optional.map((x) => ({ description: x.description, total: x.total })), warnings: clean(o.warnings),
        })),
        warnings: clean(r.warnings),
      },
    };
  }
  if (kind === 'ev') {
    const i = input as EvInput;
    const one = (r: ReturnType<typeof priceEv>) => ({
      charger: r.charger ? `${r.charger.brand} ${r.charger.name}` : null, qty: r.qty,
      lines: r.lines.map((l) => ({ description: l.description, qty: l.qty, amount: l.amount })),
      net: r.net, vat: r.vat, total: r.gross, warnings: clean(r.warnings),
    });
    const r = priceEv(i, settings.ev);
    return {
      title: i.client.address || i.client.name || 'EV charger quote', client: i.client.name, total: r.gross,
      summary: { ...one(r), options: priceEvOptions(i, settings.ev).map((o) => ({ name: o.name, ...one(o) })) },
    };
  }
  if (kind === 'ev-commercial') {
    const i = input as EvCommercialInput;
    const one = (r: ReturnType<typeof priceEvCommercial>) => ({
      chargers: r.chargers,
      lines: r.lines.map((l) => ({ description: l.description, detail: l.detail, amount: l.amount })),
      net: r.net, vat: r.vat, total: r.gross, warnings: clean(r.warnings),
    });
    const r = priceEvCommercial(i, settings.ev, settings.evCommercial);
    return {
      title: i.client.company || i.client.address || i.client.contact || 'Commercial EV quote', client: i.client.company || i.client.contact, total: r.gross,
      summary: {
        ...one(r),
        options: priceEvCommercialOptions(i, settings.ev, settings.evCommercial).map((o) => ({ name: o.name, relation: o.relation, ...one(o) })),
        note: 'Provisional: REX adds labour rates, groundworks rates and prices for other works on review.',
      },
    };
  }
  const i = input as QuoteInput;
  const r = priceQuote(i, catalog, settings);
  return {
    title: i.project.siteName || i.project.siteAddress || i.project.clientName || 'Developer quote', client: i.project.clientName,
    total: r.totals.gross,
    summary: {
      houseTypes: r.houseTypes.map((h, n) => ({
        name: h.name, plots: h.plots, kWp: h.kWp, panel: name(i.houseTypes[n]?.panelSku), inverter: h.inverter?.name ?? null,
        annualKwhPerPlot: r0(h.annualKwhPerPlot), pricePerPlot: h.sellPerPlot, price: h.sellTotal,
        warnings: [...clean(h.warnings), ...unknownKeys(i.houseTypes.find((x) => x.id === h.id)?.costOverrides, h.lines)],
      })),
      plots: r.totals.plots, kWp: r.totals.kWp, net: r.totals.net, vat: r.totals.vat, total: r.totals.gross,
      ...(r.ev ? {
        evCharging: {
          mode: r.ev.mode, chargers: r.ev.result.chargers, net: r.ev.result.net, total: r.ev.result.gross,
          lines: r.ev.result.lines.map((l) => ({ description: l.description, amount: l.amount })),
          note: r.ev.mode === 'included' ? 'Included in the totals above. Provisional: REX adds labour and groundworks rates on review.' : 'Optional extra, not in the totals above. Provisional: REX adds labour and groundworks rates on review.',
        },
      } : {}),
      warnings: clean(r.warnings),
      ...(r.options ? {
        note: 'The house types are split into alternative options; the totals above are Option A\'s.',
        options: r.options.map((o) => ({ name: o.name, houseTypes: o.result.houseTypes.map((h) => h.name), plots: o.result.totals.plots, net: o.result.totals.net, total: o.result.totals.gross })),
      } : {}),
    },
  };
}

// ---------- drafts ----------

const draftId = () => `ai-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
const DAILY_LIMIT = 40;
const who = (u: PublicUser) => u.name || u.email;

async function allQuotes(): Promise<SavedQuote[]> {
  let names: string[] = [];
  try {
    names = await readdir(path.join(PRIVATE_DIR, 'quotes'));
  } catch { /* none yet */ }
  const all = await Promise.all(names.filter((n) => n.endsWith('.json') && !n.endsWith('.images.json') && !n.endsWith('.pdf.json')).map((n) => readPrivateJson<SavedQuote>(`quotes/${n}`)));
  return all.filter((q): q is SavedQuote => !!q);
}

/** The person's AI drafts that nobody has opened and saved yet */
async function myDrafts(user: PublicUser) {
  return (await allQuotes())
    .filter((q) => q.aiDraft && q.aiDraft.for === user.id && !q.aiDraft.reviewedAt && q.status === 'draft')
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

const reviewUrl = (req: Request, id: string) => `${baseUrl(req)}/?quote=${encodeURIComponent(id)}`;

const text = (o: unknown) => ({ content: [{ type: 'text' as const, text: typeof o === 'string' ? o : JSON.stringify(o, null, 2) }] });
const fail = (m: string) => ({ content: [{ type: 'text' as const, text: m }], isError: true });

function buildServer(req: Request, user: PublicUser, grant: Grant) {
  const server = new McpServer({ name: 'rexperts-quote-builder', version: '1.0.0' }, { instructions: INSTRUCTIONS });
  const run = async <T,>(f: () => Promise<T>) => {
    try {
      return text(await f());
    } catch (e) {
      if (e instanceof InputError) return fail(e.message);
      console.error('MCP tool failed', e);
      return fail('Something went wrong in the quote builder. Try again, or save less detail.');
    }
  };

  server.registerTool('search_products', {
    title: 'Search products',
    description: 'Search the price lists: panels, inverters, batteries, inverter+battery bundles, EV chargers (ev_charger) and EV installation materials (ev_material). Returns SKUs / ids and specifications (no prices).',
    inputSchema: {
      category: z.enum(['panel', 'inverter', 'battery', 'bundle', 'ev_charger', 'ev_material']).optional().describe('Leave out to search solar products and EV chargers'),
      query: z.string().max(100).optional().describe('Words to match in the brand, name or SKU, e.g. "Aiko 450" or "Fox 10kW"'),
      limit: z.number().int().min(1).max(50).default(25),
    },
    annotations: { readOnlyHint: true },
  }, ({ category, query, limit }) => run(async () => {
    const words = (query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const match = (t: string) => words.every((w) => t.toLowerCase().includes(w));
    const [catalog, settings] = await Promise.all([getCatalog(), getSettings()]);
    const solar = category === 'ev_charger' || category === 'ev_material' ? [] : catalog.products
      .filter((p) => !category || p.category === category)
      .filter((p) => match(`${p.brand} ${p.name} ${p.sku}`))
      .map((p) => ({
        sku: p.sku, category: p.category, brand: p.brand, name: p.name,
        watts: p.watts, acKw: p.acKw, maxDcKw: p.maxDcKw, phase: p.phase, hybrid: p.hybrid, capacityKwh: p.capacityKwh,
        inStock: p.stock == null ? null : p.stock > 0, notes: p.notes,
      }));
    const chargers = category && category !== 'ev_charger' ? [] : settings.ev.chargers
      .filter((c) => match(`${c.brand} ${c.name} ${c.id} ${c.power}kW`))
      .map((c) => ({ id: c.id, category: 'ev_charger', brand: c.brand, name: c.name, kW: c.power, phase: c.power > 7.4 ? 3 : 1 }));
    const materials = category !== 'ev_material' ? [] : (settings.ev.materials ?? [])
      .filter((m) => match(`${m.name} ${m.category ?? ''} ${m.id}`))
      .map((m) => ({ id: m.id, category: 'ev_material', name: m.name, unit: m.unit, group: m.category }));
    const list = [...solar, ...chargers, ...materials];
    return { found: list.length, products: list.slice(0, limit) };
  }));

  server.registerTool('price_draft', {
    title: 'Check a quote',
    description: 'Work out a quote without saving it: the client-facing prices, system size, generation and payback, and any warnings. Same input as create_draft_quote.',
    inputSchema: quoteShape,
    annotations: { readOnlyHint: true },
  }, (args) => run(async () => {
    const [catalog, settings] = await Promise.all([getCatalog(), getSettings()]);
    const { kind, input } = buildInput(args, catalog, settings);
    return summarise(kind, input, catalog, settings).summary;
  }));

  server.registerTool('create_draft_quote', {
    title: 'Save a draft quote for review',
    description: 'Save the quote in the quote builder as a draft marked "from AI – needs review". Nothing is sent to the client. Returns the draft id and a link for the reviewer.',
    inputSchema: { ...quoteShape, notesForReviewer: notes },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  }, (args) => run(async () => {
    const today = new Date().toISOString().slice(0, 10);
    const mine = await myDrafts(user);
    if (mine.filter((q) => q.createdAt.startsWith(today)).length >= DAILY_LIMIT) {
      throw new InputError(`There are already ${DAILY_LIMIT} AI drafts from today waiting for review. Review some in the quote builder first.`);
    }
    const [catalog, settings] = await Promise.all([getCatalog(), getSettings()]);
    const { kind, input } = buildInput(args, catalog, settings);
    const s = summarise(kind, input, catalog, settings);
    const now = new Date().toISOString();
    const id = draftId();
    const q: SavedQuote = {
      id, kind, title: s.title.slice(0, 200), client: s.client.slice(0, 200), reference: '', total: s.total, status: 'draft',
      createdAt: now, createdBy: `${grant.clientName} for ${who(user)}`.slice(0, 200), updatedAt: now, updatedBy: grant.clientName,
      hasImages: false, ev: !!(input as { ev?: unknown }).ev && (kind === 'residential' || kind === 'commercial'), input,
      aiDraft: { by: grant.clientName, for: user.id, at: now, notes: args.notesForReviewer ?? '', grantId: grant.id },
    };
    await writePrivateJson(`quotes/${id}.json`, q);
    return { saved: true, id, reviewLink: reviewUrl(req, id), message: 'Saved as a draft for review in the quote builder (Saved quotes).', ...s.summary };
  }));

  server.registerTool('update_draft_quote', {
    title: 'Update a draft quote',
    description: 'Replace one of your drafts that has not been reviewed yet (same input as create_draft_quote). Once someone opens and saves it in the quote builder it can no longer be changed here.',
    inputSchema: { id: z.string().max(60), ...quoteShape, notesForReviewer: notes },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
  }, ({ id, ...args }) => run(async () => {
    const q = /^ai-[a-z0-9-]{4,40}$/.test(id) ? await readPrivateJson<SavedQuote>(`quotes/${id}.json`) : null;
    if (!q || !q.aiDraft || q.aiDraft.for !== user.id) throw new InputError('No draft of yours with that id. Use list_my_drafts.');
    if (q.status !== 'draft' || q.aiDraft.reviewedAt) throw new InputError('That draft has already been reviewed, so it can no longer be changed here.');
    const [catalog, settings] = await Promise.all([getCatalog(), getSettings()]);
    const { kind, input } = buildInput(args, catalog, settings);
    if (kind !== q.kind) throw new InputError(`That draft is a ${q.kind} quote. Create a new draft for a ${kind} quote.`);
    const s = summarise(kind, input, catalog, settings);
    const now = new Date().toISOString();
    await writePrivateJson(`quotes/${id}.json`, {
      ...q, title: s.title.slice(0, 200), client: s.client.slice(0, 200), total: s.total, updatedAt: now, updatedBy: grant.clientName, input,
      ev: !!(input as { ev?: unknown }).ev && (kind === 'residential' || kind === 'commercial'),
      aiDraft: { ...q.aiDraft, at: now, notes: args.notesForReviewer ?? q.aiDraft.notes },
    } satisfies SavedQuote);
    return { saved: true, id, reviewLink: reviewUrl(req, id), ...s.summary };
  }));

  server.registerTool('list_my_drafts', {
    title: 'List drafts waiting for review',
    description: 'Your AI drafts that have not been reviewed yet, newest first.',
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, () => run(async () => (await myDrafts(user)).slice(0, 50).map((q) => ({
    id: q.id, kind: q.kind, title: q.title, client: q.client, total: q.total, savedAt: q.updatedAt, notesForReviewer: q.aiDraft?.notes,
  }))));

  return server;
}

/** POST /mcp: one stateless MCP request, signed in with a bearer token from /oauth/token */
export async function mcpHandler(req: Request, res: Response) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Expose-Headers', 'WWW-Authenticate, Mcp-Session-Id');
  const auth = await bearerUser(req);
  if (!auth) {
    res.setHeader('WWW-Authenticate', `Bearer resource_metadata="${resourceMetadataUrl(req)}"`);
    res.status(401).json({ error: 'invalid_token', error_description: 'Sign in to the quote builder to use this connector.' });
    return;
  }
  const server = buildServer(req, auth.user, auth.grant);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => {
    transport.close().catch(() => undefined);
    server.close().catch(() => undefined);
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (e) {
    console.error('MCP request failed', e);
    if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null });
  }
}

export function mcpPreflight(_req: Request, res: Response) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Mcp-Protocol-Version, Mcp-Session-Id, Last-Event-ID');
  res.setHeader('Access-Control-Allow-Methods', 'POST, GET, DELETE, OPTIONS');
  res.setHeader('Access-Control-Expose-Headers', 'WWW-Authenticate, Mcp-Session-Id');
  res.sendStatus(204);
}

export function mcpNotAllowed(_req: Request, res: Response) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Allow', 'POST');
  res.status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null });
}
