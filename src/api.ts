import { priceCommercial, type CommercialInput, type CommercialResult } from '../shared/commercial';
import { priceQuote } from '../shared/pricing';
import { priceResidential, type ResidentialInput, type ResidentialResult } from '../shared/residential';
import type { Catalog, PriceLock, QuoteInput, QuoteResult, Settings } from '../shared/types';

// In the self-contained build the data is compiled in and prices are worked out in the browser.
// The glob is empty in normal builds, so the JSON is only bundled when it exists.
const staticFiles = import.meta.glob<{ catalog: Catalog; settings: Settings }>('./static-data.json', { eager: true, import: 'default' });
const staticData = __STATIC__ ? Object.values(staticFiles)[0] : undefined;
export const IS_STATIC = !!staticData;

/** Fired when the server says the session has ended, so the app can show the sign-in screen. */
export const authEvents = new EventTarget();

/** The server couldn't be reached (no connection) */
export class OfflineError extends Error {
  constructor() { super('You are offline, or the server cannot be reached.'); this.name = 'OfflineError'; }
}

/** fetch for the API: JSON in and out, readable errors, and sign-out on 401. */
export async function api<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...rest } = init;
  let r: Response;
  try {
    r = await fetch(path, {
    credentials: 'same-origin',
    ...rest,
    ...(json !== undefined ? { method: rest.method ?? 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(json) } : {}),
    });
  } catch {
    throw new OfflineError();
  }
  if (r.status === 401 && !path.startsWith('/api/auth/')) authEvents.dispatchEvent(new Event('unauthorized'));
  const body = await r.json().catch(() => null);
  if (!r.ok) throw new Error(body?.error ?? `Request failed (${r.status})`);
  return body as T;
}

// ---------- sign-in and team ----------

export interface AppAccess { projects?: 'admin' | 'staff'; quotes?: 'admin' | 'staff'; mcs?: 'admin' | 'staff'; outreach?: string }
export interface User { id: string; email: string; name: string; role: 'admin' | 'staff'; createdAt: string; apps?: AppAccess; viaHub?: boolean }

export type AppMode = 'quotes' | 'mcs' | 'projects' | 'hub';
export const getMe = () => api<{ user: User | null; setupNeeded: boolean; app?: AppMode; hubUrl?: string }>('/api/auth/me');
export const setUserApps = (id: string, apps: AppAccess) => api<User>(`/api/users/${encodeURIComponent(id)}/apps`, { json: { apps } });
export interface HubApp { id: 'projects' | 'quotes' | 'mcs' | 'outreach'; name: string; description: string; url: string; access: string | null }
export const listHubApps = () => api<{ ready: boolean; apps: HubApp[] }>('/api/hub/apps');
export const openHubApp = (id: string, next?: string) => api<{ url: string }>(`/api/hub/go/${encodeURIComponent(id)}`, { json: { next } });
export const signIn = (email: string, password: string) => api<{ user: User }>('/api/auth/login', { json: { email, password } });
export const signOut = async () => {
  // Forget the cached price list and sign-in on this device
  navigator.serviceWorker?.controller?.postMessage('clear-data');
  return api('/api/auth/logout', { method: 'POST' });
};
export const runSetup = (d: { code: string; name: string; email: string; password: string }) => api<{ user: User }>('/api/auth/setup', { json: d });
export const changeOwnPassword = (current: string, password: string) => api('/api/auth/password', { json: { current, password } });
export const listUsers = () => api<User[]>('/api/users');
export const addUser = (d: { name: string; email: string; role: User['role']; password: string }) => api<User>('/api/users', { json: d });
export const removeUser = (id: string) => api(`/api/users/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const setUserRole = (id: string, role: User['role']) => api<User>(`/api/users/${encodeURIComponent(id)}/role`, { json: { role } });
export const resetPassword = (id: string, password: string) => api(`/api/users/${encodeURIComponent(id)}/password`, { json: { password } });

// ---------- pricing ----------

// The last price list and settings loaded, so quotes can be priced on this device when offline
let lastCatalog: Catalog | null = null;
let lastSettings: Settings | null = null;
const offlineError = (e: unknown) => e instanceof OfflineError;

/** Price on the server; if it can't be reached, price here with the same rules */
async function priceRemoteOrLocal<I, R>(path: string, input: I, local: (i: I, c: Catalog, s: Settings) => R): Promise<R> {
  if (staticData) return local(input, staticData.catalog, staticData.settings);
  // A saved quote with locked prices is priced with the prices it was saved with: on the server
  // (which prices it with those prices and the latest pricing rules), or here when offline
  const lock = (input as { priceLock?: PriceLock | null }).priceLock;
  try {
    return await api<R>(path, { json: input });
  } catch (e) {
    if (offlineError(e) && lock?.catalog) return local(input, lock.catalog, lock.settings);
    if (offlineError(e) && lastCatalog && lastSettings) return local(input, lastCatalog, lastSettings);
    throw e;
  }
}

export async function fetchCatalog(refresh = false): Promise<Catalog> {
  if (staticData) return staticData.catalog;
  lastCatalog = await api<Catalog>(`/api/catalog${refresh ? '?refresh=1' : ''}`);
  return lastCatalog;
}

export const calculateResidential = (input: ResidentialInput) =>
  priceRemoteOrLocal<ResidentialInput, ResidentialResult>('/api/residential/calculate', input, priceResidential);

export const calculateCommercial = (input: CommercialInput) =>
  priceRemoteOrLocal<CommercialInput, CommercialResult>('/api/commercial/calculate', input, priceCommercial);

export async function fetchSettings(): Promise<Settings> {
  if (staticData) return staticData.settings;
  lastSettings = await api<Settings>('/api/settings');
  return lastSettings;
}

export const calculate = (input: QuoteInput) =>
  priceRemoteOrLocal<QuoteInput, QuoteResult>('/api/quote/calculate', input, priceQuote);

// ---------- admin uploads ----------

export interface UploadSummary {
  priceDate?: string;
  panels: number;
  inverters: number;
  batteries: number;
  bundles: number;
  skipped: number;
}

const upload = <T,>(path: string, file: File) =>
  api<T>(path, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file });

export interface DataStatus {
  midsummer: { priceDate: string | null; products: number; updatedAt?: string } | null;
  template: { bytes: number; updatedAt: string; problem: string | null } | null;
  extraProducts: { products: number; updatedAt?: string } | null;
  evTemplate: { bytes: number; updatedAt: string; problem: string | null } | null;
  suppliers: { name: string; slug: string; products: number; priceDate: string | null; updatedAt: string }[];
  evSuppliers: { name: string; slug: string; chargers: number; materials: number; priceDate: string | null; updatedAt: string }[];
}
export const getDataStatus = () => api<DataStatus>('/api/admin/data-status');

export const uploadTemplate = (file: File) => upload<{ bytes: number; kind: 'solar' | 'ev' }>('/api/admin/template', file);
export const uploadPriceList = (file: File) =>
  upload<{ kind: 'template' | 'midsummer'; priceDate?: string; suppliers: { name: string; products: number }[]; skipped: string[] }>('/api/admin/price-list', file);
export const removeSupplierList = (slug: string) => api(`/api/admin/suppliers/${encodeURIComponent(slug)}`, { method: 'DELETE' });
export const uploadEvPriceList = (file: File) =>
  upload<{ suppliers: { name: string; chargers: number; materials: number }[]; skipped: string[] }>('/api/admin/ev-price-list', file);
export const removeEvSupplierList = (slug: string) => api(`/api/admin/ev-suppliers/${encodeURIComponent(slug)}`, { method: 'DELETE' });
/** An AI assistant (Claude, ChatGPT) allowed to save draft quotes */
export interface AiConnection { id: string; userId: string; clientName: string; redirectHost: string; createdAt: string; lastUsedAt: string | null }
export const listConnections = () => api<AiConnection[]>('/api/connections');
export const revokeConnection = (id: string) => api(`/api/connections/${encodeURIComponent(id)}`, { method: 'DELETE' });

export interface DataChange { id: string; at: string; by: string; label: string }
export const listDataChanges = () => api<DataChange[]>('/api/admin/changes');
export const undoDataChange = () => api<{ undone: DataChange }>('/api/admin/changes/undo', { method: 'POST' });
export const uploadExtraProducts = (file: File) => upload<{ products: number }>('/api/admin/extra-products', file);

const gbp = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' });
export const money = (n: number) => gbp.format(n);
export const num = (n: number, dp = 0) =>
  n.toLocaleString('en-GB', { minimumFractionDigits: dp, maximumFractionDigits: dp });
export const uid = () => Math.random().toString(36).slice(2, 10);

/** " · Supplier" after a product name, only when the price list has more than one supplier */
export function supplierLabel(products: { supplier: string }[]) {
  const names = new Set(products.map((p) => p.supplier).filter((s) => s !== 'Additional products' && s !== 'Entered manually'));
  return (p: { supplier: string }) => (names.size > 1 ? ` · ${p.supplier}` : '');
}

// ---------- Google Drive backup ----------
export interface DriveStatus {
  configured: boolean; missing: string[]; connected: boolean; email: string | null; connectedBy: string | null; connectedAt: string | null;
  folderId: string | null; lastBackupAt: string | null; lastError: { at: string; message: string } | null; backedUpQuotes: number;
  job: { running: boolean; done: number; total: number; failed: number; startedAt: string; finishedAt?: string; message?: string } | null;
}
export const getDriveStatus = () => api<DriveStatus>('/api/drive/status');
export const disconnectDrive = () => api('/api/drive/disconnect', { method: 'POST' });
export const backUpAllToDrive = () => api<{ job: DriveStatus['job'] }>('/api/drive/backup-all', { method: 'POST' });
