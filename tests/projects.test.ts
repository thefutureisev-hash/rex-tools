import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { money } from '../server/monday';
import { buildProjects, phaseOf, type MondayRecord } from '../shared/projects';

const SECRET = 'p'.repeat(40);
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
const realFetch = globalThis.fetch;
let server: Server;
let base = '';
let cookie = '';
let token = '';

// ---------- a pretend Monday (made-up clients) ----------
type Col = { id: string; text: string | null; linked_item_ids?: string[]; display_value?: string };
const item = (id: string, name: string, group: string, cols: Col[]) => ({
  id, name, url: `https://example.monday.com/${id}`, created_at: '2026-12-01T09:00:00Z', updated_at: '2026-12-02T09:00:00Z', group: { title: group }, column_values: cols,
});
const boards: Record<string, ReturnType<typeof item>[]> = {
  5099408856: [
    item('101', 'Acme warehouse', 'New Enquiries', [{ id: 'color_mm4sfsdz', text: null }, { id: 'text_mm4s9nwr', text: '1 Dock Road' }, { id: 'date_mm4s2vv8', text: '2026-12-10' }, { id: 'numeric_mm4s8v8g', text: '15000' }]),
    item('102', 'Bolt Ltd', 'Won', [{ id: 'color_mm4sfsdz', text: 'Won' }, { id: 'numeric_mm4sg3kz', text: '20000' }, { id: 'numeric_mm4s8v8g', text: '1' }]),
  ],
  5099628728: [item('201', 'Pat Lost', 'Lost', [{ id: 'color_mm4sfsdz', text: 'Lost/Unqualified' }])],
  5100533732: [item('301', 'Bolt Ltd', 'Procurement', [
    { id: 'color_mm5bxzsk', text: 'Procurement Active' }, { id: 'board_relation_mm5ba9pg', text: null, linked_item_ids: ['102'] },
    { id: 'lookup_mm5b9rqw', text: null, display_value: '2 Mill Lane' }, { id: 'lookup_mm5bmrmz', text: null, display_value: '20000' }, { id: 'date_mm5bpegq', text: '2027-01-15' },
  ])],
};
let mondayUp = true;
const sent: string[] = [];

const post = (p: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(base + p, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/json', Cookie: cookie, ...headers }, body: JSON.stringify(body) });
const get = async (p: string) => { const r = await fetch(base + p, { headers: { Cookie: cookie } }); return { status: r.status, body: await r.json().catch(() => null) }; };
const form = (p: string, body: Record<string, string>) =>
  fetch(base + p, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie }, body: new URLSearchParams(body).toString() });
async function tool(name: string, args: Record<string, unknown> = {}) {
  const r = await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { Authorization: `Bearer ${token}`, Accept: 'application/json, text/event-stream' });
  const { result } = await r.json();
  const text = result.content[0].text as string;
  return { error: !!result.isError, text, data: result.isError ? null : JSON.parse(text) };
}

beforeAll(async () => {
  Object.assign(process.env, {
    PRICE_DATA_DIR: await mkdtemp(path.join(tmpdir(), 'rex-projects-')), SETUP_CODE: 'test-setup-code', APP_MODE: 'projects', SSO_SECRET: SECRET, MONDAY_API_TOKEN: 'tok',
  });
  vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
    if (!String(url).startsWith('https://api.monday.com')) return realFetch(url, init);
    if (!mondayUp) throw new Error('down');
    const { query, variables } = JSON.parse(String(init!.body));
    sent.push(query);
    const all = boards[variables.ids?.[0] ?? variables.cursor];
    // The commercial board comes in two pages
    if (variables.cursor) return Response.json({ data: { next_items_page: { cursor: null, items: all.slice(1) } } });
    const paged = all.length > 1;
    return Response.json({ data: { boards: [{ items_page: { cursor: paged ? variables.ids[0] : null, items: paged ? all.slice(0, 1) : all } }] } });
  });
  const { app } = await import('../server/app');
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  cookie = (await post('/api/auth/setup', { code: 'test-setup-code', name: 'Boss', email: 'boss@example.com', password: 'long-enough-pw' })).headers.get('set-cookie')!.split(';')[0];
  const reg = await (await post('/oauth/register', { client_name: 'Claude', redirect_uris: [REDIRECT] })).json();
  const verifier = randomBytes(32).toString('base64url');
  const p = { client_id: reg.client_id, redirect_uri: REDIRECT, state: 's', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', response_type: 'code', scope: 'projects', resource: `${base}/mcp` };
  const page = await (await fetch(`${base}/oauth/authorize?${new URLSearchParams(p)}`, { headers: { Cookie: cookie } })).text();
  expect(page).toContain('the Projects app');
  const done = await form('/oauth/authorize', { ...p, step: 'consent', decision: 'allow', csrf: /name="csrf" value="([^"]+)"/.exec(page)![1] });
  const code = new URL(done.headers.get('location')!).searchParams.get('code')!;
  token = (await (await form('/oauth/token', { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT, client_id: reg.client_id })).json()).access_token;
});
afterAll(() => { server?.close(); vi.unstubAllGlobals(); });

const review = { title: 'Dock solar', client: 'Acme', recommendation: 'need-info', score: 48, summary: 'Good fit, no roof plan.', gaps: [{ text: 'Roof plan', source: 'email' }] };

describe('joining Monday and our own entries', () => {
  const rec = (o: Partial<MondayRecord>): MondayRecord => ({ id: '1', board: 'commercial', name: 'A', url: '', createdAt: '2026-01-01', updatedAt: '2026-01-01', group: '', status: '', type: '', address: '', value: null, ...o });
  it('puts each status in the right list', () => {
    expect(phaseOf(rec({ group: 'New Enquiries' }))).toBe('enquiry');
    expect(phaseOf(rec({ status: 'Won' }))).toBe('project');
    expect(phaseOf(rec({ status: 'Lost/Unqualified' }))).toBe('closed');
    expect(phaseOf(rec({ status: 'Paused' }))).toBe('paused');
    expect(phaseOf(rec({ board: 'live', status: 'On Hold / Issue' }))).toBe('project');
    expect(phaseOf(rec({ board: 'live', status: 'Installation Live', group: 'Archive' }))).toBe('closed');
  });
  it('keeps two live projects from the same enquiry apart', () => {
    const list = buildProjects([rec({ id: '1', status: 'Won' }), rec({ id: '8', board: 'live', enquiryIds: ['1'] }), rec({ id: '9', board: 'live', enquiryIds: ['1'] })], []);
    expect(list.map((p) => p.id).sort()).toEqual(['1', '9']);
  });
  it('reads money', () => {
    expect([money('13651.51'), money(''), money('100, 50'), money('£1,200')]).toEqual([13651.51, null, 150, 1200]);
  });
});

describe('the Projects app', () => {
  it('needs a sign-in, and serves only its own API', async () => {
    expect((await fetch(`${base}/api/pipeline`)).status).toBe(401);
    expect((await get('/api/quotes')).status).toBe(404);
    expect((await get('/api/projects')).status).toBe(404);
  });

  it('shows Monday as one line per job, from every page of a board', async () => {
    const { body } = await get('/api/pipeline');
    expect(body.monday).toMatchObject({ configured: true, error: null });
    expect(body.projects).toHaveLength(3);
    expect(body.projects.find((p: { id: string }) => p.id === '101')).toMatchObject({ phase: 'enquiry', stage: 'New Enquiries', value: 15000, estimated: true, received: '2026-12-10' });
    expect(body.projects.find((p: { id: string }) => p.id === '102')).toMatchObject({
      mondayIds: ['102', '301'], phase: 'project', stage: 'Procurement Active', address: '2 Mill Lane', market: 'Commercial', value: 20000, estimated: false, next: 'Installation 15/01/2027',
    });
    expect((await get('/api/pipeline/301')).body.id).toBe('102');
  });

  it("puts an agent's review on the Monday enquiry", async () => {
    const r = await tool('save_enquiry_review', { ...review, projectId: '101' });
    expect(r.data).toMatchObject({ saved: true, projectId: '101', created: false, link: `${base}/?project=101` });
    const { body } = await get('/api/pipeline/101');
    expect(body.title).toBe('Acme warehouse');
    expect(body.reviews[0]).toMatchObject({ by: 'Claude for Boss', recommendation: 'need-info', gaps: [{ text: 'Roof plan', source: 'email' }], risks: [] });
    expect((await tool('find_projects', { phase: 'enquiry', withoutReview: true })).data.found).toBe(0);
  });

  it('adds an enquiry that is not on Monday once, then joins it to Monday', async () => {
    const first = (await tool('save_enquiry_review', { ...review, title: 'New shop', sourceRef: 'mail-1' })).data;
    const again = (await tool('save_enquiry_review', { ...review, title: 'New shop', sourceRef: 'mail-1', recommendation: 'bid', score: 70 })).data;
    expect([first.created, again.created, again.projectId]).toEqual([true, false, first.projectId]);
    const own = (await get(`/api/pipeline/${first.projectId}`)).body;
    expect(own).toMatchObject({ stage: 'Not on Monday', reviewCount: 2, review: { recommendation: 'bid' } });
    expect((await post(`/api/pipeline/${first.projectId}/link`, { mondayId: 'nope' })).status).toBe(400);
    expect((await post(`/api/pipeline/${first.projectId}/link`, { mondayId: '101' })).status).toBe(200);
    expect((await get('/api/pipeline')).body.projects).toHaveLength(3);
    // The old address still opens it, and a later review of the same email lands there too
    expect((await get(`/api/pipeline/${first.projectId}`)).body).toMatchObject({ id: '101', reviewCount: 3 });
    expect((await tool('save_enquiry_review', { ...review, sourceRef: 'mail-1' })).data.projectId).toBe('101');
  });

  it('refuses a bad review', async () => {
    expect((await tool('save_enquiry_review', { ...review, projectId: 'missing' })).text).toMatch(/not found/);
    expect((await tool('save_enquiry_review', { ...review, recommendation: 'maybe' })).error).toBe(true);
  });

  it('keeps the last copy when Monday is down, and never writes to Monday', async () => {
    mondayUp = false;
    const { body } = await get('/api/pipeline?refresh=1');
    expect(body.monday.error).toMatch(/Couldn't reach Monday/);
    expect(body.projects).toHaveLength(3);
    mondayUp = true;
    expect((await get('/api/pipeline?refresh=1')).body.monday.error).toBeNull();
    expect(sent.some((q) => /mutation/i.test(q))).toBe(false);
  });
});
