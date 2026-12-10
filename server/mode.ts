/**
 * The same code runs two sites:
 * - quotes (default): the quote builder, quotes.rexperts.co.uk
 * - mcs: the MCS compliance app, mcs.rexperts.co.uk (APP_MODE=mcs), with its own logins and data folder
 */
export type AppMode = 'quotes' | 'mcs';
export const APP_MODE: AppMode = process.env.APP_MODE === 'mcs' ? 'mcs' : 'quotes';

/** API paths the MCS app serves (besides sign-in): its team, job files and company records */
export const MCS_API = ['/api/auth/', '/api/users', '/api/projects', '/api/compliance/'];
