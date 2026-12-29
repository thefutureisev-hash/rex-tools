/**
 * The same code runs three sites:
 * - quotes (default): the quote builder, quotes.rexperts.co.uk
 * - mcs: the MCS compliance app, mcs.rexperts.co.uk (APP_MODE=mcs)
 * - projects: enquiries and live projects, projects.rexperts.co.uk (APP_MODE=projects)
 * - hub: the single sign-in page with a tile for each app (APP_MODE=hub)
 * Each has its own data folder (PRICE_DATA_DIR) and its own logins; the hub signs people in to the others.
 */
export type AppMode = 'quotes' | 'mcs' | 'projects' | 'hub';
const mode = process.env.APP_MODE;
export const APP_MODE: AppMode = mode === 'mcs' || mode === 'projects' || mode === 'hub' ? mode : 'quotes';

/** API paths each app serves besides its own routes. The quote builder serves everything else. */
export const MODE_API: Record<Exclude<AppMode, 'quotes'>, string[]> = {
  mcs: ['/api/auth/', '/api/users', '/api/projects', '/api/compliance/'],
  projects: ['/api/auth/', '/api/users', '/api/pipeline'],
  hub: ['/api/auth/', '/api/users', '/api/hub/'],
};

/** The hub's address, so the apps can send people back to it (unset: no hub link, password sign-in only) */
export const HUB_URL = (process.env.HUB_URL ?? '').replace(/\/+$/, '');
