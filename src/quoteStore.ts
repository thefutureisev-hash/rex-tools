/**
 * Saved quotes, with offline support.
 *
 * Saving goes to the server. When the device is offline (or the server can't be
 * reached) the quote is kept on this device in an outbox and uploaded as soon as
 * the connection is back. Quotes saved or opened on this device are also cached,
 * so they can be reopened offline.
 */

export type QuoteKind = 'developer' | 'residential' | 'commercial' | 'ev' | 'ev-commercial' | 'heat-pump' | 'plug-in';
export type ImageData = { bytes: Uint8Array; type: 'png' | 'jpg'; name?: string };

export interface SavedQuoteSummary {
  id: string;
  kind: QuoteKind;
  title: string;
  client: string;
  reference: string;
  total: number;
  status: 'draft' | 'issued';
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  updatedBy: string;
  pdfAt?: string;
  hasImages?: boolean;
  ev?: boolean;
  /** Saved by an AI assistant (Claude, ChatGPT) through the connector */
  aiDraft?: { by: string; for: string; at: string; notes: string; reviewedAt?: string; reviewedBy?: string };
  /** Saved on this device only, waiting to upload */
  pending?: boolean;
}

interface SavePayload {
  id: string;
  kind: QuoteKind;
  title: string;
  client: string;
  reference: string;
  total: number;
  input: unknown;
  pdf?: boolean;
  ev?: boolean;
  /** base64 images; null keeps the ones already saved */
  images: Record<string, { type: 'png' | 'jpg'; name?: string; data: string }> | null;
  /** When it was saved on this device */
  savedAt: string;
}

// ---------- a small IndexedDB key-value store ----------

const DB = 'rex-quotes';
const STORES = ['outbox', 'cache', 'meta'] as const;
type Store = (typeof STORES)[number];

let dbp: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  dbp ??= new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => { for (const s of STORES) if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s); };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return dbp;
}
async function tx<T>(store: Store, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const r = fn(d.transaction(store, mode).objectStore(store));
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
const idbGet = <T,>(store: Store, key: string) => tx<T | undefined>(store, 'readonly', (s) => s.get(key) as IDBRequest<T | undefined>).catch(() => undefined);
const idbSet = (store: Store, key: string, v: unknown) => tx(store, 'readwrite', (s) => s.put(v, key)).catch(() => undefined);
const idbDel = (store: Store, key: string) => tx(store, 'readwrite', (s) => s.delete(key)).catch(() => undefined);
const idbAll = <T,>(store: Store) => tx<T[]>(store, 'readonly', (s) => s.getAll() as IDBRequest<T[]>).catch(() => [] as T[]);

// ---------- helpers ----------

export const toBase64 = (b: Uint8Array) => {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};
export const fromBase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export const encodeImages = (imgs: Record<string, ImageData | null | undefined>) =>
  Object.fromEntries(Object.entries(imgs).filter(([, v]) => v).map(([k, v]) => [k, { type: v!.type, name: v!.name, data: toBase64(v!.bytes) }]));
export const decodeImages = (imgs: SavePayload['images']): Record<string, ImageData> =>
  Object.fromEntries(Object.entries(imgs ?? {}).map(([k, v]) => [k, { type: v.type, name: v.name, bytes: fromBase64(v.data) }]));

export const newQuoteId = () => `q-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/** True when the request failed because we're offline or the server can't be reached */
const isNetworkError = (e: unknown) => e instanceof TypeError || !navigator.onLine;

async function put(p: SavePayload): Promise<SavedQuoteSummary> {
  const r = await fetch(`/api/quotes/${encodeURIComponent(p.id)}`, {
    method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: p.kind, title: p.title, client: p.client, reference: p.reference, total: p.total, input: p.input, pdf: p.pdf, ev: p.ev, images: p.images }),
  });
  const body = await r.json().catch(() => null);
  if (!r.ok) throw Object.assign(new Error(body?.error ?? `Save failed (${r.status})`), { status: r.status });
  return body;
}

const summaryOf = (p: SavePayload, pending: boolean): SavedQuoteSummary => ({
  id: p.id, kind: p.kind, title: p.title, client: p.client, reference: p.reference, total: p.total,
  status: p.pdf ? 'issued' : 'draft', createdAt: p.savedAt, createdBy: '', updatedAt: p.savedAt, updatedBy: 'this device',
  pdfAt: p.pdf ? p.savedAt : undefined, ev: p.ev, hasImages: !!p.images && Object.keys(p.images).length > 0, pending,
});

// ---------- public API ----------

export type SaveResult = { where: 'server' | 'device'; summary: SavedQuoteSummary };

export async function saveQuote(p: Omit<SavePayload, 'savedAt'>): Promise<SaveResult> {
  const payload: SavePayload = { ...p, savedAt: new Date().toISOString() };
  // Keep a copy on the device either way, for opening offline
  const cached = await idbGet<SavePayload>('cache', p.id);
  await idbSet('cache', p.id, { ...payload, images: payload.images ?? cached?.images ?? null });
  try {
    const summary = await put(payload);
    await idbDel('outbox', p.id);
    return { where: 'server', summary };
  } catch (e) {
    if (!isNetworkError(e)) throw e;
    const queued = await idbGet<SavePayload>('outbox', p.id);
    // A PDF stays recorded even if a later save is plain
    await idbSet('outbox', p.id, { ...payload, pdf: payload.pdf || queued?.pdf, images: payload.images ?? queued?.images ?? null });
    return { where: 'device', summary: summaryOf(payload, true) };
  }
}

/** The PDF just generated, to keep on the server (and back up to Google Drive) */
export async function uploadPdf(id: string, pdf: Blob, name: string): Promise<{ kept: boolean; drive: 'backed-up' | 'not-connected' | 'failed'; error?: string }> {
  const r = await fetch(`/api/quotes/${encodeURIComponent(id)}/pdf?name=${encodeURIComponent(name)}`, {
    method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/pdf' }, body: pdf,
  });
  const body = await r.json().catch(() => null);
  if (!r.ok) throw new Error(body?.error ?? `PDF upload failed (${r.status})`);
  return body;
}

/** Upload quotes saved while offline. Returns how many were uploaded. */
let syncing: Promise<number> | null = null;
export function syncOutbox(): Promise<number> {
  syncing ??= (async () => {
    let n = 0;
    for (const p of await idbAll<SavePayload>('outbox')) {
      try {
        await put(p);
        await idbDel('outbox', p.id);
        n++;
      } catch (e) {
        if (isNetworkError(e)) break;
        // The server refused it (e.g. signed out): leave it for later
        if ((e as { status?: number }).status === 401) break;
      }
    }
    return n;
  })().finally(() => { syncing = null; });
  return syncing;
}

export async function pendingCount(): Promise<number> {
  return (await idbAll<SavePayload>('outbox')).length;
}

export async function listQuotes(): Promise<{ quotes: SavedQuoteSummary[]; offline: boolean }> {
  const pending = (await idbAll<SavePayload>('outbox')).map((p) => summaryOf(p, true));
  let server: SavedQuoteSummary[] | null = null;
  try {
    const r = await fetch('/api/quotes', { credentials: 'same-origin' });
    if (r.ok) {
      server = await r.json();
      await idbSet('meta', 'list', server);
    } else if (r.status === 401) throw new Error('Please sign in.');
  } catch (e) {
    if (!isNetworkError(e)) throw e;
  }
  const offline = server === null;
  const base = server ?? (await idbGet<SavedQuoteSummary[]>('meta', 'list')) ?? [];
  const ids = new Set(pending.map((p) => p.id));
  const quotes = [...pending, ...base.filter((q) => !ids.has(q.id))].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return { quotes, offline };
}

export async function openQuote(id: string): Promise<{ kind: QuoteKind; input: unknown; images: Record<string, ImageData> }> {
  const queued = await idbGet<SavePayload>('outbox', id);
  if (queued) return { kind: queued.kind, input: queued.input, images: decodeImages(queued.images) };
  try {
    const r = await fetch(`/api/quotes/${encodeURIComponent(id)}`, { credentials: 'same-origin' });
    const body = await r.json().catch(() => null);
    if (!r.ok) throw new Error(body?.error ?? 'Could not open that quote.');
    await idbSet('cache', id, { ...body, savedAt: body.updatedAt });
    return { kind: body.kind, input: body.input, images: decodeImages(body.images) };
  } catch (e) {
    if (!isNetworkError(e)) throw e;
    const cached = await idbGet<SavePayload>('cache', id);
    if (!cached) throw new Error('You are offline and this quote has not been opened on this device before.');
    return { kind: cached.kind, input: cached.input, images: decodeImages(cached.images) };
  }
}

export async function deleteQuote(id: string) {
  await idbDel('outbox', id);
  await idbDel('cache', id);
  const r = await fetch(`/api/quotes/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'same-origin' });
  if (!r.ok && r.status !== 404) throw new Error((await r.json().catch(() => null))?.error ?? 'Could not delete the quote.');
}

// ---------- draft images ----------
// The form itself is kept in localStorage as you type; images are too big for that,
// so they live here, keyed by the quote type, and come back after a refresh.
export const loadDraftImages = <T,>(kind: QuoteKind) => idbGet<T>('meta', `draft-images:${kind}`);
export const saveDraftImages = (kind: QuoteKind, v: unknown) =>
  v == null ? idbDel('meta', `draft-images:${kind}`) : idbSet('meta', `draft-images:${kind}`, v);
