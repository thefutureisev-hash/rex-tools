import { randomBytes } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import type { Request, Response } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import * as z from 'zod';
import { priceCommercial, type CommercialInput, type CommercialOptionInput } from '../shared/commercial';
import { priceQuote } from '../shared/pricing';
import { priceResidential, type ResidentialInput } from '../shared/residential';
import type { Catalog, HouseTypeInput, Product, QuoteInput, Settings } from '../shared/types';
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

type Kind = 'residential' | 'commercial' | 'developer';
export interface AiDraftMark { by: string; for: string; at: string; notes: string; grantId: string }

const INSTRUCTIONS = `Rexperts (REX) installs solar PV, batteries and EV chargers in London. This connects to REX's quote builder.
Use it to turn project information (drawings, roof plans, design reports such as Pylon/OpenSolar, emails) into a DRAFT quote for a REX team member to review.
- Quote types: "residential" (a home owner), "commercial" (a business site, up to several options A/B/C), "developer" (new-build plots for a housebuilder, by house type).
- Use search_products to find panel, inverter and battery SKUs. Leave a SKU out to let the quote builder choose (it picks a sensible panel and inverter).
- Use price_draft to check the result before saving, then create_draft_quote. Only fill in what the project information supports; put assumptions and anything uncertain in notesForReviewer.
- Never invent client contact details. Prices are set by REX's pricing rules: you cannot set prices or discounts.
- Drafts are not sent to anyone. A person reviews, edits and issues the quote.`;

// ---------- input schemas (a simplified version of the quote builder's form) ----------

const orientation = z.enum(['S', 'SE_SW', 'E_W', 'E', 'W', 'N']).describe('S south, SE_SW south-east or south-west, E_W east/west split, E, W, N');
const notes = z.string().max(4000).optional().describe('For the REX reviewer: sources used, assumptions, anything to check. Not shown to the client.');
const scopeNotes = z.string().max(2000).optional().describe('Extra scope of works text printed on the quote (client-facing). Leave out unless the project clearly needs it.');
const estimate = z.boolean().optional().describe('true (default) when there has been no site visit yet, so the quote says assumptions were made');

const residential = z.object({
  client: z.object({
    name: z.string().max(120).default(''),
    address: z.string().max(300).default(''),
    phone: z.string().max(40).default(''),
    email: z.string().max(120).default(''),
  }),
  panelSku: z.string().max(120).optional().describe('From search_products (category panel); leave out for the default panel'),
  panelCount: z.number().int().min(2).max(100),
  roof: z.enum(['pitched', 'flat']).default('pitched'),
  orientation: orientation.optional(),
  batteryKwh: z.number().min(0).max(100).default(0).describe('Battery size in kWh; 0 for none'),
  systemTypeId: z.string().max(40).optional().describe('Battery system family; leave out for the standard one'),
  batteryOptions: z.array(z.number().min(0).max(100)).max(4).optional().describe('Alternative battery sizes (kWh) to offer with the same panels, e.g. [5, 10]'),
  scaffoldNeeded: z.boolean().default(true),
  extras: z.array(z.object({ description: z.string().max(200) })).max(10).optional().describe('Extras the project asks for (e.g. bird protection); REX prices them'),
  annualUsageKwh: z.number().min(0).max(100000).optional().describe("The household's annual electricity use, if known"),
  importRate: z.number().min(0).max(2).optional().describe('Their electricity price, £/kWh, if known'),
  exportRate: z.number().min(0).max(2).optional().describe('Their export rate, £/kWh, if known'),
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
  annualUsageKwh: z.number().min(0).max(100_000_000).optional(),
  importRate: z.number().min(0).max(2).optional(),
  exportRate: z.number().min(0).max(2).optional(),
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
});

const developer = z.object({
  project: z.object({
    clientName: z.string().max(120).default(''),
    contactName: z.string().max(120).default(''),
    siteName: z.string().max(200).default(''),
    siteAddress: z.string().max(300).default(''),
  }),
  houseTypes: z.array(houseType).min(1).max(30),
  estimate, scopeNotes,
});

const quoteShape = {
  kind: z.enum(['residential', 'commercial', 'developer']),
  residential: residential.optional().describe('Fill when kind is residential'),
  commercial: commercial.optional().describe('Fill when kind is commercial'),
  developer: developer.optional().describe('Fill when kind is developer'),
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

const pick = <K extends Kind>(a: QuoteArgs, k: K): NonNullable<QuoteArgs[K]> => {
  const v = a[k];
  if (!v) throw new InputError(`kind is "${k}", so fill in the "${k}" object.`);
  return v as NonNullable<QuoteArgs[K]>;
};

export function buildInput(a: QuoteArgs, catalog: Catalog, settings: Settings): { kind: Kind; input: ResidentialInput | CommercialInput | QuoteInput } {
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
      panelCount: r.panelCount, roof: r.roof, orientation: r.orientation ?? 'S', systemTypeId: r.systemTypeId ?? types[0]?.id ?? 'standard',
      batteryKwh: r.batteryKwh, scaffoldNeeded: r.scaffoldNeeded,
      extras: (r.extras ?? []).map((e) => ({ id: uid(), description: e.description, price: 0 })),
      discount: { type: 'percent', value: 0 }, vatRate: 0, estimate: est(r.estimate), scopeNotes: r.scopeNotes ?? '',
      batteryOptions: (r.batteryOptions ?? []).filter((k) => k !== r.batteryKwh).map((k) => ({ id: uid(), batteryKwh: k })),
      annualUsageKwh: r.annualUsageKwh ?? null, importRate: r.importRate ?? null, exportRate: r.exportRate ?? null,
    };
    return { kind: 'residential', input };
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
        dcCableMetres: o.dcCableMetres ?? 150, annualKwh: o.annualKwh ?? null, selfConsumptionPct: null, extras: [],
        ...(i > 0 && o.relation ? { relation: o.relation } : {}),
      };
    });
    const input: CommercialInput = {
      project: { ...c.project, reference: '' }, referenceAuto: true, phase: c.phase, options,
      access: { description: 'Scaffolding / access', cost: 0, price: null, separate: false },
      importRate: c.importRate ?? settings.commercial.importRate, exportRate: c.exportRate ?? settings.commercial.exportRate,
      annualUsageKwh: c.annualUsageKwh ?? null,
      discount: { type: 'percent', value: 0 }, vatRate: 20, estimate: est(c.estimate), scopeNotes: c.scopeNotes ?? '',
    };
    return { kind: 'commercial', input };
  }
  const d = pick(a, 'developer');
  const firstPanel = defaultPanel(products);
  const houseTypes: HouseTypeInput[] = d.houseTypes.map((h) => ({
    id: uid(), name: h.name, plots: h.plots,
    panelSku: checkSku(products, h.panelSku, ['panel'], 'Panel') ?? firstPanel,
    panelCount: h.panelCount, roofType: h.roofType, orientation: h.orientation, arrays: h.arrays, phase: h.phase,
    batterySku: checkSku(products, h.batterySku, ['battery', 'bundle'], 'Battery'),
    inverterSku: checkSku(products, h.inverterSku, ['inverter'], 'Inverter'),
    dcCableMetres: 100, scaffoldPerPlot: 0,
  }));
  const input: QuoteInput = {
    projectType: 'developer', project: { ...d.project, reference: '' }, referenceAuto: true, houseTypes, extras: [],
    discount: { type: 'percent', value: 0 }, vatRate: 0, estimate: est(d.estimate), scopeNotes: d.scopeNotes ?? '',
  };
  return { kind: 'developer', input };
}

// ---------- client-facing price summaries (no costs, margins or profit) ----------

const INTERNAL = /internal|cost|profit|margin|safety net/i;
const clean = (w: string[]) => w.filter((x) => !INTERNAL.test(x));
const r0 = (n: number) => Math.round(n);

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
        net: r.net, vat: r.vat, total: r.gross, ...sv(r),
        options: r.options.map((o) => ({ name: o.name, batteryKwh: o.batteryKwh, total: o.gross, ...sv(o) })),
        optionalExtras: r.optional.map((o) => ({ description: o.description, total: o.total })),
        warnings: clean(r.warnings),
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
          net: o.net, vat: o.vat, total: o.gross, warnings: clean(o.warnings),
        })),
        warnings: clean(r.warnings),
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
        annualKwhPerPlot: r0(h.annualKwhPerPlot), pricePerPlot: h.sellPerPlot, price: h.sellTotal, warnings: clean(h.warnings),
      })),
      plots: r.totals.plots, kWp: r.totals.kWp, net: r.totals.net, vat: r.totals.vat, total: r.totals.gross,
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
  const all = await Promise.all(names.filter((n) => n.endsWith('.json') && !n.endsWith('.images.json')).map((n) => readPrivateJson<SavedQuote>(`quotes/${n}`)));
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
    description: 'Search the price list for panels, inverters, batteries and inverter+battery bundles. Returns SKUs and specifications (no prices).',
    inputSchema: {
      category: z.enum(['panel', 'inverter', 'battery', 'bundle']).optional(),
      query: z.string().max(100).optional().describe('Words to match in the brand, name or SKU, e.g. "Aiko 450" or "Fox 10kW"'),
      limit: z.number().int().min(1).max(50).default(25),
    },
    annotations: { readOnlyHint: true },
  }, ({ category, query, limit }) => run(async () => {
    const words = (query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const list = (await getCatalog()).products
      .filter((p) => !category || p.category === category)
      .filter((p) => words.every((w) => `${p.brand} ${p.name} ${p.sku}`.toLowerCase().includes(w)));
    return {
      found: list.length,
      products: list.slice(0, limit).map((p) => ({
        sku: p.sku, category: p.category, brand: p.brand, name: p.name,
        watts: p.watts, acKw: p.acKw, maxDcKw: p.maxDcKw, phase: p.phase, hybrid: p.hybrid, capacityKwh: p.capacityKwh,
        inStock: p.stock == null ? null : p.stock > 0, notes: p.notes,
      })),
    };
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
      hasImages: false, ev: false, input,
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
