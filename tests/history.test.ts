import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

let dir = '';
let h: typeof import('../server/history');
let s: typeof import('../server/storage');
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'rex-history-'));
  process.env.PRICE_DATA_DIR = dir;
  s = await import('../server/storage');
  h = await import('../server/history');
});
const read = async (n: string) => readFile(path.join(dir, n), 'utf8').catch(() => null);
const there = async (n: string) => !!(await stat(path.join(dir, n)).catch(() => null));

describe('undoing price data changes', () => {
  it('puts price lists and templates back as they were, one change at a time', async () => {
    await s.writePrivateJson('midsummer.json', { v: 1 });
    await h.withHistory('Midsummer v2', 'Admin', [], () => s.writePrivateJson('midsummer.json', { v: 2 }));
    await h.withHistory('New supplier', 'Admin', [], () => s.writePrivateJson('suppliers/segen.json', { name: 'Segen' }));
    await h.withHistory('EV template', 'Admin', ['templates/ev-quote-template.pdf'], () => s.writePrivateFile('templates/ev-quote-template.pdf', new Uint8Array([1, 2, 3])));
    expect((await h.listChanges()).map((c) => c.label)).toEqual(['EV template', 'New supplier', 'Midsummer v2']);

    await h.undoLatest(); // the template didn't exist before, so it goes
    expect(await there('templates/ev-quote-template.pdf')).toBe(false);
    await h.undoLatest(); // the new supplier goes
    expect(await there('suppliers/segen.json')).toBe(false);
    expect(JSON.parse((await read('midsummer.json'))!)).toEqual({ v: 2 });
    await h.undoLatest(); // back to the first Midsummer sheet
    expect(JSON.parse((await read('midsummer.json'))!)).toEqual({ v: 1 });
    expect(await h.undoLatest()).toBeNull();
  });

  it('records nothing when the change fails', async () => {
    await expect(h.withHistory('Bad file', 'Admin', [], async () => { throw new Error('unreadable'); })).rejects.toThrow('unreadable');
    expect(await h.listChanges()).toEqual([]);
  });

  it('keeps the last 10 changes', async () => {
    for (let i = 0; i < 12; i++) await h.withHistory(`Change ${i}`, 'Admin', [], () => s.writePrivateJson('midsummer.json', { v: i }));
    const list = await h.listChanges();
    expect(list).toHaveLength(10);
    expect(list[0].label).toBe('Change 11');
  });
});
