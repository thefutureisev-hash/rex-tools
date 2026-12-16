import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import ExcelJS from 'exceljs';
import { PDFDocument } from 'pdf-lib';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEMPLATE } from '../shared/quotePdf';

/** A fake Google: token endpoint and the Drive files API, recording what was made */
const realFetch = globalThis.fetch;
const made: { id: string; name: string; parents: string[]; mime?: string; size: number; trashed?: boolean; convertTo?: string; content?: Buffer }[] = [];
const patched: string[] = [];
const trashed: string[] = [];
let n = 0;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input instanceof Request ? input.url : input));
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
  if (url.host === 'oauth2.googleapis.com' && url.pathname === '/token') {
    const p = new URLSearchParams(String(init?.body));
    if (p.get('grant_type') === 'authorization_code') {
      if (p.get('code') !== 'good-code') return json({ error: 'invalid_grant' }, 400);
      const idToken = `x.${Buffer.from(JSON.stringify({ email: 'backup@example.com' })).toString('base64url')}.y`;
      return json({ access_token: 'at', refresh_token: 'rt', expires_in: 3600, scope: 'openid email https://www.googleapis.com/auth/drive.file', id_token: idToken });
    }
    return json({ access_token: 'at2', expires_in: 3600 });
  }
  if (url.host === 'oauth2.googleapis.com') return json({});
  if (url.host === 'www.googleapis.com') {
    if ((init?.headers as Record<string, string>)?.Authorization?.startsWith('Bearer ') !== true) return json({ error: { message: 'no auth' } }, 401);
    if (url.pathname === '/drive/v3/files' && (init?.method ?? 'GET') === 'GET') {
      const qy = url.searchParams.get('q')!;
      const name = /name = '([^']+)'/.exec(qy)![1];
      const parent = /'([^']+)' in parents/.exec(qy)![1];
      return json({ files: made.filter((f) => f.name === name && f.parents[0] === parent && !f.trashed).map((f) => ({ id: f.id })) });
    }
    if (url.pathname === '/drive/v3/files' && init?.method === 'POST') {
      const b = JSON.parse(String(init.body));
      const f = { id: `f${++n}`, name: b.name, parents: b.parents, mime: b.mimeType, size: 0 };
      made.push(f);
      return json({ id: f.id });
    }
    if (url.pathname === '/upload/drive/v3/files' && init?.method === 'POST') {
      const raw = Buffer.from(init.body as Uint8Array);
      const body = raw.toString('latin1');
      const meta = JSON.parse(/\r\n\r\n(\{.*?\})\r\n/.exec(raw.toString('utf8'))![1]);
      // The file's own bytes: after the second part's headers, up to the closing boundary
      const start = body.indexOf('\r\n\r\n', body.indexOf('Content-Type', body.indexOf('}') )) + 4;
      const content = raw.subarray(start, body.lastIndexOf('\r\n--'));
      const f = { id: `f${++n}`, name: meta.name, parents: meta.parents, size: body.length, convertTo: meta.mimeType, content };
      made.push(f);
      return json({ id: f.id });
    }
    const t = /^\/drive\/v3\/files\/([^/]+)$/.exec(url.pathname);
    if (t && (init?.method ?? 'GET') === 'GET') {
      const f = made.find((x) => x.id === t[1]);
      if (!f) return json({ error: { message: 'not found' } }, 404);
      // Like Drive: inside a binned folder counts as binned
      const binned = (x: typeof f): boolean => !!x.trashed || (x.parents[0] !== 'root' && !!made.find((y) => y.id === x.parents[0]) && binned(made.find((y) => y.id === x.parents[0])!));
      return json({ trashed: binned(f), parents: f.parents });
    }
    if (t && init?.method === 'PATCH' && JSON.parse(String(init.body)).trashed) {
      trashed.push(t[1]);
      return json({ id: t[1] });
    }
    const m = /^\/upload\/drive\/v3\/files\/([^/]+)$/.exec(url.pathname);
    if (m && init?.method === 'PATCH') {
      if (!made.some((f) => f.id === m[1])) return json({ error: { message: 'not found' } }, 404);
      patched.push(m[1]);
      return json({ id: m[1] });
    }
  }
  return realFetch(input, init);
}) as typeof fetch;

let server: Server;
let base = '';
let admin = '';
let dir = '';

beforeAll(async () => {
  process.env.PRICE_DATA_DIR = dir = await mkdtemp(path.join(tmpdir(), 'rex-drive-'));
  process.env.SETUP_CODE = 'test-setup-code';
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_SECRET;
  const { app } = await import('../server/app');
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const r = await realFetch(`${base}/api/auth/setup`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: 'test-setup-code', name: 'Admin', email: 'a@example.com', password: 'long-enough-pw' }),
  });
  admin = r.headers.get('set-cookie')!.split(';')[0];
});
afterAll(() => { server?.close(); globalThis.fetch = realFetch; });

const call = (p: string, o: RequestInit & { cookie?: string } = {}) =>
  realFetch(base + p, { redirect: 'manual', ...o, headers: { ...(o.headers as Record<string, string>), Cookie: o.cookie ?? admin } });
const status = async () => (await call('/api/drive/status')).json();
const pdf = Buffer.from('%PDF-1.7\nfake quote\n%%EOF');
const pathOf = (id: string): string => {
  const f = made.find((x) => x.id === id)!;
  return f.parents[0] === 'root' ? f.name : `${pathOf(f.parents[0])}/${f.name}`;
};

describe('Google Drive backup', () => {
  it('says what is missing until the Google keys are set', async () => {
    expect(await status()).toMatchObject({ configured: false, connected: false, missing: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'] });
    process.env.GOOGLE_CLIENT_ID = 'client-id.apps.googleusercontent.com';
    process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
    expect(await status()).toMatchObject({ configured: true, connected: false });
  });

  it('keeps a PDF on the server even when Drive is not connected', async () => {
    await call('/api/quotes/q-early-1', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'residential', title: '1 Early Road', input: { a: 1 } }) });
    const r = await call('/api/quotes/q-early-1/pdf?name=Early.pdf', { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: pdf });
    expect(await r.json()).toEqual({ kept: true, drive: 'not-connected' });
  });

  it('refuses a forged sign-in return', async () => {
    const r = await call('/api/google/callback?code=good-code&state=made-up');
    expect(r.headers.get('location')).toMatch(/^\/\?drive=error/);
    expect((await status()).connected).toBe(false);
  });

  it('connects through Google and makes the REX Quotes folder', async () => {
    const start = await call('/api/drive/connect');
    expect(start.status).toBe(302);
    const to = new URL(start.headers.get('location')!);
    expect(to.host).toBe('accounts.google.com');
    expect(to.searchParams.get('scope')).toContain('https://www.googleapis.com/auth/drive.file');
    expect(to.searchParams.get('access_type')).toBe('offline');
    expect(to.searchParams.get('redirect_uri')).toMatch(/\/api\/google\/callback$/);
    const stateCookie = start.headers.get('set-cookie')!.split(';')[0];
    const back = await call(`/api/google/callback?code=good-code&state=${to.searchParams.get('state')}`, { cookie: `${admin}; ${stateCookie}` });
    expect(back.headers.get('location')).toBe('/?drive=connected');
    const s = await status();
    expect(s).toMatchObject({ connected: true, email: 'backup@example.com', connectedBy: 'Admin' });
    expect(made.find((f) => f.id === s.folderId)).toMatchObject({ name: 'REX Quotes', parents: ['root'] });
  });

  it('backs up a generated PDF into the project folder', async () => {
    await call('/api/quotes/q-site-1', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'developer', title: 'Meadow Park', reference: 'REX-D-0007', pdf: true, input: { a: 1 } }) });
    const r = await call(`/api/quotes/q-site-1/pdf?name=${encodeURIComponent('REX Solar PV Quotation - Meadow Park - 2026-12-16.pdf')}`, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: pdf });
    expect(await r.json()).toEqual({ kept: true, drive: 'backed-up' });
    const files = made.filter((f) => !f.mime).map((f) => pathOf(f.id));
    expect(files).toContain('REX Quotes/Meadow Park/REX Solar PV Quotation - Meadow Park - 2026-12-16.pdf');
    expect(files.filter((f) => !f.endsWith('.pdf') && !f.endsWith('– Costing'))).toEqual([]);
  });

  it('does not touch Drive on a plain save', async () => {
    const before = made.length + patched.length;
    await call('/api/quotes/q-site-1', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'developer', title: 'Meadow Park', input: { a: 2 } }) });
    await new Promise((r) => setTimeout(r, 50));
    expect(made.length + patched.length).toBe(before);
  });

  it('replaces the same file instead of making copies, and keeps the saved list clean', async () => {
    const before = made.length;
    await call(`/api/quotes/q-site-1/pdf?name=${encodeURIComponent('REX Solar PV Quotation - Meadow Park - 2026-12-16.pdf')}`, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: pdf });
    expect(made.length).toBe(before);
    expect(patched.length).toBe(1);
    const list = await (await call('/api/quotes')).json();
    expect(list.map((q: { id: string }) => q.id).sort()).toEqual(['q-early-1', 'q-site-1']);
  });

  it('backs up all saved quotes: kept PDFs, rebuilt PDFs for older quotes, and bins old details files', async () => {
    // A stand-in for the prepared solar template
    const tpl = await PDFDocument.create();
    for (let i = 0; i < 11; i++) tpl.addPage([595.5, 842.25]);
    tpl.setSubject(TEMPLATE.id);
    await mkdir(path.join(dir, 'templates'), { recursive: true });
    await writeFile(path.join(dir, 'templates/solar-quote-template.pdf'), await tpl.save());
    // A residential quote saved before the backup existed (no PDF kept)
    const res = {
      client: { name: 'A Client', address: '3 Older Street', postcode: 'N1 1AA', email: '', phone: '' }, reference: 'REX-R-0003',
      panelCount: 10, panelSku: 'PNL-HX430', roofType: 'pitched_tile', orientation: 'S', arrays: 1, phase: 1, batterySku: null, inverterSku: null,
      scaffold: true, extras: [], discount: { type: 'percent', value: 0 },
    };
    await call('/api/quotes/q-older-3', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'residential', title: '3 Older Street', reference: 'REX-R-0003', input: res }) });
    // The first layout's type folders go to the bin
    made.push({ id: 'old-type', name: 'Residential solar', parents: [(await status()).folderId], mime: 'application/vnd.google-apps.folder', size: 0 });
    const statePath = path.join(dir, 'drive/state.json');
    const state = JSON.parse(await readFile(statePath, 'utf8'));
    state.folders['Residential solar'] = 'old-type';
    state.layout = 1;
    await writeFile(statePath, JSON.stringify(state));

    const r = await call('/api/drive/backup-all', { method: 'POST' });
    expect((await r.json()).job.total).toBe(3);
    let s = await status();
    for (let i = 0; i < 250 && s.job.running; i++) { await new Promise((res) => setTimeout(res, 20)); s = await status(); }
    expect(s.job).toMatchObject({ running: false, done: 3, failed: 0 });
    expect(trashed).toEqual(['old-type']);
    const files = made.filter((f) => !f.mime).map((f) => pathOf(f.id));
    expect(files).toContain('REX Quotes/1 Early Road/Early.pdf');
    const rebuilt = files.find((f) => f.includes('3 Older Street') && f.endsWith('.pdf'));
    expect(rebuilt).toMatch(/^REX Quotes\/A Client – 3 Older Street\/REX Solar PV Quotation - 3 Older Street - \d{4}-\d\d-\d\d \(draft\)\.pdf$/);
    expect(made.find((f) => pathOf(f.id) === rebuilt)!.size).toBeGreaterThan(20_000);
    expect(s.backedUpQuotes).toBe(3);

    // The costing, as a Google Sheet in the same folder
    const sheet = made.find((f) => pathOf(f.id) === 'REX Quotes/A Client – 3 Older Street/A Client – 3 Older Street – Costing')!;
    expect(sheet.convertTo).toBe('application/vnd.google-apps.spreadsheet');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(sheet.content as unknown as ArrayBuffer);
    const cells = wb.worksheets[0].getSheetValues().flat().filter((v) => typeof v === 'string') as string[];
    expect(cells).toEqual(expect.arrayContaining(['Cost', 'Price ex VAT', 'Total inc VAT', 'Margin (price less cost)', 'Margin %', 'REX-R-0003']));
    expect(cells.some((c) => /INTERNAL/.test(c))).toBe(true);
  });

  it('makes the folders again when they were binned in Drive', async () => {
    const sub = made.find((f) => f.mime && f.name === 'Meadow Park' && !f.trashed)!;
    sub.trashed = true;
    const name = 'REX Solar PV Quotation - Meadow Park - 2026-12-16.pdf';
    await call(`/api/quotes/q-site-1/pdf?name=${encodeURIComponent(name)}`, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: pdf });
    const binned = (id: string): boolean => { const f = made.find((x) => x.id === id); return !!f && (!!f.trashed || binned(f.parents[0])); };
    const live = made.filter((f) => !f.mime && f.name === name && !binned(f.id));
    expect(live.map((f) => pathOf(f.id))).toEqual([`REX Quotes/Meadow Park/${name}`]);
    expect(made.filter((f) => f.mime && f.name === 'Meadow Park' && !f.trashed)).toHaveLength(1);
  });

  it('is for admins only, and disconnects', async () => {
    expect((await call('/api/drive/status', { cookie: '' })).status).toBe(401);
    expect((await call('/api/drive/disconnect', { method: 'POST' })).status).toBe(200);
    expect((await status()).connected).toBe(false);
  });
});

describe('project folder names', () => {
  it('uses the project name and address', async () => {
    const { projectFolderName } = await import('../server/drive');
    const base = { title: 't', client: '' };
    expect(projectFolderName({ ...base, kind: 'developer', input: { project: { siteName: 'Meadow Park', siteAddress: '1 Mill Lane, Luton' } } })).toBe('Meadow Park – 1 Mill Lane, Luton');
    expect(projectFolderName({ ...base, kind: 'residential', input: { client: { name: 'Jo Bloggs', address: '2 James Street' } } })).toBe('Jo Bloggs – 2 James Street');
    expect(projectFolderName({ ...base, kind: 'ev-commercial', input: { client: { company: 'Voria Ltd', address: '' } } })).toBe('Voria Ltd');
    // The address already names the project: just the address
    expect(projectFolderName({ ...base, kind: 'commercial', input: { project: { siteName: 'Unit A', siteAddress: 'Unit A, Jubilee Close' } } })).toBe('Unit A, Jubilee Close');
    expect(projectFolderName({ ...base, kind: 'ev', input: { client: { name: 'A/B', address: '' } } })).toBe('A B');
  });
});
