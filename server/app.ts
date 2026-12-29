import express from 'express';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { priceQuote } from '../shared/pricing';
import { priceCommercial, type CommercialInput } from '../shared/commercial';
import { priceResidential, type ResidentialInput } from '../shared/residential';
import type { Catalog, PriceLock, QuoteInput, Settings } from '../shared/types';
import {
  addUser, listUsers, login, logout, me, removeUser, requireAdmin, requireUser, setApps, setPassword, setRole, setup, ssoSignIn,
} from './auth';
import { checkTemplate } from '../shared/quotePdf';
import { checkEvTemplate, EV_TEMPLATE } from '../shared/evPdf';
import { DIST_DIR, WELL_KNOWN_DIRS } from './paths';
import { listChanges, undoLatest, withHistory } from './history';
import { deleteQuote, getQuote, listQuotes, saveQuote } from './quotes';
import { driveBackupAll, driveCallback, driveConnect, driveDisconnect, driveStatus, receivePdf } from './drive';
import { compliance } from './compliance';
import { APP_MODE, HUB_URL, MODE_API } from './mode';
import { hub } from './hub';
import { projects } from './projects';
import { readPass, safeNext, type SsoApp } from './sso';
import { listConnections, oauthRouter, revokeConnection } from './oauth';
import { mcpHandler, mcpNotAllowed, mcpPreflight } from './mcp';
import { allocateReference, peekReference } from './references';
import { getSettings } from './settings';
import { readPrivateFile, readPrivateJson, statPrivateFile, writePrivateFile, writePrivateJson } from './storage';
import { clearCatalogCache, getCatalog } from './suppliers';
import { importMidsummerSheet } from './suppliers/midsummerProvider';
import { importPriceList, listSupplierFiles, MIDSUMMER_SLUG, parsePriceList, removeSupplier } from './suppliers/priceList';
import { importEvPriceList, listEvSupplierFiles, removeEvSupplier } from './suppliers/evPriceList';

export const app = express();
const who = (req: express.Request) => req.user?.name || req.user?.email || 'admin';
app.disable('x-powered-by');
app.set('trust proxy', 1); // behind Hostinger's proxy: real client IPs and HTTPS
// Saved quotes can carry site plan images, so they get a larger limit
const smallJson = express.json({ limit: '1mb' });
const largeJson = express.json({ limit: '25mb' });
// Saved quotes, and quotes priced with their locked price list, can be large
app.use((req, res, next) => (req.path.startsWith('/api/quotes/') || req.path.endsWith('/calculate') ? largeJson : smallJson)(req, res, next));

/** The price list and settings to price with: a saved quote's locked ones, else the current ones */
async function pricesFor(input: { priceLock?: PriceLock | null }): Promise<[Catalog, Settings]> {
  const lock = input.priceLock;
  if (lock && lock.catalog && Array.isArray(lock.catalog.products) && lock.settings && typeof lock.settings === 'object') {
    return [lock.catalog, lock.settings];
  }
  return Promise.all([getCatalog(), getSettings()]);
}
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});

// Domain-verification files (SSL certificates) placed by the host
for (const dir of WELL_KNOWN_DIRS) app.use('/.well-known', express.static(dir, { dotfiles: 'allow', index: false }));

// ---------- AI assistants (Claude, ChatGPT): OAuth sign-in and the MCP endpoint ----------
if (APP_MODE !== 'hub') {
  app.use(oauthRouter);
  app.options('/mcp', mcpPreflight);
  app.post('/mcp', mcpHandler);
  app.get('/mcp', mcpNotAllowed);
  app.delete('/mcp', mcpNotAllowed);
}

// ---------- single sign-in from the hub (open: the pass is the proof) ----------
const page = (title: string, body: string) => `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>`
  + '<style>body{font:15px/1.5 system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;margin:0;background:#f6f7f8;color:#1f2937}div{background:#fff;border:1px solid #e5e7eb;border-radius:10px;padding:24px;max-width:420px}a{color:#0f5132}</style>'
  + `</head><body><div>${body}</div></body></html>`;
const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
if (APP_MODE !== 'hub') {
  app.get('/sso', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const c = readPass(String(req.query.t ?? ''), APP_MODE as SsoApp);
    if (typeof c === 'string') {
      res.status(403).type('html').send(page('Sign-in', `<h2>Couldn't sign you in</h2><p>${esc(c)}</p>${HUB_URL ? `<p><a href="${esc(HUB_URL)}">Back to the hub</a></p>` : ''}<p><a href="/">Sign in with a password</a></p>`));
      return;
    }
    await ssoSignIn(req, res, c);
    res.redirect(303, safeNext(req.query.next));
  });
}

// ---------- sign-in (open) ----------
app.get('/api/auth/me', me);
app.post('/api/auth/login', login);
app.post('/api/auth/logout', logout);
app.post('/api/auth/setup', setup);

// ---------- everything else needs a login ----------
app.use('/api', requireUser);

app.post('/api/auth/password', setPassword);

app.get('/api/connections', async (req, res) => {
  res.json(await listConnections(req.user!));
});
app.delete('/api/connections/:id', async (req, res) => {
  if (await revokeConnection(req.user!, String(req.params.id))) res.json({ ok: true });
  else res.status(404).json({ error: 'That connection was not found.' });
});

// The MCS app and the hub serve only their own API (plus sign-in and the team)
if (APP_MODE === 'mcs') app.use(compliance);
if (APP_MODE === 'projects') app.use(projects);
if (APP_MODE === 'hub') app.use(hub);
if (APP_MODE !== 'quotes') {
  const allowed = MODE_API[APP_MODE];
  app.use('/api', (req, res, next) => {
    if (allowed.some((p) => req.originalUrl.startsWith(p))) next();
    else res.status(404).json({ error: 'Not found.' });
  });
}

app.get('/api/references/next', peekReference);
app.post('/api/references', allocateReference);
app.get('/api/quotes', listQuotes);
app.get('/api/quotes/:id', getQuote);
app.put('/api/quotes/:id', saveQuote);
app.delete('/api/quotes/:id', deleteQuote);
// The PDF just generated: kept on the server and copied to Google Drive
app.put('/api/quotes/:id/pdf', express.raw({ type: 'application/pdf', limit: '30mb' }), receivePdf);

app.get('/api/catalog', async (req, res) => {
  res.json(await getCatalog(req.query.refresh === '1'));
});

app.get('/api/settings', async (_req, res) => {
  res.json(await getSettings());
});

app.get('/api/template/ev', async (_req, res) => {
  const pdf = await readPrivateFile(EV_TEMPLATE.file);
  if (!pdf) {
    res.status(404).json({ error: 'The EV quotation template has not been uploaded yet (Team & data page).' });
    return;
  }
  res.type('application/pdf').send(pdf);
});

app.get('/api/template/solar', async (_req, res) => {
  const pdf = await readPrivateFile('templates/solar-quote-template.pdf');
  if (!pdf) {
    res.status(404).json({ error: 'The quotation template has not been uploaded yet (admin page).' });
    return;
  }
  res.type('application/pdf').send(pdf);
});

app.post('/api/residential/calculate', async (req, res) => {
  const input = req.body as ResidentialInput;
  if (!input || typeof input.panelCount !== 'number') {
    res.status(400).json({ error: 'Invalid quote input' });
    return;
  }
  const [catalog, settings] = await pricesFor(input);
  res.json(priceResidential(input, catalog, settings));
});

app.post('/api/commercial/calculate', async (req, res) => {
  const input = req.body as CommercialInput;
  if (!input || !Array.isArray(input.options) || !input.access) {
    res.status(400).json({ error: 'Invalid quote input' });
    return;
  }
  const [catalog, settings] = await pricesFor(input);
  res.json(priceCommercial(input, catalog, settings));
});

app.post('/api/quote/calculate', async (req, res) => {
  const input = req.body as QuoteInput;
  if (!input || !Array.isArray(input.houseTypes)) {
    res.status(400).json({ error: 'Invalid quote input' });
    return;
  }
  const [catalog, settings] = await pricesFor(input);
  res.json(priceQuote(input, catalog, settings));
});

// ---------- admin only ----------
const raw = express.raw({ type: () => true, limit: '25mb' });

app.get('/api/users', requireAdmin, listUsers);
app.post('/api/users', requireAdmin, addUser);
app.delete('/api/users/:id', requireAdmin, removeUser);
app.post('/api/users/:id/password', requireAdmin, setPassword);
app.post('/api/users/:id/role', requireAdmin, setRole);
app.post('/api/users/:id/apps', requireAdmin, setApps);

/** What's wrong with the uploaded EV template, if anything (an older preparation still works, without the options summary) */
async function evTemplateProblem() {
  const bytes = new Uint8Array((await readPrivateFile(EV_TEMPLATE.file))!);
  const problem = await checkEvTemplate(bytes);
  if (problem) return problem;
  const { PDFDocument } = await import('pdf-lib');
  const subject = (await PDFDocument.load(bytes, { updateMetadata: false })).getSubject();
  return subject === EV_TEMPLATE.id ? null : 'This is an older EV template: it works, but upload the latest "REX EV template (prepared).pdf" for the new layout, which matches the solar proposal.';
}

// Google Drive backup of quote documents
app.get('/api/drive/status', requireAdmin, driveStatus);
app.get('/api/drive/connect', requireAdmin, driveConnect);
app.get('/api/google/callback', requireAdmin, driveCallback);
app.post('/api/drive/disconnect', requireAdmin, driveDisconnect);
app.post('/api/drive/backup-all', requireAdmin, driveBackupAll);

// What data is currently loaded on the server
app.get('/api/admin/data-status', requireAdmin, async (_req, res) => {
  const ms = await readPrivateJson<{ priceDate?: string; importedAt?: string; products: unknown[] }>('midsummer.json');
  const extra = await readPrivateJson<{ products: unknown[] }>('extra-products.json');
  const [msFile, tpl, extraFile, evTpl] = await Promise.all([
    statPrivateFile('midsummer.json'), statPrivateFile('templates/solar-quote-template.pdf'), statPrivateFile('extra-products.json'),
    statPrivateFile(EV_TEMPLATE.file),
  ]);
  res.json({
    midsummer: ms ? { priceDate: ms.priceDate ?? null, products: ms.products.length, updatedAt: ms.importedAt ?? msFile?.updatedAt } : null,
    template: tpl ? { ...tpl, problem: await checkTemplate(new Uint8Array((await readPrivateFile('templates/solar-quote-template.pdf'))!)) } : null,
    extraProducts: extra ? { products: extra.products.length, updatedAt: extraFile?.updatedAt } : null,
    evSuppliers: (await listEvSupplierFiles()).map((f) => ({ name: f.name, slug: f.slug, chargers: f.chargers.length, materials: f.materials?.length ?? 0, priceDate: f.priceDate ?? null, updatedAt: f.importedAt })),
    suppliers: [
      ...(ms ? [{ name: 'Midsummer Wholesale (Midsummer\'s own sheet)', slug: MIDSUMMER_SLUG, products: ms.products.length, priceDate: ms.priceDate ?? null, updatedAt: ms.importedAt ?? msFile?.updatedAt ?? '' }] : []),
      ...(await listSupplierFiles()).map((f) => ({ name: f.name, slug: f.slug, products: f.products.length, priceDate: f.priceDate ?? null, updatedAt: f.importedAt })),
    ],
    evTemplate: evTpl ? { ...evTpl, problem: await evTemplateProblem() } : null,
  });
});

// Midsummer trade price sheet (.xlsx)
app.post('/api/suppliers/midsummer/upload', requireAdmin, raw, async (req, res) => {
  try {
    const parsed = await withHistory('Midsummer price sheet uploaded', who(req), [], () => importMidsummerSheet(req.body as Buffer));
    clearCatalogCache();
    const count = (c: string) => parsed.products.filter((p) => p.category === c).length;
    res.json({
      priceDate: parsed.priceDate,
      panels: count('panel'), inverters: count('inverter'),
      batteries: count('battery'), bundles: count('bundle'),
      skipped: parsed.skipped.length,
    });
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

// Prepared quotation template (PDF from scripts/prepare-template.mts)
app.post('/api/admin/template', requireAdmin, raw, async (req, res) => {
  const body = req.body as Buffer;
  if (!Buffer.isBuffer(body) || body.subarray(0, 5).toString() !== '%PDF-') {
    res.status(400).json({ error: 'That is not a PDF file.' });
    return;
  }
  // Either prepared template: solar or EV, told apart by the mark prepare-template writes
  const bytes = new Uint8Array(body);
  if (!(await checkEvTemplate(bytes))) {
    await withHistory('EV quotation template uploaded', who(req), [EV_TEMPLATE.file], () => writePrivateFile(EV_TEMPLATE.file, body));
    res.json({ ok: true, bytes: body.length, kind: 'ev' });
    return;
  }
  const problem = await checkTemplate(bytes);
  if (problem) {
    res.status(400).json({ error: `${problem} (or "REX EV template (prepared).pdf" for EV quotes)` });
    return;
  }
  await withHistory('Solar quotation template uploaded', who(req), ['templates/solar-quote-template.pdf'], () => writePrivateFile('templates/solar-quote-template.pdf', body));
  res.json({ ok: true, bytes: body.length, kind: 'solar' });
});

// Any supplier's prices on the REX price list template (.xlsx)
app.post('/api/admin/price-list', requireAdmin, raw, async (req, res) => {
  try {
    const body = req.body as Buffer;
    // The REX template (whole price list) or Midsummer's own sheet (Midsummer prices only)
    let isTemplate = true;
    try {
      await parsePriceList(body);
    } catch (e) {
      if (!/REX price list template/.test((e as Error).message)) throw e;
      isTemplate = false;
    }
    if (isTemplate) {
      const parsed = await withHistory('Supplier price list uploaded (all solar prices replaced)', who(req), [], () => importPriceList(body, { replaceAll: true }));
      clearCatalogCache();
      res.json({ kind: 'template', suppliers: parsed.suppliers.map((s) => ({ name: s.name, products: s.products.length })), skipped: parsed.skipped });
      return;
    }
    let ms;
    try {
      ms = await withHistory('Midsummer price sheet uploaded', who(req), [], async () => {
        const parsed = await importMidsummerSheet(body);
        // It replaces any Midsummer rows from the combined price list, so Midsummer isn't listed twice
        for (const f of await listSupplierFiles()) if (/midsummer/i.test(f.name)) await removeSupplier(f.slug);
        return parsed;
      });
    } catch {
      throw new Error('This file is neither the REX price list template nor Midsummer\'s price sheet. Download the template from Team & data.');
    }
    clearCatalogCache();
    res.json({ kind: 'midsummer', priceDate: ms.priceDate, suppliers: [{ name: 'Midsummer Wholesale', products: ms.products.length }], skipped: [] });
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

app.post('/api/admin/ev-price-list', requireAdmin, raw, async (req, res) => {
  try {
    const parsed = await withHistory('EV charger & materials list uploaded', who(req), [], () => importEvPriceList(req.body as Buffer));
    res.json({ suppliers: parsed.suppliers.map((s) => ({ name: s.name, chargers: s.chargers.length, materials: s.materials.length })), skipped: parsed.skipped });
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

app.delete('/api/admin/ev-suppliers/:slug', requireAdmin, async (req, res) => {
  try {
    await withHistory(`EV supplier removed (${req.params.slug})`, who(req), [], () => removeEvSupplier(String(req.params.slug)));
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

app.delete('/api/admin/suppliers/:slug', requireAdmin, async (req, res) => {
  try {
    await withHistory(`Supplier removed (${req.params.slug})`, who(req), [], () => removeSupplier(String(req.params.slug)));
    clearCatalogCache();
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

// Recent changes to the price data and templates, and undoing the latest
app.get('/api/admin/changes', requireAdmin, async (_req, res) => {
  res.json(await listChanges());
});
app.post('/api/admin/changes/undo', requireAdmin, async (_req, res) => {
  const undone = await undoLatest();
  clearCatalogCache();
  if (!undone) {
    res.status(404).json({ error: 'There is nothing to undo.' });
    return;
  }
  res.json({ undone });
});

// Products missing from the supplier sheet ({ priceDate, products: [...] })
app.post('/api/admin/extra-products', requireAdmin, raw, async (req, res) => {
  try {
    const data = JSON.parse((req.body as Buffer).toString('utf8'));
    if (!Array.isArray(data?.products)) throw new Error('Expected { "products": [...] }');
    await withHistory('Extra products uploaded', who(req), [], () => writePrivateJson('extra-products.json', data));
    clearCatalogCache();
    res.json({ ok: true, products: data.products.length });
  } catch (e) {
    res.status(400).json({ error: `Could not read that file: ${(e as Error).message}` });
  }
});

// ---------- the app itself ----------
if (process.env.NODE_ENV === 'production' || existsSync(DIST_DIR)) {
  // The MCS app and the hub are the same build under their own names
  const NAMES = {
    mcs: { name: 'Rexperts MCS Compliance', short: 'REX MCS', description: 'MCS job files and company records for Rexperts' },
    projects: { name: 'Rexperts Projects', short: 'REX Projects', description: 'Enquiries and live projects for Rexperts' },
    hub: { name: 'Rexperts', short: 'REX', description: 'Sign in once to the Rexperts apps' },
  } as const;
  const named = APP_MODE === 'quotes' ? null : NAMES[APP_MODE];
  const namedPage = () => readFileSync(path.join(DIST_DIR, 'index.html'), 'utf8')
    .replace(/<title>[^<]*<\/title>/, `<title>${named!.name}</title>`)
    .replace(/(apple-mobile-web-app-title" content=")[^"]*/, `$1${named!.short}`);
  if (named) {
    app.get('/manifest.json', (_req, res) => {
      res.type('application/manifest+json').json({
        name: named.name, short_name: named.short, description: named.description,
        start_url: '/', scope: '/', display: 'standalone', background_color: '#00281f', theme_color: '#00281f',
        icons: [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any maskable' }, { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' }],
      });
    });
    app.get(['/', '/index.html'], (_req, res) => { res.type('html').send(namedPage()); });
  }
  app.use(express.static(DIST_DIR, {
    index: false,
    maxAge: '1h',
    setHeaders: (res, file) => {
      if (file.endsWith('.webmanifest')) res.setHeader('Content-Type', 'application/manifest+json');
      // The offline worker must always be checked for updates
      if (file.endsWith('sw.js')) res.setHeader('Cache-Control', 'no-cache');
    },
  }));
  app.get(/^(?!\/api).*/, (_req, res) => (named ? res.type('html').send(namedPage()) : res.sendFile('index.html', { root: DIST_DIR })));
}

