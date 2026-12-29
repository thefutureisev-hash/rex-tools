import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import { checkLogin, currentUser, findUser, signValue, startSession, type PublicUser } from './auth';
import { APP_MODE, HUB_URL } from './mode';
import { readPrivateJson, writePrivateJson } from './storage';

/** Which app this sign-in is for */
const APPS = {
  quotes: {
    name: 'Rexperts Quote Builder', the: 'the quote builder',
    can: `<ul><li>read your product list (models and specifications, not cost prices)</li><li>work out quote prices for checking</li><li>save quotes as <b>drafts for your review</b>, and update its own drafts until you review them</li></ul>
It cannot issue quotes, make PDFs, see costs or margins, or change prices and settings.`,
  },
  mcs: {
    name: 'Rexperts MCS Compliance', the: 'the MCS app',
    can: `<ul><li>read job files, checklists and company records</li><li>start job files and update their details</li><li>file documents against checklist items and company records, and write procedures</li><li>tick checklist items and update the registers, with the same permissions as you</li></ul>
It cannot delete jobs or files, close job files, or change the team. Everything it does is logged under its name.`,
  },
  projects: {
    name: 'Rexperts Projects', the: 'the Projects app',
    can: `<ul><li>read the short list of enquiries and live projects, and the reviews saved on them</li><li>save enquiry reviews for you to read</li></ul>
It cannot send emails, change monday.com, delete anything, or change the team. Every review is saved under its name.`,
  },
};
const SCOPE = APP_MODE === 'hub' ? 'quotes' : APP_MODE;
const { name: APP_NAME, the: THE_APP, can: CAN } = APPS[SCOPE];
export { THE_APP };

/**
 * Sign-in for AI assistants (Claude, ChatGPT) connecting to an app's MCP endpoint.
 *
 * A small OAuth 2.1 authorisation server, as the MCP specification asks for:
 * - discovery documents under /.well-known (protected resource + authorisation server metadata)
 * - dynamic client registration (/oauth/register): the assistant registers itself
 * - /oauth/authorize: the person signs in with their usual quote builder login and allows the connection
 * - /oauth/token: authorisation code with PKCE (S256), and refresh tokens (rotated on each use)
 *
 * Each allowed connection is a "grant", listed on Team & data where it can be revoked. Tokens are
 * random and stored only as SHA-256 hashes, in PRICE_DATA_DIR/oauth.json.
 */

const FILE = 'oauth.json';
const ACCESS_TTL_S = 60 * 60; // 1 hour
const REFRESH_TTL_MS = 60 * 86_400_000; // 60 days, renewed on each use
const CODE_TTL_MS = 5 * 60_000;
const MAX_CLIENTS = 200;

interface Client { id: string; name: string; redirectUris: string[]; createdAt: string }
export interface Grant {
  id: string;
  userId: string;
  clientId: string;
  clientName: string;
  /** Where the assistant sends people back to, shown on Team & data */
  redirectHost: string;
  createdAt: string;
  lastUsedAt: string | null;
  accessHash: string | null;
  accessExp: number;
  refreshHash: string | null;
  refreshExp: number;
}
interface Store { clients: Client[]; grants: Grant[] }

const load = async (): Promise<Store> => ({ clients: [], grants: [], ...((await readPrivateJson<Store>(FILE)) ?? {}) });
const save = (s: Store) => writePrivateJson(FILE, s);
// One writer at a time, so two requests can't lose each other's changes
let queue: Promise<unknown> = Promise.resolve();
function update<T>(f: (s: Store) => T | Promise<T>): Promise<T> {
  const run = queue.then(async () => {
    const s = await load();
    const out = await f(s);
    await save(s);
    return out;
  });
  queue = run.catch(() => undefined);
  return run;
}

const hash = (t: string) => createHash('sha256').update(t).digest('hex');
const token = (prefix: string, grantId: string) => `${prefix}_${grantId}.${randomBytes(32).toString('base64url')}`;
const sameHash = (a: string | null, b: string) => !!a && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** The public address of this site, e.g. https://quotes.rexperts.co.uk */
export const baseUrl = (req: Request) => (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
export const resourceUrl = (req: Request) => `${baseUrl(req)}/mcp`;
export const resourceMetadataUrl = (req: Request) => `${baseUrl(req)}/.well-known/oauth-protected-resource/mcp`;

// Codes live in memory: they are used within seconds, and a restart only means signing in again
const codes = new Map<string, { clientId: string; redirectUri: string; challenge: string; userId: string; exp: number }>();

/** Redirect addresses a client may register: https anywhere, or http on this computer (desktop apps) */
function okRedirect(u: unknown): u is string {
  if (typeof u !== 'string' || u.length > 500) return false;
  try {
    const url = new URL(u);
    if (url.hash) return false;
    if (url.protocol === 'https:') return true;
    return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  } catch {
    return false;
  }
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function page(res: Response, title: string, body: string, status = 200) {
  res.status(status).setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https: http://localhost:* http://127.0.0.1:*; frame-ancestors 'none'");
  res.type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · ${APP_NAME}</title>
<style>
:root{--g:#1f5e3b;--ink:#17221c;--mut:#5f6f66;--bd:#d6e8da;--tint:#f1f8f2}
*{box-sizing:border-box}body{margin:0;font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:var(--ink);background:#f4f7f5}
header{background:var(--g);color:#fff;padding:14px 20px;font-weight:700}
main{max-width:460px;margin:32px auto;padding:0 16px}
.card{background:#fff;border:1px solid var(--bd);border-radius:12px;padding:22px}
h1{font-size:20px;margin:0 0 10px}p{margin:8px 0}.mut{color:var(--mut);font-size:13px}
label{display:block;font-size:13px;color:var(--mut);margin-top:12px}
input{width:100%;padding:10px 12px;border:1px solid #c8d6cc;border-radius:8px;font:inherit;margin-top:4px}
.row{display:flex;gap:10px;margin-top:18px}button{flex:1;padding:11px;border-radius:8px;border:1px solid var(--g);font:inherit;font-weight:600;cursor:pointer}
.go{background:var(--g);color:#fff}.no{background:#fff;color:var(--g)}
ul{padding-left:20px;margin:8px 0}.box{background:var(--tint);border:1px solid var(--bd);border-radius:8px;padding:10px 12px;margin:12px 0}
.err{color:#a33;font-size:14px}
a.hub{display:block;text-align:center;background:var(--g);color:#fff;padding:11px;border-radius:8px;font-weight:600;text-decoration:none;margin-top:14px}
</style></head><body><header>${APP_NAME}</header><main><div class="card">${body}</div></main></body></html>`);
}

type AuthParams = Record<'client_id' | 'redirect_uri' | 'state' | 'code_challenge' | 'code_challenge_method' | 'response_type' | 'scope' | 'resource', string>;

/** The authorisation request's parameters, checked against the registered client */
async function readRequest(q: Record<string, unknown>) {
  const v = (k: string) => (typeof q[k] === 'string' ? (q[k] as string) : '');
  const p: AuthParams = {
    client_id: v('client_id'), redirect_uri: v('redirect_uri'), state: v('state'), code_challenge: v('code_challenge'),
    code_challenge_method: v('code_challenge_method') || 'plain', response_type: v('response_type'), scope: v('scope'), resource: v('resource'),
  };
  const client = (await load()).clients.find((c) => c.id === p.client_id);
  if (!client) return { error: `This connection is not registered with ${THE_APP}. Remove the connector in your AI app and add it again.` } as const;
  if (!client.redirectUris.includes(p.redirect_uri)) return { error: 'The return address does not match the registered connector.' } as const;
  return { p, client } as const;
}

const back = (redirectUri: string, params: Record<string, string>) => {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v) u.searchParams.set(k, v);
  return u.toString();
};

const hidden = (p: Record<string, string>) =>
  Object.entries(p).map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('');

function consentToken(userId: string, p: { client_id: string; redirect_uri: string; code_challenge: string }) {
  return signValue(`consent|${userId}|${p.client_id}|${p.redirect_uri}|${p.code_challenge}`);
}

function authorizePage(res: Response, user: PublicUser | null, client: Client, p: AuthParams, error = '') {
  const host = new URL(p.redirect_uri).host;
  const what = `<div class="box"><b>${esc(client.name)}</b> wants to connect to ${THE_APP}${user ? ` as <b>${esc(user.name || user.email)}</b>` : ''}. It will be able to:
${CAN}</div>
<p class="mut">You will be sent back to <b>${esc(host)}</b>. Only allow this if you have just added ${THE_APP} as a connector there.</p>`;
  // People who sign in through the hub have no password here: let them sign in there and come straight back
  const here = `/oauth/authorize?${new URLSearchParams(p).toString()}`;
  const viaHub = HUB_URL
    ? `<p><a class="hub" href="${esc(`${HUB_URL}/?open=${APP_MODE}&next=${encodeURIComponent(here)}`)}">Sign in with your REX account</a></p><p class="mut" style="text-align:center">or with a password for ${THE_APP}:</p>`
    : '';
  if (!user) {
    page(res, 'Sign in', `<h1>Sign in to connect</h1>${what}${error ? `<p class="err">${esc(error)}</p>` : ''}${viaHub}
<form method="post" action="/oauth/authorize">${hidden({ ...p, step: 'login' })}
<label>Email<input name="email" type="email" autocomplete="username" required></label>
<label>Password<input name="password" type="password" autocomplete="current-password" required></label>
<div class="row"><button class="go" type="submit">Sign in</button></div></form>`);
    return;
  }
  page(res, 'Allow connection', `<h1>Allow this connection?</h1>${what}${error ? `<p class="err">${esc(error)}</p>` : ''}
<form method="post" action="/oauth/authorize">${hidden({ ...p, step: 'consent', csrf: consentToken(user.id, p) })}
<div class="row"><button class="no" type="submit" name="decision" value="deny">Cancel</button><button class="go" type="submit" name="decision" value="allow">Allow</button></div></form>
<p class="mut">You can remove the connection at any time on ${SCOPE === 'quotes' ? 'Team &amp; data' : 'the Team page'}.</p>`);
}

function cors(_req: Request, res: Response, next: NextFunction) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Mcp-Protocol-Version, Mcp-Session-Id');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Expose-Headers', 'WWW-Authenticate, Mcp-Session-Id');
  if (_req.method === 'OPTIONS') {
    res.sendStatus(204);
    return;
  }
  next();
}

const oauthError = (res: Response, error: string, description: string, status = 400) =>
  res.status(status).setHeader('Cache-Control', 'no-store').json({ error, error_description: description });

export const oauthRouter = express.Router();
const form = express.urlencoded({ extended: false, limit: '20kb' });

// ----- discovery -----
const protectedResource = (req: Request, res: Response) => {
  res.json({
    resource: resourceUrl(req),
    authorization_servers: [baseUrl(req)],
    bearer_methods_supported: ['header'],
    resource_name: APP_NAME,
  });
};
oauthRouter.get('/.well-known/oauth-protected-resource', cors, protectedResource);
oauthRouter.get('/.well-known/oauth-protected-resource/mcp', cors, protectedResource);
const serverMetadata = (req: Request, res: Response) => {
  const b = baseUrl(req);
  res.json({
    issuer: b,
    authorization_endpoint: `${b}/oauth/authorize`,
    token_endpoint: `${b}/oauth/token`,
    registration_endpoint: `${b}/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [SCOPE],
  });
};
oauthRouter.get('/.well-known/oauth-authorization-server', cors, serverMetadata);
oauthRouter.get('/.well-known/oauth-authorization-server/mcp', cors, serverMetadata);
oauthRouter.get('/.well-known/openid-configuration', cors, serverMetadata);

// ----- dynamic client registration -----
oauthRouter.options('/oauth/register', cors);
oauthRouter.post('/oauth/register', cors, async (req, res) => {
  const b = req.body ?? {};
  const uris = Array.isArray(b.redirect_uris) ? b.redirect_uris : [];
  if (!uris.length || uris.length > 10 || !uris.every(okRedirect)) {
    oauthError(res, 'invalid_redirect_uri', 'Give one or more https redirect addresses (or http on localhost).');
    return;
  }
  const name = typeof b.client_name === 'string' && b.client_name.trim() ? b.client_name.trim().slice(0, 80) : 'AI assistant';
  const client: Client = { id: randomUUID(), name, redirectUris: uris, createdAt: new Date().toISOString() };
  await update((s) => {
    // Unused registrations are dropped first when there are too many
    const used = new Set(s.grants.map((g) => g.clientId));
    s.clients.push(client);
    while (s.clients.length > MAX_CLIENTS) {
      const i = s.clients.findIndex((c) => !used.has(c.id));
      s.clients.splice(i < 0 ? 0 : i, 1);
    }
  });
  res.status(201).json({
    client_id: client.id, client_name: client.name, redirect_uris: client.redirectUris,
    grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none',
    client_id_issued_at: Math.floor(Date.now() / 1000),
  });
});

// ----- authorisation: sign in, then allow -----
oauthRouter.get('/oauth/authorize', async (req, res) => {
  const r = await readRequest(req.query as Record<string, unknown>);
  if ('error' in r) {
    page(res, 'Cannot connect', `<h1>Cannot connect</h1><p>${esc(r.error!)}</p>`, 400);
    return;
  }
  const { p, client } = r;
  if (p.response_type !== 'code' || !p.code_challenge || p.code_challenge_method !== 'S256') {
    res.redirect(back(p.redirect_uri, { error: 'invalid_request', error_description: 'PKCE (S256) and response_type=code are required.', state: p.state }));
    return;
  }
  authorizePage(res, await currentUser(req), client, p);
});

oauthRouter.post('/oauth/authorize', form, async (req, res) => {
  const r = await readRequest(req.body ?? {});
  if ('error' in r) {
    page(res, 'Cannot connect', `<h1>Cannot connect</h1><p>${esc(r.error!)}</p>`, 400);
    return;
  }
  const { p, client } = r;
  if (p.code_challenge_method !== 'S256' || !p.code_challenge) {
    page(res, 'Cannot connect', '<h1>Cannot connect</h1><p>The request is missing its security check (PKCE).</p>', 400);
    return;
  }
  if (req.body.step === 'login') {
    const u = await checkLogin(req, req.body.email, req.body.password);
    if (typeof u === 'string') {
      authorizePage(res, null, client, p, u);
      return;
    }
    await startSession(req, res, u.id);
    authorizePage(res, u, client, p);
    return;
  }
  const user = await currentUser(req);
  if (!user) {
    authorizePage(res, null, client, p, 'Please sign in again.');
    return;
  }
  const want = consentToken(user.id, p);
  const got = String(req.body.csrf ?? '');
  if (want.length !== got.length || !timingSafeEqual(Buffer.from(want), Buffer.from(got))) {
    authorizePage(res, user, client, p, 'That form had expired. Please try again.');
    return;
  }
  if (req.body.decision !== 'allow') {
    res.redirect(back(p.redirect_uri, { error: 'access_denied', state: p.state }));
    return;
  }
  const code = randomBytes(32).toString('base64url');
  for (const [k, v] of codes) if (v.exp < Date.now()) codes.delete(k);
  codes.set(code, { clientId: client.id, redirectUri: p.redirect_uri, challenge: p.code_challenge, userId: user.id, exp: Date.now() + CODE_TTL_MS });
  res.redirect(back(p.redirect_uri, { code, state: p.state, iss: baseUrl(req) }));
});

// ----- tokens -----
async function issueTokens(grant: Grant) {
  const access = token('rexat', grant.id);
  const refresh = token('rexrt', grant.id);
  grant.accessHash = hash(access);
  grant.accessExp = Date.now() + ACCESS_TTL_S * 1000;
  grant.refreshHash = hash(refresh);
  grant.refreshExp = Date.now() + REFRESH_TTL_MS;
  return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL_S, refresh_token: refresh, scope: SCOPE };
}

oauthRouter.options('/oauth/token', cors);
oauthRouter.post('/oauth/token', cors, form, async (req, res) => {
  const b = req.body ?? {};
  if (b.grant_type === 'authorization_code') {
    const c = codes.get(String(b.code ?? ''));
    codes.delete(String(b.code ?? ''));
    if (!c || c.exp < Date.now()) {
      oauthError(res, 'invalid_grant', 'The sign-in code has expired or was already used.');
      return;
    }
    if ((b.client_id && b.client_id !== c.clientId) || (b.redirect_uri && b.redirect_uri !== c.redirectUri)) {
      oauthError(res, 'invalid_grant', 'The code was issued to a different connector.');
      return;
    }
    const verifier = String(b.code_verifier ?? '');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    if (!verifier || challenge !== c.challenge) {
      oauthError(res, 'invalid_grant', 'The PKCE check failed.');
      return;
    }
    const out = await update(async (s) => {
      const client = s.clients.find((x) => x.id === c.clientId);
      if (!client) return null;
      const grant: Grant = {
        id: randomUUID(), userId: c.userId, clientId: client.id, clientName: client.name, redirectHost: new URL(c.redirectUri).host,
        createdAt: new Date().toISOString(), lastUsedAt: null, accessHash: null, accessExp: 0, refreshHash: null, refreshExp: 0,
      };
      s.grants.push(grant);
      return issueTokens(grant);
    });
    if (!out) {
      oauthError(res, 'invalid_client', 'This connector is no longer registered.');
      return;
    }
    res.setHeader('Cache-Control', 'no-store').json(out);
    return;
  }
  if (b.grant_type === 'refresh_token') {
    const t = String(b.refresh_token ?? '');
    const grantId = t.startsWith('rexrt_') ? t.slice(6).split('.')[0] : '';
    const out = await update(async (s) => {
      const g = s.grants.find((x) => x.id === grantId);
      if (!g || !sameHash(g.refreshHash, hash(t)) || g.refreshExp < Date.now()) return null;
      if (b.client_id && b.client_id !== g.clientId) return null;
      if (!(await findUser(g.userId))) return null;
      return issueTokens(g);
    });
    if (!out) {
      oauthError(res, 'invalid_grant', 'This connection has expired or was removed. Connect again from your AI app.');
      return;
    }
    res.setHeader('Cache-Control', 'no-store').json(out);
    return;
  }
  oauthError(res, 'unsupported_grant_type', 'Use authorization_code or refresh_token.');
});

// ----- checking a bearer token (for /mcp) -----
let lastUsedWrite = 0;
export async function bearerUser(req: Request): Promise<{ user: PublicUser; grant: Grant } | null> {
  const m = /^Bearer\s+(rexat_[^\s]+)$/i.exec(req.headers.authorization ?? '');
  if (!m) return null;
  const t = m[1];
  const grantId = t.slice(6).split('.')[0];
  const s = await load();
  const g = s.grants.find((x) => x.id === grantId);
  if (!g || !sameHash(g.accessHash, hash(t)) || g.accessExp < Date.now()) return null;
  const user = await findUser(g.userId);
  if (!user) return null;
  // Note when a connection was last used (at most once a minute, to keep writes down)
  if (Date.now() - lastUsedWrite > 60_000) {
    lastUsedWrite = Date.now();
    update((st) => { const x = st.grants.find((y) => y.id === g.id); if (x) x.lastUsedAt = new Date().toISOString(); }).catch(() => undefined);
  }
  return { user, grant: g };
}

// ----- connections on Team & data -----
export async function listConnections(user: PublicUser) {
  const s = await load();
  return s.grants
    .filter((g) => user.role === 'admin' || g.userId === user.id)
    .filter((g) => g.refreshExp > Date.now())
    .map(({ id, userId, clientName, redirectHost, createdAt, lastUsedAt }) => ({ id, userId, clientName, redirectHost, createdAt, lastUsedAt }));
}

export async function revokeConnection(user: PublicUser, id: string): Promise<boolean> {
  return update((s) => {
    const i = s.grants.findIndex((g) => g.id === id && (user.role === 'admin' || g.userId === user.id));
    if (i < 0) return false;
    s.grants.splice(i, 1);
    return true;
  });
}
