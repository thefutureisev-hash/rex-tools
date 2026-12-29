import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/** ChatGPT connecting to the MCS app: register, sign in, allow, then use the tools */

let server: Server;
let base = '';
let adminCookie = '';
let staffCookie = '';
let adminToken = '';
let staffToken = '';
const REDIRECT = 'https://chatgpt.com/connector_platform_oauth_redirect';

const post = (p: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(base + p, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
const form = (p: string, body: Record<string, string>, cookie = '') =>
  fetch(base + p, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie }, body: new URLSearchParams(body).toString() });

async function connect(cookie: string) {
  const reg = await (await post('/oauth/register', { client_name: 'ChatGPT', redirect_uris: [REDIRECT] })).json();
  const verifier = randomBytes(32).toString('base64url');
  const p = {
    client_id: reg.client_id, redirect_uri: REDIRECT, state: 'st', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256', response_type: 'code', scope: 'mcs', resource: `${base}/mcp`,
  };
  const page = await (await fetch(`${base}/oauth/authorize?${new URLSearchParams(p)}`, { headers: { Cookie: cookie } })).text();
  expect(page).toContain('the MCS app');
  const csrf = /name="csrf" value="([^"]+)"/.exec(page)![1];
  const r = await form('/oauth/authorize', { ...p, step: 'consent', decision: 'allow', csrf }, cookie);
  const code = new URL(r.headers.get('location')!).searchParams.get('code')!;
  const t = await (await form('/oauth/token', { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT, client_id: reg.client_id })).json();
  expect(t.scope).toBe('mcs');
  return t.access_token as string;
}

let rpcId = 0;
async function tool(token: string, name: string, args: Record<string, unknown> = {}) {
  const r = await post('/mcp', { jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } },
    { Authorization: `Bearer ${token}`, Accept: 'application/json, text/event-stream' });
  const body = await r.json();
  const result = body.result;
  const txt = result?.content?.[0]?.text ?? JSON.stringify(body);
  return { error: !!result?.isError, text: txt, data: result?.isError ? null : (() => { try { return JSON.parse(txt); } catch { return txt; } })() };
}

beforeAll(async () => {
  process.env.PRICE_DATA_DIR = await mkdtemp(path.join(tmpdir(), 'rex-mcsmcp-'));
  process.env.SETUP_CODE = 'test-setup-code';
  process.env.APP_MODE = 'mcs';
  process.env.HUB_URL = 'https://hub.example.com';
  const { app } = await import('../server/app');
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const cookieOf = (r: Response) => r.headers.get('set-cookie')!.split(';')[0];
  adminCookie = cookieOf(await post('/api/auth/setup', { code: 'test-setup-code', name: 'Admin', email: 'admin@example.com', password: 'long-enough-pw' }));
  await post('/api/users', { name: 'Sam', email: 'sam@example.com', role: 'staff', password: 'long-enough-pw' }, { Cookie: adminCookie });
  staffCookie = cookieOf(await post('/api/auth/login', { email: 'sam@example.com', password: 'long-enough-pw' }));
  adminToken = await connect(adminCookie);
  staffToken = await connect(staffCookie);
});
afterAll(() => server?.close());

describe('connecting ChatGPT to the MCS app', () => {
  it('describes itself as the MCS app and offers hub sign-in', async () => {
    const meta = await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json();
    expect(meta.resource_name).toBe('Rexperts MCS Compliance');
    const reg = await (await post('/oauth/register', { client_name: 'ChatGPT', redirect_uris: [REDIRECT] })).json();
    const page = await (await fetch(`${base}/oauth/authorize?${new URLSearchParams({ client_id: reg.client_id, redirect_uri: REDIRECT, code_challenge: 'x'.repeat(43), code_challenge_method: 'S256', response_type: 'code' })}`)).text();
    expect(page).toContain('Sign in with your REX account');
    expect(page).toContain('https://hub.example.com/?open=mcs&amp;next=%2Foauth%2Fauthorize%3F');
    expect(page).not.toContain('quote builder');
  });

  it('needs a token', async () => {
    const r = await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { Accept: 'application/json, text/event-stream' });
    expect(r.status).toBe(401);
  });

  it('lists the MCS tools, with file inputs marked for ChatGPT', async () => {
    const r = await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { Authorization: `Bearer ${adminToken}`, Accept: 'application/json, text/event-stream' });
    const tools = (await r.json()).result.tools as { name: string; _meta?: Record<string, unknown> }[];
    expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(['get_overview', 'get_job', 'create_job', 'file_document', 'write_procedure', 'update_company_records']));
    expect(tools.find((t) => t.name === 'file_document')!._meta).toEqual({ 'openai/fileParams': ['file'] });
    expect(tools.map((t) => t.name)).not.toContain('search_products');
  });
});

describe('organising job files', () => {
  let jobId = '';

  it('starts a job and shows its checklist', async () => {
    const c = await tool(adminToken, 'create_job', { details: { title: '12 Oak Road', tech: ['pv', 'battery'], client: 'J Smith', postcode: 'N1 1AA', pvKwp: 4.2, inverterKw: 3.6, batteryKwh: 5 } });
    expect(c.error).toBe(false);
    jobId = c.data.jobId;
    const j = await tool(adminToken, 'get_job', { jobId });
    const item = j.data.checklist.find((i: { itemId: string }) => i.itemId === 'presale-info');
    expect(item).toMatchObject({ proof: 'file', status: 'open', standard: expect.stringContaining('MCS 032') });
    const o = await tool(adminToken, 'get_overview', { query: 'oak' });
    expect(o.data.jobs).toHaveLength(1);
  });

  it('files a written record as a PDF and ticks the item', async () => {
    const r = await tool(adminToken, 'file_document', {
      jobId, itemId: 'presale-info', markDone: true, note: 'Sent by email on 2 Dec',
      writeDocument: { title: 'Pre-sale information sent', text: '# Summary\nSent the MCS 032 pre-sale pack.\n- System: 4.2 kWp\n- Battery: 5 kWh' },
    });
    expect(r.error).toBe(false);
    expect(r.data).toMatchObject({ filed: 'Pre-sale information sent.pdf', ticked: true });
    const j = await tool(adminToken, 'get_job', { jobId });
    const item = j.data.checklist.find((i: { itemId: string }) => i.itemId === 'presale-info');
    expect(item.status).toBe('done');
    expect(item.files[0]).toMatchObject({ name: 'Pre-sale information sent.pdf', addedBy: 'ChatGPT for Admin' });
    expect(j.data.recentActivity.at(-1).by).toBe('ChatGPT for Admin');
    // The stored file is a real PDF the team can open
    const full = await (await fetch(`${base}/api/projects/${jobId}`, { headers: { Cookie: adminCookie } })).json();
    const pdf = await fetch(`${base}/api/projects/${jobId}/files/${full.files[0].id}`, { headers: { Cookie: adminCookie } });
    expect(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('files bytes it is given, and keeps the website\'s evidence rules', async () => {
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString('base64');
    expect((await tool(adminToken, 'file_document', { jobId, itemId: 'site-survey', contentBase64: jpg, fileName: 'roof.jpg' })).error).toBe(false);
    expect((await tool(adminToken, 'file_document', { jobId, itemId: 'site-survey', contentBase64: jpg, fileName: 'x.exe' })).text).toMatch(/can't be attached/);
    expect((await tool(adminToken, 'file_document', { jobId, itemId: 'site-survey' })).text).toMatch(/exactly one/);
    expect((await tool(adminToken, 'update_checklist_item', { jobId, itemId: 'shading', status: 'done' })).text).toMatch(/Attach the evidence file first/);
    expect((await tool(adminToken, 'update_checklist_item', { jobId, itemId: 'enquiry-logged', status: 'done' })).text).toMatch(/Add a note/);
    expect((await tool(adminToken, 'update_checklist_item', { jobId, itemId: 'enquiry-logged', status: 'done', note: 'Web form, 1 Dec' })).error).toBe(false);
    expect((await tool(adminToken, 'update_checklist_item', { jobId, itemId: 'shading', status: 'na' })).text).toMatch(/reason/);
  });

  it('won\'t fetch files from private addresses', async () => {
    const r = await tool(adminToken, 'file_document', { jobId, itemId: 'shading', file: { download_url: `${base}/api/users`, file_id: 'f1' } });
    expect(r.text).toMatch(/https/);
    const r2 = await tool(adminToken, 'file_document', { jobId, itemId: 'shading', file: { download_url: 'https://127.0.0.1/x.pdf', file_id: 'f2' } });
    expect(r2.text).toMatch(/not allowed/);
  });

  it('updates only the details it is given', async () => {
    const r = await tool(adminToken, 'update_job_details', { jobId, changes: { dates: { survey: '2026-12-01' }, team: { surveyor: 'Sam' } } });
    expect(r.error).toBe(false);
    const j = await tool(adminToken, 'get_job', { jobId });
    expect(j.data.facts).toMatchObject({ title: '12 Oak Road', client: 'J Smith', batteryKwh: 5, dates: { survey: '2026-12-01' }, team: { surveyor: 'Sam' } });
  });
});

describe('company records', () => {
  it('writes a procedure as a PDF and records it in the register', async () => {
    const r = await tool(adminToken, 'write_procedure', {
      title: 'Complaints procedure', version: '1.0', owner: 'Main Contact', reviewed: '2026-12-14', nextReview: '2027-12-14',
      writeDocument: { title: 'Complaints procedure', text: '# Purpose\nHow REX handles complaints.\n# Steps\n1. Log it\n2. Reply within 5 working days' },
    });
    expect(r.error).toBe(false);
    expect(r.data.documentsStillToWrite).not.toContain('Complaints procedure');
    const c = await tool(adminToken, 'get_company_records');
    const doc = c.data.documents.find((d: { title: string }) => d.title === 'Complaints procedure');
    expect(doc).toMatchObject({ version: '1.0', owner: 'Main Contact', nextReview: '2027-12-14' });
    expect(doc.files[0].name).toBe('Complaints procedure.pdf');
  });

  it('adds and updates register rows, and fields of the certification', async () => {
    const add = await tool(adminToken, 'update_company_records', { section: 'instruments', rows: [{ name: 'Multifunction tester', serial: 'MFT-123', due: '2027-06-01' }] });
    expect(add.error).toBe(false);
    const id = add.data.addedIds[0];
    expect((await tool(adminToken, 'update_company_records', { section: 'instruments', rows: [{ id, calibrated: '2026-06-01' }] })).error).toBe(false);
    const cert = await tool(adminToken, 'update_company_records', { section: 'certification', fields: { certificationBody: 'NICEIC' } });
    expect(cert.error).toBe(false);
    const c = await tool(adminToken, 'get_company_records');
    expect(c.data.instruments[0]).toMatchObject({ name: 'Multifunction tester', serial: 'MFT-123', calibrated: '2026-06-01' });
    expect(c.data.certification.certificationBody).toBe('NICEIC');
    expect(c.data.certification.consumerCode).toBe('RECC');
    const f = await tool(adminToken, 'file_company_document', { section: 'instruments', rowId: id, contentBase64: Buffer.from('%PDF-1.4').toString('base64'), fileName: 'Calibration certificate.pdf' });
    expect(f.data.attachedTo).toBe(`instruments:${id}`);
  });

  it('acts with the permissions of the person who connected it', async () => {
    expect((await tool(staffToken, 'write_procedure', { title: 'X', version: '1', writeDocument: { title: 'X', text: 'y' } })).text).toMatch(/Only an admin/);
    expect((await tool(staffToken, 'update_company_records', { section: 'certification', fields: { mcsNumber: 'NOPE' } })).text).toMatch(/Only an admin/);
    const ok = await tool(staffToken, 'update_company_records', { section: 'complaints', rows: [{ received: '2026-12-10', customer: 'J Smith', nature: 'Late install' }] });
    expect(ok.error).toBe(false);
  });
});
