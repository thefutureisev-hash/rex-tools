import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import type { Request, Response } from 'express';
import { backUpQuoteDetails } from './drive';
import { PRIVATE_DIR, readPrivateJson, writePrivateJson } from './storage';

/**
 * Saved quotes, one JSON file per quote in PRIVATE_DIR/quotes (outside git, kept
 * across deploys). Site plan images are stored next to each quote in a separate
 * file so the list stays quick to read.
 */

export type QuoteKind = 'developer' | 'residential' | 'commercial' | 'ev' | 'ev-commercial' | 'heat-pump';

export interface SavedQuoteSummary {
  id: string;
  kind: QuoteKind;
  title: string;
  client: string;
  reference: string;
  /** Total inc. VAT (first option for commercial) */
  total: number;
  /** "issued" once a PDF has been generated */
  status: 'draft' | 'issued';
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  updatedBy: string;
  pdfAt?: string;
  /** Has site plan images saved */
  hasImages?: boolean;
  /** A solar quote that also includes EV charging */
  ev?: boolean;
  /** Saved by an AI assistant through the connector and not yet reviewed (cleared when a person saves it) */
  aiDraft?: { by: string; for: string; at: string; notes: string; grantId: string; reviewedAt?: string; reviewedBy?: string };
}

export interface SavedQuote extends SavedQuoteSummary {
  input: unknown;
}

export type SavedImages = Record<string, { type: 'png' | 'jpg'; name?: string; data: string }>;

const KINDS: QuoteKind[] = ['developer', 'residential', 'commercial', 'ev', 'ev-commercial', 'heat-pump'];
const validId = (id: unknown): id is string => typeof id === 'string' && /^[a-z0-9-]{6,40}$/i.test(id);
const file = (id: string) => `quotes/${id}.json`;
const imageFile = (id: string) => `quotes/${id}.images.json`;
const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.slice(0, max) : '');

export async function listQuotes(_req: Request, res: Response) {
  let names: string[] = [];
  try {
    names = await readdir(path.join(PRIVATE_DIR, 'quotes'));
  } catch { /* none yet */ }
  const all = await Promise.all(
    names.filter((n) => n.endsWith('.json') && !n.endsWith('.images.json') && !n.endsWith('.pdf.json'))
      .map((n) => readPrivateJson<SavedQuote>(`quotes/${n}`)),
  );
  const list: SavedQuoteSummary[] = all
    .filter((q): q is SavedQuote => !!q)
    .map(({ input: _input, ...summary }) => summary)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  res.json(list);
}

export async function getQuote(req: Request, res: Response) {
  const id = String(req.params.id);
  const q = validId(id) ? await readPrivateJson<SavedQuote>(file(id)) : null;
  if (!q) {
    res.status(404).json({ error: 'That quote was not found.' });
    return;
  }
  const images = q.hasImages ? await readPrivateJson<SavedImages>(imageFile(id)) : null;
  res.json({ ...q, images: images ?? {} });
}

export async function saveQuote(req: Request, res: Response) {
  const id = String(req.params.id);
  const b = req.body ?? {};
  if (!validId(id) || !KINDS.includes(b.kind) || typeof b.input !== 'object' || !b.input) {
    res.status(400).json({ error: 'Invalid quote.' });
    return;
  }
  const existing = await readPrivateJson<SavedQuote>(file(id));
  if (existing && existing.kind !== b.kind) {
    res.status(409).json({ error: 'A different kind of quote is already saved under this id.' });
    return;
  }
  const now = new Date().toISOString();
  const who = req.user!.name || req.user!.email;
  const images = b.images && typeof b.images === 'object' ? (b.images as SavedImages) : null;
  const q: SavedQuote = {
    id,
    kind: b.kind,
    title: str(b.title) || 'Untitled quote',
    client: str(b.client),
    reference: str(b.reference, 80),
    total: Number.isFinite(b.total) ? b.total : 0,
    status: b.pdf ? 'issued' : existing?.status ?? 'draft',
    createdAt: existing?.createdAt ?? now,
    createdBy: existing?.createdBy ?? who,
    updatedAt: now,
    updatedBy: who,
    pdfAt: b.pdf ? now : existing?.pdfAt,
    // Images are only replaced when sent; null leaves the saved ones
    hasImages: images ? Object.keys(images).length > 0 : existing?.hasImages ?? false,
    ev: !!b.ev,
    // An AI draft counts as reviewed once a person saves it; it can then no longer be changed by the assistant
    ...(existing?.aiDraft ? { aiDraft: { ...existing.aiDraft, reviewedAt: existing.aiDraft.reviewedAt ?? now, reviewedBy: existing.aiDraft.reviewedBy ?? who } } : {}),
    input: b.input,
  };
  if (images) await writePrivateJson(imageFile(id), images);
  await writePrivateJson(file(id), q);
  // Keep the Drive copy of the details up to date (with a PDF, its upload does this)
  if (!b.pdf) backUpQuoteDetails(q);
  const { input: _input, ...summary } = q;
  res.json(summary);
}

export async function deleteQuote(req: Request, res: Response) {
  const id = String(req.params.id);
  if (!validId(id)) {
    res.status(400).json({ error: 'Invalid quote.' });
    return;
  }
  const q = await readPrivateJson<SavedQuote>(file(id));
  if (!q) {
    res.status(404).json({ error: 'That quote was not found.' });
    return;
  }
  const who = req.user!.name || req.user!.email;
  if (req.user!.role !== 'admin' && q.createdBy !== who && q.aiDraft?.for !== req.user!.id) {
    res.status(403).json({ error: 'Only an admin or the person who created it can delete this quote.' });
    return;
  }
  await rm(path.join(PRIVATE_DIR, file(id)), { force: true });
  await rm(path.join(PRIVATE_DIR, imageFile(id)), { force: true });
  await rm(path.join(PRIVATE_DIR, `quotes/${id}.pdf`), { force: true });
  await rm(path.join(PRIVATE_DIR, `quotes/${id}.pdf.json`), { force: true });
  res.json({ ok: true });
}
