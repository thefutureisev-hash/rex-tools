import type { MondayRecord } from '../shared/projects';

/**
 * Reads the enquiry and live project boards from monday.com (read-only: this file sends no changes).
 * MONDAY_API_TOKEN is a personal API token, set on the server only.
 */
const API = 'https://api.monday.com/v2';
const BOARDS = { commercial: '5099408856', residential: '5099628728', live: '5100533732' } as const;
/** Both enquiry boards use the same column ids */
const ENQUIRY = {
  status: 'color_mm4sfsdz', type: 'color_mm4s7ns6', address: 'text_mm4s9nwr', received: 'date_mm4s2vv8',
  estimate: 'numeric_mm4s8v8g', quote: 'numeric_mm4sg3kz', followUp: 'date_mm4s8zgr',
};
const LIVE = {
  status: 'color_mm5bxzsk', type: 'status', health: 'color_mm5be2w1', enquiry: 'board_relation_mm5ba9pg', address: 'lookup_mm5b9rqw',
  quote: 'lookup_mm5bmrmz', next: 'text_mm5bn8r', install: 'date_mm5bpegq', blocker: 'color_mm5ba5d8',
};

interface Column { id: string; text: string | null; linked_item_ids?: string[]; display_value?: string | null }
interface Item { id: string; name: string; url: string; created_at: string; updated_at: string; group: { title: string } | null; column_values: Column[] }
interface Page { cursor: string | null; items: Item[] }

export const mondayToken = () => (process.env.MONDAY_API_TOKEN ?? '').trim();

const ITEMS = `cursor items { id name url created_at updated_at group { title }
  column_values(ids: $cols) { id text ... on BoardRelationValue { linked_item_ids } ... on MirrorValue { display_value } } }`;

async function gql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
  let r: Response;
  try {
    r = await fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: mondayToken() },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new Error("Couldn't reach Monday.");
  }
  if (r.status === 401 || r.status === 403) throw new Error('Monday refused the API token. Check MONDAY_API_TOKEN on the server.');
  const body = await r.json().catch(() => null) as { data?: T; errors?: { message: string }[] } | null;
  if (body?.errors?.length) throw new Error(`Monday: ${body.errors[0].message}`);
  if (!r.ok || !body?.data) throw new Error(`Monday returned an error (${r.status}).`);
  return body.data;
}

async function readBoard(id: string, cols: string[]): Promise<Item[]> {
  const first = await gql<{ boards: { items_page: Page }[] }>(
    `query ($ids: [ID!]!, $cols: [String!]!) { boards(ids: $ids) { items_page(limit: 200) { ${ITEMS} } } }`, { ids: [id], cols });
  if (!first.boards[0]) throw new Error(`Monday board ${id} was not found, or this token can't see it.`);
  let page = first.boards[0].items_page;
  const items = [...page.items];
  while (page.cursor) {
    page = (await gql<{ next_items_page: Page }>(
      `query ($cursor: String!, $cols: [String!]!) { next_items_page(cursor: $cursor, limit: 200) { ${ITEMS} } }`, { cursor: page.cursor, cols })).next_items_page;
    items.push(...page.items);
  }
  return items;
}

/** "13651.51" or "1790, 450" (several linked quotes) → a total; empty → null */
export function money(s: string): number | null {
  const parts = s.split(/,\s+/).map((p) => p.replace(/[£,\s]/g, '')).filter(Boolean).map(Number).filter(Number.isFinite);
  return parts.length ? parts.reduce((a, b) => a + b, 0) : null;
}

export function toRecord(board: MondayRecord['board'], it: Item): MondayRecord {
  const col = (id: string) => it.column_values.find((c) => c.id === id);
  const text = (id: string) => (col(id)?.display_value ?? col(id)?.text ?? '').trim();
  const date = (id: string) => text(id).slice(0, 10) || undefined;
  const base = { id: it.id, board, name: it.name, url: it.url, createdAt: it.created_at, updatedAt: it.updated_at, group: it.group?.title ?? '' };
  if (board === 'live') {
    return {
      ...base, status: text(LIVE.status), type: text(LIVE.type), address: text(LIVE.address), value: money(text(LIVE.quote)),
      health: text(LIVE.health), nextAction: text(LIVE.next), installDate: date(LIVE.install), blocker: text(LIVE.blocker),
      enquiryIds: (col(LIVE.enquiry)?.linked_item_ids ?? []).map(String),
    };
  }
  const quote = money(text(ENQUIRY.quote));
  return {
    ...base, status: text(ENQUIRY.status), type: text(ENQUIRY.type), address: text(ENQUIRY.address),
    value: quote ?? money(text(ENQUIRY.estimate)), estimated: quote == null,
    received: date(ENQUIRY.received) ?? it.created_at.slice(0, 10), followUp: date(ENQUIRY.followUp),
  };
}

export async function readMonday(): Promise<MondayRecord[]> {
  const boards = Object.entries(BOARDS) as [MondayRecord['board'], string][];
  const read = await Promise.all(boards.map(async ([board, id]) =>
    (await readBoard(id, Object.values(board === 'live' ? LIVE : ENQUIRY))).map((it) => toRecord(board, it))));
  return read.flat();
}
