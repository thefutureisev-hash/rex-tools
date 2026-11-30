import { useEffect, useMemo, useRef, useState } from 'react';
import { chargerBand } from '../../shared/ev';
import { priceEvCommercial, type EvCircuit, type EvCommercialInput } from '../../shared/evCommercial';
import { evCommercialPdfData } from '../../shared/quoteDocs';
import { makePriceLock, type Settings } from '../../shared/types';
import { money, num, uid } from '../api';
import { makeEvPdf } from '../pdf';
import { useQuoteNumber } from '../reference';
import { ConfirmButton } from './ConfirmButton';
import { CostInput, withOverride } from './CostInput';
import { GeneratePdfButton } from './GeneratePdfButton';
import { PaymentScheduleEditor } from './PaymentScheduleEditor';
import { PriceLockBanner } from './PriceLockBanner';
import { PriceOverrideField } from './PriceOverrideField';
import { SaveBar, takeIncoming, useQuoteSaving, type IncomingQuote, type SaveContent } from './SaveBar';
import { ScopeNotes } from './ScopeNotes';

const DRAFT_KEY = 'rex-ev-commercial-draft';

const circuit = (i: number, chargers = 2): EvCircuit => ({ id: uid(), name: `Circuit ${i}`, lengthM: 0, chargers });

const blank = (settings?: Settings | null): EvCommercialInput => ({
  client: { company: '', contact: '', address: '', phone: '', email: '' },
  reference: '',
  phase: 3,
  chargerId: settings?.ev.chargers.find((c) => chargerBand(c) === '22')?.id ?? settings?.ev.chargers[0]?.id ?? '',
  circuits: [circuit(1)],
  board: 'existing',
  mounting: 'wall',
  perPost: 2,
  extras: [],
  discount: { type: 'percent', value: 0 },
  vatRate: settings?.evCommercial?.vatRate ?? 20,
});

function loadDraft(): EvCommercialInput {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (raw) return { ...blank(), ...JSON.parse(raw) };
  } catch { /* ignore */ }
  return blank();
}

/** Commercial EV charging: circuits, supply, board and mounting, £ profit per charger */
export function EvCommercialQuote({ settings, incoming }: { settings: Settings | null; incoming?: IncomingQuote | null }) {
  const [q, setQ] = useState<EvCommercialInput>(loadDraft);
  const [internal, setInternal] = useState(true);
  const saving = useQuoteSaving('ev-commercial');
  const [image, setImage] = useState<{ bytes: Uint8Array; type: 'png' | 'jpg'; name?: string } | null>(null);
  // A saved quote is priced with the settings it was saved with
  const priced = q.priceLock?.settings ?? settings;
  const ev = priced?.ev;
  const s = priced?.evCommercial ?? settings?.evCommercial;

  useEffect(() => {
    const inc = takeIncoming(incoming, 'ev-commercial');
    if (!inc) return;
    setQ({ ...blank(settings), ...(inc.input as EvCommercialInput) });
    setImage(inc.images.sitePlan ?? null);
    saving.opened(inc.id);
  }, [incoming?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { try { localStorage.setItem(DRAFT_KEY, JSON.stringify(q)); } catch { /* ignore */ } }, [q]);
  // Pick a sensible charger once the price list has loaded
  useEffect(() => {
    if (settings && !settings.ev.chargers.some((c) => c.id === q.chargerId)) setQ((x) => ({ ...x, chargerId: blank(settings).chargerId }));
  }, [settings]); // eslint-disable-line react-hooks/exhaustive-deps

  const result = useMemo(() => (ev && s ? priceEvCommercial(q, ev, s) : null), [q, ev, s]);
  const set = <K extends keyof EvCommercialInput>(k: K, v: EvCommercialInput[K]) => setQ((x) => ({ ...x, [k]: v }));
  const setClient = (k: keyof EvCommercialInput['client'], v: string) => setQ((x) => ({ ...x, client: { ...x.client, [k]: v } }));
  const setCircuit = (id: string, c: Partial<EvCircuit>) => set('circuits', q.circuits.map((x) => (x.id === id ? { ...x, ...c } : x)));
  const setExtra = (i: number, k: 'description' | 'cost' | 'price', v: string) =>
    set('extras', q.extras.map((x, j) => (j === i ? { ...x, [k]: k === 'description' ? v : +v } : x)));
  const quoteNo = useQuoteNumber(q, setQ, (x) => x.reference, (x, reference) => ({ ...x, reference }));
  const pdfQuote = useRef(q);
  const lockPrices = (qq: EvCommercialInput): EvCommercialInput => (qq.priceLock || !settings ? qq : { ...qq, priceLock: makePriceLock(settings) });
  const title = (qq: EvCommercialInput) => qq.client.company || qq.client.address || qq.client.contact || 'Commercial EV quote';
  const content = (qq: EvCommercialInput = q): SaveContent | null => (result ? {
    title: title(qq), client: qq.client.company || qq.client.contact, reference: qq.reference,
    total: result.gross, input: qq, images: { sitePlan: image },
  } : null);

  if (!ev || !s) return <main className="layout"><p className="muted">Loading…</p></main>;
  const phaseName = q.phase === 3 ? 'three' : 'single';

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
            <label>Company<input value={q.client.company} onChange={(e) => setClient('company', e.target.value)} /></label>
            <label>Contact name<input value={q.client.contact} onChange={(e) => setClient('contact', e.target.value)} /></label>
            <label className="span2">Site address<input value={q.client.address} onChange={(e) => setClient('address', e.target.value)} /></label>
            <label>Phone<input value={q.client.phone} onChange={(e) => setClient('phone', e.target.value)} /></label>
            <label>Email<input value={q.client.email} onChange={(e) => setClient('email', e.target.value)} /></label>
            <label>Our reference<input value={q.reference} onChange={(e) => quoteNo.typed(e.target.value)} />{quoteNo.auto && <span className="small muted">Next number, kept when saved</span>}</label>
            <label className="toggle span2 site-visit">
              <input type="checkbox" checked={!!q.estimate} onChange={(e) => set('estimate', e.target.checked)} />
              {q.estimate ? 'Estimate, no site visit yet: the quote says assumptions were made and the price may vary slightly' : 'Estimate, no site visit yet (tick to add this note; otherwise the quote is final, subject to DNO approval)'}
            </label>
          </div>
        </section>

        <section className="card">
          <h2>Supply &amp; charger</h2>
          <div className="grid">
            <label>Supply
              <div className="seg">
                <button type="button" className={q.phase === 1 ? 'on' : ''} onClick={() => set('phase', 1)}>Single-phase</button>
                <button type="button" className={q.phase === 3 ? 'on' : ''} onClick={() => set('phase', 3)}>Three-phase</button>
              </div>
            </label>
            <label>Charger
              <select value={q.chargerId} onChange={(e) => set('chargerId', e.target.value)}>
                {[7, 22].map((p) => (
                  <optgroup key={p} label={p === 22 ? 'Three-phase (above 7.4 kW)' : 'Single-phase (up to 7.4 kW)'}>
                    {ev.chargers.filter((c) => chargerBand(c) === String(p)).map((c) => (
                      <option key={c.id} value={c.id}>{c.brand} {c.name} (cost £{num(c.cost)}){c.supplier ? ` · ${c.supplier}` : ''}</option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>
          </div>
        </section>

        <section className="card">
          <h2>Circuits</h2>
          <p className="muted small">One row per cable run from the board: its length and how many chargers it feeds.</p>
          <div className="circuits">
            <div className="circuit head small muted"><span>Circuit</span><span>Cable length (m)</span><span>Chargers on it</span><span /></div>
            {q.circuits.map((c) => (
              <div key={c.id} className="circuit">
                <input value={c.name} onChange={(e) => setCircuit(c.id, { name: e.target.value })} />
                <input type="number" min={0} value={c.lengthM || ''} placeholder="m" onChange={(e) => setCircuit(c.id, { lengthM: Math.max(0, +e.target.value) })} />
                <input type="number" min={1} value={c.chargers || ''} onChange={(e) => setCircuit(c.id, { chargers: Math.max(0, Math.round(+e.target.value)) })} />
                <button className="link danger" disabled={q.circuits.length < 2} onClick={() => set('circuits', q.circuits.filter((x) => x.id !== c.id))}>✕</button>
              </div>
            ))}
          </div>
          <div className="chips">
            <button className="chip" onClick={() => set('circuits', [...q.circuits, circuit(q.circuits.length + 1, q.circuits[q.circuits.length - 1]?.chargers || 1)])}>+ Circuit</button>
          </div>
          {result && <p className="small"><b>{result.chargers}</b> charger{result.chargers === 1 ? '' : 's'} on <b>{result.circuits}</b> circuit{result.circuits === 1 ? '' : 's'}, <b>{result.cableM} m</b> of cable{result.posts ? <>, <b>{result.posts}</b> post{result.posts === 1 ? '' : 's'}</> : null}.</p>}
        </section>

        <section className="card">
          <h2>Board &amp; mounting</h2>
          <div className="grid">
            <label>Distribution board
              <div className="seg">
                <button type="button" className={q.board === 'existing' ? 'on' : ''} onClick={() => set('board', 'existing')}>Use existing</button>
                <button type="button" className={q.board === 'new' ? 'on' : ''} onClick={() => set('board', 'new')}>New {phaseName}-phase board</button>
              </div>
            </label>
            <label>Mounting
              <div className="seg">
                <button type="button" className={q.mounting === 'wall' ? 'on' : ''} onClick={() => set('mounting', 'wall')}>Wall</button>
                <button type="button" className={q.mounting === 'post' ? 'on' : ''} onClick={() => set('mounting', 'post')}>Posts</button>
              </div>
            </label>
            {q.mounting === 'post' && (
              <label>Chargers per post
                <div className="seg">
                  <button type="button" className={q.perPost === 1 ? 'on' : ''} onClick={() => set('perPost', 1)}>1 (single)</button>
                  <button type="button" className={q.perPost === 2 ? 'on' : ''} onClick={() => set('perPost', 2)}>2 (double)</button>
                </div>
              </label>
            )}
            <label className="span2">Site plan for the quote (optional image)
              <input type="file" accept="image/png,image/jpeg" onChange={async (e) => {
                const file = e.target.files?.[0];
                if (!file) { setImage(null); return; }
                setImage({ bytes: new Uint8Array(await file.arrayBuffer()), type: file.type === 'image/png' ? 'png' : 'jpg', name: file.name });
              }} />
              {image && <span className="small muted">{image.name ?? 'Site plan'} · <button type="button" className="link" onClick={() => setImage(null)}>Remove</button></span>}
            </label>
          </div>
        </section>

        <section className="card">
          <h2>Extras</h2>
          <p className="muted small">Anything else (supply upgrade, trenching, signage, bay markings, load management, etc.). Enter our cost and the price to the client.</p>
          {q.extras.map((x, i) => (
            <div className="extra com" key={x.id}>
              <input placeholder="Description" value={x.description} onChange={(e) => setExtra(i, 'description', e.target.value)} />
              <input type="number" min={0} placeholder="Cost £" title="Our cost" value={x.cost || ''} onChange={(e) => setExtra(i, 'cost', e.target.value)} />
              <input type="number" min={0} placeholder="Price £" title="Price to the client" value={x.price || ''} onChange={(e) => setExtra(i, 'price', e.target.value)} />
              <button className="link danger" onClick={() => set('extras', q.extras.filter((y) => y.id !== x.id))}>✕</button>
            </div>
          ))}
          <div className="chips">
            <button className="chip" onClick={() => set('extras', [...q.extras, { id: uid(), description: '', cost: 0, price: 0 }])}>+ Extra</button>
          </div>
        </section>

        <ScopeNotes value={q.scopeNotes} onChange={(v) => set('scopeNotes', v)} />

        <section className="card">
          <h2>Discount, VAT &amp; payment terms</h2>
          <div className="grid">
            <PriceOverrideField value={q.priceOverride} onChange={(v) => set('priceOverride', v)} calculated={result?.net} label="Final price ex VAT (optional)" />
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
                  <div className="small muted"><span>Costs, whole job</span><span /></div>
                  {result.costLines.map((c) => (
                    <div key={c.key} className="small muted cost-row">
                      <span>{c.description}</span>
                      <CostInput value={c.amount} overridden={c.overridden} standard={c.standard}
                        onSet={(v) => set('costOverrides', withOverride(q.costOverrides, c.key, v))} />
                    </div>
                  ))}
                  <div className="small muted cost-row">
                    <span>Profit per charger</span>
                    <CostInput value={result.profitPerCharger} overridden={q.profitOverride != null} standard={result.standardProfit}
                      onSet={(v) => set('profitOverride', v)} />
                  </div>
                  <p className="small muted">Click a figure to change it for this quote; ↺ restores the standard.</p>
                  <div><span>Cost</span><span>{money(result.cost)}</span></div>
                  <div><span>Profit</span><span>{money(result.profit)} ({num(result.profitPct, 1)}%){result.chargers ? ` · ${money(result.profit / result.chargers)} per charger` : ''}</span></div>
                </div>
              )}
            </div>
            <h3>Payment schedule</h3>
            <table className="lines">
              <tbody>
                {result.payments.map((p) => <tr key={p.label}><td>{p.pct}% · {p.label}</td><td className="n">{money(p.amount)}</td></tr>)}
              </tbody>
            </table>
            <SaveBar saving={saving} content={async () => {
              const qq = lockPrices(await quoteNo.take());
              setQ(() => qq);
              return content(qq);
            }} />
            <GeneratePdfButton
              project={title(q)}
              kind="ev"
              disabled={!result.charger || !result.chargers || !settings}
              make={async () => {
                if (!settings) return null;
                const qq = (pdfQuote.current = lockPrices(await quoteNo.take()));
                setQ(() => qq);
                return makeEvPdf(evCommercialPdfData(qq, result, qq.priceLock?.settings ?? settings, image ? { bytes: image.bytes, type: image.type } : undefined));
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
