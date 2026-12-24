import { EvJobEditor } from './EvJobEditor';
import { discountLabel } from '../../shared/discountLabel';
import { useDraftImages } from '../useDraftImages';
import { useEffect, useMemo, useRef, useState } from 'react';
import { chargerBand } from '../../shared/ev';
import { partsOf, priceEvCommercial, priceEvCommercialOptions, type EvCommercialInput, type EvCommercialOption, type EvCommercialParts } from '../../shared/evCommercial';
import { evCommercialPdfData } from '../../shared/quoteDocs';
import { makePriceLock, type Settings } from '../../shared/types';
import { money, num, uid } from '../api';
import { makeEvPdf } from '../pdf';
import { useQuoteNumber } from '../reference';
import { ConfirmButton } from './ConfirmButton';
import { GeneratePdfButton } from './GeneratePdfButton';
import { PaymentScheduleEditor } from './PaymentScheduleEditor';
import { PriceLockBanner } from './PriceLockBanner';
import { PriceOverrideField } from './PriceOverrideField';
import { SaveBar, takeIncoming, useQuoteSaving, type IncomingQuote, type SaveContent } from './SaveBar';
import { ScopeNotes } from './ScopeNotes';

const DRAFT_KEY = 'rex-ev-commercial-draft-v2';

const blank = (settings?: Settings | null): EvCommercialInput => ({
  client: { company: '', contact: '', address: '', phone: '', email: '' },
  reference: '',
  phase: 3,
  mounting: 'wall',
  newBoard: false,
  chargers: [{ id: uid(), chargerId: settings?.ev.chargers.find((c) => chargerBand(c) === '22')?.id ?? settings?.ev.chargers[0]?.id ?? '', qty: 2 }],
  materials: [],
  labour: [],
  other: [],
  profit: { mode: 'perCharger', value: settings?.evCommercial?.profitPerCharger ?? 500 },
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
  const [active, setActive] = useState<string>('main');
  const saving = useQuoteSaving('ev-commercial');
  const [image, setImage] = useDraftImages<{ bytes: Uint8Array; type: 'png' | 'jpg'; name?: string } | null>('ev-commercial', null);
  // A saved quote is priced with the settings it was saved with
  const priced = q.priceLock?.settings ?? settings;
  const ev = priced?.ev;
  const s = priced?.evCommercial ?? settings?.evCommercial;

  useEffect(() => {
    const inc = takeIncoming(incoming, 'ev-commercial');
    if (!inc) return;
    setQ({ ...blank(settings), ...(inc.input as EvCommercialInput) });
    setImage(inc.images.sitePlan ?? null);
    setActive('main');
    saving.opened(inc.id);
  }, [incoming?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { try { localStorage.setItem(DRAFT_KEY, JSON.stringify(q)); } catch { /* ignore */ } }, [q]);
  // Pick a sensible charger once the price list has loaded
  useEffect(() => {
    if (settings && q.chargers.some((l) => !settings.ev.chargers.some((c) => c.id === l.chargerId))) {
      const id = blank(settings).chargers[0].chargerId;
      setQ((x) => ({ ...x, chargers: x.chargers.map((l) => (settings.ev.chargers.some((c) => c.id === l.chargerId) ? l : { ...l, chargerId: id })) }));
    }
  }, [settings]); // eslint-disable-line react-hooks/exhaustive-deps

  const result = useMemo(() => (ev && s ? priceEvCommercial(q, ev, s) : null), [q, ev, s]);
  const optionResults = useMemo(() => (ev && s ? priceEvCommercialOptions(q, ev, s) : []), [q, ev, s]);
  const set = <K extends keyof EvCommercialInput>(k: K, v: EvCommercialInput[K]) => setQ((x) => ({ ...x, [k]: v }));
  // Which option the costing sections are editing: the main one, or a further option
  const options = q.options ?? [];
  const activeOption = options.find((o) => o.id === active) ?? null;
  const cur: EvCommercialParts = activeOption ?? q;
  const setPart = <K extends keyof EvCommercialParts>(k: K, v: EvCommercialParts[K]) => setQ((x) => (
    activeOption ? { ...x, options: (x.options ?? []).map((o) => (o.id === activeOption.id ? { ...o, [k]: v } : o)) } : { ...x, [k]: v }
  ));
  const setOption = (id: string, o: Partial<EvCommercialOption>) => set('options', options.map((x) => (x.id === id ? { ...x, ...o } : x)));
  const LETTERS = 'BCDEFGH';
  const addOption = () => {
    const id = uid();
    set('options', [...options, { ...partsOf(cur), id, name: `Option ${LETTERS[options.length] ?? options.length + 2}`, relation: 'alternative' }]);
    setActive(id);
  };
  const view = (activeOption ? optionResults.find((x) => x.id === activeOption.id) : null) ?? result;
  const mainName = q.name || 'Option A';
  const activeName = activeOption ? activeOption.name : mainName;
  const setClient = (k: keyof EvCommercialInput['client'], v: string) => setQ((x) => ({ ...x, client: { ...x.client, [k]: v } }));
  const quoteNo = useQuoteNumber(q, setQ, (x) => x.reference, (x, reference) => ({ ...x, reference }));
  const pdfQuote = useRef(q);
  const lockPrices = (qq: EvCommercialInput): EvCommercialInput => (qq.priceLock || !settings ? qq : { ...qq, priceLock: makePriceLock(settings) });
  const title = (qq: EvCommercialInput) => qq.client.company || qq.client.address || qq.client.contact || 'Commercial EV quote';
  const content = (qq: EvCommercialInput = q): SaveContent | null => (result ? {
    title: title(qq), client: qq.client.company || qq.client.contact, reference: qq.reference,
    total: result.gross, input: qq, images: { sitePlan: image },
  } : null);

  if (!ev || !s) return <main className="layout"><p className="muted">Loading…</p></main>;

  return (
    <main className="layout">
      <div className="form">
        <PriceLockBanner lock={q.priceLock} onUnlock={() => setQ((x) => ({ ...x, priceLock: null }))} />
        <section className="card">
          <div className="card-head">
            <h2>Client</h2>
            <ConfirmButton label="New quote" confirmLabel="Click again to clear" onConfirm={() => { setQ(blank(settings)); setImage(null); setActive('main'); saving.reset(); }} />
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
          <h2>Site</h2>
          <p className="muted small">Used for the scope of works wording; the price comes from the costs below.</p>
          <div className="grid">
            <label>Supply
              <div className="seg">
                <button type="button" className={q.phase === 1 ? 'on' : ''} onClick={() => set('phase', 1)}>Single-phase</button>
                <button type="button" className={q.phase === 3 ? 'on' : ''} onClick={() => set('phase', 3)}>Three-phase</button>
              </div>
            </label>
            <label>Mounting
              <div className="seg">
                <button type="button" className={q.mounting === 'wall' ? 'on' : ''} onClick={() => set('mounting', 'wall')}>Wall</button>
                <button type="button" className={q.mounting === 'post' ? 'on' : ''} onClick={() => set('mounting', 'post')}>Posts</button>
                <button type="button" className={q.mounting === 'mixed' ? 'on' : ''} onClick={() => set('mounting', 'mixed')}>Both</button>
              </div>
            </label>
            <label className="toggle span2">
              <input type="checkbox" checked={!!q.newBoard} onChange={(e) => set('newBoard', e.target.checked)} /> New distribution board (otherwise the existing board is used)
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
        </section>

        <section className="card">
          <div className="card-head">
            <h2>Options</h2>
            {options.length > 0 && !activeOption && (
              <label className="inline-name">Name<input value={q.name ?? ''} placeholder="Option A" onChange={(e) => set('name', e.target.value)} /></label>
            )}
          </div>
          <div className="option-tabs">
            <button type="button" className={!activeOption ? 'on' : ''} onClick={() => setActive('main')}>{mainName}{result ? ` · ${money(result.net)}` : ''}</button>
            {options.map((o) => {
              const r = optionResults.find((x) => x.id === o.id);
              return (
                <button type="button" key={o.id} className={activeOption?.id === o.id ? 'on' : ''} onClick={() => setActive(o.id)}>
                  {o.name} {o.relation === 'addition' ? '(+)' : '(or)'}{r ? ` · ${money(r.net)}` : ''}
                </button>
              );
            })}
            <button type="button" className="add" onClick={addOption}>+ Add option</button>
          </div>
          {activeOption ? (
            <div className="option-head">
              <label>Name<input value={activeOption.name} onChange={(e) => setOption(activeOption.id, { name: e.target.value })} /></label>
              <div className="seg">
                <button type="button" className={activeOption.relation === 'alternative' ? 'on' : ''} onClick={() => setOption(activeOption.id, { relation: 'alternative' })}>Alternative (OR)</button>
                <button type="button" className={activeOption.relation === 'addition' ? 'on' : ''} onClick={() => setOption(activeOption.id, { relation: 'addition' })}>In addition (AND)</button>
              </div>
              <ConfirmButton label="Remove option" confirmLabel="Click again to remove" onConfirm={() => { set('options', options.filter((x) => x.id !== activeOption.id)); setActive('main'); }} />
              <p className="muted small span-all">
                {activeOption.relation === 'alternative'
                  ? `Instead of ${mainName}: the chargers, materials, labour, groundworks and other costs below are for this option only.`
                  : 'On top of whichever option the client chooses: enter only the extra chargers and works.'}
                {' '}Client, site, discount, VAT and payment terms are shared.
              </p>
            </div>
          ) : (
            <p className="muted small">
              Editing <b>{mainName}</b>. "+ Add option" copies the option you're on, so you only change what differs; choose whether it's an <b>alternative</b> (instead) or <b>in addition</b> (on top). Each gets its own cost page in the PDF, plus a comparison page.
            </p>
          )}
        </section>

        <EvJobEditor value={cur} set={setPart} ev={ev} s={s} view={view} label={options.length > 0 ? activeName : undefined} />

        <ScopeNotes value={q.scopeNotes} onChange={(v) => set('scopeNotes', v)} />

        <section className="card">
          <h2>Discount, VAT &amp; payment terms</h2>
          <div className="grid">
            <PriceOverrideField value={cur.priceOverride} onChange={(v) => setPart('priceOverride', v)} calculated={view?.net} label={`Final price ex VAT${options.length ? ` for ${activeName}` : ''} (optional)`} />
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
        {result && view && (
          <>
            {options.length > 0 && <p className="small"><b>{activeName}</b>{activeOption ? (activeOption.relation === 'addition' ? ' (in addition)' : ' (alternative)') : ''}</p>}
            <table className="lines">
              <tbody>
                {view.lines.map((l, i) => (
                  <tr key={i}>
                    <td>{l.description}{l.qty > 1 ? ` × ${l.qty}` : ''}</td>
                    <td className="n">{money(l.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="totals">
              {view.discount > 0 && <div><span>Subtotal</span><span>{money(view.subtotal)}</span></div>}
              {view.discount > 0 && <div className="good"><span>{discountLabel(view.discountPct)}</span><span>−{money(view.discount)}</span></div>}
              <div><span>Net</span><span>{money(view.net)}</span></div>
              <div><span>VAT ({q.vatRate}%)</span><span>{money(view.vat)}</span></div>
              <div className="grand"><span>Total</span><span>{money(view.gross)}</span></div>
              {internal && (
                <div className="internal">
                  <div className="small muted"><span>Chargers</span><span>{money(view.costs.chargers)}</span></div>
                  <div className="small muted"><span>Materials</span><span>{money(view.costs.materials)}</span></div>
                  <div className="small muted"><span>Labour</span><span>{money(view.costs.labour)}</span></div>
                  {view.costs.groundworks > 0 && <div className="small muted"><span>Groundworks</span><span>{money(view.costs.groundworks)}</span></div>}
                  <div className="small muted"><span>Other costs</span><span>{money(view.costs.other)}</span></div>
                  <div><span>Cost</span><span>{money(view.cost)}</span></div>
                  <div><span>Profit</span><span>{money(view.profit)}</span></div>
                  <div className="small muted"><span>Per charger · uplift · margin</span><span>{money(view.profitEach)} · {num(view.upliftPct, 1)}% · {num(view.profitPct, 1)}%</span></div>
                </div>
              )}
            </div>
            {optionResults.length > 0 && (
              <>
                <h3>Options</h3>
                <table className="lines">
                  <tbody>
                    <tr><td>{mainName} (main)</td><td className="n">{money(result.gross)}</td></tr>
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
                {view.payments.map((p) => <tr key={p.label}><td>{p.pct}% · {p.label}</td><td className="n">{money(p.amount)}</td></tr>)}
              </tbody>
            </table>
            <SaveBar saving={saving} watch={q} content={async () => {
              const qq = lockPrices(await quoteNo.take());
              setQ(() => qq);
              return content(qq);
            }} />
            <GeneratePdfButton
              project={title(q)}
              kind="ev"
              disabled={!result.chargers || !result.cost || !settings}
              make={async () => {
                if (!settings) return null;
                const qq = (pdfQuote.current = lockPrices(await quoteNo.take()));
                setQ(() => qq);
                return makeEvPdf(evCommercialPdfData(qq, result, qq.priceLock?.settings ?? settings, image ? { bytes: image.bytes, type: image.type } : undefined));
              }}
              onGenerated={(file) => { const c = content(pdfQuote.current); if (c) saving.save(c, { pdf: true, file }); }}
            />
            {view.warnings.map((w) => <p key={w} className="warn">{w}</p>)}
          </>
        )}
      </aside>
    </main>
  );
}
