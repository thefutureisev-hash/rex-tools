import { createHash, randomBytes } from 'node:crypto';
import type { Request, Response } from 'express';
import {
  cleanCounts, dayKey, defaultPlan, isDay, prettyName,
  type LeadGenLog, type LeadGenPlan,
} from '../shared/leadgen';
import { readPrivateJson, writePrivateJson } from './storage';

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

async function tokens() {
  return (await readPrivateJson<Record<string, TokenRecord>>(TOKENS)) ?? {};
}

async function connection(uid: string) {
  const mine = Object.values(await tokens()).find((t) => t.uid === uid);
  return mine ? { connected: true, createdAt: mine.createdAt, lastUsedAt: mine.lastUsedAt ?? null } : { connected: false };
}

export async function getLeadGen(req: Request, res: Response) {
  const uid = req.user!.id;
  const [plan, log, conn] = await Promise.all([loadPlan(uid), loadLog(uid), connection(uid)]);
  res.json({ plan, log, connection: conn });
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
    const known = new Set(plan.metrics.map((m) => m.id));
    const fresh = [...new Set(days.flatMap((d) => Object.keys(d.metrics)))].filter((m) => !known.has(m));
    if (fresh.length) {
      plan.metrics.push(...fresh.map((id) => ({ id, name: prettyName(id), targets: {} })));
      await writePrivateJson(planFile(uid), plan);
    }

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
