import { mkdtemp } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makePass, readPass } from '../server/sso';

const SECRET = 'x'.repeat(40);
const claims = { app: 'mcs' as const, email: 'jo@example.com', name: 'Jo', role: 'staff' as const };

describe('sign-in passes', () => {
  it('round-trips once', () => {
    const pass = makePass(claims, SECRET);
    const c = readPass(pass, 'mcs', SECRET);
    expect(typeof c).toBe('object');
    expect(c).toMatchObject(claims);
    expect(readPass(pass, 'mcs', SECRET)).toMatch(/already been used/);
  });

  it('refuses a pass for another app, an old pass, a forged pass and a weak secret', () => {
    expect(readPass(makePass(claims, SECRET), 'quotes', SECRET)).toMatch(/different app/);
    const old = makePass(claims, SECRET, Date.now() - 120_000);
    expect(readPass(old, 'mcs', SECRET)).toMatch(/expired/);
    expect(readPass(makePass(claims, SECRET), 'mcs', 'y'.repeat(40))).toMatch(/not valid/);
    const [body, sig] = makePass(claims, SECRET).split('.');
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url').toString()), role: 'admin' })).toString('base64url');
    expect(readPass(`${forged}.${sig}`, 'mcs', SECRET)).toMatch(/not valid/);
    expect(readPass('rubbish', 'mcs', SECRET)).toMatch(/not valid/);
    expect(() => makePass(claims, 'short')).toThrow();
    expect(readPass(makePass(claims, SECRET), 'mcs', 'short')).toMatch(/not set up/);
  });
});

describe('signing in to an app with a pass', () => {
  let server: Server;
  let base = '';
  const get = (p: string, cookie?: string) => fetch(base + p, { redirect: 'manual', headers: cookie ? { Cookie: cookie } : {} });

  beforeAll(async () => {
    process.env.PRICE_DATA_DIR = await mkdtemp(path.join(tmpdir(), 'rex-sso-'));
    process.env.SETUP_CODE = 'test-setup-code';
    process.env.APP_MODE = 'mcs';
    process.env.SSO_SECRET = SECRET;
    process.env.HUB_URL = 'https://hub.example.com/';
    const { app } = await import('../server/app');
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => server?.close());

  it('creates the person on first use and signs them in', async () => {
    const r = await get(`/sso?t=${encodeURIComponent(makePass(claims, SECRET))}`);
    expect(r.status).toBe(303);
    expect(r.headers.get('location')).toBe('/');
    const cookie = r.headers.get('set-cookie')!.split(';')[0];
    const me = await (await get('/api/auth/me', cookie)).json();
    expect(me.user).toMatchObject({ email: 'jo@example.com', name: 'Jo', role: 'staff', viaHub: true });
    expect(me.hubUrl).toBe('https://hub.example.com');
  });

  it('updates their role from the hub next time', async () => {
    const r = await get(`/sso?t=${encodeURIComponent(makePass({ ...claims, role: 'admin', name: 'Jo Bloggs' }, SECRET))}`);
    const cookie = r.headers.get('set-cookie')!.split(';')[0];
    const me = await (await get('/api/auth/me', cookie)).json();
    expect(me.user).toMatchObject({ role: 'admin', name: 'Jo Bloggs' });
    const users = await (await get('/api/users', cookie)).json();
    expect(users.filter((u: { email: string }) => u.email === 'jo@example.com')).toHaveLength(1);
  });

  it('goes on to the page it was asked for, only on this site', async () => {
    const ok = await get(`/sso?t=${encodeURIComponent(makePass(claims, SECRET))}&next=${encodeURIComponent('/oauth/authorize?a=1')}`);
    expect(ok.headers.get('location')).toBe('/oauth/authorize?a=1');
    const bad = await get(`/sso?t=${encodeURIComponent(makePass(claims, SECRET))}&next=${encodeURIComponent('//evil.example/x')}`);
    expect(bad.headers.get('location')).toBe('/');
  });

  it('refuses a bad pass with a page that links back to the hub', async () => {
    const r = await get(`/sso?t=${encodeURIComponent(makePass({ ...claims, app: 'quotes' }, SECRET))}`);
    expect(r.status).toBe(403);
    expect(r.headers.get('set-cookie')).toBeNull();
    const html = await r.text();
    expect(html).toContain('different app');
    expect(html).toContain('https://hub.example.com');
  });
});
