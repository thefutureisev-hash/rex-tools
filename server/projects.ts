import { randomUUID } from 'node:crypto';
import express, { type Request, type Response } from 'express';
import * as z from 'zod';
import { buildProjects, CRITERIA, type Entry, type MondayRecord, type MondayState, type ProjectDetail, type ProjectSummary } from '../shared/projects';
import { HttpError } from './compliance';
import { mondayToken, readMonday } from './monday';
import { readPrivateJson, writePrivateJson } from './storage';

/**
 * The Projects app's data: a copy of the Monday boards (refreshed when it is over five minutes old)
 * and our own entries with agents' reviews. All of it is client data, so it lives in PRICE_DATA_DIR.
 */
export const projects = express.Router();

const ENTRIES = 'pipeline/entries.json';
const MONDAY = 'pipeline/monday.json';
const STALE_MS = 5 * 60_000;

// ---------- Monday ----------

interface Copy { syncedAt: string; records: MondayRecord[] }
let running: Promise<void> | null = null;
let failure: { at: number; message: string } | null = null;

function sync(): Promise<void> {
  running ??= readMonday()
    .then(async (records) => { await writePrivateJson(MONDAY, { syncedAt: new Date().toISOString(), records } satisfies Copy); failure = null; })
    .catch((e) => { failure = { at: Date.now(), message: (e as Error).message }; })
    .finally(() => { running = null; });
  return running;
}

/** The Monday copy; when Monday can't be reached, the last good copy and why */
async function monday(force = false): Promise<{ records: MondayRecord[]; state: MondayState }> {
  const configured = !!mondayToken();
  let copy = await readPrivateJson<Copy>(MONDAY);
  const old = !copy || Date.now() - Date.parse(copy.syncedAt) > STALE_MS;
  const justFailed = !!failure && Date.now() - failure.at < 60_000;
  if (configured && (force || (old && !justFailed))) {
    await sync();
    copy = await readPrivateJson<Copy>(MONDAY);
  }
  return { records: copy?.records ?? [], state: { configured, syncedAt: copy?.syncedAt ?? null, error: configured ? failure?.message ?? null : null } };
}

// ---------- our own entries ----------

const loadEntries = async () => (await readPrivateJson<Entry[]>(ENTRIES)) ?? [];
// One change at a time, so two reviews saved together can't lose each other
let queue: Promise<unknown> = Promise.resolve();
function change<T>(f: (entries: Entry[]) => T): Promise<T> {
  const run = queue.then(async () => {
    const entries = await loadEntries();
    const out = f(entries);
    await writePrivateJson(ENTRIES, entries);
    return out;
  });
  queue = run.catch(() => undefined);
  return run;
}

// ---------- used by the page and by agents ----------

export async function allProjects(force = false): Promise<{ projects: ProjectDetail[]; monday: MondayState }> {
  const [m, entries] = await Promise.all([monday(force), loadEntries()]);
  return { projects: buildProjects(m.records, entries), monday: m.state };
}
export const brief = ({ reviews: _reviews, ...p }: ProjectDetail): ProjectSummary => p;

const matches = (p: ProjectDetail, id: string) => p.id === id || p.mondayIds.includes(id);

export async function oneProject(id: string): Promise<ProjectDetail> {
  const { projects: list } = await allProjects();
  const p = list.find((x) => matches(x, id));
  if (p) return p;
  // An enquiry added to Monday since: its old address here still opens it
  const linked = (await loadEntries()).find((e) => e.id === id)?.mondayItemId;
  const now = linked && list.find((x) => matches(x, linked));
  if (!now) throw new HttpError(404, 'That project was not found.');
  return now;
}

const line = (max = 300) => z.string().trim().max(max);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD');
const findings = z.array(z.object({ text: line(1000).min(1), source: line(300).optional() })).max(60).default([]);
const lines = z.array(line(1000).min(1)).max(60).default([]);
const criterion = z.object({ score: z.number().int().min(0).max(5), reason: line(500).min(1) });

export const enquiryShape = {
  projectId: line(60).optional().describe('The id from find_projects, when the enquiry is already there (on Monday or saved before). Leave out for a new one'),
  title: line(200).min(1).describe('Short name for the job, e.g. the client or site'),
  client: line(200).default(''),
  address: line(400).default(''),
  type: line(80).default('').describe('e.g. "Commercial Solar/Battery", "Residential EV"'),
  received: date.optional().describe('Date the enquiry arrived, YYYY-MM-DD'),
  deadline: date.optional().describe("The client's deadline, only if they gave one"),
  sourceRef: line(400).optional().describe("The email's message id or address. The same one twice updates the same enquiry"),
};
export const reviewShape = {
  recommendation: z.enum(['bid', 'budget', 'decline', 'need-info']),
  score: z.number().min(0).max(100).optional().describe('Weighted score out of 100. Leave out if a hard stop decided it'),
  scores: z.object(Object.fromEntries(CRITERIA.map((c) => [c, criterion.optional()])) as Record<typeof CRITERIA[number], z.ZodOptional<typeof criterion>>).optional(),
  summary: line(2000).min(1).describe('Why, in one or two sentences'),
  scope: findings, quantities: findings.describe('Say stated, measured from drawing, or assumed'), gaps: findings, risks: findings, keyDates: findings,
  questions: lines.describe('Questions for the client'), notRead: lines.describe('Files or links that could not be opened'), assumptions: lines,
  reply: z.object({
    to: line(300).optional(), subject: line(300).optional(), text: z.string().trim().min(1).max(10_000),
    savedInDrafts: z.boolean().default(false).describe('True only if it really is saved in Outlook Drafts'),
  }).optional().describe('The reply proposed for approval'),
};
const reviewSchema = z.object({ ...enquiryShape, ...reviewShape });
export type ReviewInput = z.input<typeof reviewSchema>;

export async function saveReview(input: ReviewInput, by: string): Promise<{ projectId: string; reviewId: string; created: boolean }> {
  const { projectId, title, client, address, type, received, deadline, sourceRef, ...body } = reviewSchema.parse(input);
  const target = projectId ? await oneProject(projectId) : null;
  return change((entries) => {
    let entry = target
      ? entries.find((e) => e.id === target.id || (e.mondayItemId && target.mondayIds.includes(e.mondayItemId)))
      : sourceRef ? entries.find((e) => e.sourceRef === sourceRef) : undefined;
    const created = !entry && !target;
    if (!entry) {
      entry = {
        id: randomUUID(), createdAt: new Date().toISOString(), createdBy: by, title, client, address, type, reviews: [],
        ...(target ? { mondayItemId: target.mondayIds[0] } : {}),
      };
      entries.push(entry);
    }
    Object.assign(entry, {
      title, client: client || entry.client, address: address || entry.address, type: type || entry.type,
      received: received ?? entry.received, deadline: deadline ?? entry.deadline, sourceRef: sourceRef ?? entry.sourceRef,
    });
    const review = { id: randomUUID(), at: new Date().toISOString(), by, ...body };
    entry.reviews.push(review);
    return { projectId: entry.mondayItemId ?? entry.id, reviewId: review.id, created };
  });
}

// ---------- the page's API ----------

const send = (res: Response, fn: () => Promise<unknown>) => fn().then((r) => res.json(r)).catch((e) => {
  if (e instanceof HttpError) res.status(e.status).json({ error: e.message });
  else {
    console.error(e);
    res.status(500).json({ error: 'Something went wrong. Try again.' });
  }
});

projects.get('/api/pipeline', (req: Request, res) => send(res, async () => {
  const r = await allProjects(req.query.refresh === '1');
  return { projects: r.projects.map(brief), monday: r.monday };
}));
projects.get('/api/pipeline/:id', (req, res) => send(res, () => oneProject(String(req.params.id))));

/** Says which Monday item an enquiry saved here is, so it stops showing twice */
projects.post('/api/pipeline/:id/link', (req, res) => send(res, async () => {
  const { projects: list } = await allProjects();
  const target = list.find((p) => p.mondayIds.length && matches(p, String(req.body?.mondayId ?? '')));
  if (!target) throw new HttpError(400, 'Choose a project that is on Monday.');
  const own = list.find((p) => p.id === String(req.params.id) && !p.mondayIds.length);
  if (!own) throw new HttpError(404, 'That enquiry was not found, or is already on Monday.');
  await change((entries) => { entries.find((e) => e.id === own.id)!.mondayItemId = target.mondayIds[0]; });
  return oneProject(target.id);
}));
