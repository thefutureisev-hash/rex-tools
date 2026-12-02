import { createHash, randomBytes } from 'node:crypto';
import type { Request, Response } from 'express';
import {
  cleanCounts, dayKey, defaultPlan, isDay, prettyName,
  type LeadGenLog, type LeadGenPlan,
} from '../shared/leadgen';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { computeMonday, MONDAY_METRICS, readAllBoards, whoAmI, type PipelineLine, type Seen } from './monday';
import { PRIVATE_DIR, readPrivateJson, writePrivateJson } from './storage';

/**
 * Lead generation tracker, one plan (tasks, targets, places, ideas) and one
 * numbers log per user in PRIVATE_DIR/leadgen. The outreach app pushes its
 * daily numbers to /api/leadgen/ingest with a token made on the Setup page;
 * only a hash of the token is stored.
 */

const planFile = (uid: string) => `leadgen/${uid}.plan.json`;
const logFile = (uid: string) => `leadgen/${uid}.log.json`;
const TOKENS = 'leadgen/tokens.json';
interface TokenRecord { uid: string; createdAt: string; lastUsedAt?: string }

// One write at a time, so the outreach app and the browser never overwrite each other
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn);
  queue = run.catch(() => {});
  return run;
}

const safeUid = (uid: string) => uid.replace(/[^a-zA-Z0-9-]/g, '');
const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');

export async function loadPlan(uid: string): Promise<LeadGenPlan> {
  return (await readPrivateJson<LeadGenPlan>(planFile(safeUid(uid)))) ?? defaultPlan();
}
export async function loadLog(uid: string): Promise<LeadGenLog> {
  return (await readPrivateJson<LeadGenLog>(logFile(safeUid(uid)))) ?? { days: {} };
}

const mondayFile = (uid: string) => `leadgen/${uid}.monday.json`;
interface MondayLink {
  token: string;
  account: string;
  connectedAt: string;
  lastSyncAt?: string;
  lastError?: string | null;
  seen: Seen;
  pipeline?: PipelineLine[];
}
const loadMonday = (uid: string) => readPrivateJson<MondayLink>(mondayFile(safeUid(uid)));
const mondayStatus = (m: MondayLink | null) => (m?.token
  ? { connected: true, account: m.account, lastSyncAt: m.lastSyncAt ?? null, lastError: m.lastError ?? null, pipeline: m.pipeline ?? [] }
  : { connected: false });

/** Add any metric the log has that the plan doesn't, so it shows in the tracker */
function addMissingMetrics(plan: LeadGenPlan, ids: string[]) {
  const known = new Set(plan.metrics.map((m) => m.id));
  const fresh = [...new Set(ids)].filter((id) => !known.has(id));
  plan.metrics.push(...fresh.map((id) => ({ id, name: MONDAY_METRICS[id] ?? prettyName(id), targets: {} })));
  return fresh;
}

/**
 * Read the monday.com boards and replace the "monday" numbers in the log with what
 * they show now. Errors are kept on the link (and thrown) rather than losing the
 * numbers from the last good sync.
 */
const syncing = new Map<string, Promise<void>>();
export function syncMonday(rawUid: string): Promise<void> {
  const uid = safeUid(rawUid);
  const running = syncing.get(uid);
  if (running) return running;
  const run = (async () => {
    const link = await loadMonday(uid);
    if (!link?.token) throw new Error('monday.com is not connected.');
    const today = dayKey();
    let result: ReturnType<typeof computeMonday>;
    const seen = { ...link.seen };
    try {
      result = computeMonday(await readAllBoards(link.token), seen, today);
    } catch (e) {
      await serial(async () => {
        const l = await loadMonday(uid);
        if (l) await writePrivateJson(mondayFile(uid), { ...l, lastError: (e as Error).message });
      });
      throw e;
    }
    await serial(async () => {
      const log = await loadLog(uid);
      for (const d of Object.values(log.days)) delete d.monday;
      for (const [date, counts] of Object.entries(result.days)) (log.days[date] ??= {}).monday = counts;
      await writePrivateJson(logFile(uid), log);
      const plan = await loadPlan(uid);
      if (addMissingMetrics(plan, Object.values(result.days).flatMap((d) => Object.keys(d))).length) await writePrivateJson(planFile(uid), plan);
      const l = await loadMonday(uid);
      if (l) await writePrivateJson(mondayFile(uid), { ...l, seen, pipeline: result.pipeline, lastSyncAt: new Date().toISOString(), lastError: null });
    });
  })().finally(() => syncing.delete(uid));
  syncing.set(uid, run);
  return run;
}

const STALE_MS = 30 * 60_000;
const isStale = (m: MondayLink) => !m.lastSyncAt || Date.now() - Date.parse(m.lastSyncAt) > STALE_MS;

/** Keep everyone's monday.com numbers fresh (called hourly by the server) */
export async function syncAllMonday() {
  let names: string[] = [];
  try { names = await readdir(path.join(PRIVATE_DIR, 'leadgen')); } catch { return; }
  for (const n of names.filter((x) => x.endsWith('.monday.json'))) {
    if (!(await readPrivateJson<MondayLink>(`leadgen/${n}`))?.token) continue;
    await syncMonday(n.replace(/\.monday\.json$/, '')).catch((e) => console.warn(`monday.com sync failed: ${(e as Error).message}`));
  }
}

export async function connectMonday(req: Request, res: Response) {
  const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
  if (token.length < 20) {
    res.status(400).json({ error: 'Paste the API token from monday.com (your avatar → Developers → API token).' });
    return;
  }
  let account: string;
  try {
    account = await whoAmI(token);
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
    return;
  }
  const uid = safeUid(req.user!.id);
  const old = await loadMonday(uid);
  // Keep what earlier syncs saw, so reconnecting doesn't recount anything
  await serial(() => writePrivateJson(mondayFile(uid), { token, account, connectedAt: new Date().toISOString(), seen: old?.seen ?? {}, pipeline: old?.pipeline }));
  try { await syncMonday(uid); } catch { /* the error is shown with the status */ }
  res.json(await leadGenPayload(uid));
}

export async function disconnectMonday(req: Request, res: Response) {
  const uid = safeUid(req.user!.id);
  await serial(async () => {
    const l = await loadMonday(uid);
    // Forget the token but keep what was seen, in case it's connected again
    if (l) await writePrivateJson(mondayFile(uid), { seen: l.seen });
    const log = await loadLog(uid);
    for (const d of Object.values(log.days)) delete d.monday;
    await writePrivateJson(logFile(uid), log);
  });
  res.json(await leadGenPayload(uid));
}

export async function syncMondayNow(req: Request, res: Response) {
  const uid = safeUid(req.user!.id);
  try {
    await syncMonday(uid);
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
    return;
  }
  res.json(await leadGenPayload(uid));
}

async function leadGenPayload(uid: string) {
  const [plan, log, conn, monday] = await Promise.all([loadPlan(uid), loadLog(uid), connection(uid), loadMonday(uid)]);
  return { plan, log, connection: conn, monday: mondayStatus(monday) };
}

async function tokens() {
  return (await readPrivateJson<Record<string, TokenRecord>>(TOKENS)) ?? {};
}

async function connection(uid: string) {
  const mine = Object.values(await tokens()).find((t) => t.uid === uid);
  return mine ? { connected: true, createdAt: mine.createdAt, lastUsedAt: mine.lastUsedAt ?? null } : { connected: false };
}

export async function getLeadGen(req: Request, res: Response) {
  const uid = safeUid(req.user!.id);
  // Fresh numbers in the background if the last sync was a while ago; the page asks again shortly
  const m = await loadMonday(uid);
  if (m?.token && isStale(m) && !m.lastError) syncMonday(uid).catch(() => {});
  res.json(await leadGenPayload(uid));
}

const isPlan = (p: unknown): p is LeadGenPlan => {
  const x = p as LeadGenPlan;
  return !!x && Array.isArray(x.metrics) && Array.isArray(x.tasks) && Array.isArray(x.places) && Array.isArray(x.ideas)
    && x.metrics.every((m) => typeof m?.id === 'string' && typeof m.name === 'string' && typeof m.targets === 'object');
};

export async function savePlan(req: Request, res: Response) {
  const plan = req.body?.plan;
  if (!isPlan(plan)) {
    res.status(400).json({ error: 'That plan could not be read.' });
    return;
  }
  const uid = safeUid(req.user!.id);
  await serial(() => writePrivateJson(planFile(uid), { metrics: plan.metrics, tasks: plan.tasks, places: plan.places, ideas: plan.ideas }));
  res.json({ ok: true });
}

/** Hand-typed numbers for one day (replacing that day's hand-typed numbers) */
export async function saveDay(req: Request, res: Response) {
  const date = String(req.params.date);
  if (!isDay(date)) {
    res.status(400).json({ error: 'Not a valid date.' });
    return;
  }
  const values = cleanCounts(req.body?.values);
  const uid = safeUid(req.user!.id);
  const log = await serial(async () => {
    const l = await loadLog(uid);
    l.days[date] = { ...l.days[date], manual: values };
    await writePrivateJson(logFile(uid), l);
    return l;
  });
  res.json({ log });
}

export async function createToken(req: Request, res: Response) {
  const uid = req.user!.id;
  const token = `rexlg_${randomBytes(24).toString('base64url')}`;
  await serial(async () => {
    const all = await tokens();
    for (const [h, t] of Object.entries(all)) if (t.uid === uid) delete all[h];
    all[hashToken(token)] = { uid, createdAt: new Date().toISOString() };
    await writePrivateJson(TOKENS, all);
  });
  res.json({ token });
}

export async function deleteToken(req: Request, res: Response) {
  const uid = req.user!.id;
  await serial(async () => {
    const all = await tokens();
    for (const [h, t] of Object.entries(all)) if (t.uid === uid) delete all[h];
    await writePrivateJson(TOKENS, all);
  });
  res.json({ ok: true });
}

/**
 * Numbers from the outreach app. Send
 *   Authorization: Bearer <token>
 *   { "date": "2026-12-02", "metrics": { "emails_sent": 48, "replies": 3 }, "mode": "set" }
 * or { "days": [ { "date": …, "metrics": … }, … ] } for several days at once.
 * "set" (the default) replaces that day's outreach count for each metric sent, so
 * sending running totals during the day is safe; "add" adds to it. Metrics the
 * tracker doesn't know yet are added to the plan (without targets).
 */
export async function ingest(req: Request, res: Response) {
  const auth = String(req.headers.authorization ?? '');
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : String(req.headers['x-api-key'] ?? '');
  const record = token ? (await tokens())[hashToken(token)] : undefined;
  if (!record) {
    res.status(401).json({ error: 'Missing or unknown token. Make one on the Lead Gen → Setup page.' });
    return;
  }
  const body = req.body ?? {};
  const mode = body.mode === 'add' ? 'add' : 'set';
  const entries: unknown[] = Array.isArray(body.days) ? body.days.slice(0, 400) : [body];
  const days: { date: string; metrics: Record<string, number> }[] = [];
  for (const e of entries) {
    const x = (e ?? {}) as { date?: unknown; metrics?: unknown };
    const date = x.date === undefined ? dayKey() : x.date;
    if (!isDay(date)) {
      res.status(400).json({ error: `"${String(date)}" is not a date (use YYYY-MM-DD).` });
      return;
    }
    const metrics = cleanCounts(x.metrics);
    if (Object.keys(metrics).length) days.push({ date, metrics });
  }
  if (!days.length) {
    res.status(400).json({ error: 'Nothing to save: send { "date": "YYYY-MM-DD", "metrics": { "emails_sent": 40 } }.' });
    return;
  }
  const uid = safeUid(record.uid);
  const added = await serial(async () => {
    const log = await loadLog(uid);
    for (const { date, metrics } of days) {
      const day = (log.days[date] ??= {});
      const out = (day.outreach ??= {});
      for (const [m, n] of Object.entries(metrics)) out[m] = mode === 'add' ? (out[m] ?? 0) + n : n;
    }
    await writePrivateJson(logFile(uid), log);

    // Show new metrics in the tracker
    const plan = await loadPlan(uid);
    const fresh = addMissingMetrics(plan, days.flatMap((d) => Object.keys(d.metrics)));
    if (fresh.length) await writePrivateJson(planFile(uid), plan);

    const all = await tokens();
    const h = hashToken(token);
    if (all[h]) {
      all[h].lastUsedAt = new Date().toISOString();
      await writePrivateJson(TOKENS, all);
    }
    return fresh;
  });
  res.json({ ok: true, days: days.length, newMetrics: added });
}
