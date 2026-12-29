import { mkdtemp } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let server: Server;
let base = '';
let admin = '';
let staff = '';

const call = async (p: string, o: { method?: string; json?: unknown; cookie?: string; body?: Uint8Array } = {}) => {
  const r = await fetch(base + p, {
    method: o.method ?? (o.json || o.body ? 'POST' : 'GET'),
    headers: { ...(o.json ? { 'Content-Type': 'application/json' } : o.body ? { 'Content-Type': 'application/octet-stream' } : {}), ...(o.cookie ? { Cookie: o.cookie } : {}) },
    body: o.json ? JSON.stringify(o.json) : o.body,
  });
  const type = r.headers.get('content-type') ?? '';
  return { status: r.status, headers: r.headers, body: type.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()), cookie: r.headers.get('set-cookie')?.split(';')[0] };
};

beforeAll(async () => {
  process.env.PRICE_DATA_DIR = await mkdtemp(path.join(tmpdir(), 'rex-mcs-'));
  process.env.SETUP_CODE = 'test-setup-code';
  process.env.APP_MODE = 'mcs';
  const { app } = await import('../server/app');
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  admin = (await call('/api/auth/setup', { json: { code: 'test-setup-code', name: 'Admin', email: 'admin@example.com', password: 'long-enough-pw' } })).cookie!;
  await call('/api/users', { cookie: admin, json: { name: 'Sam', email: 'sam@example.com', role: 'staff', password: 'long-enough-pw' } });
  staff = (await call('/api/auth/login', { json: { email: 'sam@example.com', password: 'long-enough-pw' } })).cookie!;
});
afterAll(() => server?.close());

describe('the MCS app', () => {
  it('says which app it is, and serves only its own API', async () => {
    expect((await call('/api/auth/me')).body.app).toBe('mcs');
    expect((await call('/api/catalog', { cookie: admin })).status).toBe(404);
    expect((await call('/api/quotes', { cookie: admin })).status).toBe(404);
    expect((await call('/mcp', { json: {} })).status).toBe(401); // the AI connector needs its own sign-in
    expect((await call('/api/users', { cookie: admin })).status).toBe(200);
  });
});

describe('job files', () => {
  let id = '';

  it('needs a login', async () => {
    expect((await call('/api/projects')).status).toBe(401);
  });

  it('creates a job and lists it with its status', async () => {
    const r = await call('/api/projects', { cookie: staff, json: { facts: { title: '1 Test Road', tech: ['pv', 'battery'], inverterKw: 5, phase: 1 } } });
    expect(r.status).toBe(200);
    id = r.body.id;
    const list = await call('/api/projects', { cookie: staff });
    expect(list.body).toHaveLength(1);
    expect(list.body[0].status.stage).toBe('presale');
    expect(list.body[0].status.total).toBeGreaterThan(30);
  });

  it('will not tick an item without its evidence', async () => {
    const noFile = await call(`/api/projects/${id}/items/site-survey`, { cookie: staff, json: { status: 'done' } });
    expect(noFile.status).toBe(400);
    expect(noFile.body.error).toMatch(/Attach/);
    const noNote = await call(`/api/projects/${id}/items/enquiry-logged`, { cookie: staff, json: { status: 'done' } });
    expect(noNote.status).toBe(400);
    const noReason = await call(`/api/projects/${id}/items/planning`, { cookie: staff, json: { status: 'na' } });
    expect(noReason.status).toBe(400);
    const ok = await call(`/api/projects/${id}/items/enquiry-logged`, { cookie: staff, json: { status: 'done', note: 'Phone call 1 Nov' } });
    expect(ok.status).toBe(200);
    expect(ok.body.items['enquiry-logged']).toMatchObject({ status: 'done', by: 'Sam' });
    expect(ok.body.log.at(-1).text).toMatch(/Ticked: Enquiry logged/);
  });

  it('stores evidence files and serves them back', async () => {
    const bytes = new TextEncoder().encode('%PDF-1.4 survey');
    const up = await call(`/api/projects/${id}/files?ref=site-survey&name=survey.pdf`, { cookie: staff, body: bytes });
    expect(up.status).toBe(200);
    expect(up.body).toMatchObject({ name: 'survey.pdf', mime: 'application/pdf', ref: 'site-survey' });
    const got = await call(`/api/projects/${id}/files/${up.body.id}`, { cookie: staff });
    expect(got.status).toBe(200);
    expect(got.headers.get('content-type')).toBe('application/pdf');
    expect((got.body as Buffer).toString()).toBe('%PDF-1.4 survey');
    expect((await call(`/api/projects/${id}/items/site-survey`, { cookie: staff, json: { status: 'done' } })).status).toBe(200);

    // Unknown file types are refused, HTML included
    expect((await call(`/api/projects/${id}/files?ref=site-survey&name=x.html`, { cookie: staff, body: bytes })).status).toBe(400);

    // Removing the only file reopens the item, so the gap shows
    const del = await call(`/api/projects/${id}/files/${up.body.id}`, { cookie: staff, method: 'DELETE' });
    expect(del.status).toBe(200);
    expect((await call(`/api/projects/${id}`, { cookie: staff })).body.items['site-survey'].status).toBe('open');
  });

  it('keeps both changes when two people tick items at the same time', async () => {
    await Promise.all([
      call(`/api/projects/${id}/items/presale-info`, { cookie: staff, json: { status: 'na', note: 'test' } }),
      call(`/api/projects/${id}/items/consumer-protection-info`, { cookie: admin, json: { status: 'na', note: 'test' } }),
      call(`/api/projects/${id}/facts`, { cookie: admin, method: 'PUT', json: { facts: { title: '1 Test Road', tech: ['pv', 'battery'], inverterKw: 5, phase: 1, dates: { commissioned: '2026-11-01' } } } }),
    ]);
    const p = (await call(`/api/projects/${id}`, { cookie: staff })).body;
    expect(p.items['presale-info'].status).toBe('na');
    expect(p.items['consumer-protection-info'].status).toBe('na');
    expect(p.facts.dates.commissioned).toBe('2026-11-01');
  });

  it('will not close an incomplete file', async () => {
    const r = await call(`/api/projects/${id}/close`, { cookie: staff, method: 'POST' });
    expect(r.status).toBe(409);
  });

  it('lets only an admin delete a job', async () => {
    expect((await call(`/api/projects/${id}`, { cookie: staff, method: 'DELETE' })).status).toBe(403);
    expect((await call(`/api/projects/${id}`, { cookie: admin, method: 'DELETE' })).status).toBe(200);
    expect((await call(`/api/projects/${id}`, { cookie: admin })).status).toBe(404);
  });
});

describe('company records', () => {
  it('starts with the expected procedures and default time limits', async () => {
    const c = (await call('/api/compliance/company', { cookie: staff })).body;
    expect(c.documents.length).toBeGreaterThan(5);
    expect(c.rules.mcsRegistrationDays).toBe(10);
  });

  it('lets staff log complaints but only admins change certification and time limits', async () => {
    const complaint = { id: 'c1', received: '2026-11-01', project: '', customer: 'A', nature: 'Late', justified: '', rootCause: '', action: '', prevention: '', closed: '', escalated: '' };
    expect((await call('/api/compliance/company/complaints', { cookie: staff, method: 'PUT', json: { value: [complaint] } })).status).toBe(200);
    const rules = { mcsRegistrationDays: 10, g98Days: 28, g99Days: 28, buildingRegsDays: 30, coolingOffDays: 14, warnDays: 30 };
    expect((await call('/api/compliance/company/rules', { cookie: staff, method: 'PUT', json: { value: rules } })).status).toBe(403);
    expect((await call('/api/compliance/company/rules', { cookie: admin, method: 'PUT', json: { value: { ...rules, coolingOffDays: 7 } } })).status).toBe(400);
    const ok = await call('/api/compliance/company/rules', { cookie: admin, method: 'PUT', json: { value: { ...rules, mcsRegistrationDays: 30 } } });
    expect(ok.body.rules.mcsRegistrationDays).toBe(30);
    expect(ok.body.complaints).toHaveLength(1);
  });

  it('stores certificates against company records', async () => {
    const up = await call('/api/compliance/files?ref=instruments:abc&name=cal.jpg', { cookie: admin, body: new Uint8Array([0xff, 0xd8, 0xff]) });
    expect(up.status).toBe(200);
    expect((await call('/api/compliance/files?ref=instruments:abc&name=cal.jpg', { cookie: staff, body: new Uint8Array([1]) })).status).toBe(403);
    const c = (await call('/api/compliance/company', { cookie: admin })).body;
    expect(c.files[0]).toMatchObject({ ref: 'instruments:abc', mime: 'image/jpeg' });
  });
});
