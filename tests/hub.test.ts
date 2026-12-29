import { mkdtemp } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readPass } from '../server/sso';

const SECRET = 'h'.repeat(40);
let server: Server;
let base = '';
let admin = '';
let member = '';
let memberId = '';

const call = async (p: string, o: { json?: unknown; cookie?: string } = {}) => {
  const r = await fetch(base + p, {
    method: o.json ? 'POST' : 'GET',
    headers: { ...(o.json ? { 'Content-Type': 'application/json' } : {}), ...(o.cookie ? { Cookie: o.cookie } : {}) },
    body: o.json ? JSON.stringify(o.json) : undefined,
  });
  return { status: r.status, body: await r.json().catch(() => null), cookie: r.headers.get('set-cookie')?.split(';')[0] };
};
const passOf = (url: string) => new URL(url).searchParams.get('t')!;

beforeAll(async () => {
  process.env.PRICE_DATA_DIR = await mkdtemp(path.join(tmpdir(), 'rex-hub-'));
  process.env.SETUP_CODE = 'test-setup-code';
  process.env.APP_MODE = 'hub';
  process.env.SSO_SECRET = SECRET;
  const { app } = await import('../server/app');
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  admin = (await call('/api/auth/setup', { json: { code: 'test-setup-code', name: 'Boss', email: 'boss@example.com', password: 'long-enough-pw' } })).cookie!;
  memberId = (await call('/api/users', { cookie: admin, json: { name: 'Mo', email: 'mo@example.com', role: 'staff', password: 'long-enough-pw' } })).body.id;
  member = (await call('/api/auth/login', { json: { email: 'mo@example.com', password: 'long-enough-pw' } })).cookie!;
});
afterAll(() => server?.close());

describe('the hub', () => {
  it('serves only the hub and team API', async () => {
    expect((await call('/api/auth/me')).body.app).toBe('hub');
    expect((await call('/api/projects', { cookie: admin })).status).toBe(404);
    expect((await call('/api/quotes', { cookie: admin })).status).toBe(404);
    expect((await call('/api/hub/apps')).status).toBe(401);
  });

  it('gives the first admin every app', async () => {
    const r = await call('/api/hub/apps', { cookie: admin });
    expect(r.body.ready).toBe(true);
    expect(r.body.apps.map((a: { access: string | null }) => a.access)).toEqual(['Admin', 'Admin', 'Admin', 'Admin']);
  });

  it('signs a pass for an app the person can open', async () => {
    const r = await call('/api/hub/go/mcs', { cookie: admin, json: {} });
    expect(r.body.url).toMatch(/^https:\/\/mcs\.rexperts\.co\.uk\/sso\?t=/);
    expect(readPass(passOf(r.body.url), 'mcs', SECRET)).toMatchObject({ app: 'mcs', email: 'boss@example.com', role: 'admin' });
    const o = await call('/api/hub/go/outreach', { cookie: admin, json: {} });
    expect(o.body.url).toMatch(/\/sso\.php\?t=/);
    expect(readPass(passOf(o.body.url), 'outreach', SECRET)).toMatchObject({ outreach: { kind: 'admin' } });
  });

  it("refuses apps the person hasn't been given", async () => {
    expect((await call('/api/hub/go/quotes', { cookie: member, json: {} })).status).toBe(403);
    expect((await call('/api/hub/go/nope', { cookie: member, json: {} })).status).toBe(404);
  });

  it('lets only an admin set access, and checks it', async () => {
    expect((await call(`/api/users/${memberId}/apps`, { cookie: member, json: { apps: { mcs: 'admin' } } })).status).toBe(403);
    expect((await call(`/api/users/${memberId}/apps`, { cookie: admin, json: { apps: { outreach: 'team:Bad Name!' } } })).status).toBe(400);
    expect((await call(`/api/users/${memberId}/apps`, { cookie: admin, json: { apps: { quotes: 'owner' } } })).status).toBe(400);
    const ok = await call(`/api/users/${memberId}/apps`, { cookie: admin, json: { apps: { quotes: 'staff', outreach: 'team:mo.smith' } } });
    expect(ok.status).toBe(200);
    expect(ok.body.apps).toEqual({ quotes: 'staff', outreach: 'team:mo.smith' });

    const q = await call('/api/hub/go/quotes', { cookie: member, json: {} });
    expect(readPass(passOf(q.body.url), 'quotes', SECRET)).toMatchObject({ email: 'mo@example.com', role: 'staff' });
    const o = await call('/api/hub/go/outreach', { cookie: member, json: {} });
    expect(readPass(passOf(o.body.url), 'outreach', SECRET)).toMatchObject({ outreach: { kind: 'team', username: 'mo.smith' } });
    expect((await call('/api/hub/go/mcs', { cookie: member, json: {} })).status).toBe(403);
  });

  it('can send the person on to a page of the app after signing in, but only on that site', async () => {
    const r = await call('/api/hub/go/mcs', { cookie: admin, json: { next: '/oauth/authorize?client_id=x' } });
    expect(new URL(r.body.url).searchParams.get('next')).toBe('/oauth/authorize?client_id=x');
    for (const next of ['https://evil.example', '//evil.example', '/\\evil.example']) {
      const bad = await call('/api/hub/go/mcs', { cookie: admin, json: { next } });
      expect(new URL(bad.body.url).searchParams.get('next')).toBeNull();
    }
  });
});
