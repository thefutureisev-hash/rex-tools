import { findExtension } from '../../shared/batteries';
import { discountLabel } from '../../shared/discountLabel';
import { SavingsDialog } from './SavingsDialog';
import { DAYTIME_USE_DEFAULT } from '../../shared/savings';
import { SearchSelect } from './SearchSelect';
import { OptionDiscounts } from './OptionDiscounts';
import { useDraftImages } from '../useDraftImages';
import { PriceOverrideField } from './PriceOverrideField';
import { makePriceLock } from '../../shared/types';
import { PriceLockBanner } from './PriceLockBanner';
import { customSku, isCustomSku } from '../../shared/custom';
import { choose, InverterOptions, MANUAL, ManualFields, ProductOptions, selectValue } from './ManualProduct';
import { useQuoteNumber } from '../reference';
import { makeQuotePdf } from '../pdf';
import { ScopeNotes } from './ScopeNotes';
import { EvAddOnCard, evOverride } from './EvAddOnCard';
import { useEffect, useRef, useState } from 'react';
import {
  commercialRate, commercialSolarPrice,
  type CommercialInput, type CommercialOptionInput, type CommercialOptionResult, type CommercialResult,
  IBG_DEFAULT,
} from '../../shared/commercial';
import { ORIENTATION_LABELS, ROOF_LABELS } from '../../shared/pricing';
import { commercialPdfData } from '../../shared/quoteDocs';
import type { Catalog, Orientation, Product, RoofType, Settings } from '../../shared/types';
import { calculateCommercial, money, num, supplierLabel, uid } from '../api';
import { ConfirmButton } from './ConfirmButton';
import { DirectionSplitEditor } from './DirectionSplit';
import { CostInput, withOverride } from './CostInput';
import { GeneratePdfButton } from './GeneratePdfButton';
import { PaymentScheduleEditor } from './PaymentScheduleEditor';
import { SaveBar, useQuoteSaving, takeIncoming, type IncomingQuote, type SaveContent } from './SaveBar';

const DRAFT_KEY = 'rex-commercial-draft';
const LETTERS = 'ABCDEFGHIJ';

type Img = { bytes: Uint8Array; type: 'png' | 'jpg'; name?: string };

/** Best-value panel (lowest £/W), any size, without a caveat */
const commercialPanel = (products: Product[]) => {
  const all = products.filter((p) => p.category === 'panel' && p.watts);
  const pool = all.filter((p) => !p.notes).length ? all.filter((p) => !p.notes) : all;
  return pool.sort((a, b) => a.costPrice / a.watts! - b.costPrice / b.watts!)[0]?.sku ?? '';
};

const newOption = (n: number, panelSku = ''): CommercialOptionInput => ({
  id: uid(), name: `Option ${LETTERS[n] ?? n + 1}`, panelSku, panelCount: 44, roofType: 'flat', orientation: 'S',
  arrays: 1, batterySku: null, batteryQty: 1, inverterSku: null, dcCableMetres: 150,
  annualKwh: null, selfConsumptionPct: null, extras: [],
});

const blank = (settings: Settings | null, panelSku = ''): CommercialInput => ({
  project: { clientName: '', contactName: '', siteName: '', siteAddress: '', reference: '' },
  phase: 3,
  options: [newOption(0, panelSku)],
  access: { description: 'Scaffolding / access', cost: 0, price: null, separate: false },
  importRate: settings?.commercial.importRate ?? 0.24,
  exportRate: settings?.commercial.exportRate ?? 0.05,
  discount: { type: 'percent', value: 0 },
  vatRate: 20,
});

function loadDraft(): CommercialInput {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (raw) return { ...blank(null), ...JSON.parse(raw) };
  } catch { /* ignore */ }
  return blank(null);
}

const gbp = (n: number) => `£${n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const by = <T,>(f: (x: T) => number) => (a: T, b: T) => f(a) - f(b);
const optNum = (v: string) => (v === '' ? null : +v);

export function CommercialQuote({ catalog, settings, incoming }: { catalog: Catalog | null; settings: Settings | null; incoming?: IncomingQuote | null }) {
  const [q, setQ] = useState<CommercialInput>(loadDraft);
  const [result, setResult] = useState<CommercialResult | null>(null);
  const [error, setError] = useState('');
  const [internal, setInternal] = useState(true);
  // Site plans stay in memory only (not saved with the draft)
  const [images, setImages] = useDraftImages<Record<string, Img>>('commercial', {});
  const saving = useQuoteSaving('commercial');
  // A quote opened from the saved list
  useEffect(() => {
    const inc = takeIncoming(incoming, 'commercial');
    if (!inc) return;
    setQ({ ...blank(settings), ...(inc.input as CommercialInput) });
    setImages(inc.images);
    saving.opened(inc.id);
  }, [incoming?.n]); // eslint-disable-line react-hooks/exhaustive-deps

  const products = catalog?.products ?? [];
  const cs = settings?.commercial;
  const ibgSet = cs?.ibg ?? IBG_DEFAULT;

  // Default or repair the panel when the catalogue loads
  useEffect(() => {
    if (!catalog) return;
    const skus = new Set(catalog.products.map((p) => p.sku));
    const first = commercialPanel(catalog.products);
    setQ((x) => ({
      ...x,
      options: x.options.map((o) => ({
        ...o,
        // Hand-entered products (custom:…) are kept
        panelSku: skus.has(o.panelSku) || isCustomSku(o.panelSku) ? o.panelSku : first,
        batterySku: o.batterySku && (skus.has(o.batterySku) || isCustomSku(o.batterySku)) ? o.batterySku : null,
        inverterSku: o.inverterSku && (skus.has(o.inverterSku) || isCustomSku(o.inverterSku)) ? o.inverterSku : null,
      })),
    }));
  }, [catalog]);

  useEffect(() => {
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify(q)); } catch { /* ignore */ }
    if (!catalog) return;
    const t = setTimeout(() => {
      calculateCommercial(q).then((r) => { setResult(r); setError(''); }).catch((e) => setError(e.message));
    }, 250);
    return () => clearTimeout(t);
  }, [q, catalog]);

  const set = <K extends keyof CommercialInput>(k: K, v: CommercialInput[K]) => setQ((x) => ({ ...x, [k]: v }));
  const setProject = (k: keyof CommercialInput['project'], v: string) => setQ((x) => ({ ...x, project: { ...x.project, [k]: v } }));
  const setOption = (i: number, o: CommercialOptionInput) => setQ((x) => ({ ...x, options: x.options.map((y, j) => (j === i ? o : y)) }));
  const firstPanel = commercialPanel(products);
  // Products already picked in this quote, shown first in every option's lists
  const used = {
    panel: new Set(q.options.map((o) => o.panelSku).filter((s) => s && !isCustomSku(s))),
    inverter: new Set([...q.options.map((o) => o.inverterSku), ...(result?.options.map((r) => r.inverter?.sku) ?? [])].filter((s): s is string => !!s && !isCustomSku(s))),
    battery: new Set(q.options.map((o) => o.batterySku).filter((s): s is string => !!s && !isCustomSku(s))),
  };
  const quoteNo = useQuoteNumber(q, setQ, (x) => x.project.reference, (x, reference) => ({ ...x, project: { ...x.project, reference } }));
  const pdfQuote = useRef(q);
  // Saving (or making a PDF) locks the quote to today's prices, unless it already is
  const lockPrices = (qq: CommercialInput): CommercialInput => (qq.priceLock || !settings || !catalog ? qq : { ...qq, priceLock: makePriceLock(settings, catalog) });
  const content = (qq: CommercialInput = q): SaveContent | null => (result ? {
    title: qq.project.siteName || qq.project.siteAddress || qq.project.clientName || 'Commercial quote',
    client: qq.project.clientName, reference: qq.project.reference,
    total: result.options[0]?.gross ?? 0, input: qq, images, ev: !!qq.ev,
  } : null);

  return (
    <main className="layout">
      <div className="form">
        <PriceLockBanner lock={q.priceLock} onUnlock={() => setQ((x) => ({ ...x, priceLock: null }))} />
        {error && <p className="error">{error}</p>}
        <section className="card">
          <div className="card-head">
            <h2>Project</h2>
            <ConfirmButton label="New quote" confirmLabel="Click again to clear" onConfirm={() => { setQ(blank(settings, firstPanel)); setImages({}); saving.reset(); }} />
          </div>
          <div className="grid">
            <label>Client / company<input value={q.project.clientName} onChange={(e) => setProject('clientName', e.target.value)} /></label>
            <label>Contact name<input value={q.project.contactName} onChange={(e) => setProject('contactName', e.target.value)} /></label>
            <label>Site / building name<input value={q.project.siteName} onChange={(e) => setProject('siteName', e.target.value)} /></label>
            <label>Our reference<input value={q.project.reference} onChange={(e) => quoteNo.typed(e.target.value)} />{quoteNo.auto && <span className="small muted">Next number, kept when saved</span>}</label>
            <label className="span2">Site address<input value={q.project.siteAddress} onChange={(e) => setProject('siteAddress', e.target.value)} /></label>
            <label>Supply
              <select value={q.phase} onChange={(e) => set('phase', +e.target.value as 1 | 3)}>
                <option value={3}>Three phase</option>
                <option value={1}>Single phase</option>
              </select>
            </label>
              <label className="toggle span2 site-visit">
                <input type="checkbox" checked={!!q.estimate} onChange={(e) => set('estimate', e.target.checked)} />
                {q.estimate ? 'Estimate, no site visit yet: the quote says assumptions were made and the price may vary slightly' : 'Estimate, no site visit yet (tick to add this note; otherwise the quote is final, subject to DNO approval)'}
              </label>
              <label className="toggle span2">
                <input type="checkbox" checked={q.acWorks !== false} onChange={(e) => set('acWorks', e.target.checked)} />
                {q.acWorks !== false
                  ? 'AC works by REX: AC cabling, protection and connection to the distribution board (included in the price)'
                  : 'AC works off: REX stops at the AC isolator; AC works by others (stated on the quote) and their cost is taken off the price'}
              </label>
              <label className="toggle span2">
                <input type="checkbox" checked={!!q.ibg} onChange={(e) => set('ibg', e.target.checked)} />
                {q.ibg
                  ? `Domestic client: insurance-backed guarantee (IBG) added to each option at cost, ${ibgSet.pct}% of the contract value incl. VAT, minimum £${ibgSet.min}${ibgSet.poaOver ? `; over £${ibgSet.poaOver.toLocaleString('en-GB')} it's price on application (budgeted at ${ibgSet.poaPct}%)` : ''}`
                  : 'Domestic client: add an insurance-backed guarantee (IBG). Leave off for business clients unless their contract asks for one'}
              </label>
          </div>
        </section>

        <h2 className="section-title">Options</h2>
        <p className="muted small">Each option gets its own scope, site plan, generation and cost pages in the PDF, with a comparison page at the end when there's more than one.</p>
        {q.options.map((o, i) => (
          <OptionCard
            key={o.id}
            value={o}
            used={used}
            settings={settings}
            phase={q.phase}
            first={i === 0}
            products={products}
            result={result?.options.find((r) => r.id === o.id)}
            image={images[o.id]}
            onImage={(img) => setImages((m) => { const n = { ...m }; if (img) n[o.id] = img; else delete n[o.id]; return n; })}
            onChange={(v) => setOption(i, v)}
            onDuplicate={() => setQ((x) => {
              const os = [...x.options];
              os.splice(i + 1, 0, { ...o, id: uid(), name: `Option ${LETTERS[x.options.length] ?? x.options.length + 1}`, extras: o.extras.map((e) => ({ ...e, id: uid() })) });
              return { ...x, options: os };
            })}
            onRemove={q.options.length > 1 ? () => setQ((x) => ({ ...x, options: x.options.filter((y) => y.id !== o.id) })) : undefined}
          />
        ))}
        <button className="add" onClick={() => setQ((x) => {
          // A new option starts with Option A's panel (and its typed-in details, if any)
          const a = x.options[0];
          const o = newOption(x.options.length, a?.panelSku && !isCustomSku(a.panelSku) ? a.panelSku : firstPanel);
          if (a && isCustomSku(a.panelSku) && a.custom?.panel) { o.panelSku = customSku(o.id, 'panel'); o.custom = { panel: { ...a.custom.panel } }; }
          return { ...x, options: [...x.options, o] };
        })}>+ Add option</button>

        <section className="card">
          <h2>Site access &amp; savings</h2>
          <div className="grid">
            <label className="span2">Scaffolding / access description
              <input value={q.access.description} onChange={(e) => set('access', { ...q.access, description: e.target.value })} />
            </label>
            <label>Access cost (£, our cost)
              <input type="number" min={0} value={q.access.cost || ''} placeholder="0 if not needed" onChange={(e) => set('access', { ...q.access, cost: +e.target.value })} />
            </label>
            <label className="toggle span2">
              <input type="checkbox" checked={q.access.separate ?? true} onChange={(e) => set('access', { ...q.access, separate: e.target.checked })} />
              {(q.access.separate ?? true)
                ? 'Shown to the client as a separate line'
                : 'Included in the £/kWp price (in our cost list only; tick to show it as a separate line)'}
            </label>
            {(q.access.separate ?? true) && (
              <label>Access price to client (£)
                <input type="number" min={0} value={q.access.price ?? ''} placeholder={`Auto: cost + ${cs?.accessMarkupPct ?? 15}%`} onChange={(e) => set('access', { ...q.access, price: optNum(e.target.value) })} />
              </label>
            )}
            <SavingsDialog summary={<>
              Electricity £{q.importRate}/kWh · export £{q.exportRate}/kWh · {q.annualUsageKwh
                ? `client uses ${num(q.annualUsageKwh)} kWh a year, ${q.daytimeUsePct ?? DAYTIME_USE_DEFAULT.commercial}% in the daytime`
                : 'client\'s usage not entered (standard share used on site)'}
            </>}>
              <div className="grid">
                <label>Electricity unit rate (£/kWh)
                  <input type="number" min={0} step="0.001" value={q.importRate} onChange={(e) => set('importRate', +e.target.value)} />
                </label>
                <label>Export rate (£/kWh)
                  <input type="number" min={0} step="0.001" value={q.exportRate} onChange={(e) => set('exportRate', +e.target.value)} />
                </label>
                <label>Client's annual electricity use (kWh)
                  <input type="number" min={0} value={q.annualUsageKwh ?? ''} placeholder="From their bills (optional)" onChange={(e) => set('annualUsageKwh', e.target.value === '' ? null : +e.target.value)} />
                </label>
                <label>Used in the daytime (%)
                  <input type="number" min={0} max={100} value={q.daytimeUsePct ?? ''} placeholder={`${DAYTIME_USE_DEFAULT.commercial} (typical business)`} disabled={!q.annualUsageKwh} onChange={(e) => set('daytimeUsePct', e.target.value === '' ? null : +e.target.value)} />
                </label>
              </div>
              <p className="muted small">
                Take the unit rate from the client's bill (including CCL); the export rate is their SEG or export tariff.
              </p>
              <p className="muted small">
                With the annual use entered, savings are worked out on an average day each month: solar covers the daytime use first,
                any surplus charges the battery for the evening, and the rest is exported. So a battery only shows a gain where there is
                surplus to store and evening use to supply. Use about 70% daytime for a business open in office hours, more for one closed
                in the evening, less for one open late or round the clock. Without the annual use, a standard share used on site is assumed
                ({settings?.commercial.selfConsumptionPct.solar ?? 80}% without a battery, {settings?.commercial.selfConsumptionPct.battery ?? 90}% with one).
                A share typed into an option's "Used on site" box overrides this for that option.
              </p>
            </SavingsDialog>
          </div>
          <p className="muted small">Access applies to every main option and always counts in our costs.</p>
        </section>

        <EvAddOnCard value={q.ev} onChange={(v) => set('ev', v)} ev={settings?.ev} allowCommercial />
        <ScopeNotes value={q.scopeNotes} onChange={(v) => set('scopeNotes', v)} many={q.options.length > 1} />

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
            <OptionDiscounts
              main={q.discount} mainName={q.options[0]?.name || 'Option A'}
              rows={q.options.slice(1).map((o) => ({
                id: o.id, name: `${o.name}${o.relation === 'addition' ? ' (in addition)' : ''}`, discount: o.discount ?? null,
                amount: result?.options.find((r) => r.id === o.id)?.discount,
              }))}
              onChange={(id, d) => setQ((x) => ({ ...x, options: x.options.map((o) => (o.id === id ? { ...o, discount: d } : o)) }))} />
            <label className="toggle span2">
              <input type="checkbox" checked={!!q.hideDiscount} onChange={(e) => set('hideDiscount', e.target.checked)} /> Hide the discount on the PDF (prices shown already reduced)
            </label>
            <label>VAT rate
              <select value={q.vatRate} onChange={(e) => set('vatRate', +e.target.value)}>
                <option value={20}>20% (standard)</option>
                <option value={5}>5%</option>
                <option value={0}>0% (zero-rated, e.g. charities)</option>
              </select>
            </label>
          </div>
          <h3>Payment schedule</h3>
          <PaymentScheduleEditor value={q.paymentSchedule} standard={cs?.paymentSchedule ?? []} onChange={(v) => set('paymentSchedule', v)} />
        </section>

        {cs && (
          <section className="card">
            <h2>Rate card</h2>
            <p className="muted small">Solar only, ex VAT. Includes the structural survey, G99 and MCS. Battery, access and extras are added on top.</p>
            <div className="scroll-x">
              <table className="lines guide">
                <thead><tr><th>kWp</th><th className="n">£ per kWp</th><th className="n">Price</th></tr></thead>
                <tbody>
                  {[8, 10, 15, 20, 25, 30, 40, 50].map((k) => (
                    <tr key={k} className={result?.options.some((o) => Math.abs(o.kWp - k) < 2.5) ? 'hl' : ''}>
                      <td>{k}</td><td className="n">{money(commercialRate(k, cs))}</td><td className="n">{money(commercialSolarPrice(k, cs))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
      </div>

      <aside className="results">
        <div className="results-head">
          <h2>Quote</h2>
          <label className="toggle">
            <input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} /> Show cost &amp; profit
          </label>
        </div>
        {!result ? <p className="muted">Calculating…</p> : (
          <>
            {result.options.map((r) => (
              <OptionResult key={r.id} r={r} internal={internal} onOverride={(key, v) => setQ((x) => (key.startsWith('ev:') && x.ev
                ? { ...x, ev: evOverride(x.ev, key, v) }
                : { ...x, options: x.options.map((o) => (o.id === r.id ? { ...o, costOverrides: withOverride(o.costOverrides, key, v) } : o)) }))} />
            ))}
            {result.options.length > 1 && (
              <>
                <h3>Comparison</h3>
                <div className="scroll-x">
                  <table className="lines">
                    <thead><tr><th></th>{result.options.map((r) => <th key={r.id} className="n">{r.name}{r.relation === 'addition' ? ' (in addition)' : ''}</th>)}</tr></thead>
                    <tbody>
                      <tr><td>Size</td>{result.options.map((r) => <td key={r.id} className="n">{num(r.kWp, 2)} kWp</td>)}</tr>
                      <tr><td>Battery</td>{result.options.map((r) => <td key={r.id} className="n">{r.battery ? `${num(r.batteryKwh, 1)} kWh` : '—'}</td>)}</tr>
                      <tr><td>Saving / yr</td>{result.options.map((r) => <td key={r.id} className="n">{money(r.savings.annualSaving)}</td>)}</tr>
                      <tr><td>Payback</td>{result.options.map((r) => <td key={r.id} className="n">{r.savings.paybackYears ? `${num(r.savings.paybackYears, 1)} yrs` : '—'}</td>)}</tr>
                      <tr><td>Total</td>{result.options.map((r) => <td key={r.id} className="n"><b>{money(r.gross)}</b></td>)}</tr>
                    </tbody>
                  </table>
                </div>
              </>
            )}
            <SaveBar saving={saving} watch={q} disabled={!result} content={async () => {
              const qq = lockPrices(await quoteNo.take());
              setQ(() => qq);
              return content(qq);
            }} />
            <GeneratePdfButton
              onGenerated={(file) => { const c = content(pdfQuote.current); if (c) saving.save(c, { pdf: true, file }); }}
              project={q.project.siteName || q.project.clientName}
              kind={q.ev ? 'solar-ev' : 'solar'}
              disabled={!settings || !result.options.some((o) => o.kWp > 0)}
              make={async () => {
                if (!settings) return null;
                const qq = (pdfQuote.current = lockPrices(await quoteNo.take()));
                setQ(() => qq);
                return makeQuotePdf(commercialPdfData(qq, result, qq.priceLock?.settings ?? settings, Object.fromEntries(Object.entries(images).map(([k, v]) => [k, { bytes: v.bytes, type: v.type }]))));
              }}
            />
            {result.warnings.map((w) => <p key={w} className="warn">{w}</p>)}
          </>
        )}
      </aside>
    </main>
  );
}

function OptionResult({ r, internal, onOverride }: { r: CommercialOptionResult; internal: boolean; onOverride: (key: string, v: number | null) => void }) {
  const s = r.savings;
  return (
    <div className="option-result">
      <h3>{r.name}{r.relation === 'addition' ? <span className="tag">in addition</span> : null}</h3>
      <div className="kpis">
        <div><b>{num(r.kWp, 2)} kWp</b><span>{money(r.ratePerKwp)}/kWp</span></div>
        <div><b>{num(s.annualKwh)}</b><span>kWh/yr{s.annualKwhEntered ? '' : ' (est.)'}</span></div>
        <div><b>{s.paybackYears ? `${num(s.paybackYears, 1)} yrs` : '—'}</b><span>Payback · {money(s.annualSaving)}/yr · {money(s.monthlySaving)}/month{s.bill ? ` · bill −${s.bill.reductionPct}%` : ''}</span></div>
      </div>
      <table className="lines">
        <tbody>
          {r.rows.map((l, i) => <tr key={i}><td>{l.description}</td><td className="n">{money(l.amount)}</td></tr>)}
        </tbody>
      </table>
      <div className="totals">
        {r.discount > 0 && <div><span>Subtotal</span><span>{money(r.subtotal)}</span></div>}
        {r.discount > 0 && <div className="good"><span>{discountLabel(r.discountPct)}</span><span>−{money(r.discount)}</span></div>}
        <div><span>Net</span><span>{money(r.net)}</span></div>
        {r.vatLines.map((v) => <div key={v.label}><span>{v.label}</span><span>{money(v.amount)}</span></div>)}
        <div className="grand"><span>Total</span><span>{money(r.gross)}</span></div>
        {internal && (
          <div className="internal">
            {r.costLines.map((c, i) => (
              <div key={i} className="small muted cost-row">
                <span>{c.description}{c.qty > 1 ? ` × ${num(c.qty)}` : ''}</span>
                <CostInput value={c.cost} overridden={c.overridden} standard={c.standardCost} onSet={(v) => onOverride(c.key ?? c.description, v)} />
              </div>
            ))}
            <p className="small muted">Click a cost to change it for this quote; ↺ restores the standard figure.</p>
            <div><span>Cost</span><span>{money(r.cost)}</span></div>
            <div><span>Safety net</span><span>{money(r.contingency)}</span></div>
            {r.topUp > 0 && <div><span>Minimum-profit top-up</span><span>{money(r.topUp)}</span></div>}
            <div><span>Profit</span><span>{money(r.profit)} ({num(r.profitPct, 1)}%)</span></div>
          </div>
        )}
      </div>
      {r.optional.map((o) => (
        <p key={o.description} className="small optional-line">{o.description}: {money(o.amount)} + VAT = <b>{money(o.total)}</b> (not in the total)</p>
      ))}
      {internal && r.upgrade && (
        <p className="small muted">Battery upgrade (internal): cost {money(r.upgrade.cost)}, profit after the safety net {money(r.upgrade.profit)}</p>
      )}
      <p className="small muted">{r.payments.map((p) => `${p.pct}% ${money(p.amount)}`).join(' · ')}</p>
      {r.warnings.map((w) => <p key={w} className="warn">{w}</p>)}
    </div>
  );
}

function OptionCard({ value, first, products, used, result, image, onImage, onChange, onRemove, onDuplicate, settings, phase }: {
  settings: Settings | null;
  /** The site's supply */
  phase: 1 | 3;
  /** Products picked in this quote's options, listed first */
  used: { panel: Set<string>; inverter: Set<string>; battery: Set<string> };
  value: CommercialOptionInput;
  /** The first option is always the main one */
  first: boolean;
  products: Product[];
  result?: CommercialOptionResult;
  image?: Img;
  onImage: (img: Img | null) => void;
  onChange: (v: CommercialOptionInput) => void;
  onRemove?: () => void;
  onDuplicate: () => void;
}) {
  const set = <K extends keyof CommercialOptionInput>(k: K, v: CommercialOptionInput[K]) => onChange({ ...value, [k]: v });
  const panels = products.filter((p) => p.category === 'panel').sort(by((p) => (p.watts ?? 0) * 1e4 + p.costPrice));
  const sup = supplierLabel(products);
  const inverters = products.filter((p) => p.category === 'inverter').sort(by((p) => (p.acKw ?? 0) * 1e4 + p.costPrice));
  const batteries = products.filter((p) => p.category === 'battery').sort(by((p) => (p.capacityKwh ?? 0) * 1e4 + p.costPrice));
  const bundles = products.filter((p) => p.category === 'bundle').sort(by((p) => (p.acKw ?? 0) * 1e4 + (p.capacityKwh ?? 0)));
  const battery = products.find((p) => p.sku === value.batterySku);
  const panel = products.find((p) => p.sku === value.panelSku);
  const watts = isCustomSku(value.panelSku) ? value.custom?.panel?.watts ?? 0 : panel?.watts ?? 0;
  const kWp = (watts * Math.max(2, value.panelCount)) / 1000;
  const setExtra = (i: number, k: 'description' | 'cost' | 'price', v: string) =>
    set('extras', value.extras.map((x, j) => (j === i ? { ...x, [k]: k === 'description' ? v : +v } : x)));

  return (
    <section className="card">
      <div className="card-head">
        <input className="title-input" value={value.name} placeholder="Option name" onChange={(e) => set('name', e.target.value)} />
        <div className="card-actions">
          <button type="button" className="link" onClick={onDuplicate}>Duplicate</button>
          {onRemove && <button type="button" className="link danger" onClick={onRemove}>Remove</button>}
        </div>
      </div>
      {!first && (
        <div className="seg relation">
          <button type="button" className={value.relation !== 'addition' ? 'on' : ''} onClick={() => set('relation', 'alternative')}>Alternative (OR)</button>
          <button type="button" className={value.relation === 'addition' ? 'on' : ''} onClick={() => set('relation', 'addition')}>In addition (AND)</button>
          <span className="muted small">
            {value.relation === 'addition'
              ? 'Can be added to any main option; the comparison shows each total with it. Access and EV charging are not charged again.'
              : 'Instead of the other main options.'}
          </span>
        </div>
      )}
      <div className="grid">
        <label className="span2">Panel
          <SearchSelect value={selectValue(value.panelSku)} onChange={(e) => onChange(choose(value, value.id, 'panel', e.target.value, 'panelSku'))}>
            <option value={MANUAL}>Enter manually…</option>
            <ProductOptions items={panels} used={used.panel} label="All panels" render={(p) => <option key={p.sku} value={p.sku}>{p.brand} {p.name} ({gbp(p.costPrice)}){sup(p)}</option>} />
          </SearchSelect>
        </label>
        {isCustomSku(value.panelSku) && <ManualFields kind="panel" custom={value.custom} onChange={(c) => set('custom', c)} />}
        <label>Number of panels
          <input type="number" min={2} value={value.panelCount} onChange={(e) => set('panelCount', +e.target.value)}
            onBlur={() => { if (value.panelCount < 2) set('panelCount', 2); }} />
        </label>
        <label>System size<input value={`${num(kWp, 2)} kWp`} readOnly tabIndex={-1} /></label>
        <label>Roof type
          <select value={value.roofType} onChange={(e) => set('roofType', e.target.value as RoofType)}>
            {Object.entries(ROOF_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </label>
        <label>Orientation
          <select value={value.orientation} onChange={(e) => set('orientation', e.target.value as Orientation)}>
            {Object.entries(ORIENTATION_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </label>
        <DirectionSplitEditor className="span2" orientation={value.orientation} panels={value.panelCount} value={value.split} onChange={(v) => set('split', v)} settings={settings} />
        <label>Arrays (roof areas)
          <input type="number" min={1} value={value.arrays} onChange={(e) => set('arrays', Math.max(1, +e.target.value))} />
        </label>
        <label title="Bought in 100 m reels: one reel per 10 panels, or enough for a longer run typed here">DC cable (m, longer runs only)
          <input type="number" min={100} value={value.dcCableMetres || ''} placeholder="auto" onChange={(e) => set('dcCableMetres', +e.target.value)}
            onBlur={() => { if ((value.dcCableMetres || 0) < 100) set('dcCableMetres', 100); }} />
        </label>
        <label className="span2">Battery
          <SearchSelect value={selectValue(value.batterySku)} onChange={(e) => onChange(choose(value, value.id, 'battery', e.target.value, 'batterySku'))}>
            <option value="">No battery</option>
            <option value={MANUAL}>Enter manually…</option>
            {[...batteries, ...bundles].some((p) => used.battery.has(p.sku)) && (
              <optgroup label="Used in this quote">
                {[...batteries, ...bundles].filter((p) => used.battery.has(p.sku)).map((p) => <option key={`u-${p.sku}`} value={p.sku}>{p.brand} {p.name} ({gbp(p.costPrice)}){sup(p)}</option>)}
              </optgroup>
            )}
            {batteries.length > 0 && (
              <optgroup label="Battery modules (matching hybrid inverter auto-selected)">
                {batteries.map((p) => <option key={p.sku} value={p.sku}>{p.brand} {p.name} ({gbp(p.costPrice)}){sup(p)}</option>)}
              </optgroup>
            )}
            {bundles.length > 0 && (
              <optgroup label="Inverter + battery bundles">
                {bundles.map((p) => <option key={p.sku} value={p.sku}>{p.brand} {p.name} ({gbp(p.costPrice)}){sup(p)}</option>)}
              </optgroup>
            )}
          </SearchSelect>
        </label>
        {isCustomSku(value.batterySku) && <ManualFields kind="battery" custom={value.custom} onChange={(c) => set('custom', c)} />}
        {battery && battery.category !== 'bundle' && (
          <label>Battery modules
            <input type="number" min={1} value={value.batteryQty} onChange={(e) => set('batteryQty', Math.max(1, +e.target.value))} />
          </label>
        )}
        {battery && battery.category !== 'bundle' && value.batteryQty > 1 && (
          <ExtraModuleSelect master={battery} batteries={batteries} value={value.batteryExtraSku} found={findExtension(products, battery)}
            onChange={(v) => set('batteryExtraSku', v)} sup={sup} />
        )}
        <label className="span2">Inverter
          <SearchSelect value={selectValue(value.inverterSku)} disabled={battery?.category === 'bundle'} onChange={(e) => onChange(choose(value, value.id, 'inverter', e.target.value, 'inverterSku'))}>
            <option value="">Auto-select</option>
            <option value={MANUAL}>Enter manually…</option>
            <InverterOptions items={inverters} used={used.inverter} kWp={kWp} phase={phase} hybrid={battery?.category === 'battery'}
              maxRatio={value.orientation === 'E_W' ? settings?.maxDcAcRatio.E_W ?? 1.5 : settings?.maxDcAcRatio.default ?? 1.3}
              render={(p) => <option key={p.sku} value={p.sku}>{p.brand} {p.name} ({gbp(p.costPrice)}){sup(p)}</option>} />
          </SearchSelect>
        </label>
        {isCustomSku(value.inverterSku) && <ManualFields kind="inverter" custom={value.custom} onChange={(c) => set('custom', c)} />}
        <label>Annual generation (kWh, from Pylon)
          <input type="number" min={0} value={value.annualKwh ?? ''} placeholder={`Estimate: ${num(result?.savings.annualKwhEntered ? 0 : result?.savings.annualKwh ?? 0)}`}
            onChange={(e) => set('annualKwh', optNum(e.target.value))} />
        </label>
        <label>Used on site (%)
          <input type="number" min={0} max={100} value={value.selfConsumptionPct ?? ''} placeholder={`Default: ${result?.savings.selfConsumptionPct ?? ''}%`}
            onChange={(e) => set('selfConsumptionPct', optNum(e.target.value))} />
        </label>
        <label className="span2">Site plan / panel layout for the quote (image)
          <input type="file" accept="image/png,image/jpeg" onChange={async (e) => {
            const file = e.target.files?.[0];
            if (!file) { onImage(null); return; }
            onImage({ bytes: new Uint8Array(await file.arrayBuffer()), type: file.type === 'image/png' ? 'png' : 'jpg', name: file.name });
          }} />
          {image
            ? <span className="small muted">{image.name} · <button type="button" className="link" onClick={() => onImage(null)}>Remove</button></span>
            : <span className="small muted">Without one, this option uses the first option's site plan.</span>}
        </label>
        <div className="span2">
          <PriceOverrideField value={value.priceOverride} onChange={(v) => set('priceOverride', v)} calculated={result?.net} label="Final price ex VAT for this option (optional)" />
        </div>
      </div>

      <h3>Extras for this option</h3>
      {value.extras.map((x, i) => (
        <div className="extra com" key={x.id}>
          <input placeholder="Description, e.g. new sub-board" value={x.description} onChange={(e) => setExtra(i, 'description', e.target.value)} />
          <input type="number" min={0} placeholder="Cost £" title="Our cost" value={x.cost || ''} onChange={(e) => setExtra(i, 'cost', e.target.value)} />
          <input type="number" min={0} placeholder="Price £" title="Price to the client" value={x.price || ''} onChange={(e) => setExtra(i, 'price', e.target.value)} />
          <button className="link danger" onClick={() => set('extras', value.extras.filter((y) => y.id !== x.id))}>✕</button>
        </div>
      ))}
      <div className="chips">
        <button className="chip" onClick={() => set('extras', [...value.extras, { id: uid(), description: '', cost: 0, price: 0 }])}>+ Extra</button>
      </div>

      {!battery && (
        <div className="battery-upgrade">
          <h3>Optional battery upgrade</h3>
          <p className="muted small">
            Offered within this option, priced separately and not in its total. The price covers the battery, the step up from this option's
            inverter to a hybrid (less the inverter already priced) and fitting. Extra modules add only their battery cost.
          </p>
          <div className="grid">
            <label className="span2">Battery
              <SearchSelect value={value.batteryUpgrade?.batterySku ?? ''} onChange={(e) => set('batteryUpgrade', e.target.value ? { batterySku: e.target.value, batteryQty: value.batteryUpgrade?.batteryQty ?? 1 } : null)}>
                <option value="">No battery upgrade offered</option>
                {batteries.length > 0 && (
                  <optgroup label="Battery modules (matching hybrid inverter auto-selected)">
                    {batteries.map((p) => <option key={p.sku} value={p.sku}>{p.brand} {p.name} ({gbp(p.costPrice)}){sup(p)}</option>)}
                  </optgroup>
                )}
                {bundles.length > 0 && (
                  <optgroup label="Inverter + battery bundles">
                    {bundles.map((p) => <option key={p.sku} value={p.sku}>{p.brand} {p.name} ({gbp(p.costPrice)}){sup(p)}</option>)}
                  </optgroup>
                )}
              </SearchSelect>
            </label>
            {value.batteryUpgrade && products.find((p) => p.sku === value.batteryUpgrade!.batterySku)?.category !== 'bundle' && (
              <label>Battery modules
                <input type="number" min={1} value={value.batteryUpgrade.batteryQty} onChange={(e) => set('batteryUpgrade', { ...value.batteryUpgrade!, batteryQty: Math.max(1, +e.target.value) })} />
              </label>
            )}
            {(() => {
              const up = value.batteryUpgrade;
              const master = up ? products.find((p) => p.sku === up.batterySku) : null;
              if (!up || !master || master.category === 'bundle' || up.batteryQty <= 1) return null;
              return (
                <ExtraModuleSelect master={master} batteries={batteries} value={up.extraSku} found={findExtension(products, master)}
                  onChange={(v) => set('batteryUpgrade', { ...up, extraSku: v })} sup={sup} />
              );
            })()}
          </div>
          {result?.upgrade && (
            <p className="small">
              {num(result.upgrade.batteryKwh, 2)} kWh{result.upgrade.extension ? ` (1 master + ${result.upgrade.batteryQty - 1} × ${result.upgrade.extension.name})` : ''}
              {result.upgrade.inverter ? `, ${result.upgrade.inverter.brand} ${result.upgrade.inverter.name} in place of ${result.upgrade.replaces?.name ?? 'the inverter'}` : ''}
              : <b>{money(result.upgrade.price)}</b> + VAT = {money(result.upgrade.total)} · saving {money(result.upgrade.savings.annualSaving)}/yr with it
            </p>
          )}
        </div>
      )}

      {result && (
        <div className="card-foot">
          <span><strong>{num(result.kWp, 2)} kWp</strong> at {money(result.ratePerKwp)}/kWp</span>
          <span className="muted">{result.inverter ? `${value.inverterSku || battery?.category === 'bundle' ? '' : 'Auto: '}${result.inverter.brand} ${result.inverter.name}` : 'No inverter'}</span>
        </div>
      )}
    </section>
  );
}

/** The module for the battery units after the first: the slave found in the price list, the same as the first, or another */
function ExtraModuleSelect({ master, batteries, value, found, onChange, sup }: {
  master: Product; batteries: Product[]; value: string | null | undefined; found: Product | null;
  onChange: (v: string | null) => void; sup: (p: Product) => string;
}) {
  const same = batteries.filter((p) => p.brand === master.brand && p.sku !== master.sku);
  return (
    <label className="span2">Additional modules (after the first)
      <select value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">{found ? `Auto: ${found.name} (${gbp(found.costPrice)})` : 'Auto: same as the first (no slave module found in the price list)'}</option>
        <option value="same">Same as the first ({master.name})</option>
        {same.length > 0 && (
          <optgroup label={`Other ${master.brand} batteries`}>
            {same.map((p) => <option key={p.sku} value={p.sku}>{p.name} ({gbp(p.costPrice)}){sup(p)}</option>)}
          </optgroup>
        )}
      </select>
    </label>
  );
}
