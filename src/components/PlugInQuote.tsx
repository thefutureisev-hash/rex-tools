import { useEffect, useMemo, useRef, useState } from 'react';
import { discountLabel } from '../../shared/discountLabel';
import type { EvMaterial } from '../../shared/ev';
import { BRAND_LABEL, fromPreset, pricePlugIn, unitPriceOf, type PlugInBrand, type PlugInInput, type PlugInLine, type PlugInPreset } from '../../shared/plugIn';
import { plugInPdfData } from '../../shared/plugInDocs';
import { makePriceLock, type Settings } from '../../shared/types';
import { money, num, uid } from '../api';
import { makeEvPdf } from '../pdf';
import { useQuoteNumber } from '../reference';
import { useDraftImages } from '../useDraftImages';
import { ConfirmButton } from './ConfirmButton';
import { GeneratePdfButton } from './GeneratePdfButton';
import { PaymentScheduleEditor } from './PaymentScheduleEditor';
import { PriceLockBanner } from './PriceLockBanner';
import { PriceOverrideField } from './PriceOverrideField';
import { SaveBar, takeIncoming, useQuoteSaving, type IncomingQuote, type SaveContent } from './SaveBar';
import { ScopeNotes } from './ScopeNotes';
import { SearchSelect } from './SearchSelect';

const DRAFT_KEY = 'rex-plug-in-draft';

const blank = (settings?: Settings | null): PlugInInput => ({
  client: { name: '', address: '', phone: '', email: '' },
  reference: '',
  brand: 'ecoflow',
  system: '',
  capacityKwh: null,
  panels: null,
  clientSupplied: false,
  labour: [{ id: uid(), description: 'Installation, set-up and commissioning', unit: 'job', qty: 1, cost: 0, price: null }],
  materials: [],
  discount: { type: 'percent', value: 0 },
  vatRate: settings?.plugIn?.vatRate ?? 20,
});

function loadDraft(): PlugInInput {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (raw) return { ...blank(), ...JSON.parse(raw) };
  } catch { /* ignore */ }
  return blank();
}

/** Plug-in batteries (EcoFlow, Anker SOLIX): labour typed in, plus any materials */
export function PlugInQuote({ settings, incoming }: { settings: Settings | null; incoming?: IncomingQuote | null }) {
  const [q, setQ] = useState<PlugInInput>(loadDraft);
  const [internal, setInternal] = useState(true);
  const saving = useQuoteSaving('plug-in');
  const [image, setImage] = useDraftImages<{ bytes: Uint8Array; type: 'png' | 'jpg'; name?: string } | null>('plug-in', null);
  // A saved quote is priced with the settings it was saved with
  const priced = q.priceLock?.settings ?? settings;
  const s = priced?.plugIn ?? settings?.plugIn;

  useEffect(() => {
    const inc = takeIncoming(incoming, 'plug-in');
    if (!inc) return;
    setQ({ ...blank(settings), ...(inc.input as PlugInInput) });
    setImage(inc.images.sitePlan ?? null);
    saving.opened(inc.id);
  }, [incoming?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { try { localStorage.setItem(DRAFT_KEY, JSON.stringify(q)); } catch { /* ignore */ } }, [q]);

  const result = useMemo(() => (s ? pricePlugIn(q, s) : null), [q, s]);
  const set = <K extends keyof PlugInInput>(k: K, v: PlugInInput[K]) => setQ((x) => ({ ...x, [k]: v }));
  const setClient = (k: keyof PlugInInput['client'], v: string) => setQ((x) => ({ ...x, client: { ...x.client, [k]: v } }));
  const quoteNo = useQuoteNumber(q, setQ, (x) => x.reference, (x, reference) => ({ ...x, reference }));
  const pdfQuote = useRef(q);
  const lockPrices = (qq: PlugInInput): PlugInInput => (qq.priceLock || !settings ? qq : { ...qq, priceLock: makePriceLock(settings) });
  const title = (qq: PlugInInput) => qq.client.address || qq.client.name || 'Plug-in battery quote';
  const content = (qq: PlugInInput = q): SaveContent | null => (result ? {
    title: title(qq), client: qq.client.name, reference: qq.reference, total: result.gross, input: qq, images: { sitePlan: image },
  } : null);

  if (!s || !settings) return <main className="layout"><p className="muted">Loading…</p></main>;
  const forBrand = (ps: PlugInPreset[]) => ps.filter((p) => !p.brand || p.brand === q.brand);

  return (
    <main className="layout">
      <div className="form">
        <PriceLockBanner lock={q.priceLock} onUnlock={() => setQ((x) => ({ ...x, priceLock: null }))} />
        <section className="card">
          <div className="card-head">
            <h2>Client</h2>
            <ConfirmButton label="New quote" confirmLabel="Click again to clear" onConfirm={() => { setQ(blank(settings)); setImage(null); saving.reset(); }} />
          </div>
          <div className="grid">
            <label>Name<input value={q.client.name} onChange={(e) => setClient('name', e.target.value)} /></label>
            <label>Phone<input value={q.client.phone} onChange={(e) => setClient('phone', e.target.value)} /></label>
            <label className="span2">Address<input value={q.client.address} onChange={(e) => setClient('address', e.target.value)} /></label>
            <label>Email<input value={q.client.email} onChange={(e) => setClient('email', e.target.value)} /></label>
            <label>Our reference<input value={q.reference} onChange={(e) => quoteNo.typed(e.target.value)} />{quoteNo.auto && <span className="small muted">Next number, kept when saved</span>}</label>
            <label className="toggle span2 site-visit">
              <input type="checkbox" checked={!!q.estimate} onChange={(e) => set('estimate', e.target.checked)} />
              {q.estimate ? 'Estimate, no site visit yet: the quote says assumptions were made and the price may vary slightly' : 'Estimate, no site visit yet (tick to add this note; otherwise the quote is final)'}
            </label>
          </div>
        </section>

        <section className="card">
          <h2>Plug-in battery</h2>
          <p className="muted small">Used for the wording on the quote; the price comes from the labour and materials below.</p>
          <div className="grid">
            <label>Brand
              <div className="seg">
                {(Object.keys(BRAND_LABEL) as PlugInBrand[]).map((b) => (
                  <button key={b} type="button" className={q.brand === b ? 'on' : ''} onClick={() => set('brand', b)}>{BRAND_LABEL[b]}</button>
                ))}
              </div>
            </label>
            <label>Battery supplied by
              <div className="seg">
                <button type="button" className={!q.clientSupplied ? 'on' : ''} onClick={() => set('clientSupplied', false)}>REX (in materials)</button>
                <button type="button" className={q.clientSupplied ? 'on' : ''} onClick={() => set('clientSupplied', true)}>The client</button>
              </div>
            </label>
            <label className="span2">System (model)
              <input value={q.system} placeholder={q.brand === 'anker' ? 'e.g. Solarbank 3 Pro with 1 expansion battery' : q.brand === 'ecoflow' ? 'e.g. STREAM Ultra with 2 × AC Pro' : 'Make and model'}
                onChange={(e) => set('system', e.target.value)} />
            </label>
            <label>Usable storage (kWh, optional)
              <input type="number" min={0} step="0.01" value={q.capacityKwh ?? ''} onChange={(e) => set('capacityKwh', e.target.value === '' ? null : +e.target.value)} />
            </label>
            <label>Solar panels connected (optional)
              <input type="number" min={0} value={q.panels ?? ''} onChange={(e) => set('panels', e.target.value === '' ? null : +e.target.value)} />
            </label>
            <label className="span2">Photo or plan for the quote (optional image)
              <input type="file" accept="image/png,image/jpeg" onChange={async (e) => {
                const file = e.target.files?.[0];
                if (!file) { setImage(null); return; }
                setImage({ bytes: new Uint8Array(await file.arrayBuffer()), type: file.type === 'image/png' ? 'png' : 'jpg', name: file.name });
              }} />
              {image && <span className="small muted">{image.name ?? 'Image'} · <button type="button" className="link" onClick={() => setImage(null)}>Remove</button></span>}
            </label>
          </div>
        </section>

        <section className="card">
          <h2>Labour</h2>
          <p className="muted small">Type the rate charged; our cost is optional (for the margin). Shown on the quote as one installation line listing the work.</p>
          <Lines kind="labour" lines={q.labour} onChange={(v) => set('labour', v)} markup={s.labourMarkupPct} presets={forBrand(s.labourPresets)} catalogue={[]} />
        </section>

        <section className="card">
          <h2>Materials</h2>
          <p className="muted small">Each item is listed on the quote. Price left blank = our cost + {s.materialsMarkupPct}%.</p>
          <Lines kind="material" lines={q.materials} onChange={(v) => set('materials', v)} markup={s.materialsMarkupPct} presets={forBrand(s.materialPresets)} catalogue={settings.ev.materials ?? []} />
        </section>

        <ScopeNotes value={q.scopeNotes} onChange={(v) => set('scopeNotes', v)} />

        <section className="card">
          <h2>Discount, VAT &amp; payment terms</h2>
          <div className="grid">
            <PriceOverrideField value={q.priceOverride} onChange={(v) => set('priceOverride', v)} calculated={result?.net} />
            <label>Discount
              <div className="row">
                <input type="number" min={0} value={q.discount.value} onChange={(e) => set('discount', { ...q.discount, value: +e.target.value })} />
                <select value={q.discount.type} onChange={(e) => set('discount', { ...q.discount, type: e.target.value as 'percent' | 'amount' })}>
                  <option value="percent">%</option>
                  <option value="amount">£</option>
                </select>
              </div>
            </label>
            <label className="toggle span2">
              <input type="checkbox" checked={!!q.hideDiscount} onChange={(e) => set('hideDiscount', e.target.checked)} /> Hide the discount on the PDF (prices shown already reduced)
            </label>
            <label>VAT rate
              <select value={q.vatRate} onChange={(e) => set('vatRate', +e.target.value)}>
                <option value={20}>20% (standard)</option>
                <option value={5}>5%</option>
                <option value={0}>0%</option>
              </select>
            </label>
          </div>
          <h3>Payment schedule</h3>
          <PaymentScheduleEditor value={q.paymentSchedule} standard={s.paymentSchedule} onChange={(v) => set('paymentSchedule', v)} />
        </section>
      </div>

      <aside className="results">
        <div className="results-head">
          <h2>Quote</h2>
          <label className="toggle">
            <input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} /> Show cost &amp; margin
          </label>
        </div>
        {result && (
          <>
            <table className="lines">
              <tbody>
                {result.clientLines.map((l, i) => (
                  <tr key={i}>
                    <td>{l.description}{l.qty !== 1 ? ` × ${l.qty}` : ''}{l.detail ? <div className="small muted">{l.detail}</div> : null}</td>
                    <td className="n">{money(l.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="totals">
              {result.discount > 0 && <div><span>Subtotal</span><span>{money(result.subtotal)}</span></div>}
              {result.discount > 0 && <div className="good"><span>{discountLabel(result.discountPct)}</span><span>−{money(result.discount)}</span></div>}
              <div><span>Net</span><span>{money(result.net)}</span></div>
              <div><span>VAT ({q.vatRate}%)</span><span>{money(result.vat)}</span></div>
              <div className="grand"><span>Total</span><span>{money(result.gross)}</span></div>
              {internal && (
                <div className="internal">
                  <div className="small muted"><span>Materials cost</span><span>{money(result.costs.materials)}</span></div>
                  <div className="small muted"><span>Labour cost</span><span>{money(result.costs.labour)}</span></div>
                  <div><span>Cost</span><span>{money(result.cost)}</span></div>
                  <div><span>Margin</span><span>{money(result.profit)} ({num(result.profitPct, 1)}%)</span></div>
                </div>
              )}
            </div>
            <h3>Payment schedule</h3>
            <table className="lines">
              <tbody>
                {result.payments.map((p) => <tr key={p.label}><td>{p.pct}% · {p.label}</td><td className="n">{money(p.amount)}</td></tr>)}
              </tbody>
            </table>
            <SaveBar saving={saving} watch={q} content={async () => {
              const qq = lockPrices(await quoteNo.take());
              setQ(() => qq);
              return content(qq);
            }} />
            <GeneratePdfButton
              project={title(q)}
              kind="battery"
              disabled={!result.net}
              make={async () => {
                const qq = (pdfQuote.current = lockPrices(await quoteNo.take()));
                setQ(() => qq);
                return makeEvPdf(plugInPdfData(qq, result, qq.priceLock?.settings ?? settings, image ? { bytes: image.bytes, type: image.type } : undefined));
              }}
              onGenerated={(file) => { const c = content(pdfQuote.current); if (c) saving.save(c, { pdf: true, file }); }}
            />
            {result.warnings.map((w) => <p key={w} className="warn">{w}</p>)}
          </>
        )}
      </aside>
    </main>
  );
}

/** Labour or materials: quantity, our cost and the price to the client (blank = cost plus markup) */
function Lines({ kind, lines, onChange, markup, presets, catalogue }: {
  kind: 'labour' | 'material';
  lines: PlugInLine[];
  onChange: (v: PlugInLine[]) => void;
  markup: number;
  presets: PlugInPreset[];
  /** The uploaded materials list (EV price list), to pick from */
  catalogue: EvMaterial[];
}) {
  const setLine = (id: string, v: Partial<PlugInLine>) => onChange(lines.map((l) => (l.id === id ? { ...l, ...v } : l)));
  const numOr = (v: string) => (v === '' ? 0 : +v);
  const labour = kind === 'labour';
  const groups = new Map<string, EvMaterial[]>();
  for (const m of catalogue) {
    const g = m.category || 'Other';
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g)!.push(m);
  }
  return (
    <>
      {lines.length > 0 && (
        <div className="scroll-x">
          <table className="lines materials-table">
            <thead>
              <tr>
                <th>{labour ? 'Work' : 'Item'}</th><th>Unit</th><th className="n">Qty</th>
                <th className="n">{labour ? 'Our cost £ (optional)' : 'Our cost £ each'}</th>
                <th className="n">{labour ? 'Rate charged £' : 'Price £ each'}</th>
                <th className="n">Total</th><th />
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.id}>
                  <td><input value={l.description} placeholder={labour ? 'e.g. Installation and set-up' : 'Item'} onChange={(e) => setLine(l.id, { description: e.target.value })} /></td>
                  <td><input className="unit" value={l.unit} onChange={(e) => setLine(l.id, { unit: e.target.value })} /></td>
                  <td className="n"><input type="number" min={0} step="any" value={l.qty || ''} onChange={(e) => setLine(l.id, { qty: numOr(e.target.value) })} /></td>
                  <td className="n"><input type="number" min={0} step="0.01" value={l.cost || ''} onChange={(e) => setLine(l.id, { cost: numOr(e.target.value) })} /></td>
                  <td className="n"><input type="number" min={0} step="0.01" value={l.price ?? ''} placeholder={l.cost ? `${unitPriceOf({ ...l, price: null }, markup).toFixed(2)}` : ''}
                    title={`Blank = our cost + ${markup}%`} onChange={(e) => setLine(l.id, { price: e.target.value === '' ? null : +e.target.value })} /></td>
                  <td className="n">{money(unitPriceOf(l, markup) * (l.qty || 0))}</td>
                  <td><button type="button" className="link danger" title="Remove" onClick={() => onChange(lines.filter((x) => x.id !== l.id))}>✕</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="chips">
        {presets.map((p, i) => (
          <button type="button" key={`${p.description}-${p.unit}-${i}`} className="chip" onClick={() => onChange([...lines, fromPreset(p, uid())])}>
            + {p.description}{labour && p.unit !== 'job' ? ` (per ${p.unit})` : ''}
          </button>
        ))}
        {catalogue.length > 0 && (
          <SearchSelect className="add-material" value="" onChange={(e) => {
            const m = catalogue.find((x) => x.id === e.target.value);
            if (m) onChange([...lines, { id: uid(), materialId: m.id, description: m.name, unit: m.unit, cost: m.cost, qty: 1, price: null }]);
          }}>
            <option value="">+ Add from the materials list…</option>
            {[...groups.entries()].map(([g, ms]) => (
              <optgroup key={g} label={g}>
                {ms.map((m) => <option key={m.id} value={m.id}>{m.name} – £{m.cost.toFixed(2)} / {m.unit}{m.supplier ? ` · ${m.supplier}` : ''}</option>)}
              </optgroup>
            ))}
          </SearchSelect>
        )}
        <button type="button" className="chip" onClick={() => onChange([...lines, { id: uid(), description: '', unit: labour ? 'hour' : 'each', qty: 1, cost: 0, price: null }])}>+ Add {labour ? 'labour' : 'item'} by hand</button>
      </div>
    </>
  );
}
