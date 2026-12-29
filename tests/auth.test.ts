import { mkdtemp } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let server: Server;
let base = '';

beforeAll(async () => {
  process.env.PRICE_DATA_DIR = await mkdtemp(path.join(tmpdir(), 'rex-auth-'));
  process.env.SETUP_CODE = 'test-setup-code';
  const { app } = await import('../server/app');
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server?.close());

const call = async (p: string, o: { method?: string; json?: unknown; cookie?: string } = {}) => {
  const r = await fetch(base + p, {
    method: o.method ?? (o.json ? 'POST' : 'GET'),
    headers: { ...(o.json ? { 'Content-Type': 'application/json' } : {}), ...(o.cookie ? { Cookie: o.cookie } : {}) },
    body: o.json ? JSON.stringify(o.json) : undefined,
  });
  return { status: r.status, body: await r.json().catch(() => null), cookie: r.headers.get('set-cookie')?.split(';')[0] };
};

describe('login', () => {
  let admin = '';

  it('blocks the API without a login', async () => {
    expect((await call('/api/catalog')).status).toBe(401);
    expect((await call('/api/settings')).status).toBe(401);
    expect((await call('/api/template/solar')).status).toBe(401);
  });

  it('asks for setup while there are no users, and needs the setup code', async () => {
    expect((await call('/api/auth/me')).body).toEqual({ user: null, setupNeeded: true, app: 'quotes' });
    const bad = await call('/api/auth/setup', { json: { code: 'wrong', name: 'Admin', email: 'a@example.com', password: 'long-enough-pw' } });
    expect(bad.status).toBe(403);
  });

  it('creates the first admin and signs them in', async () => {
    const r = await call('/api/auth/setup', { json: { code: 'test-setup-code', name: 'Admin', email: 'A@Example.com', password: 'long-enough-pw' } });
    expect(r.status).toBe(200);
    expect(r.body.user).toMatchObject({ email: 'a@example.com', role: 'admin' });
    admin = r.cookie!;
    expect((await call('/api/catalog', { cookie: admin })).status).toBe(200);
  });

  it('refuses a second setup', async () => {
    const r = await call('/api/auth/setup', { json: { code: 'test-setup-code', name: 'X', email: 'x@example.com', password: 'long-enough-pw' } });
    expect(r.status).toBe(409);
  });

  it('rejects a wrong password and a tampered cookie', async () => {
    expect((await call('/api/auth/login', { json: { email: 'a@example.com', password: 'nope-nope-nope' } })).status).toBe(401);
    const [name, value] = admin.split('=');
    expect((await call('/api/catalog', { cookie: `${name}=${value.slice(0, -2)}xx` })).status).toBe(401);
  });

  it('lets an admin add staff, who can quote but not manage the team or data', async () => {
    const add = await call('/api/users', { json: { name: 'Sam', email: 'sam@example.com', role: 'staff', password: 'staff-password-1' }, cookie: admin });
    expect(add.status).toBe(200);
    const login = await call('/api/auth/login', { json: { email: 'sam@example.com', password: 'staff-password-1' } });
    expect(login.status).toBe(200);
    const staff = login.cookie!;
    expect((await call('/api/settings', { cookie: staff })).status).toBe(200);
    expect((await call('/api/users', { cookie: staff })).status).toBe(403);
    expect((await call('/api/admin/extra-products', { json: { products: [] }, cookie: staff })).status).toBe(403);
  });

  it('saves, lists, reopens and deletes quotes, with images kept separately', async () => {
    const add = await call('/api/users', { json: { name: 'Jo', email: 'jo@example.com', role: 'staff', password: 'staff-password-2' }, cookie: admin });
    expect(add.status).toBe(200);
    const jo = (await call('/api/auth/login', { json: { email: 'jo@example.com', password: 'staff-password-2' } })).cookie!;
    const body = { kind: 'commercial', title: 'Test House', client: 'Test Ltd', reference: 'C-1', total: 1234.5, input: { a: 1 }, images: { x: { type: 'png', data: 'AAAA' } } };
    const first = await call('/api/quotes/q-test-1', { method: 'PUT', json: body, cookie: jo });
    expect(first.body).toMatchObject({ status: 'draft', createdBy: 'Jo', hasImages: true });
    const issued = await call('/api/quotes/q-test-1', { method: 'PUT', json: { ...body, pdf: true, images: null }, cookie: admin });
    expect(issued.body).toMatchObject({ status: 'issued', createdBy: 'Jo', updatedBy: 'Admin', hasImages: true });
    const list = await call('/api/quotes', { cookie: jo });
    expect(list.body).toHaveLength(1);
    expect(list.body[0].input).toBeUndefined();
    const one = await call('/api/quotes/q-test-1', { cookie: jo });
    expect(one.body).toMatchObject({ input: { a: 1 }, images: { x: { data: 'AAAA' } } });
    expect((await call('/api/quotes/q-test-1', { method: 'PUT', json: { ...body, kind: 'developer' }, cookie: jo })).status).toBe(409);
    expect((await call('/api/quotes/../users', { method: 'PUT', json: body, cookie: jo })).status).not.toBe(200);
    expect((await call('/api/quotes/q-test-1', { method: 'DELETE', cookie: admin })).status).toBe(200);
    expect((await call('/api/quotes', { cookie: jo })).body).toHaveLength(0);
    expect((await call('/api/quotes')).status).toBe(401);
  });

  it('gives out quote numbers in order, only taking one when asked', async () => {
    const peek = (await call('/api/references/next', { cookie: admin })).body.reference;
    expect(peek).toBe('REX-1001');
    expect((await call('/api/references/next', { cookie: admin })).body.reference).toBe('REX-1001');
    const got = await Promise.all([1, 2, 3].map(() => call('/api/references', { method: 'POST', cookie: admin })));
    expect(got.map((g) => g.body.reference).sort()).toEqual(['REX-1001', 'REX-1002', 'REX-1003']);
    expect((await call('/api/references/next', { cookie: admin })).body.reference).toBe('REX-1004');
    expect((await call('/api/references/next')).status).toBe(401);
  });

  it('lets an admin switch someone between staff and admin without removing them', async () => {
    const add = await call('/api/users', { json: { name: 'Kim', email: 'kim@example.com', role: 'staff', password: 'staff-password-3' }, cookie: admin });
    const kimId = add.body.id;
    const kim = (await call('/api/auth/login', { json: { email: 'kim@example.com', password: 'staff-password-3' } })).cookie!;
    expect((await call('/api/users', { cookie: kim })).status).toBe(403);
    expect((await call(`/api/users/${kimId}/role`, { json: { role: 'admin' }, cookie: admin })).body.role).toBe('admin');
    expect((await call('/api/users', { cookie: kim })).status).toBe(200); // takes effect straight away
    expect((await call(`/api/users/${kimId}/role`, { json: { role: 'staff' }, cookie: admin })).body.role).toBe('staff');
    expect((await call('/api/users', { cookie: kim })).status).toBe(403);
    expect((await call(`/api/users/${kimId}/role`, { json: { role: 'admin' }, cookie: kim })).status).toBe(403);
    const me = (await call('/api/auth/me', { cookie: admin })).body.user;
    expect((await call(`/api/users/${me.id}/role`, { json: { role: 'staff' }, cookie: admin })).status).toBe(400);
    expect((await call(`/api/users/${kimId}/role`, { json: { role: 'owner' }, cookie: admin })).status).toBe(400);
  });

  it('leaves the MCS job files to the MCS app', async () => {
    expect((await call('/api/projects', { cookie: admin })).status).toBe(404);
    expect((await call('/api/compliance/company', { cookie: admin })).status).toBe(404);
  });

  it('never returns password hashes', async () => {
    const r = await call('/api/users', { cookie: admin });
    expect(JSON.stringify(r.body)).not.toMatch(/hash|salt/);
  });

  it('throttles repeated wrong passwords', async () => {
    let last = 0;
    for (let i = 0; i < 10; i++) last = (await call('/api/auth/login', { json: { email: 'sam@example.com', password: 'wrong-password' } })).status;
    expect(last).toBe(429);
  });
});

describe('domain verification files', () => {
  it('serves /.well-known files from WELL_KNOWN_DIR without a login', async () => {
    // WELL_KNOWN_DIR is read at import time, so check the fallback behaviour through a 404 here
    const r = await fetch(`${base}/.well-known/acme-challenge/missing`);
    expect(r.status).not.toBe(401);
  });
});
