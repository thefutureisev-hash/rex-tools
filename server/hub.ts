import express, { type Request } from 'express';
import { findUser } from './auth';
import { makePass, safeNext, SSO_APPS, ssoSecret, type SsoApp, type SsoClaims } from './sso';

/**
 * The hub: one sign-in, then a tile for each app the person may open. Opening an app asks the hub
 * for a 60-second pass and sends the browser to that app's sign-in-with-pass page.
 */

export const hub = express.Router();

const env = (k: string, fallback: string) => (process.env[k] || fallback).replace(/\/+$/, '');
export const APPS: Record<SsoApp, { name: string; description: string; url: string; ssoPath: string }> = {
  projects: { name: 'Projects', description: 'Enquiries, reviews and live projects', url: env('HUB_PROJECTS_URL', 'https://projects.rexperts.co.uk'), ssoPath: '/sso' },
  quotes: { name: 'Quote Builder', description: 'Solar, battery, EV and heat pump quotes', url: env('HUB_QUOTES_URL', 'https://quotes.rexperts.co.uk'), ssoPath: '/sso' },
  mcs: { name: 'MCS Compliance', description: 'Job files, deadlines and company records for MCS', url: env('HUB_MCS_URL', 'https://mcs.rexperts.co.uk'), ssoPath: '/sso' },
  outreach: { name: 'Tasks and Outreach', description: 'Email outreach, warm leads, tasks and team dashboards', url: env('HUB_OUTREACH_URL', 'https://outreach.rexperts.co.uk'), ssoPath: '/sso.php' },
};

const accessLabel = (app: SsoApp, v: string) => (app === 'outreach' ? (v === 'admin' ? 'Admin' : `Team: ${v.slice(5)}`) : v === 'admin' ? 'Admin' : 'Staff');

/** The apps this person can open */
hub.get('/api/hub/apps', async (req: Request, res) => {
  const u = await findUser(req.user!.id);
  const apps = u?.apps ?? {};
  res.json({
    ready: ssoSecret().length >= 32,
    apps: SSO_APPS.map((id) => ({ id, ...APPS[id], access: apps[id] ? accessLabel(id, apps[id]!) : null })),
  });
});

/** A pass for one app; the page then opens the returned address */
hub.post('/api/hub/go/:app', async (req: Request, res) => {
  const app = String(req.params.app) as SsoApp;
  if (!SSO_APPS.includes(app)) {
    res.status(404).json({ error: 'Unknown app.' });
    return;
  }
  const u = await findUser(req.user!.id);
  const access = u?.apps?.[app];
  if (!u || !access) {
    res.status(403).json({ error: `You don't have access to ${APPS[app].name}. Ask an admin to give you access on the Team page.` });
    return;
  }
  const claims: Omit<SsoClaims, 'iat' | 'exp' | 'nonce'> = { app, email: u.email, name: u.name };
  if (app === 'outreach') claims.outreach = access === 'admin' ? { kind: 'admin' } : { kind: 'team', username: access.slice(5) };
  else claims.role = access === 'admin' ? 'admin' : 'staff';
  try {
    const pass = makePass(claims);
    const next = safeNext(req.body?.next);
    res.json({ url: `${APPS[app].url}${APPS[app].ssoPath}?t=${encodeURIComponent(pass)}${next !== '/' ? `&next=${encodeURIComponent(next)}` : ''}` });
  } catch (e) {
    res.status(503).json({ error: (e as Error).message });
  }
});
