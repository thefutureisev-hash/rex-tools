import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod';
import {
  applicableItems, companyAlerts, COMPANY_SECTIONS, newProject, projectStatus, readiness, STAGES,
  type CompanyRecords, type CompanySection, type Project, type ProjectFacts,
} from '../shared/mcs';
import type { PublicUser } from './auth';
import {
  addCompanyFile, addProjectFile, factsSchema, HttpError, listProjects, loadCompany, loadProject, MIME,
  setCompanySection, setFacts, setItem, STAFF_SECTIONS,
} from './compliance';
import type { Grant } from './oauth';
import { baseUrl } from './oauth';
import { writePrivateJson } from './storage';
import { textToPdf } from './textPdf';

/**
 * The MCS compliance app as an MCP server, for ChatGPT and Claude. An assistant can read the job
 * files and company records, see what each checklist item needs, file documents against the right
 * item, write procedures as PDFs and keep the registers up to date. It works with the permissions
 * of the person who connected it, and everything it does is logged under "<assistant> for <name>".
 * It cannot delete jobs or files, close jobs, or change the team.
 */

const INSTRUCTIONS = `Rexperts (REX) installs solar PV and batteries in London and is MCS certified. This connects to REX's MCS compliance app, which keeps the evidence an MCS assessor checks.
- Each installation has a job file: a checklist of items in stages (pre-sale, survey, design, contract, pre-install, install, commissioning, handover, notifications, close). Each item says what is needed, which standard asks for it, and whether the proof is a file or a note.
- Company records hold the certification details, training register, calibration register, complaints, non-conformities, controlled documents (procedures) and subcontractors.
- To organise documents: use get_overview, then get_job to see the open items, then file_document to attach each document to the item it proves. Read the document before filing it; if it is unclear which job or item it belongs to, ask the person.
- Only tick an item done when the evidence really shows it. A file item can only be ticked once a file is attached. Give a reason when marking an item N/A.
- write_procedure writes or replaces a company procedure as a PDF and updates the document register. Write procedures for REX specifically, in plain English, and say who does what; don't invent facts about the business: ask, or leave clearly marked gaps.
- Never make up dates, serial numbers, certificate numbers or customer details.
- Everything you do is logged with your name and the person you act for.`;

const text = (o: unknown) => ({ content: [{ type: 'text' as const, text: typeof o === 'string' ? o : JSON.stringify(o, null, 2) }] });
const fail = (m: string) => ({ content: [{ type: 'text' as const, text: m }], isError: true });
const MAX_FILE = 25 * 1024 * 1024;

// ---------- getting a file the assistant hands over ----------

/** A file from the chat: ChatGPT passes it as { download_url, file_id } when the tool says so in openai/fileParams */
const chatFile = z.object({
  download_url: z.string().url(),
  file_id: z.string().max(200).optional(),
  mime_type: z.string().max(120).optional(),
  file_name: z.string().max(200).optional(),
}).optional().describe('A file the person uploaded to the chat');

const source = {
  file: chatFile,
  contentBase64: z.string().max(36_000_000).optional().describe('The file\'s bytes in base64, if you cannot pass it as `file`'),
  fileName: z.string().max(150).optional().describe('File name with extension (pdf, jpg, png, docx, xlsx, csv, txt, eml, msg…). Use a clear name, e.g. "Signed contract – 12 Oak Road.pdf"'),
  writeDocument: z.object({
    title: z.string().min(1).max(200),
    text: z.string().min(1).max(200_000).describe('Plain text; "#" headings and "-" bullets are laid out'),
  }).optional().describe('Instead of a file: text you have written (a record, a summary, a procedure), saved as a PDF'),
};
const FILE_META = { 'openai/fileParams': ['file'] };

function isPrivateAddress(ip: string) {
  if (isIP(ip) === 6) {
    const l = ip.toLowerCase();
    if (l.startsWith('::ffff:')) return isPrivateAddress(l.slice(7));
    return l === '::1' || l === '::' || l.startsWith('fc') || l.startsWith('fd') || l.startsWith('fe8') || l.startsWith('fe9') || l.startsWith('fea') || l.startsWith('feb');
  }
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}

/** Downloads a file from a public https address (never this server's own network), up to 25 MB */
async function download(url: string): Promise<{ data: Buffer; type: string; name: string }> {
  let next = url;
  for (let hop = 0; hop < 4; hop++) {
    const u = new URL(next);
    if (u.protocol !== 'https:') throw new HttpError(400, 'Files can only be fetched over https.');
    const addrs = isIP(u.hostname) ? [{ address: u.hostname }] : await lookup(u.hostname, { all: true });
    if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) throw new HttpError(400, 'That file address is not allowed.');
    const r = await fetch(u, { redirect: 'manual', signal: AbortSignal.timeout(60_000) });
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) {
      next = new URL(r.headers.get('location')!, u).toString();
      continue;
    }
    if (!r.ok || !r.body) throw new HttpError(400, `Could not fetch the file (HTTP ${r.status}).`);
    if (Number(r.headers.get('content-length') ?? 0) > MAX_FILE) throw new HttpError(413, 'Files can be up to 25 MB.');
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      if (size > MAX_FILE) throw new HttpError(413, 'Files can be up to 25 MB.');
      chunks.push(Buffer.from(chunk));
    }
    const cd = r.headers.get('content-disposition') ?? '';
    const name = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(cd)?.[1] ?? '';
    return { data: Buffer.concat(chunks), type: r.headers.get('content-type') ?? '', name: decodeURIComponent(name) };
  }
  throw new HttpError(400, 'Too many redirects fetching the file.');
}

const EXT_BY_MIME = Object.fromEntries(Object.entries(MIME).map(([ext, mime]) => [mime, ext]));
const withExt = (name: string, mime: string) => (/\.[a-z0-9]{2,5}$/i.test(name) ? name : `${name || 'document'}.${EXT_BY_MIME[mime.split(';')[0].trim()] ?? 'pdf'}`);

type Source = { file?: z.infer<typeof chatFile>; contentBase64?: string; fileName?: string; writeDocument?: { title: string; text: string } };

/** The bytes and name of whatever the assistant handed over */
async function readSource(s: Source, footer: string): Promise<{ data: Buffer; name: string }> {
  const given = [s.file, s.contentBase64, s.writeDocument].filter(Boolean).length;
  if (given !== 1) throw new HttpError(400, 'Give exactly one of: file (from the chat), contentBase64 (with fileName), or writeDocument.');
  if (s.writeDocument) {
    const { title, text: body } = s.writeDocument;
    return { data: await textToPdf(title, body, footer), name: withExt((s.fileName || title).replace(/\.[a-z0-9]{2,5}$/i, ''), 'application/pdf') };
  }
  if (s.contentBase64) {
    if (!s.fileName) throw new HttpError(400, 'Give a fileName with its extension.');
    return { data: Buffer.from(s.contentBase64, 'base64'), name: s.fileName };
  }
  const got = await download(s.file!.download_url);
  return { data: got.data, name: withExt(s.fileName || s.file!.file_name || got.name, s.file!.mime_type || got.type) };
}

// ---------- shaping data for the assistant ----------

const stageLabel = (id: string) => STAGES.find((s) => s.id === id)?.label ?? id;

function jobSummary(p: Project, rules: CompanyRecords['rules']) {
  const st = projectStatus(p, rules);
  return {
    jobId: p.id, title: p.facts.title, client: p.facts.client, postcode: p.facts.postcode, reference: p.facts.reference,
    tech: p.facts.tech, stage: stageLabel(st.stage), itemsDone: `${st.done}/${st.total}`, missingEvidence: st.missingEvidence.length,
    redFlags: st.flags.filter((f) => f.level === 'bad').length, auditReady: st.auditReady, closed: !!p.closedAt, updatedAt: p.updatedAt,
  };
}

function jobDetail(p: Project, rules: CompanyRecords['rules']) {
  const st = projectStatus(p, rules);
  return {
    jobId: p.id, closed: !!p.closedAt, facts: p.facts,
    status: { stage: stageLabel(st.stage), itemsDone: `${st.done}/${st.total}`, auditReady: st.auditReady, flags: st.flags, deadlines: st.deadlines },
    checklist: applicableItems(p.facts).map((d) => ({
      itemId: d.id, stage: stageLabel(d.stage), title: d.title, whatIsNeeded: d.detail, standard: d.ref,
      proof: d.evidence ?? 'tick', status: p.items[d.id]?.status ?? 'open', note: p.items[d.id]?.note || undefined,
      files: p.files.filter((f) => f.ref === d.id).map((f) => ({ name: f.name, addedBy: f.by, at: f.at })),
    })),
    recentActivity: p.log.slice(-15),
  };
}

const partialFacts = z.object({
  title: z.string().max(300), client: z.string().max(300), address: z.string().max(500), postcode: z.string().max(12), reference: z.string().max(80),
  tech: z.array(z.enum(['pv', 'battery'])).min(1).max(2), customer: z.enum(['domestic', 'commercial']),
  pvKwp: z.number().nonnegative().max(100000), inverterKw: z.number().nonnegative().max(100000), batteryKwh: z.number().nonnegative().max(100000),
  phase: z.union([z.literal(1), z.literal(3)]),
  batteryLocation: z.enum(['outside', 'garage', 'utility', 'cupboard', 'loft', 'other', '']),
  dnoRoute: z.enum(['auto', 'G98', 'G99']),
  team: z.object({ surveyor: z.string().max(100), designer: z.string().max(100), installer: z.string().max(100), supervisor: z.string().max(100) }).partial(),
  dates: z.object({
    enquiry: z.string(), survey: z.string(), contractSigned: z.string(), installStart: z.string(), commissioned: z.string(), handover: z.string(),
  }).partial().describe('YYYY-MM-DD, or "" to clear'),
  notes: z.string().max(4000),
}).partial();

function mergeFacts(base: ProjectFacts, c: z.infer<typeof partialFacts>) {
  return factsSchema.parse({ ...base, ...c, team: { ...base.team, ...c.team }, dates: { ...base.dates, ...c.dates } });
}

const ROW_SECTIONS = ['staff', 'instruments', 'complaints', 'nonConformities', 'documents', 'subcontractors'] as const;

// ---------- the server ----------

export function buildMcsServer(req: Request, user: PublicUser, grant: Grant) {
  const server = new McpServer({ name: 'rexperts-mcs-compliance', version: '1.0.0' }, { instructions: INSTRUCTIONS });
  const by = `${grant.clientName} for ${user.name || user.email}`.slice(0, 200);
  const link = (jobId?: string) => `${baseUrl(req)}/${jobId ? `?job=${encodeURIComponent(jobId)}` : ''}`;
  const run = async <T,>(f: () => Promise<T>) => {
    try {
      return text(await f());
    } catch (e) {
      if (e instanceof HttpError) return fail(e.message);
      if (e instanceof z.ZodError) return fail(`Invalid data: ${e.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`);
      console.error('MCS MCP tool failed', e);
      return fail('Something went wrong in the MCS app. Try again.');
    }
  };
  const needAdmin = (section: CompanySection) => {
    if (user.role !== 'admin' && !STAFF_SECTIONS.includes(section)) throw new HttpError(403, `Only an admin can change ${section}. ${user.name || 'This person'} is staff.`);
  };

  server.registerTool('get_overview', {
    title: 'MCS overview',
    description: 'Assessment readiness across all jobs, company-level gaps (missing procedures, expired insurance or calibrations, open complaints) and the list of job files. Start here.',
    inputSchema: {
      query: z.string().max(100).optional().describe('Only jobs whose title, client, address, postcode or reference contains these words'),
      includeClosed: z.boolean().default(false),
    },
    annotations: { readOnlyHint: true },
  }, ({ query, includeClosed }) => run(async () => {
    const [projects, company] = await Promise.all([listProjects(), loadCompany()]);
    const words = (query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const jobs = projects
      .filter((p) => includeClosed || !p.closedAt)
      .filter((p) => { const t = `${p.facts.title} ${p.facts.client} ${p.facts.address} ${p.facts.postcode} ${p.facts.reference}`.toLowerCase(); return words.every((w) => t.includes(w)); })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((p) => jobSummary(p, company.rules));
    const r = readiness(projects, company.rules);
    return {
      readiness: { openJobs: r.open, auditReady: r.auditReady, overdueDeadlines: r.overdue, redFlags: r.redFlags, itemsMissingEvidence: r.missingEvidence, upcoming: r.upcoming.slice(0, 10) },
      companyGaps: companyAlerts(company),
      jobs: jobs.slice(0, 100),
      youAre: { name: user.name, role: user.role },
      appLink: link(),
    };
  }));

  server.registerTool('get_job', {
    title: 'Open a job file',
    description: 'One job file in full: its details, every checklist item that applies (what is needed, which standard, whether the proof is a file or a note, its status and attached files), deadlines and flags.',
    inputSchema: { jobId: z.string().max(60) },
    annotations: { readOnlyHint: true },
  }, ({ jobId }) => run(async () => {
    const [p, company] = await Promise.all([loadProject(jobId), loadCompany()]);
    return { ...jobDetail(p, company.rules), link: link(p.id) };
  }));

  server.registerTool('create_job', {
    title: 'Start a job file',
    description: 'Start a job file for an installation. Check get_overview first so you don\'t make a duplicate.',
    inputSchema: { details: partialFacts.extend({ title: z.string().min(1).max(300), tech: z.array(z.enum(['pv', 'battery'])).min(1).max(2) }) },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  }, ({ details }) => run(async () => {
    const blank = newProject('x', by).facts;
    const p = newProject(randomUUID(), by, mergeFacts(blank, details));
    p.log = [{ at: p.createdAt, by, text: 'Job file started' }];
    await writePrivateJson(`projects/${p.id}.json`, p);
    return { created: true, jobId: p.id, link: link(p.id), next: 'Use get_job to see its checklist.' };
  }));

  server.registerTool('update_job_details', {
    title: 'Update job details',
    description: 'Change some of a job\'s details (client, address, system size, battery location, team, key dates…). Only the fields you give change.',
    inputSchema: { jobId: z.string().max(60), changes: partialFacts },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  }, ({ jobId, changes }) => run(async () => {
    const p = await loadProject(jobId);
    if (p.closedAt) throw new HttpError(409, 'This job is closed. Ask someone to reopen it in the app first.');
    const saved = await setFacts(jobId, mergeFacts(p.facts, changes), by);
    const company = await loadCompany();
    return { saved: true, status: jobSummary(saved, company.rules) };
  }));

  server.registerTool('file_document', {
    title: 'File a document in a job',
    description: 'Attach a document to the checklist item of a job it proves (e.g. the signed contract to "contract-signed"). Pass the file from the chat as `file`, or write a record as `writeDocument` (saved as a PDF). Optionally tick the item at the same time.',
    inputSchema: {
      jobId: z.string().max(60),
      itemId: z.string().max(60).describe('From get_job'),
      ...source,
      markDone: z.boolean().default(false).describe('Also tick the item, if this document is the proof it needs'),
      note: z.string().max(2000).optional().describe('A short note for the item: what the document shows, dates, who'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    _meta: FILE_META,
  }, (args) => run(async () => {
    const p = await loadProject(args.jobId);
    const { data, name } = await readSource(args, `${p.facts.title || 'Job file'} · REX MCS`);
    const meta = await addProjectFile(args.jobId, args.itemId, data, name, by);
    let ticked = false;
    if (args.markDone) {
      await setItem(args.jobId, args.itemId, 'done', args.note, by);
      ticked = true;
    }
    return { filed: meta.name, bytes: meta.bytes, item: args.itemId, ticked, link: link(args.jobId) };
  }));

  server.registerTool('update_checklist_item', {
    title: 'Tick, untick or mark N/A',
    description: 'Set a checklist item to done, N/A (with the reason) or open. Note items need a note saying what was done; file items need a file attached first.',
    inputSchema: {
      jobId: z.string().max(60), itemId: z.string().max(60),
      status: z.enum(['done', 'na', 'open']),
      note: z.string().max(2000).optional(),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  }, ({ jobId, itemId, status, note }) => run(async () => {
    const p = await setItem(jobId, itemId, status, note, by);
    const company = await loadCompany();
    return { saved: true, item: itemId, status, job: jobSummary(p, company.rules) };
  }));

  server.registerTool('get_company_records', {
    title: 'Company records',
    description: 'Certification details, training register (staff), calibration register (instruments), complaints, non-conformities, controlled documents (procedures), subcontractors and time limits, with the files attached to each and the current gaps.',
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, () => run(async () => {
    const c = await loadCompany();
    const filesFor = (ref: string) => c.files.filter((f) => f.ref === ref).map((f) => ({ name: f.name, addedBy: f.by, at: f.at }));
    const rows = Object.fromEntries(ROW_SECTIONS.map((s) => [s, (c[s] as { id: string }[]).map((r) => ({ ...r, files: filesFor(`${s}:${r.id}`) }))]));
    return { certification: c.certification, ...rows, rules: c.rules, generalFiles: c.files.filter((f) => !f.ref.includes(':')).map((f) => ({ section: f.ref, name: f.name })), gaps: companyAlerts(c), youAre: { name: user.name, role: user.role } };
  }));

  server.registerTool('update_company_records', {
    title: 'Update company records',
    description: 'Change company records. certification and rules: give the fields to change. Register sections (staff, instruments, complaints, nonConformities, documents, subcontractors): give rows to add (no id) or update (with id, only the fields given change), and ids to remove. Staff may only change complaints and nonConformities.',
    inputSchema: {
      section: z.enum(COMPANY_SECTIONS),
      fields: z.record(z.string(), z.union([z.string(), z.number()])).optional().describe('certification or rules: field → value. Dates are YYYY-MM-DD'),
      rows: z.array(z.record(z.string(), z.string())).max(200).optional().describe('Register rows: field → value; include id to update an existing row'),
      removeIds: z.array(z.string().max(40)).max(200).optional(),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
  }, ({ section, fields, rows, removeIds }) => run(async () => {
    needAdmin(section);
    const c = await loadCompany();
    let value: unknown;
    if (section === 'certification' || section === 'rules') {
      if (rows || removeIds) throw new HttpError(400, `${section} takes fields, not rows.`);
      value = { ...c[section], ...fields };
    } else {
      if (fields) throw new HttpError(400, `${section} is a register: give rows.`);
      const list = (c[section] as unknown as Record<string, string>[]).filter((r) => !removeIds?.includes(r.id)).map((r) => ({ ...r }));
      const added: string[] = [];
      for (const r of rows ?? []) {
        const at = r.id ? list.findIndex((x) => x.id === r.id) : -1;
        if (r.id && at < 0) throw new HttpError(404, `No ${section} row with id ${r.id}.`);
        if (at >= 0) list[at] = { ...list[at], ...r };
        else {
          const id = randomUUID();
          added.push(id);
          list.push({ ...blankRow(section), ...r, id });
        }
      }
      value = list;
      const saved = await setCompanySection(section, value, user.role);
      return { saved: true, section, rows: (saved[section] as unknown[]).length, addedIds: added, gaps: companyAlerts(saved).filter((a) => a.section === section) };
    }
    const saved = await setCompanySection(section, value, user.role);
    return { saved: true, section, gaps: companyAlerts(saved).filter((a) => a.section === section) };
  }));

  server.registerTool('file_company_document', {
    title: 'File a company document',
    description: 'Attach a document to a company record: an insurance certificate or MCS certificate (section "certification"), a training certificate (staff + rowId), a calibration certificate (instruments + rowId), complaint correspondence, a subcontractor agreement, and so on. Pass the file from the chat as `file`, or write it as `writeDocument`.',
    inputSchema: {
      section: z.enum(COMPANY_SECTIONS),
      rowId: z.string().max(40).optional().describe('The register row it belongs to, from get_company_records'),
      ...source,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    _meta: FILE_META,
  }, (args) => run(async () => {
    needAdmin(args.section);
    if (args.rowId) {
      const c = await loadCompany();
      const list = (ROW_SECTIONS as readonly string[]).includes(args.section) ? c[args.section as typeof ROW_SECTIONS[number]] as { id: string }[] : [];
      if (!list.some((r) => r.id === args.rowId)) throw new HttpError(404, `No ${args.section} row with id ${args.rowId}.`);
    }
    const { data, name } = await readSource(args, 'Rexperts · MCS company records');
    const meta = await addCompanyFile(args.rowId ? `${args.section}:${args.rowId}` : args.section, data, name, by, user.role);
    return { filed: meta.name, bytes: meta.bytes, attachedTo: meta.ref };
  }));

  server.registerTool('write_procedure', {
    title: 'Write or replace a procedure',
    description: 'Save a company procedure or policy (a controlled document) and update the document register: finds the register entry by title (or makes one), attaches the procedure as a PDF (or the file you give), and records its version, owner and review dates. Admins only.',
    inputSchema: {
      title: z.string().min(1).max(200).describe('As in the register, e.g. "Complaints procedure"'),
      version: z.string().min(1).max(40).describe('e.g. "1.0"'),
      owner: z.string().max(200).optional().describe('Who is responsible for it'),
      reviewed: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('Date written or last reviewed'),
      nextReview: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('Usually a year later'),
      ...source,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    _meta: FILE_META,
  }, (args) => run(async () => {
    needAdmin('documents');
    const c = await loadCompany();
    const docs = c.documents.map((d) => ({ ...d }));
    let row = docs.find((d) => d.title.trim().toLowerCase() === args.title.trim().toLowerCase());
    if (!row) {
      row = { id: randomUUID(), title: args.title.trim(), version: '', owner: '', reviewed: '', nextReview: '' };
      docs.push(row);
    }
    Object.assign(row, { version: args.version, ...(args.owner ? { owner: args.owner } : {}), ...(args.reviewed ? { reviewed: args.reviewed } : {}), ...(args.nextReview ? { nextReview: args.nextReview } : {}) });
    const { data, name } = await readSource(args, `Rexperts · ${row.title} · version ${args.version}${args.reviewed ? ` · ${args.reviewed}` : ''}`);
    await setCompanySection('documents', docs, user.role);
    const meta = await addCompanyFile(`documents:${row.id}`, data, name, by, user.role);
    return { saved: true, title: row.title, version: row.version, file: meta.name, documentsStillToWrite: docs.filter((d) => !d.version.trim()).map((d) => d.title) };
  }));

  return server;
}

function blankRow(section: typeof ROW_SECTIONS[number]): Record<string, string> {
  const fields: Record<typeof ROW_SECTIONS[number], string[]> = {
    staff: ['name', 'role', 'started', 'tech', 'qualifications', 'expires', 'notes'],
    instruments: ['name', 'serial', 'calibrated', 'due', 'notes'],
    complaints: ['received', 'project', 'customer', 'nature', 'justified', 'rootCause', 'action', 'prevention', 'closed', 'escalated'],
    nonConformities: ['raised', 'source', 'description', 'rootCause', 'correction', 'prevention', 'due', 'closed'],
    documents: ['title', 'version', 'owner', 'reviewed', 'nextReview'],
    subcontractors: ['name', 'trade', 'agreement', 'insuranceExpiry', 'competence'],
  };
  const out = Object.fromEntries(fields[section].map((f) => [f, '']));
  if (section === 'staff') out.employment = 'employee';
  return out;
}
