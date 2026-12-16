import { randomBytes } from 'node:crypto';
import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import type { Request, Response } from 'express';
import { signValue } from './auth';
import type { SavedImages, SavedQuote } from './quotes';
import { buildCostingSheet } from './costingSheet';
import { buildSavedQuotePdf, priceSavedQuote } from './quotePdfs';
import { PRIVATE_DIR, readPrivateFile, readPrivateJson, writePrivateFile, writePrivateJson } from './storage';

/**
 * Backup of quote documents to Google Drive.
 *
 * An admin connects a Google account once (OAuth, drive.file scope: the app only
 * ever sees the files it creates). Each PDF generated in the app is kept on the
 * server and copied to Drive in "REX Quotes/<project name – address>", with a
 * Google Sheet of the costing (costs, margin, profit) beside it. "Back up all"
 * does every saved quote, rebuilding PDFs made before the backup existed.
 *
 * The client ID can be in GOOGLE_CLIENT_ID or the private drive/config.json;
 * the client secret only ever comes from GOOGLE_CLIENT_SECRET.
 */

const STATE = 'drive/state.json';
const CONFIG = 'drive/config.json';
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const ROOT_NAME = 'REX Quotes';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

const SHEET_MIME = 'application/vnd.google-apps.spreadsheet';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
/** The type and year folders of the first layout */
const OLD_TYPE_FOLDERS = ['Developer solar', 'Residential solar', 'Commercial solar', 'EV charging', 'Commercial EV charging', 'Heat pumps', 'Other'];

interface DriveState {
  refreshToken: string;
  email: string;
  connectedBy: string;
  connectedAt: string;
  /** Folder ids by path ("" is REX Quotes itself) */
  folders: Record<string, string>;
  /** Drive file ids by quote id, then file name (a new name, e.g. a new date, is a new file) */
  files: Record<string, Record<string, string>>;
  /** Each quote's project folder name, fixed the first time so later renames don't split a project */
  projects?: Record<string, string>;
  /** 2: one folder per project directly in REX Quotes (1 had type and year folders) */
  layout?: number;
  lastBackupAt?: string;
  lastError?: { at: string; message: string };
}

interface Job { running: boolean; done: number; total: number; failed: number; startedAt: string; finishedAt?: string; message?: string }
let job: Job | null = null;

async function credentials() {
  const cfg = await readPrivateJson<{ clientId?: string }>(CONFIG);
  const clientId = process.env.GOOGLE_CLIENT_ID || cfg?.clientId || '';
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET || '';
  return { clientId, clientSecret, ready: !!clientId && !!clientSecret };
}

const redirectUri = (req: Request) => `${req.protocol}://${req.get('host')}/api/google/callback`;
const readState = () => readPrivateJson<DriveState>(STATE);
const saveState = (s: DriveState) => writePrivateJson(STATE, s);

// ---------- Google API calls ----------

let token: { value: string; expires: number; refresh: string } | null = null;

async function accessToken(s: DriveState): Promise<string> {
  if (token && token.refresh === s.refreshToken && token.expires > Date.now() + 60_000) return token.value;
  const { clientId, clientSecret } = await credentials();
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: s.refreshToken, grant_type: 'refresh_token' }),
  });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) {
    throw new Error(b.error === 'invalid_grant'
      ? 'Google no longer accepts the connection: connect Google Drive again on Team & data.'
      : `Google sign-in failed (${b.error ?? r.status}).`);
  }
  token = { value: b.access_token, expires: Date.now() + (b.expires_in ?? 3600) * 1000, refresh: s.refreshToken };
  return token.value;
}

async function google<T>(s: DriveState, url: string, init: RequestInit = {}): Promise<T> {
  const r = await fetch(url, { ...init, headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${await accessToken(s)}` } });
  const b = await r.json().catch(() => null);
  if (!r.ok) throw Object.assign(new Error(`Google Drive: ${b?.error?.message ?? r.status}`), { status: r.status });
  return b as T;
}

const q = (v: string) => v.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

/** Finds or creates a folder by path under REX Quotes, remembering its id */
/** A folder is still there: not in the bin, and in the right place (checked on every upload, it's quick) */
async function stillThere(s: DriveState, id: string, parent: string): Promise<boolean> {
  try {
    const f = await google<{ trashed?: boolean; parents?: string[] }>(s, `https://www.googleapis.com/drive/v3/files/${id}?fields=trashed,parents`);
    return !f.trashed && (parent === 'root' || !!f.parents?.includes(parent));
  } catch (e) {
    if ((e as { status?: number }).status === 404) return false;
    throw e;
  }
}

async function folder(s: DriveState, parts: string[]): Promise<string> {
  const key = parts.join('/');
  const parent = parts.length ? await folder(s, parts.slice(0, -1)) : 'root';
  // A folder someone binned or deleted in Drive is made again
  if (s.folders[key] && await stillThere(s, s.folders[key], parent)) return s.folders[key];
  delete s.folders[key];
  const name = parts.length ? parts[parts.length - 1] : ROOT_NAME;
  const found = await google<{ files: { id: string }[] }>(s, `https://www.googleapis.com/drive/v3/files?${new URLSearchParams({
    q: `name = '${q(name)}' and mimeType = '${FOLDER_MIME}' and '${parent}' in parents and trashed = false`, fields: 'files(id)', spaces: 'drive',
  })}`);
  const id = found.files[0]?.id ?? (await google<{ id: string }>(s, 'https://www.googleapis.com/drive/v3/files?fields=id', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parent] }),
  })).id;
  s.folders[key] = id;
  return id;
}

/** Uploads a file, replacing the earlier copy of the same quote and name; convertTo makes it a Google file (e.g. a Sheet) */
async function upload(s: DriveState, quoteId: string, parts: string[], name: string, mime: string, data: Uint8Array, convertTo?: string) {
  const parent = await folder(s, parts);
  const known = s.files[quoteId]?.[name];
  // Replace the earlier copy only while it is still in its folder (not binned along with it)
  let current = false;
  if (known) {
    try {
      const f = await google<{ trashed?: boolean; parents?: string[] }>(s, `https://www.googleapis.com/drive/v3/files/${known}?fields=trashed,parents`);
      current = !f.trashed && !!f.parents?.includes(parent);
    } catch (e) {
      if ((e as { status?: number }).status !== 404) throw e;
    }
  }
  if (known && current) {
    try {
      await google(s, `https://www.googleapis.com/upload/drive/v3/files/${known}?uploadType=media&fields=id`, {
        method: 'PATCH', headers: { 'Content-Type': mime }, body: data as BodyInit,
      });
      return;
    } catch (e) {
      // Deleted in Drive: upload it again. A Google Sheet that won't take the new version is replaced.
      if ((e as { status?: number }).status !== 404 && !convertTo) throw e;
      if (convertTo) await bin(s, known);
    }
  }
  const boundary = `rex${randomBytes(12).toString('hex')}`;
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, parents: [parent], ...(convertTo ? { mimeType: convertTo } : {}) })}\r\n--${boundary}\r\nContent-Type: ${mime}\r\n\r\n`),
    Buffer.from(data),
    Buffer.from(`\r\n--${boundary}--`),
  ]);
  const made = await google<{ id: string }>(s, 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', {
    method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body,
  });
  (s.files[quoteId] ??= {})[name] = made.id;
}

// ---------- backing up a quote ----------

const safe = (v: string) => v.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);

/** "Project name – address" from the quote (just one of them when the other is missing or the same) */
export function projectFolderName(qt: Pick<SavedQuote, 'kind' | 'title' | 'client' | 'input'>): string {
  const i = (qt.input ?? {}) as Record<string, Record<string, string> | undefined>;
  const [name, address] = qt.kind === 'developer' || qt.kind === 'commercial'
    ? [i.project?.siteName || i.project?.clientName, i.project?.siteAddress]
    : qt.kind === 'ev-commercial'
      ? [i.client?.company || i.client?.contact, i.client?.address]
      : [i.client?.name, i.client?.address];
  const n = (name ?? '').trim();
  const a = (address ?? '').trim();
  const both = n && a && !a.toLowerCase().includes(n.toLowerCase()) ? `${n} – ${a}` : a || n;
  return safe(both || qt.title || qt.client || 'Untitled project');
}

const projectFor = (s: DriveState, qt: SavedQuote) => ((s.projects ??= {})[qt.id] ??= projectFolderName(qt));

async function bin(s: DriveState, id: string) {
  try {
    await google(s, `https://www.googleapis.com/drive/v3/files/${id}?fields=id`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }),
    });
  } catch (e) {
    if ((e as { status?: number }).status !== 404) throw e;
  }
}

/** A quote's PDF, and its costing sheet, to its project folder */
async function backUp(s: DriveState, qt: SavedQuote, pdf: { name: string; data: Uint8Array }, sheet?: Uint8Array | null) {
  const project = projectFor(s, qt);
  await upload(s, qt.id, [project], safe(pdf.name.replace(/\.pdf$/i, '')) + '.pdf', 'application/pdf', pdf.data);
  if (sheet) await upload(s, qt.id, [project], `${project} – Costing`, XLSX_MIME, sheet, SHEET_MIME);
}

/** The costing sheet for a quote (null if it can't be priced here; a failure never stops the PDF) */
async function costingSheet(qt: SavedQuote): Promise<Uint8Array | null> {
  try {
    const priced = await priceSavedQuote(qt);
    return priced ? await buildCostingSheet(qt, priced) : null;
  } catch (e) {
    console.error(`Costing sheet for ${qt.id} failed: ${(e as Error).message}`);
    return null;
  }
}

/** From the first layout (type and year folders, details files): those folders go to Drive's bin and everything is put in project folders */
async function moveToProjectLayout(s: DriveState) {
  if (s.layout === 2) return;
  for (const name of OLD_TYPE_FOLDERS) if (s.folders[name]) await bin(s, s.folders[name]);
  s.folders = s.folders[''] ? { '': s.folders[''] } : {};
  s.files = {};
  s.layout = 2;
}

const pdfFile = (id: string) => `quotes/${id}.pdf`;
const pdfMeta = (id: string) => `quotes/${id}.pdf.json`;

/** Serialises Drive work, so two saves never create the same folder twice */
let queue: Promise<unknown> = Promise.resolve();
const serial = <T>(fn: () => Promise<T>): Promise<T> => {
  const p = queue.then(fn, fn);
  queue = p.catch(() => {});
  return p;
};

async function withState<T>(fn: (s: DriveState) => Promise<T>): Promise<T | null> {
  return serial(async () => {
    const s = await readState();
    if (!s || !(await credentials()).ready) return null;
    try {
      const r = await fn(s);
      s.lastBackupAt = new Date().toISOString();
      delete s.lastError;
      await saveState(s);
      return r;
    } catch (e) {
      s.lastError = { at: new Date().toISOString(), message: (e as Error).message };
      await saveState(s);
      throw e;
    }
  });
}

// ---------- routes ----------

/** PUT /api/quotes/:id/pdf: the PDF just generated (raw body, ?name=file name). Kept on the server and copied to Drive. */
export async function receivePdf(req: Request, res: Response) {
  const id = String(req.params.id);
  const body = req.body as Buffer;
  if (!/^[a-z0-9-]{6,40}$/i.test(id) || !Buffer.isBuffer(body) || body.subarray(0, 5).toString() !== '%PDF-') {
    res.status(400).json({ error: 'Invalid PDF.' });
    return;
  }
  const qt = await readPrivateJson<SavedQuote>(`quotes/${id}.json`);
  if (!qt) {
    res.status(404).json({ error: 'Save the quote first.' });
    return;
  }
  const name = String(req.query.name ?? '').slice(0, 200) || `${qt.title}.pdf`;
  await writePrivateFile(pdfFile(id), body);
  await writePrivateJson(pdfMeta(id), { name, at: new Date().toISOString() });
  try {
    const sheet = await costingSheet(qt);
    const done = await withState(async (s) => { await moveToProjectLayout(s); await backUp(s, qt, { name, data: body }, sheet); });
    res.json({ kept: true, drive: done === null ? 'not-connected' : 'backed-up' });
  } catch (e) {
    // The PDF is still kept on the server; "Back up all" retries it
    res.json({ kept: true, drive: 'failed', error: (e as Error).message });
  }
}

export async function driveStatus(_req: Request, res: Response) {
  const [c, s] = await Promise.all([credentials(), readState()]);
  res.json({
    configured: c.ready,
    missing: [!c.clientId && 'GOOGLE_CLIENT_ID', !c.clientSecret && 'GOOGLE_CLIENT_SECRET'].filter(Boolean),
    connected: !!s,
    email: s?.email ?? null,
    connectedBy: s?.connectedBy ?? null,
    connectedAt: s?.connectedAt ?? null,
    folderId: s?.folders[''] ?? null,
    lastBackupAt: s?.lastBackupAt ?? null,
    lastError: s?.lastError ?? null,
    backedUpQuotes: s ? Object.keys(s.files).length : 0,
    job,
  });
}

const STATE_COOKIE = 'rex_drive_state';

export async function driveConnect(req: Request, res: Response) {
  const { clientId, ready } = await credentials();
  if (!ready) {
    res.status(400).send('Google Drive is not set up on the server yet (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET).');
    return;
  }
  const nonce = randomBytes(18).toString('base64url');
  res.cookie(STATE_COOKIE, signValue(nonce), { httpOnly: true, sameSite: 'lax', secure: req.secure, path: '/api/google', maxAge: 15 * 60_000 });
  res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
    client_id: clientId, redirect_uri: redirectUri(req), response_type: 'code', scope: `${SCOPE} openid email`,
    access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', state: nonce,
  })}`);
}

const back = (res: Response, result: string) => res.redirect(`/?drive=${encodeURIComponent(result)}`);

export async function driveCallback(req: Request, res: Response) {
  const nonce = String(req.query.state ?? '');
  const cookie = String(req.headers.cookie ?? '').split(/;\s*/).find((c) => c.startsWith(`${STATE_COOKIE}=`))?.slice(STATE_COOKIE.length + 1);
  res.clearCookie(STATE_COOKIE, { path: '/api/google' });
  if (!nonce || !cookie || decodeURIComponent(cookie) !== signValue(nonce)) {
    back(res, 'error:The sign-in link expired. Please try again.');
    return;
  }
  if (req.query.error || !req.query.code) {
    back(res, `error:${req.query.error === 'access_denied' ? 'Google access was not allowed.' : 'Google sign-in did not finish.'}`);
    return;
  }
  const { clientId, clientSecret } = await credentials();
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code: String(req.query.code), client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri(req), grant_type: 'authorization_code' }),
  });
  const b = await r.json().catch(() => ({}));
  if (!r.ok || !b.refresh_token) {
    back(res, `error:Google did not give access (${b.error_description ?? b.error ?? 'no refresh token'}).`);
    return;
  }
  if (!String(b.scope ?? '').includes(SCOPE)) {
    back(res, 'error:Tick the box to allow access to Google Drive files, then connect again.');
    return;
  }
  // The account's email, from the ID token Google just sent us directly (no need to verify its signature)
  let email = '';
  try { email = JSON.parse(Buffer.from(String(b.id_token).split('.')[1], 'base64url').toString()).email ?? ''; } catch { /* not given */ }
  const old = await readState();
  const s: DriveState = {
    refreshToken: b.refresh_token, email, connectedBy: req.user!.name || req.user!.email, connectedAt: new Date().toISOString(),
    // Same Google account: keep the folders and files already made
    folders: old?.email === email ? old.folders : {}, files: old?.email === email ? old.files : {},
    projects: old?.email === email ? old.projects : {}, layout: old?.email === email ? old.layout : 2,
  };
  token = null;
  try {
    await serial(() => folder(s, []));
  } catch (e) {
    back(res, `error:${(e as Error).message}`);
    return;
  }
  await saveState(s);
  back(res, 'connected');
}

export async function driveDisconnect(_req: Request, res: Response) {
  const s = await readState();
  if (s) {
    await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(s.refreshToken)}`, { method: 'POST' }).catch(() => {});
    await rm(path.join(PRIVATE_DIR, STATE), { force: true });
  }
  token = null;
  res.json({ ok: true });
}

/**
 * POST /api/drive/backup-all: every saved quote's PDF (the one generated in the app where it was kept,
 * otherwise rebuilt here with the quote's saved prices). AI drafts nobody has reviewed are left out.
 * Runs in the background.
 */
export async function driveBackupAll(_req: Request, res: Response) {
  if (job?.running) {
    res.json({ job });
    return;
  }
  if (!(await readState()) || !(await credentials()).ready) {
    res.status(400).json({ error: 'Connect Google Drive first.' });
    return;
  }
  let names: string[] = [];
  try { names = await readdir(path.join(PRIVATE_DIR, 'quotes')); } catch { /* none */ }
  const ids = names.filter((n) => /^[a-z0-9-]+\.json$/i.test(n) && !n.endsWith('.images.json') && !n.endsWith('.pdf.json')).map((n) => n.slice(0, -5));
  const current: Job = { running: true, done: 0, total: ids.length, failed: 0, startedAt: new Date().toISOString() };
  job = current;
  res.json({ job });
  void (async () => {
    try {
      await withState(moveToProjectLayout);
    } catch (e) {
      current.message = (e as Error).message;
    }
    for (const id of ids) {
      try {
        const qt = await readPrivateJson<SavedQuote>(`quotes/${id}.json`);
        if (qt && !(qt.aiDraft && !qt.aiDraft.reviewedAt)) {
          const meta = await readPrivateJson<{ name: string }>(pdfMeta(id));
          const kept = meta ? await readPrivateFile(pdfFile(id)) : null;
          const pdf = meta && kept
            ? { name: meta.name, data: new Uint8Array(kept) }
            : await buildSavedQuotePdf(qt, qt.hasImages ? await readPrivateJson<SavedImages>(`quotes/${id}.images.json`) : null);
          if (pdf) {
            // A quote that was never issued is marked as a draft
            if (qt.status !== 'issued' && !meta) pdf.name = pdf.name.replace(/\.pdf$/i, ' (draft).pdf');
            const sheet = await costingSheet(qt);
            await withState((s) => backUp(s, qt, pdf, sheet));
          }
        }
      } catch (e) {
        current.failed++;
        current.message = `${(await readPrivateJson<SavedQuote>(`quotes/${id}.json`))?.title ?? id}: ${(e as Error).message}`;
        // Signed out of Google: no point carrying on
        if (/connect Google Drive again/.test(current.message)) break;
      }
      current.done++;
    }
    current.running = false;
    current.finishedAt = new Date().toISOString();
  })();
}

