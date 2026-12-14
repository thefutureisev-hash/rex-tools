import { randomUUID } from 'node:crypto';
import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import express, { type Request, type Response } from 'express';
import * as z from 'zod';
import {
  blankCompany, COMPANY_SECTIONS, DEFAULT_RULES, ITEM_BY_ID, newProject, projectStatus,
  type CompanyRecords, type CompanySection, type EvidenceFile, type Project,
} from '../shared/mcs';
import { requireAdmin } from './auth';
import { PRIVATE_DIR, readPrivateFile, readPrivateJson, writePrivateFile, writePrivateJson } from './storage';

/**
 * MCS compliance records: one JSON file per job in PRIVATE_DIR/projects, evidence files next to
 * it, and the company-level registers in PRIVATE_DIR/compliance. All of it is customer and
 * business data, so it stays out of git like the quotes.
 */

export const compliance = express.Router();

const who = (req: Request) => req.user!.name || req.user!.email;
const validId = (id: unknown): id is string => typeof id === 'string' && /^[a-z0-9-]{6,40}$/i.test(id);
const projectFile = (id: string) => `projects/${id}.json`;
const COMPANY = 'compliance/company.json';
const MAX_FILE = 25 * 1024 * 1024;

// One write at a time per record, so two people ticking items on the same job don't lose either change
const queues = new Map<string, Promise<unknown>>();
function locked<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const run = (queues.get(key) ?? Promise.resolve()).catch(() => {}).then(fn);
  queues.set(key, run);
  run.finally(() => { if (queues.get(key) === run) queues.delete(key); }).catch(() => {});
  return run;
}

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
const send = (res: Response, fn: () => Promise<unknown>) => fn().then((r) => res.json(r)).catch((e) => {
  if (e instanceof HttpError) res.status(e.status).json({ error: e.message });
  else if (e instanceof z.ZodError) res.status(400).json({ error: `Invalid data: ${e.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}` });
  else {
    console.error(e);
    res.status(500).json({ error: 'Something went wrong saving that.' });
  }
});

// ---------- validation ----------

const text = (max = 300) => z.string().max(max).default('');
const date = z.union([z.literal(''), z.string().regex(/^\d{4}-\d{2}-\d{2}$/)]).optional();
const num = z.number().nonnegative().max(100000).optional();

export const factsSchema = z.object({
  title: text(), client: text(), address: text(500), postcode: text(12), reference: text(80),
  quoteId: z.string().max(40).optional(),
  tech: z.array(z.enum(['pv', 'battery'])).min(1).max(2),
  customer: z.enum(['domestic', 'commercial']).default('domestic'),
  pvKwp: num, inverterKw: num, batteryKwh: num,
  phase: z.union([z.literal(1), z.literal(3)]).default(1),
  batteryLocation: z.enum(['outside', 'garage', 'utility', 'cupboard', 'loft', 'other', '']).optional(),
  dnoRoute: z.enum(['auto', 'G98', 'G99']).optional(),
  team: z.object({ surveyor: text(100).optional(), designer: text(100).optional(), installer: text(100).optional(), supervisor: text(100).optional() }).default({}),
  dates: z.object({ enquiry: date, survey: date, contractSigned: date, installStart: date, commissioned: date, handover: date }).default({}),
  notes: text(4000).optional(),
});

const itemSchema = z.object({ status: z.enum(['open', 'done', 'na']), note: text(2000).optional() });

const row = <T extends z.ZodRawShape>(shape: T) => z.array(z.object({ id: z.string().min(1).max(40), ...shape })).max(2000);
export const sectionSchemas: Record<CompanySection, z.ZodType> = {
  certification: z.object({
    scheme: z.enum(['current', 'redeveloped']), certificationBody: text(), mcsNumber: text(80), operatingScenario: text(20),
    assessmentFrequency: z.enum(['reduced', 'standard', 'enhanced', '']), nextAssessment: z.string().max(10),
    installerAgreementSigned: z.string().max(10), annualDeclarationDue: z.string().max(10), consumerCode: text(), consumerCodeRenewal: z.string().max(10),
    financialProtectionProvider: text(), competentPersonScheme: text(), competentPersonRenewal: z.string().max(10),
    publicLiabilityExpiry: z.string().max(10), employersLiabilityExpiry: z.string().max(10),
    licensee: text(), mainContact: text(), supervisorPv: text(), supervisorBattery: text(),
  }),
  staff: row({ name: text(), role: text(), started: text(10), employment: z.enum(['employee', 'subcontractor']), tech: text(), qualifications: text(1000), expires: text(10), notes: text(1000) }),
  instruments: row({ name: text(), serial: text(), calibrated: text(10), due: text(10), notes: text(1000) }),
  complaints: row({
    received: text(10), project: text(), customer: text(), nature: text(2000), justified: z.enum(['', 'yes', 'no']),
    rootCause: text(2000), action: text(2000), prevention: text(2000), closed: text(10), escalated: text(500),
  }),
  nonConformities: row({ raised: text(10), source: text(), description: text(2000), rootCause: text(2000), correction: text(2000), prevention: text(2000), due: text(10), closed: text(10) }),
  documents: row({ title: text(), version: text(40), owner: text(), reviewed: text(10), nextReview: text(10) }),
  subcontractors: row({ name: text(), trade: text(), agreement: text(10), insuranceExpiry: text(10), competence: text(1000) }),
  rules: z.object({
    mcsRegistrationDays: z.number().int().min(1).max(365), g98Days: z.number().int().min(1).max(365), g99Days: z.number().int().min(1).max(365),
    buildingRegsDays: z.number().int().min(1).max(365), coolingOffDays: z.number().int().min(14).max(365), warnDays: z.number().int().min(1).max(365),
  }),
};
/** Anyone on the team can log complaints and non-conformities; the rest of the company records are for admins */
export const STAFF_SECTIONS: CompanySection[] = ['complaints', 'nonConformities'];

// ---------- storage ----------

export async function loadProject(id: string): Promise<Project> {
  const p = validId(id) ? await readPrivateJson<Project>(projectFile(id)) : null;
  if (!p) throw new HttpError(404, 'That project was not found.');
  return p;
}

export async function loadCompany(): Promise<CompanyRecords> {
  const c = await readPrivateJson<CompanyRecords>(COMPANY);
  const blank = blankCompany(randomUUID);
  if (!c) return blank;
  // Fill in anything added since the file was written
  return { ...blank, ...c, certification: { ...blank.certification, ...c.certification }, rules: { ...DEFAULT_RULES, ...c.rules }, files: c.files ?? [] };
}

export async function listProjects(): Promise<Project[]> {
  let names: string[] = [];
  try {
    names = await readdir(path.join(PRIVATE_DIR, 'projects'));
  } catch { /* none yet */ }
  const all = await Promise.all(names.filter((n) => n.endsWith('.json')).map((n) => readPrivateJson<Project>(`projects/${n}`)));
  return all.filter((p): p is Project => !!p);
}

export function editProject(id: string, by: string, fn: (p: Project) => string | void) {
  return locked(`project:${id}`, async () => {
    const p = await loadProject(id);
    const logText = fn(p);
    const at = new Date().toISOString();
    p.updatedAt = at;
    if (logText) p.log = [...p.log, { at, by, text: logText }].slice(-500);
    await writePrivateJson(projectFile(id), p);
    return p;
  });
}

// ---------- evidence files ----------

export const MIME: Record<string, string> = {
  pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', heic: 'image/heic', webp: 'image/webp',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv', txt: 'text/plain', msg: 'application/vnd.ms-outlook', eml: 'message/rfc822',
};
const INLINE = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/webp']);

/** Checks a file and describes it; name and size rules are the same for people and AI assistants */
export function describeFile(data: Buffer, rawName: string, ref: string, by: string): EvidenceFile {
  if (!Buffer.isBuffer(data) || !data.length) throw new HttpError(400, 'The file is empty.');
  if (data.length > MAX_FILE) throw new HttpError(413, 'Files can be up to 25 MB.');
  const name = String(rawName || 'file').replace(/[\\/\r\n"]/g, '_').slice(0, 150) || 'file';
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  const mime = MIME[ext];
  if (!mime) throw new HttpError(400, `Files of type .${ext} can't be attached. Use PDF, photos, Word, Excel, CSV or email files.`);
  return { id: randomUUID(), ref, name, mime, bytes: data.length, at: new Date().toISOString(), by };
}

/** Saves an evidence file against a checklist item of a job */
export async function addProjectFile(id: string, ref: string, data: Buffer, name: string, by: string): Promise<EvidenceFile> {
  if (!ITEM_BY_ID.has(ref)) throw new HttpError(400, 'Attach files to a checklist item.');
  const meta = describeFile(data, name, ref, by);
  const p = await loadProject(id);
  if (p.closedAt) throw new HttpError(409, 'This job is closed. Reopen it to make changes.');
  await writePrivateFile(`projects/${id}/${meta.id}`, data);
  await editProject(id, by, (q) => {
    q.files.push(meta);
    return `Attached ${meta.name} to "${ITEM_BY_ID.get(ref)!.title}"`;
  });
  return meta;
}

/** Ticks, marks N/A or reopens a checklist item, with the same evidence rules as the website */
export async function setItem(id: string, itemId: string, status: 'open' | 'done' | 'na', note: string | undefined, by: string) {
  const def = ITEM_BY_ID.get(itemId);
  if (!def) throw new HttpError(404, 'Unknown checklist item.');
  return editProject(id, by, (p) => {
    if (p.closedAt) throw new HttpError(409, 'This job is closed. Reopen it to make changes.');
    const n = note?.trim() ?? '';
    if (status === 'na' && !n) throw new HttpError(400, 'Give the reason it doesn\'t apply.');
    if (status === 'done' && def.evidence === 'file' && !p.files.some((f) => f.ref === itemId)) {
      throw new HttpError(400, 'Attach the evidence file first: the assessor will ask to see it.');
    }
    if (status === 'done' && def.evidence === 'note' && !n) throw new HttpError(400, 'Add a note recording what was done (the assessor will ask).');
    p.items[itemId] = status === 'open' ? { status, note: n } : { status, note: n, by, at: new Date().toISOString() };
    return `${status === 'done' ? 'Ticked' : status === 'na' ? 'Marked N/A' : 'Reopened'}: ${def.title}${n ? ` (${n.slice(0, 120)})` : ''}`;
  });
}

/** Changes the job's details, logging date and technology changes */
export function setFacts(id: string, facts: z.infer<typeof factsSchema>, by: string) {
  return editProject(id, by, (p) => {
    const changes: string[] = [];
    for (const [k, v] of Object.entries(facts.dates)) {
      const was = p.facts.dates[k as keyof typeof facts.dates] ?? '';
      if ((v ?? '') !== was) changes.push(`${k} date ${v || 'cleared'}`);
    }
    if (facts.tech.join() !== p.facts.tech.join()) changes.push(`technologies: ${facts.tech.join(' + ')}`);
    p.facts = facts;
    return changes.length ? `Updated ${changes.join(', ')}` : 'Updated job details';
  });
}

/** Replaces one section of the company records (checked against its schema) */
export async function setCompanySection(section: CompanySection, value: unknown, role: 'admin' | 'staff') {
  if (!COMPANY_SECTIONS.includes(section)) throw new HttpError(404, 'Unknown section.');
  if (role !== 'admin' && !STAFF_SECTIONS.includes(section)) throw new HttpError(403, 'Only an admin can change this section.');
  const parsed = sectionSchemas[section].parse(value);
  return locked('company', async () => {
    const c = await loadCompany();
    (c as unknown as Record<string, unknown>)[section] = parsed;
    c.updatedAt = new Date().toISOString();
    await writePrivateJson(COMPANY, c);
    return c;
  });
}

/** Saves a file against a company record ("section:rowId", or just the section) */
export async function addCompanyFile(ref: string, data: Buffer, name: string, by: string, role: 'admin' | 'staff'): Promise<EvidenceFile> {
  const [section] = ref.split(':');
  if (!COMPANY_SECTIONS.includes(section as CompanySection)) throw new HttpError(400, 'Attach files to a company record.');
  if (role !== 'admin' && !STAFF_SECTIONS.includes(section as CompanySection)) throw new HttpError(403, 'Only an admin can attach files here.');
  const meta = describeFile(data, name, ref, by);
  await writePrivateFile(`compliance/files/${meta.id}`, data);
  await locked('company', async () => {
    const c = await loadCompany();
    c.files.push(meta);
    await writePrivateJson(COMPANY, c);
  });
  return meta;
}

async function sendFile(res: Response, stored: string, meta: EvidenceFile | undefined) {
  const data = meta ? await readPrivateFile(stored) : null;
  if (!meta || !data) {
    res.status(404).json({ error: 'That file was not found.' });
    return;
  }
  const disposition = INLINE.has(meta.mime) ? 'inline' : 'attachment';
  res.setHeader('Content-Type', meta.mime);
  res.setHeader('Content-Disposition', `${disposition}; filename="${meta.name}"; filename*=UTF-8''${encodeURIComponent(meta.name)}`);
  res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
  res.send(data);
}

const raw = express.raw({ type: () => true, limit: MAX_FILE });

// ---------- projects ----------

compliance.get('/api/projects', (_req, res) => send(res, async () => {
  const [projects, company] = await Promise.all([listProjects(), loadCompany()]);
  return projects
    .map((p) => ({ id: p.id, facts: p.facts, closedAt: p.closedAt, updatedAt: p.updatedAt, createdAt: p.createdAt, fileCount: p.files.length, status: projectStatus(p, company.rules) }))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}));

/** Every project in full, for the readiness dashboard and audit sampling */
compliance.get('/api/projects-full', (_req, res) => send(res, listProjects));

compliance.post('/api/projects', (req, res) => send(res, async () => {
  const facts = factsSchema.parse(req.body?.facts ?? {});
  const p = newProject(randomUUID(), who(req), facts);
  await writePrivateJson(projectFile(p.id), p);
  return p;
}));

compliance.get('/api/projects/:id', (req, res) => send(res, () => loadProject(String(req.params.id))));

compliance.put('/api/projects/:id/facts', (req, res) => send(res, () => setFacts(String(req.params.id), factsSchema.parse(req.body?.facts ?? {}), who(req))));

compliance.post('/api/projects/:id/items/:itemId', (req, res) => send(res, async () => {
  if (!ITEM_BY_ID.has(String(req.params.itemId))) throw new HttpError(404, 'Unknown checklist item.');
  const { status, note } = itemSchema.parse(req.body ?? {});
  return setItem(String(req.params.id), String(req.params.itemId), status, note, who(req));
}));

compliance.post('/api/projects/:id/close', (req, res) => send(res, async () => {
  const company = await loadCompany();
  return editProject(String(req.params.id), who(req), (p) => {
    const st = projectStatus(p, company.rules);
    if (!st.auditReady) throw new HttpError(409, `The file isn't complete yet: ${st.total - st.done} item(s) open, ${st.missingEvidence.length} missing evidence, ${st.flags.filter((f) => f.level === 'bad').length} red flag(s).`);
    p.closedAt = new Date().toISOString();
    return 'Job file closed';
  });
}));

compliance.post('/api/projects/:id/reopen', (req, res) => send(res, () => editProject(String(req.params.id), who(req), (p) => {
  delete p.closedAt;
  return 'Job file reopened';
})));

compliance.delete('/api/projects/:id', requireAdmin, (req, res) => send(res, async () => {
  const id = String(req.params.id);
  await loadProject(id);
  await rm(path.join(PRIVATE_DIR, 'projects', id), { recursive: true, force: true });
  await rm(path.join(PRIVATE_DIR, projectFile(id)), { force: true });
  return { ok: true };
}));

compliance.post('/api/projects/:id/files', raw, (req, res) => send(res, () =>
  addProjectFile(String(req.params.id), String(req.query.ref ?? ''), req.body as Buffer, String(req.query.name ?? 'file'), who(req))));

compliance.get('/api/projects/:id/files/:fileId', async (req, res) => {
  try {
    const id = String(req.params.id);
    const p = await loadProject(id);
    const meta = p.files.find((f) => f.id === req.params.fileId);
    await sendFile(res, `projects/${id}/${meta?.id}`, meta);
  } catch (e) {
    res.status(e instanceof HttpError ? e.status : 500).json({ error: (e as Error).message });
  }
});

compliance.delete('/api/projects/:id/files/:fileId', (req, res) => send(res, async () => {
  const id = String(req.params.id);
  let removed: EvidenceFile | undefined;
  await editProject(id, who(req), (p) => {
    removed = p.files.find((f) => f.id === req.params.fileId);
    if (!removed) throw new HttpError(404, 'That file was not found.');
    if (req.user!.role !== 'admin' && removed.by !== who(req)) throw new HttpError(403, 'Only an admin or the person who attached it can remove this file.');
    if (p.closedAt) throw new HttpError(409, 'This job is closed. Reopen it to make changes.');
    p.files = p.files.filter((f) => f !== removed);
    // A ticked item that loses its only file goes back to open, so the gap shows
    const item = p.items[removed.ref];
    const def = ITEM_BY_ID.get(removed.ref);
    if (item?.status === 'done' && def?.evidence === 'file' && !p.files.some((f) => f.ref === removed!.ref)) p.items[removed.ref] = { status: 'open', note: item.note };
    return `Removed ${removed.name}`;
  });
  await rm(path.join(PRIVATE_DIR, 'projects', id, removed!.id), { force: true });
  return { ok: true };
}));

// ---------- company records ----------

compliance.get('/api/compliance/company', (_req, res) => send(res, loadCompany));

compliance.put('/api/compliance/company/:section', (req, res) => send(res, () =>
  setCompanySection(String(req.params.section) as CompanySection, req.body?.value, req.user!.role)));

compliance.post('/api/compliance/files', raw, (req, res) => send(res, () =>
  addCompanyFile(String(req.query.ref ?? ''), req.body as Buffer, String(req.query.name ?? 'file'), who(req), req.user!.role)));

compliance.get('/api/compliance/files/:fileId', async (req, res) => {
  const c = await loadCompany();
  const meta = c.files.find((f) => f.id === req.params.fileId);
  await sendFile(res, `compliance/files/${meta?.id}`, meta);
});

compliance.delete('/api/compliance/files/:fileId', (req, res) => send(res, () => locked('company', async () => {
  const c = await loadCompany();
  const meta = c.files.find((f) => f.id === req.params.fileId);
  if (!meta) throw new HttpError(404, 'That file was not found.');
  if (req.user!.role !== 'admin' && meta.by !== who(req)) throw new HttpError(403, 'Only an admin or the person who attached it can remove this file.');
  c.files = c.files.filter((f) => f !== meta);
  await writePrivateJson(COMPANY, c);
  await rm(path.join(PRIVATE_DIR, 'compliance', 'files', meta.id), { force: true });
  return { ok: true };
})));
