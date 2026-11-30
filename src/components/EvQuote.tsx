import { useQuoteNumber } from '../reference';
import { ScopeNotes } from './ScopeNotes';
import { useEffect, useMemo, useRef, useState } from 'react';
import { priceEv, type EvInput } from '../../shared/ev';
import type { Settings } from '../../shared/types';
import { money, num, uid } from '../api';
import { ConfirmButton } from './ConfirmButton';
import { CostInput, withOverride } from './CostInput';
import { evPdfData } from '../../shared/quoteDocs';
import { makeEvPdf } from '../pdf';
import { GeneratePdfButton } from './GeneratePdfButton';
import { PaymentScheduleEditor } from './PaymentScheduleEditor';
import { SaveBar, takeIncoming, useQuoteSaving, type IncomingQuote, type SaveContent } from './SaveBar';

const DRAFT_KEY = 'rex-ev-draft';

const blank = (settings?: Settings | null): EvInput => ({
  client: { name: '', address: '', phone: '', email: '' },
  reference: '',
  chargerId: settings?.ev.chargers[0]?.id ?? 'easee-7',
  qty: 1,
  extras: [],
  discount: { type: 'percent', value: 0 },
  vatRate: settings?.ev.vatRate ?? 20,
});

function loadDraft(): EvInput {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (raw) return { ...blank(), ...JSON.parse(raw) };
  } catch { /* ignore */ }
  return blank();
}

/** Residential EV charger quotes: charger + materials + labour + profit, extras by hand */
export function EvQuote({ settings, incoming }: { settings: Settings | null; incoming?: IncomingQuote | null }) {
  const [q, setQ] = useState<EvInput>(loadDraft);
  const [internal, setInternal] = useState(true);
  const saving = useQuoteSaving('ev');
  // The site plan stays in memory (and is saved with the quote), not in the draft
  const [image, setImage] = useState<{ bytes: Uint8Array; type: 'png' | 'jpg'; name?: string } | null>(null);
  const ev = settings?.ev;

  useEffect(() => {
    const inc = takeIncoming(incoming, 'ev');
    if (!inc) return;
    setQ({ ...blank(settings), ...(inc.input as EvInput) });
    setImage(inc.images.sitePlan ?? null);
    saving.opened(inc.id);
  }, [incoming?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { try { localStorage.setItem(DRAFT_KEY, JSON.stringify(q)); } catch { /* ignore */ } }, [q]);

  // Pure arithmetic, so it's worked out here (and works offline)
  const result = useMemo(() => (ev ? priceEv(q, ev) : null), [q, ev]);
  const set = <K extends keyof EvInput>(k: K, v: EvInput[K]) => setQ((x) => ({ ...x, [k]: v }));
  const setClient = (k: keyof EvInput['client'], v: string) => setQ((x) => ({ ...x, client: { ...x.client, [k]: v } }));
  const setExtra = (i: number, k: 'description' | 'cost' | 'price', v: string) =>
    set('extras', q.extras.map((x, j) => (j === i ? { ...x, [k]: k === 'description' ? v : +v } : x)));
  const quoteNo = useQuoteNumber(q, setQ, (x) => x.reference, (x, reference) => ({ ...x, reference }));
  const pdfQuote = useRef(q);
  const content = (qq: EvInput = q): SaveContent | null => (result ? {
    title: qq.client.address || qq.client.name || 'EV charger quote', client: qq.client.name, reference: qq.reference,
    total: result.gross, input: qq, images: { sitePlan: image },
  } : null);

  if (!ev) return <main className="layout"><p className="muted">Loading…</p></main>;

  return (
    <main className="layout">
      <div className="form">
        <section className="card">
          <div className="card-head">
            <h2>Client</h2>
            <ConfirmButton label="New quote" confirmLabel="Click again to clear" onConfirm={() => { setQ(blank(settings)); setImage(null); saving.reset(); }} />
          </div>
          <div className="grid">
            <label>Name<input value={q.client.name} onChange={(e) => setClient('name', e.target.value)} /></label>
            <label>Phone<input value={q.client.phone} onChange={(e) => setClient('phone', e.target.value)} /></label>
            <label className="span2">Site address<input value={q.client.address} onChange={(e) => setClient('address', e.target.value)} /></label>
            <label>Email<input value={q.client.email} onChange={(e) => setClient('email', e.target.value)} /></label>
            <label>Our reference<input value={q.reference} onChange={(e) => quoteNo.typed(e.target.value)} />{quoteNo.auto && <span className="small muted">Next number, kept when saved</span>}</label>
            <label className="toggle span2 site-visit">
              <input type="checkbox" checked={!!q.estimate} onChange={(e) => set('estimate', e.target.checked)} />
              {q.estimate ? 'Estimate, no site visit yet: the quote says assumptions were made and the price may vary slightly' : 'Estimate, no site visit yet (tick to add this note; otherwise the quote is final, subject to DNO approval)'}
            </label>
          </div>
        </section>

        <section className="card">
          <h2>Charger</h2>
          <div className="grid">
            <label className="span2">Charger
              <select value={q.chargerId} onChange={(e) => set('chargerId', e.target.value)}>
                {[7, 22].map((p) => (
                  <optgroup key={p} label={`${p} kW ${p === 22 ? '(three-phase)' : '(single-phase)'}`}>
                    {ev.chargers.filter((c) => c.power === p).map((c) => (
                      <option key={c.id} value={c.id}>{c.brand} {c.name} (cost £{num(c.cost)})</option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>
            <label>Number of chargers
              <input type="number" min={1} value={q.qty} onChange={(e) => set('qty', Math.max(1, +e.target.value))} />
            </label>
            <label className="span2">Site plan for the quote (optional image)
              <input type="file" accept="image/png,image/jpeg" onChange={async (e) => {
                const file = e.target.files?.[0];
                if (!file) { setImage(null); return; }
                setImage({ bytes: new Uint8Array(await file.arrayBuffer()), type: file.type === 'image/png' ? 'png' : 'jpg', name: file.name });
              }} />
              {image && <span className="small muted">{image.name ?? 'Site plan'} · <button type="button" className="link" onClick={() => setImage(null)}>Remove</button></span>}
            </label>
          </div>
          <p className="muted small">
            Standard installation per charger: 7 kW £{ev.standard['7'].materials} materials + £{ev.standard['7'].labour} labour + £{ev.standard['7'].profit} profit;
            22 kW £{ev.standard['22'].materials} materials + £{ev.standard['22'].labour} labour + £{ev.standard['22'].profit} profit.
          </p>
        </section>

        <section className="card">
          <h2>Extras</h2>
          <p className="muted small">Anything beyond a standard installation (longer cable runs, groundworks, consumer unit, etc.). Enter our cost and the price to the client.</p>
          {q.extras.map((x, i) => (
            <div className="extra com" key={x.id}>
              <input placeholder="Description" value={x.description} onChange={(e) => setExtra(i, 'description', e.target.value)} />
              <input type="number" min={0} placeholder="Cost £" title="Our cost" value={x.cost || ''} onChange={(e) => setExtra(i, 'cost', e.target.value)} />
              <input type="number" min={0} placeholder="Price £" title="Price to the client" value={x.price || ''} onChange={(e) => setExtra(i, 'price', e.target.value)} />
              <button className="link danger" onClick={() => set('extras', q.extras.filter((y) => y.id !== x.id))}>✕</button>
            </div>
          ))}
          <div className="chips">
            {ev.extrasPresets.map((x) => (
              <button key={x.description} className="chip" onClick={() => set('extras', [...q.extras, { id: uid(), ...x }])}>+ {x.description} (£{num(x.price)})</button>
            ))}
            <button className="chip" onClick={() => set('extras', [...q.extras, { id: uid(), description: '', cost: 0, price: 0 }])}>+ Extra</button>
          </div>
        </section>

        <ScopeNotes value={q.scopeNotes} onChange={(v) => set('scopeNotes', v)} />

        <section className="card">
          <h2>Discount, VAT &amp; payment terms</h2>
          <div className="grid">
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
          <PaymentScheduleEditor value={q.paymentSchedule} standard={ev.paymentSchedule} onChange={(v) => set('paymentSchedule', v)} />
        </section>
      </div>

      <aside className="results">
        <div className="results-head">
          <h2>Quote</h2>
          <label className="toggle">
            <input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} /> Show cost &amp; profit
          </label>
        </div>
        {result && (
          <>
            <table className="lines">
              <tbody>
                {result.lines.map((l, i) => (
                  <tr key={i}>
                    <td>{l.description}{l.qty > 1 ? ` × ${l.qty}` : ''}</td>
                    <td className="n">{money(l.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="totals">
              {result.discount > 0 && <div><span>Subtotal</span><span>{money(result.subtotal)}</span></div>}
              {result.discount > 0 && <div className="good"><span>Discount</span><span>−{money(result.discount)}</span></div>}
              <div><span>Net</span><span>{money(result.net)}</span></div>
              <div><span>VAT ({q.vatRate}%)</span><span>{money(result.vat)}</span></div>
              <div className="grand"><span>Total</span><span>{money(result.gross)}</span></div>
              {internal && (
                <div className="internal">
                  <div className="small muted"><span>Per charger</span><span /></div>
                  {result.costLines.map((c) => (
                    <div key={c.key} className="small muted cost-row">
                      <span>{c.description}</span>
                      <CostInput value={c.amount} overridden={c.overridden} standard={c.standard}
                        onSet={(v) => set('costOverrides', withOverride(q.costOverrides, c.key, v))} />
                    </div>
                  ))}
                  <div className="small muted cost-row">
                    <span>Profit</span>
                    <CostInput value={result.profitPerCharger} overridden={q.profitOverride != null} standard={result.standardProfit}
                      onSet={(v) => set('profitOverride', v)} />
                  </div>
                  <p className="small muted">Click a figure to change it for this quote; ↺ restores the standard.</p>
                  <div><span>Cost (whole quote)</span><span>{money(result.cost)}</span></div>
                  <div><span>Profit</span><span>{money(result.profit)} ({num(result.profitPct, 1)}%)</span></div>
                </div>
              )}
            </div>
            <h3>Payment schedule</h3>
            <table className="lines">
              <tbody>
                {result.payments.map((p) => <tr key={p.label}><td>{p.pct}% · {p.label}</td><td className="n">{money(p.amount)}</td></tr>)}
              </tbody>
            </table>
            <SaveBar saving={saving} content={async () => content(await quoteNo.take())} />
            <GeneratePdfButton
              project={q.client.address || q.client.name || 'EV charger'}
              kind="ev"
              disabled={!result.charger || !settings}
              make={async () => {
                if (!settings) return null;
                const qq = (pdfQuote.current = await quoteNo.take());
                return makeEvPdf(evPdfData(qq, result, settings, image ? { bytes: image.bytes, type: image.type } : undefined));
              }}
              onGenerated={() => { const c = content(pdfQuote.current); if (c) saving.save(c, { pdf: true }); }}
            />
            {result.warnings.map((w) => <p key={w} className="warn">{w}</p>)}
          </>
        )}
      </aside>
    </main>
  );
}
