/**
 * Lead Gen numbers from monday.com. Reads the prospecting, leads and enquiry boards
 * with the person's monday API token and works out daily counts (source "monday" in
 * the log), plus a snapshot of what is waiting to be done.
 *
 * Counts with a date on the board (item created, Date Received, Date Quote Sent,
 * emails in Outreach Control's "sent" list…) cover the past too. Changes with no
 * date (a lead replying, a prospect being enrolled, an enquiry being won) are dated
 * the first time a sync sees them; whatever is already there at the first sync is
 * taken as the starting point and not counted.
 */

export const MONDAY_BOARDS = {
  prospecting: {
    id: '5103652352', // REX AI Prospecting & Intelligence
    cols: { outreachStatus: 'text_mm6ynrfv', lastOutreach: 'date_mm6yych5' },
    groups: { actioned: 'group_mm768f2d', delivery: 'group_mm6ywf9r', actionable: 'group_mm6y97df', coverage: 'group_mm6yvsfm' },
  },
  leads: {
    id: '5102452506', // My Commercial Leads
    cols: { status: 'status', lastContacted: 'date4', followUpBy: 'date_mm2p1zw0', dateAdded: 'date_mm7ggjsd', sequenceState: 'text_mm8kqzwq', nextEmailDue: 'date_mm8k2ptz', control: 'long_text_mm8k5zvj' },
  },
  enquiries: [
    { id: '5099408856', name: 'Commercial' }, // Commercial Enquiries & Sales
    { id: '5099628728', name: 'Residential' }, // Residential Enquiries & Sales
  ],
  // Same column ids on both enquiry boards
  enquiryCols: { status: 'color_mm4sfsdz', source: 'color_mm4sspqe', received: 'date_mm4s2vv8', inspection: 'date_mm4vpvcx', quoteSent: 'date_mm4sf8mr', decision: 'date_mm4sqh7r', followUp: 'date_mm4s8zgr' },
} as const;

/** The numbers monday fills in, with their names in the tracker */
export const MONDAY_METRICS: Record<string, string> = {
  prospects_found: 'Prospects found (AI research)',
  leads_added: 'Leads added',
  emails_sent: 'Emails sent',
  contacted: 'Leads contacted',
  enrolled: 'Prospects enrolled in outreach',
  replies: 'Replies',
  enquiries: 'Enquiries received',
  outreach_enquiries: 'Enquiries from cold outreach',
  site_visits: 'Site visits',
  quotes_sent: 'Quotes sent',
  deals_won: 'Jobs won',
};

export interface MondayItem {
  id: string;
  name: string;
  created_at: string;
  group: { id: string; title: string } | null;
  column_values: { id: string; text: string | null }[];
}

export interface BoardData { id: string; name?: string; items: MondayItem[] }

export interface PipelineLine { key: string; label: string; count: number; url: string; names: string[] }

/** item/state key → the day it was first seen in that state ("baseline" = there at the first sync) */
export type Seen = Record<string, string>;

/** Calendar day in London for a monday timestamp or date ("2026-10-30T13:02:55Z", "2026-10-30 13:02", "2026-10-30") */
export function londonDay(s: string | null | undefined): string | null {
  if (!s) return null;
  const t = s.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
  // monday shows date+time columns in UTC as "YYYY-MM-DD HH:mm"
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(t) ? `${t.slice(0, 16).replace(' ', 'T')}:00Z` : t;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return /^\d{4}-\d{2}-\d{2}/.test(t) ? t.slice(0, 10) : null;
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

const col = (item: MondayItem, id: string) => item.column_values.find((c) => c.id === id)?.text?.trim() || null;
const boardUrl = (id: string) => `https://monday.com/boards/${id}`;

/**
 * Daily counts and the to-do snapshot from the boards' current contents. `seen` is
 * updated in place with newly seen states (dated `today`).
 */
export function computeMonday(
  boards: { prospecting: BoardData; leads: BoardData; enquiries: BoardData[] },
  seen: Seen,
  today: string,
): { days: Record<string, Record<string, number>>; pipeline: PipelineLine[] } {
  const first = Object.keys(seen).length === 0;
  const days: Record<string, Record<string, number>> = {};
  const add = (day: string | null, metric: string, n = 1) => {
    if (!day || day > today) return;
    const d = (days[day] ??= {});
    d[metric] = (d[metric] ?? 0) + n;
  };
  // Count a state change on the day a sync first saw it
  const once = (key: string, metric: string, known?: string | null) => {
    if (!seen[key]) seen[key] = first ? 'baseline' : today;
    const day = known ?? (seen[key] === 'baseline' ? null : seen[key]);
    add(day, metric);
  };

  const P = MONDAY_BOARDS.prospecting;
  for (const it of boards.prospecting.items) {
    const g = it.group?.id;
    if (g !== P.groups.coverage) add(londonDay(it.created_at), 'prospects_found');
    add(londonDay(col(it, P.cols.lastOutreach)), 'contacted');
    const status = col(it, P.cols.outreachStatus) ?? '';
    if (g === P.groups.actioned || /enrol|in sequence|live/i.test(status)) once(`p:${it.id}:enrolled`, 'enrolled');
    if (/repl|meeting|converted/i.test(status)) once(`p:${it.id}:replied`, 'replies');
  }

  const L = MONDAY_BOARDS.leads.cols;
  for (const it of boards.leads.items) {
    add(londonDay(col(it, L.dateAdded) ?? it.created_at), 'leads_added');
    add(londonDay(col(it, L.lastContacted)), 'contacted');
    const state = col(it, L.sequenceState) ?? '';
    let control: { sent?: { sent_at?: string }[]; intent?: unknown } = {};
    try { control = JSON.parse(col(it, L.control) ?? '{}') ?? {}; } catch { /* not JSON */ }
    for (const s of Array.isArray(control.sent) ? control.sent : []) add(londonDay(s?.sent_at), 'emails_sent');
    if (/^(active|replied|complete)/i.test(state)) once(`l:${it.id}:enrolled`, 'enrolled');
    if (/^replied/i.test(state) || (control.intent && typeof control.intent === 'object')) once(`l:${it.id}:replied`, 'replies');
  }

  const E = MONDAY_BOARDS.enquiryCols;
  for (const b of boards.enquiries) {
    for (const it of b.items) {
      const received = londonDay(col(it, E.received) ?? it.created_at);
      add(received, 'enquiries');
      if (/cold outreach/i.test(col(it, E.source) ?? '')) add(received, 'outreach_enquiries');
      add(londonDay(col(it, E.inspection)), 'site_visits');
      add(londonDay(col(it, E.quoteSent)), 'quotes_sent');
      if (/^won$/i.test(col(it, E.status) ?? '')) once(`e:${it.id}:won`, 'deals_won', londonDay(col(it, E.decision)));
    }
  }

  // ---------- what's waiting ----------
  const line = (key: string, label: string, board: string, items: MondayItem[]): PipelineLine =>
    ({ key, label, count: items.length, url: boardUrl(board), names: items.slice(0, 5).map((i) => i.name) });
  const due = (d: string | null) => !!d && (londonDay(d) ?? '9999') <= today;
  const pipeline: PipelineLine[] = [
    line('actionable', 'Prospects ready for your review', P.id, boards.prospecting.items.filter((i) => i.group?.id === P.groups.actionable)),
    line('delivery', 'Prospects in the next briefing', P.id, boards.prospecting.items.filter((i) => i.group?.id === P.groups.delivery)),
    line('approval', 'Outreach emails awaiting approval', MONDAY_BOARDS.leads.id, boards.leads.items.filter((i) => /^awaiting approval/i.test(col(i, L.sequenceState) ?? ''))),
    line('followup', 'Lead follow-ups due', MONDAY_BOARDS.leads.id, boards.leads.items.filter((i) =>
      due(col(i, L.followUpBy)) && !/unqualified|hold/i.test(col(i, L.status) ?? ''))),
    ...boards.enquiries.flatMap((b) => [
      line(`qualify-${b.id}`, `${b.name ?? ''} enquiries to qualify`.trim(), b.id, b.items.filter((i) => /^(new enquiry|enquiry|qualify the enquiry)$/i.test(col(i, E.status) ?? ''))),
      line(`chase-${b.id}`, `${b.name ?? ''} quotes to chase`.trim(), b.id, b.items.filter((i) =>
        /^(quotation sent|followup)$/i.test(col(i, E.status) ?? '') && (!col(i, E.followUp) || due(col(i, E.followUp))))),
    ]),
  ];
  return { days, pipeline };
}

// ---------- reading the boards ----------

const API = 'https://api.monday.com/v2';
const ITEM_FIELDS = 'cursor items { id name created_at group { id title } column_values(ids: $cols) { id text } }';

async function gql<T>(token: string, query: string, variables: Record<string, unknown>): Promise<T> {
  let r: Response;
  try {
    r = await fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: token },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new Error("Couldn't reach monday.com from the server. It will try again within the hour.");
  }
  const body = await r.json().catch(() => null) as { data?: T; errors?: { message: string }[]; error_message?: string } | null;
  if (r.status === 401 || r.status === 403) throw new Error('monday.com refused the API token. Make a new one and paste it again.');
  if (!r.ok || !body || body.errors?.length || body.error_message) {
    throw new Error(`monday.com: ${body?.errors?.[0]?.message ?? body?.error_message ?? `request failed (${r.status})`}`);
  }
  return body.data as T;
}

export async function readBoard(token: string, id: string, cols: string[]): Promise<BoardData> {
  type Page = { cursor: string | null; items: MondayItem[] };
  const first = await gql<{ boards: { name: string; items_page: Page }[] }>(token,
    `query ($id: [ID!], $cols: [String!]) { boards(ids: $id) { name items_page(limit: 500) { ${ITEM_FIELDS} } } }`,
    { id: [id], cols });
  const b = first.boards?.[0];
  if (!b) throw new Error(`monday.com board ${id} was not found, or this token can't see it.`);
  const items = [...b.items_page.items];
  let cursor = b.items_page.cursor;
  for (let n = 0; cursor && n < 40; n++) {
    const next = await gql<{ next_items_page: Page }>(token,
      `query ($cursor: String!, $cols: [String!]) { next_items_page(limit: 500, cursor: $cursor) { ${ITEM_FIELDS} } }`,
      { cursor, cols });
    items.push(...next.next_items_page.items);
    cursor = next.next_items_page.cursor;
  }
  return { id, name: b.name, items };
}

export async function readAllBoards(token: string) {
  const B = MONDAY_BOARDS;
  const [prospecting, leads, ...enquiries] = await Promise.all([
    readBoard(token, B.prospecting.id, Object.values(B.prospecting.cols)),
    readBoard(token, B.leads.id, Object.values(B.leads.cols)),
    ...B.enquiries.map((e) => readBoard(token, e.id, Object.values(B.enquiryCols)).then((d) => ({ ...d, name: e.name }))),
  ]);
  return { prospecting, leads, enquiries };
}

export async function whoAmI(token: string): Promise<string> {
  const d = await gql<{ me: { name: string; account: { name: string } } }>(token, 'query { me { name account { name } } }', {});
  return `${d.me.name} (${d.me.account.name})`;
}
