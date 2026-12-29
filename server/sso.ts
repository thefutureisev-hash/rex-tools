import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Single sign-in from the REX hub. The hub signs a short pass for one app and sends the browser to
 * that app's /sso page, which checks it and starts its own session:
 *
 *   base64url(JSON claims) "." base64url(HMAC-SHA256(SSO_SECRET, first part))
 *
 * Passes last 60 seconds and work once. Every site shares SSO_SECRET. Outreach (PHP) checks the
 * same format in its sso.php.
 */

export type SsoApp = 'quotes' | 'mcs' | 'projects' | 'outreach';
export const SSO_APPS: SsoApp[] = ['projects', 'quotes', 'mcs', 'outreach'];

export interface SsoClaims {
  app: SsoApp;
  email: string;
  name: string;
  /** Projects, quotes and MCS: the role to give the person there */
  role?: 'admin' | 'staff';
  /** Outreach: sign in as the admin, or as this team member's username */
  outreach?: { kind: 'admin' } | { kind: 'team'; username: string };
  /** Seconds since 1970 */
  iat: number;
  exp: number;
  nonce: string;
}

/** Read when used, so it can be set after this module loads */
export const ssoSecret = () => process.env.SSO_SECRET ?? '';
export const PASS_SECONDS = 60;

const mac = (secret: string, data: string) => createHmac('sha256', secret).update(data).digest('base64url');

export function makePass(claims: Omit<SsoClaims, 'iat' | 'exp' | 'nonce'>, secret = ssoSecret(), now = Date.now()): string {
  if (secret.length < 32) throw new Error('SSO_SECRET is not set (at least 32 characters).');
  const iat = Math.floor(now / 1000);
  const body = Buffer.from(JSON.stringify({ ...claims, iat, exp: iat + PASS_SECONDS, nonce: randomBytes(16).toString('hex') })).toString('base64url');
  return `${body}.${mac(secret, body)}`;
}

// Passes already used (nonce -> expiry), so a pass can't be replayed
const used = new Map<string, number>();

/** Checks a pass for this app. Returns the claims, or the reason it was refused. */
export function readPass(pass: string, app: SsoApp, secret = ssoSecret(), now = Date.now()): SsoClaims | string {
  if (secret.length < 32) return 'Single sign-in is not set up on this site.';
  const [body, sig] = String(pass ?? '').split('.');
  if (!body || !sig) return 'That sign-in link is not valid.';
  const want = Buffer.from(mac(secret, body));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return 'That sign-in link is not valid.';
  let c: SsoClaims;
  try {
    c = JSON.parse(Buffer.from(body, 'base64url').toString());
  } catch {
    return 'That sign-in link is not valid.';
  }
  const secs = Math.floor(now / 1000);
  for (const [n, exp] of used) if (exp < secs) used.delete(n);
  if (c.app !== app) return 'That sign-in link is for a different app.';
  if (typeof c.exp !== 'number' || c.exp < secs || c.iat > secs + 30) return 'That sign-in link has expired. Open the app again from the hub.';
  if (typeof c.nonce !== 'string' || used.has(c.nonce)) return 'That sign-in link has already been used. Open the app again from the hub.';
  if (typeof c.email !== 'string' || !c.email.includes('@')) return 'That sign-in link is not valid.';
  used.set(c.nonce, c.exp);
  return c;
}

/** A path on the same site to go to after signing in ("/oauth/authorize?…"), or "/" if it isn't one */
export const safeNext = (v: unknown) => {
  const s = typeof v === 'string' ? v : '';
  return s.length <= 4000 && s.startsWith('/') && !s.startsWith('//') && !s.includes('\\') && !/[\r\n]/.test(s) ? s : '/';
};
