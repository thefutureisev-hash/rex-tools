import { SearchSelect } from './SearchSelect';
import { discountLabel } from '../../shared/discountLabel';
import { useDraftImages } from '../useDraftImages';
import { PriceOverrideField } from './PriceOverrideField';
import { makePriceLock } from '../../shared/types';
import { PriceLockBanner } from './PriceLockBanner';
import { useQuoteNumber } from '../reference';
import { ScopeNotes } from './ScopeNotes';
import { EvScopeEditor } from './EvScopeEditor';
import { useEffect, useMemo, useRef, useState } from 'react';
import { chargerBand, priceEv, priceEvOptions, type EvInput, type EvOption } from '../../shared/ev';
import type { Settings } from '../../shared/types';
import { money, num, uid } from '../api';
import { ConfirmButton } from './ConfirmButton';
import { CostInput, withOverride } from './CostInput';
import { evPdfData } from '../../shared/quoteDocs';
import { makeEvPdf } from '../pdf';
import { GeneratePdfButton } from './GeneratePdfButton';
import { MaterialsEditor } from './MaterialsEditor';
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
  const [image, setImage] = useDraftImages<{ bytes: Uint8Array; type: 'png' | 'jpg'; name?: string } | null>('ev', null);
  // A saved quote is priced with the settings it was saved with
  const ev = (q.priceLock?.settings ?? settings)?.ev;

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
  const optionResults = useMemo(() => (ev ? priceEvOptions(q, ev) : []), [q, ev]);
  const LETTERS = 'BCDEFGH';
  const setOption = (id: string, o: Partial<EvOption>) => set('options', (q.options ?? []).map((x) => (x.id === id ? { ...x, ...o } : x)));
  const set = <K extends keyof EvInput>(k: K, v: EvInput[K]) => setQ((x) => ({ ...x, [k]: v }));
  const setClient = (k: keyof EvInput['client'], v: string) => setQ((x) => ({ ...x, client: { ...x.client, [k]: v } }));
  const setExtra = (i: number, k: 'description' | 'cost' | 'price', v: string) =>
    set('extras', q.extras.map((x, j) => (j === i ? { ...x, [k]: k === 'description' ? v : +v } : x)));
  const quoteNo = useQuoteNumber(q, setQ, (x) => x.reference, (x, reference) => ({ ...x, reference }));
  const pdfQuote = useRef(q);
  // Saving (or making a PDF) locks the quote to today's charger and install prices
  const lockPrices = (qq: EvInput): EvInput => (qq.priceLock || !settings ? qq : { ...qq, priceLock: makePriceLock(settings) });
  const content = (qq: EvInput = q): SaveContent | null => (result ? {
    title: qq.client.address || qq.client.name || 'EV charger quote', client: qq.client.name, reference: qq.reference,
    total: result.gross, input: qq, images: { sitePlan: image },
  } : null);

  if (!ev) return <main className="layout"><p className="muted">Loading…</p></main>;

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
              <SearchSelect value={q.chargerId} onChange={(e) => set('chargerId', e.target.value)}>
                {[7, 22].map((p) => (
                  <optgroup key={p} label={p === 22 ? 'Three-phase (above 7.4 kW)' : 'Single-phase (up to 7.4 kW)'}>
                    {ev.chargers.filter((c) => chargerBand(c) === String(p)).map((c) => (
                      <option key={c.id} value={c.id}>{c.brand} {c.name} (cost £{num(c.cost)}){c.supplier ? ` · ${c.supplier}` : ""}</option>
                    ))}
                  </optgroup>
                ))}
              </SearchSelect>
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
          <h2>Materials</h2>
          <MaterialsEditor
            value={q.materials}
            onChange={(v) => set('materials', v ?? null)}
            catalogue={ev.materials ?? []}
            standardText={`£${ev.standard[chargerBand(result?.charger)].materials} per charger`}
          />
          <p className="muted small">On the PDF the charger, materials and installation are one line at the full price; the items stay internal.</p>
        </section>

        <section className="card">
          <div className="card-head">
            <h2>Options</h2>
            {(q.options?.length ?? 0) > 0 && (
              <label className="inline-name">Main option name
                <input value={q.name ?? ''} placeholder="Option A" onChange={(e) => set('name', e.target.value)} />
              </label>
            )}
          </div>
          <p className="muted small">
            The charger above is the main option. Add an <b>alternative</b> (e.g. a different charger, instead) or something <b>in addition</b> (e.g. a second charger, on top). Each gets its own cost page in the PDF.
          </p>
          {(q.options ?? []).map((o) => {
            const r = optionResults.find((x) => x.id === o.id);
            return (
              <div key={o.id} className="ev-option">
                <input className="title-input" value={o.name} onChange={(e) => setOption(o.id, { name: e.target.value })} />
                <div className="seg">
                  <button type="button" className={o.relation === 'alternative' ? 'on' : ''} onClick={() => setOption(o.id, { relation: 'alternative' })}>Alternative (OR)</button>
                  <button type="button" className={o.relation === 'addition' ? 'on' : ''} onClick={() => setOption(o.id, { relation: 'addition' })}>In addition (AND)</button>
                </div>
                <SearchSelect value={o.chargerId} onChange={(e) => setOption(o.id, { chargerId: e.target.value })}>
                  {ev.chargers.map((c) => <option key={c.id} value={c.id}>{c.brand} {c.name} (cost £{num(c.cost)}){c.supplier ? ` · ${c.supplier}` : ""}</option>)}
                </SearchSelect>
                <label className="inline">Chargers<input type="number" min={1} value={o.qty} onChange={(e) => setOption(o.id, { qty: Math.max(1, +e.target.value) })} /></label>
                <span className="small">{r ? `${money(r.net)} + VAT = ${money(r.gross)}` : ''}</span>
                <button className="link danger" onClick={() => set('options', (q.options ?? []).filter((x) => x.id !== o.id))}>✕</button>
                <span className="small muted span-all">
                  {o.relation === 'alternative' ? 'Instead of the main option: priced with the same extras, discount and labour.' : 'On top of whichever option the client chooses: just these chargers, no extras.'}
                </span>
                <div className="span-all">
                  <MaterialsEditor
                    value={o.materials}
                    onChange={(v) => setOption(o.id, { materials: v })}
                    catalogue={ev.materials ?? []}
                    standardText={`£${ev.standard[chargerBand(r?.charger)].materials} per charger`}
                    inherit={o.relation === 'alternative' ? `Same as ${q.name || 'Option A'}` : undefined}
                  />
                </div>
                <div className="span-all">
                  <PriceOverrideField value={o.priceOverride} onChange={(v) => setOption(o.id, { priceOverride: v })} calculated={r?.net} label={`Final price ex VAT for ${o.name} (optional)`} />
                </div>
              </div>
            );
          })}
          <div className="chips">
            <button className="chip" onClick={() => set('options', [...(q.options ?? []), {
              id: uid(), name: `Option ${LETTERS[q.options?.length ?? 0] ?? (q.options?.length ?? 0) + 2}`, chargerId: q.chargerId, qty: 1, relation: 'alternative',
            }])}>+ Add option</button>
          </div>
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

        <EvScopeEditor
          value={q.scopeText}
          onChange={(v) => set('scopeText', v)}
          auto={() => {
            const sc = settings && result ? evPdfData({ ...q, scopeText: null }, result, q.priceLock?.settings ?? settings).scope : null;
            const para = (h: string) => sc?.summary.find((x) => x.heading === h)?.text ?? '';
            return { intro: (sc?.intro ?? []).join('\n\n'), summary: [para('Project summary'), para('Electrical works'), para('Warranty')] };
          }}
        />

        <ScopeNotes value={q.scopeNotes} onChange={(v) => set('scopeNotes', v)} fitEv />

        <section className="card">
          <h2>Discount, VAT &amp; payment terms</h2>
          <div className="grid">
            <PriceOverrideField value={q.priceOverride} onChange={(v) => set('priceOverride', v)} calculated={result?.net} label={`Final price ex VAT${(q.options?.length ?? 0) > 0 ? ` for ${q.name || 'Option A'}` : ''} (optional)`} />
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
              {result.discount > 0 && <div className="good"><span>{discountLabel(result.discountPct)}</span><span>−{money(result.discount)}</span></div>}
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
            {optionResults.length > 0 && (
              <>
                <h3>Options</h3>
                <table className="lines">
                  <tbody>
                    <tr><td>{q.name || 'Option A'} (main)</td><td className="n">{money(result.gross)}</td></tr>
                    {optionResults.map((o) => (
                      <tr key={o.id}>
                        <td>{o.name} {o.relation === 'addition' ? '(in addition)' : '(alternative)'}</td>
                        <td className="n">{o.relation === 'addition' ? `+ ${money(o.gross)}` : money(o.gross)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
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
              project={q.client.address || q.client.name || 'EV charger'}
              kind="ev"
              disabled={!result.charger || !settings}
              make={async () => {
                if (!settings) return null;
                const qq = (pdfQuote.current = lockPrices(await quoteNo.take()));
                setQ(() => qq);
                return makeEvPdf(evPdfData(qq, result, qq.priceLock?.settings ?? settings, image ? { bytes: image.bytes, type: image.type } : undefined));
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
