import type { Request, Response } from 'express';
import { getSettings } from './settings';
import { readPrivateJson, writePrivateJson } from './storage';

/**
 * Quote reference numbers, e.g. REX-1001, REX-1002… The next number is shown on a new
 * quote but only taken (allocated) when the quote is saved or a PDF is made, so
 * abandoned drafts don't use numbers up.
 */

const FILE = 'references.json';
let queue: Promise<unknown> = Promise.resolve();

async function next(): Promise<{ prefix: string; n: number }> {
  const s = (await getSettings()).references ?? { prefix: 'REX-', start: 1001 };
  const stored = await readPrivateJson<{ next: number }>(FILE);
  return { prefix: s.prefix, n: Math.max(stored?.next ?? s.start, s.start) };
}

export async function peekReference(_req: Request, res: Response) {
  const { prefix, n } = await next();
  res.json({ reference: `${prefix}${n}` });
}

export async function allocateReference(_req: Request, res: Response) {
  // One at a time, so two people saving together never get the same number
  const run = queue.then(async () => {
    const { prefix, n } = await next();
    await writePrivateJson(FILE, { next: n + 1 });
    return `${prefix}${n}`;
  });
  queue = run.catch(() => {});
  res.json({ reference: await run });
}
