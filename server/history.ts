import { cp, mkdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { PRIVATE_DIR, readPrivateJson, writePrivateJson } from './storage';

/**
 * Keeps the price data as it was before each upload or removal, so the latest
 * change can be undone. Each change saves a copy of all price lists (they're
 * small), plus the quotation template it replaces, in PRICE_DATA_DIR/history/<id>.
 * The 10 most recent changes are kept.
 */

/** The price data copied with every change */
const PRICE_FILES = ['midsummer.json', 'extra-products.json'];
const PRICE_DIRS = ['suppliers', 'ev-suppliers'];
const KEEP = 10;
const INDEX = 'history/index.json';

export interface Change {
  id: string;
  at: string;
  by: string;
  /** e.g. "Midsummer price sheet uploaded" */
  label: string;
  /** Other files saved with this change (a template), and whether each existed */
  extra: { name: string; existed: boolean }[];
}

const abs = (name: string) => path.join(PRIVATE_DIR, name);
const exists = async (p: string) => !!(await stat(p).catch(() => null));

export async function listChanges(): Promise<Change[]> {
  return (await readPrivateJson<Change[]>(INDEX)) ?? [];
}

/** Copies the current price data (and any extra files) before a change. */
export async function snapshot(label: string, by: string, extra: string[] = []): Promise<Change> {
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const dir = abs(`history/${id}`);
  await mkdir(dir, { recursive: true });
  for (const name of [...PRICE_FILES, ...PRICE_DIRS]) {
    if (await exists(abs(name))) await cp(abs(name), path.join(dir, name), { recursive: true });
  }
  const extraInfo: Change['extra'] = [];
  for (const name of extra) {
    const existed = await exists(abs(name));
    if (existed) await cp(abs(name), path.join(dir, 'extra', name), { recursive: true });
    extraInfo.push({ name, existed });
  }
  return { id, at: new Date().toISOString(), by, label, extra: extraInfo };
}

/** Records a snapshot once the change has gone through, and drops the oldest. */
export async function commit(change: Change) {
  const list = [change, ...(await listChanges())];
  for (const old of list.slice(KEEP)) await rm(abs(`history/${old.id}`), { recursive: true, force: true });
  await writePrivateJson(INDEX, list.slice(0, KEEP));
}

/** Throws away a snapshot when the change failed (e.g. a file that couldn't be read). */
export async function discard(change: Change) {
  await rm(abs(`history/${change.id}`), { recursive: true, force: true });
}

/** Runs a change with a snapshot taken first; the snapshot is kept only if it succeeds. */
export async function withHistory<T>(label: string, by: string, extra: string[], fn: () => Promise<T>): Promise<T> {
  const change = await snapshot(label, by, extra);
  try {
    const out = await fn();
    await commit(change);
    return out;
  } catch (e) {
    await discard(change);
    throw e;
  }
}

/** Puts the price data (and template) back as it was before the latest change. */
export async function undoLatest(): Promise<Change | null> {
  const [latest, ...rest] = await listChanges();
  if (!latest) return null;
  const dir = abs(`history/${latest.id}`);
  for (const name of [...PRICE_FILES, ...PRICE_DIRS]) {
    await rm(abs(name), { recursive: true, force: true });
    if (await exists(path.join(dir, name))) await cp(path.join(dir, name), abs(name), { recursive: true });
  }
  for (const { name, existed } of latest.extra) {
    await rm(abs(name), { recursive: true, force: true });
    if (existed) {
      await mkdir(path.dirname(abs(name)), { recursive: true });
      await cp(path.join(dir, 'extra', name), abs(name), { recursive: true });
    }
  }
  await rm(dir, { recursive: true, force: true });
  await writePrivateJson(INDEX, rest);
  return latest;
}
