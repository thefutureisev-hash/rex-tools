import { describe, expect, it } from 'vitest';
import catalogProducts from '../data/sample-catalog.json';
import settingsJson from '../data/settings.json';
import { priceQuote } from '../shared/pricing';
import { developerPdfData } from '../shared/quoteDocs';
import { notesAndExclusions } from '../shared/terms';
import type { Catalog, Product, QuoteInput, Settings } from '../shared/types';

const settings = settingsJson as unknown as Settings;
const products = (catalogProducts as Omit<Product, 'supplier'>[]).map((p) => ({ ...p, supplier: 'test' })) as Product[];
const catalog: Catalog = { source: 'test', live: true, fetchedAt: '', products };
const all = (k: Parameters<typeof notesAndExclusions>[0]) => notesAndExclusions(k).flatMap((s) => [s.heading, ...s.paragraphs]).join('\n');

describe('notes and exclusions', () => {
  const base = { validityDays: 30, validUntil: '20 January 2027' };

  it('makes clear that anything not in the scope is not included', () => {
    for (const kind of ['residential', 'commercial', 'developer'] as const) {
      const t = all({ kind, ...base });
      expect(t).toMatch(/Anything not expressly described there is not included/);
      expect(t).toMatch(/examples only and are not a complete list/);
      expect(t).toMatch(/variation/);
      expect(t).toMatch(/wired data cable/);
      expect(t).toMatch(/Wireless \(Wi-Fi\) connections.*are not included/);
      expect(t).toContain('valid for 30 days, until 20 January 2027');
    }
  });

  it('gives home owners their cancellation rights, and business clients late payment terms', () => {
    expect(all({ kind: 'residential', ...base })).toMatch(/14 days.*Consumer Contracts Regulations 2013/);
    expect(all({ kind: 'residential', ...base })).not.toMatch(/Late Payment/);
    expect(all({ kind: 'developer', ...base })).toMatch(/Late Payment of Commercial Debts/);
    expect(all({ kind: 'developer', ...base })).not.toMatch(/Consumer Contracts/);
  });

  it('says AC works are by others when switched off', () => {
    expect(all({ kind: 'developer', ...base, acByOthers: true })).toMatch(/AC works are not included\. REX's work ends at the AC isolator/);
    expect(all({ kind: 'developer', ...base })).not.toMatch(/AC works are not included/);
  });
});

describe('developer AC works switch', () => {
  const panel = products.find((p) => p.category === 'panel')!;
  const quote = (o: Partial<QuoteInput>): QuoteInput => ({
    projectType: 'new_build', project: { clientName: 'Dev Ltd', siteName: 'Site', siteAddress: '', reference: '' },
    houseTypes: [{ id: 'a', name: 'Type A', plots: 4, panelSku: panel.sku, panelCount: 8, roofType: 'pitched_tile', orientation: 'S', arrays: 1, phase: 1,
      batterySku: null, inverterSku: null, dcCableMetres: 0, scaffoldPerPlot: 0, acConnection: 'existing_board' }],
    extras: [], discount: { type: 'percent', value: 0 }, vatRate: 0, ...o,
  } as QuoteInput);

  it('connects to the existing board when on', () => {
    const q = quote({});
    const r = priceQuote(q, catalog, settings);
    expect(r.houseTypes[0].lines.some((l) => l.key === 'ac-connection')).toBe(true);
    const d = developerPdfData(q, r, settings, catalog);
    expect(d.sections[0].scope.rows.electrical[0]).toMatch(/existing fuse board by REX/);
    expect(d.terms.exclusions).toMatch(/^None\. Only the items described/);
  });

  it('drops the AC connection and says AC works are by others when off', () => {
    const q = quote({ acWorks: false });
    const r = priceQuote(q, catalog, settings);
    expect(r.houseTypes[0].lines.some((l) => l.key === 'ac-connection')).toBe(false);
    const d = developerPdfData(q, r, settings, catalog);
    expect(d.sections[0].scope.rows.electrical[0]).toMatch(/AC works by others/);
    expect(d.terms.exclusions).toMatch(/AC works from the AC isolator onwards/);
    expect(d.terms.page!.flatMap((s) => s.paragraphs).join(' ')).toMatch(/AC works are not included/);
  });
});
