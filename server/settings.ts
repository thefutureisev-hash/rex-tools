import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Settings } from '../shared/types';
import { DATA_DIR } from './paths';
import { readPrivateJson } from './storage';
import { uploadedChargers, uploadedMaterials } from './suppliers/evPriceList';

/** Repo defaults, overridden key by key by PRICE_DATA_DIR/settings.json when present. */
export async function getSettings(): Promise<Settings> {
  const base = JSON.parse(await readFile(path.join(DATA_DIR, 'settings.json'), 'utf8')) as Settings;
  const local = await readPrivateJson<Partial<Settings>>('settings.json');
  const s = local ? { ...base, ...local } : base;
  // EV chargers uploaded on the EV price list template replace the built-in list
  const [chargers, materials] = await Promise.all([uploadedChargers(), uploadedMaterials()]);
  return { ...s, ev: { ...s.ev, ...(chargers.length ? { chargers } : {}), materials } };
}
