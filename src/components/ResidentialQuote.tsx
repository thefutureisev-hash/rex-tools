import { SavingsDialog } from './SavingsDialog';
import { DAYTIME_USE_DEFAULT } from '../../shared/savings';
import { SearchSelect } from './SearchSelect';
import { useDraftImages } from '../useDraftImages';
import { PriceOverrideField } from './PriceOverrideField';
import { makePriceLock } from '../../shared/types';
import { PriceLockBanner } from './PriceLockBanner';
import { isCustomSku, newCustom } from '../../shared/custom';
import { choose, MANUAL, ManualFields, selectValue } from './ManualProduct';
import { useQuoteNumber } from '../reference';
import { makeQuotePdf } from '../pdf';
import { ScopeNotes } from './ScopeNotes';
import { EvAddOnCard, evOverride } from './EvAddOnCard';
import { useEffect, useRef, useState } from 'react';
import { OPTION_LETTERS, optionArrangement, optionName, RESIDENTIAL_SAVINGS, solarPrice, withRoofDefaults, type ResidentialInput, type ResidentialResult, type ResidentialSettings } from '../../shared/residential';
import { ORIENTATION_LABELS } from '../../shared/pricing';
import { residentialPdfData, residentialTextSummary } from '../../shared/quoteDocs';
import { TextSummaryButton } from './TextSummaryButton';
import type { Catalog, Orientation, Product, Settings } from '../../shared/types';
import { calculateResidential, money, num, supplierLabel, uid } from '../api';
import { defaultPanel } from '../App';
import { ConfirmButton } from './ConfirmButton';
import { DirectionSplitEditor } from './DirectionSplit';
import { CostInput, withOverride } from './CostInput';
import { GeneratePdfButton } from './GeneratePdfButton';
import { PaymentScheduleEditor } from './PaymentScheduleEditor';
import { SaveBar, useQuoteSaving, takeIncoming, type IncomingQuote, type SaveContent } from './SaveBar';

const DRAFT_KEY = 'rex-residential-draft';

const blank = (panelSku = ''): ResidentialInput => ({
  client: { name: '', address: '', phone: '', email: '' },
  reference: '',
  panelSku,
  panelCount: 8,
  roof: 'pitched',
  systemTypeId: 'standard',
  batteryKwh: 0,
  scaffoldNeeded: true,
  extras: [],
  discount: { type: 'percent', value: 0 },
  vatRate: 0,
});

/** A new quote: pitched roof, so bird protection is listed as included */
const fresh = (panelSku = '', s?: ResidentialSettings | null) => withRoofDefaults(blank(panelSku), s, uid);

function loadDraft(): ResidentialInput {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (raw) return { ...blank(), ...JSON.parse(raw) };
  } catch { /* ignore */ }
  return fresh();
}

export function ResidentialQuote({ catalog, settings, incoming }: { catalog: Catalog | null; settings: Settings | null; incoming?: IncomingQuote | null }) {
  const [q, setQ] = useState<ResidentialInput>(loadDraft);
  const [result, setResult] = useState<ResidentialResult | null>(null);
  const [error, setError] = useState('');
  const [internal, setInternal] = useState(true);
  // The layout images are kept with the draft on this device, so they survive a refresh:
  // "layout" for the main option, and each option's id for its own (older drafts kept one image)
  const [rawImages, setRawImages] = useDraftImages<Images | Img | null>('residential', {});
  const images = asImages(rawImages);
  const image = images.layout ?? null;
  const setImage = (key: string, v: Img | null) => setRawImages((x) => {
    const m = { ...asImages(x) };
    if (v) m[key] = v; else delete m[key];
    return m;
  });
  // Only the images still in use: the main option's, and those of options with their own panels
  const usedImages = (qq: ResidentialInput): Images => Object.fromEntries(Object.entries(images).filter(([k, v]) => v
    && (k === 'layout' || (qq.batteryOptions ?? []).some((o) => o.id === k && optionArrangement(qq, o).own))));
  const saving = useQuoteSaving('residential');
  // A quote opened from the saved list
  useEffect(() => {
    const inc = takeIncoming(incoming, 'residential');
    if (!inc) return;
    setQ({ ...blank(), ...(inc.input as ResidentialInput) });
    setRawImages(inc.images ?? {});
    saving.opened(inc.id);
  }, [incoming?.n]); // eslint-disable-line react-hooks/exhaustive-deps

  const products = catalog?.products ?? [];
  const panels = products.filter((p) => p.category === 'panel').sort((a, b) => (a.watts ?? 0) - (b.watts ?? 0) || a.costPrice - b.costPrice);
  const sup = supplierLabel(products);
  const rs = settings?.residential;

  // Default or repair the panel when the catalogue loads
  useEffect(() => {
    if (!catalog) return;
    if (!isCustomSku(q.panelSku) && !catalog.products.some((p) => p.sku === q.panelSku)) setQ((x) => ({ ...x, panelSku: defaultPanel(catalog.products) }));
  }, [catalog]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify(q)); } catch { /* ignore */ }
    if (!catalog) return;
    const t = setTimeout(() => {
      calculateResidential(q).then((r) => { setResult(r); setError(''); }).catch((e) => setError(e.message));
    }, 200);
    return () => clearTimeout(t);
  }, [q, catalog]);

  const savingsDefaults = { ...RESIDENTIAL_SAVINGS, ...(settings?.residential.savings ?? {}) };
  const set = <K extends keyof ResidentialInput>(k: K, v: ResidentialInput[K]) => setQ((x) => ({ ...x, [k]: v }));
  // Changing an extra makes it the team's own: it is then kept if the roof changes
  const setExtra = (id: string, v: Partial<ResidentialInput['extras'][number]>) =>
    setQ((x) => ({ ...x, extras: x.extras.map((e) => (e.id === id ? { ...e, ...v, auto: false } : e)) }));
  const setClient = (k: keyof ResidentialInput['client'], v: string) => setQ((x) => ({ ...x, client: { ...x.client, [k]: v } }));
  const quoteNo = useQuoteNumber(q, setQ, (x) => x.reference, (x, reference) => ({ ...x, reference }));
  const pdfQuote = useRef(q);
  // Saving (or making a PDF) locks the quote to today's prices, unless it already is
  const lockPrices = (qq: ResidentialInput): ResidentialInput => (qq.priceLock || !settings || !catalog ? qq : { ...qq, priceLock: makePriceLock(settings, catalog) });
  const content = (qq: ResidentialInput = q): SaveContent | null => (result ? {
    title: qq.client.address || qq.client.name || 'Residential quote', client: qq.client.name, reference: qq.reference,
    total: result.gross, input: qq, images: usedImages(qq), ev: !!qq.ev,
  } : null);
  const panel = products.find((p) => p.sku === q.panelSku);
  const watts = isCustomSku(q.panelSku) ? q.custom?.panel?.watts ?? 0 : panel?.watts ?? 0;
  const kWp = (watts * Math.max(2, q.panelCount)) / 1000;

  return (
    <main className="layout">
      <div className="form">
        <PriceLockBanner lock={q.priceLock} onUnlock={() => setQ((x) => ({ ...x, priceLock: null }))} />
        {error && <p className="error">{error}</p>}
        <section className="card">
          <div className="card-head">
            <h2>Client</h2>
            <ConfirmButton label="New quote" confirmLabel="Click again to clear" onConfirm={() => { setQ(fresh(defaultPanel(products), rs)); setRawImages({}); saving.reset(); }} />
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
          <h2>System</h2>
          <div className="grid">
            <label className="span2">Panel
              <SearchSelect value={selectValue(q.panelSku)} onChange={(e) => setQ((x) => choose(x, 'r', 'panel', e.target.value, 'panelSku'))}>
                <option value={MANUAL}>Enter manually…</option>
                {panels.map((p) => <option key={p.sku} value={p.sku}>{p.brand} {p.name}{sup(p)}</option>)}
              </SearchSelect>
            </label>
            {isCustomSku(q.panelSku) && <ManualFields kind="panel" custom={q.custom} onChange={(c) => set('custom', c)} />}
            <label>Number of panels
              <input type="number" min={2} value={q.panelCount} onChange={(e) => set('panelCount', +e.target.value)}
                onBlur={() => { if (q.panelCount < 2) set('panelCount', 2); }} />
            </label>
            <label>System size
              <input value={`${num(kWp, 2)} kWp`} readOnly tabIndex={-1} />
            </label>
            <label>Roof
              <div className="seg">
                {(['pitched', 'flat'] as const).map((r) => (
                  <button key={r} type="button" className={q.roof === r ? 'on' : ''} onClick={() => setQ((x) => withRoofDefaults({ ...x, roof: r }, rs, uid))}>
                    {r === 'pitched' ? 'Pitched' : `Flat (+${Math.round((rs?.flatRoofUplift ?? 0) * 100)}%)`}
                  </button>
                ))}
              </div>
            </label>
            <label>Scaffolding
              <div className="seg">
                <button type="button" className={q.scaffoldNeeded ? 'on' : ''} onClick={() => set('scaffoldNeeded', true)}>Needed</button>
                <button type="button" className={!q.scaffoldNeeded ? 'on' : ''} onClick={() => set('scaffoldNeeded', false)}>
                  Not needed (−£{num(rs?.scaffoldDeduction ?? 0)})
                </button>
              </div>
            </label>
            <label className="span2">System type
              <select value={q.systemTypeId} onChange={(e) => set('systemTypeId', e.target.value)}>
                {(rs?.systemTypes ?? []).map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}{t.solarUplift ? ` (+£${num(t.solarUplift)} solar)` : ''} · battery £{num(t.batteryPer5kWh)} per 5 kWh{t.unconfirmed ? ' · prices TBC' : ''}
                  </option>
                ))}
              </select>
            </label>
            <label>Battery
              <select
                value={q.custom?.battery ? MANUAL : String(q.batteryKwh)}
                onChange={(e) => setQ((x) => {
                  if (e.target.value === MANUAL) {
                    const battery = x.custom?.battery ?? { name: '', kWh: x.batteryKwh || 5, cost: 0 };
                    return { ...x, batteryKwh: battery.kWh, custom: { ...(x.custom ?? {}), battery } };
                  }
                  const { battery: _drop, ...rest } = x.custom ?? {};
                  return { ...x, batteryKwh: +e.target.value, custom: rest };
                })}
              >
                {[0, 5, 10, 15, 20].map((k) => <option key={k} value={k}>{k ? `${k} kWh` : 'No battery'}</option>)}
                <option value={MANUAL}>Other / enter manually…</option>
              </select>
            </label>
            <label>Inverter
              <select
                value={q.custom?.inverter ? MANUAL : ''}
                onChange={(e) => setQ((x) => {
                  if (e.target.value === MANUAL) return { ...x, custom: { ...(x.custom ?? {}), inverter: x.custom?.inverter ?? newCustom.inverter() } };
                  const { inverter: _drop, ...rest } = x.custom ?? {};
                  return { ...x, custom: rest };
                })}
              >
                <option value="">Standard (sized to the array)</option>
                <option value={MANUAL}>Enter manually…</option>
              </select>
            </label>
            {q.custom?.battery && <ManualFields kind="battery" custom={q.custom} onChange={(c) => setQ((x) => ({ ...x, custom: c, batteryKwh: c.battery?.kWh ?? x.batteryKwh }))} />}
            {q.custom?.inverter && <ManualFields kind="inverter" custom={q.custom} onChange={(c) => set('custom', c)} />}
            <QuoteOptions q={q} setQ={setQ} result={result} panels={panels} sup={sup} images={images} setImage={setImage} />
            <label>Orientation
              <select value={q.orientation ?? 'S'} onChange={(e) => set('orientation', e.target.value as Orientation)}>
                {Object.entries(ORIENTATION_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
            </label>
            <DirectionSplitEditor className="span2" orientation={q.orientation ?? 'S'} panels={q.panelCount} value={q.split} onChange={(v) => set('split', v)} settings={settings} />
            <SavingsDialog summary={<>
              Electricity £{q.importRate ?? savingsDefaults.importRate}/kWh · export £{q.exportRate ?? savingsDefaults.exportRate}/kWh · {q.annualUsageKwh
                ? `home uses ${num(q.annualUsageKwh)} kWh a year, ${q.daytimeUsePct ?? DAYTIME_USE_DEFAULT.residential}% in the daytime`
                : 'usage not entered'}
              {result ? ` · ${num(result.savings.selfConsumptionPct)}% of generation used at home` : ''}
            </>}>
              <div className="grid">
                <label>Electricity unit rate (£/kWh)
                  <input type="number" min={0} step="0.001" value={q.importRate ?? ''} placeholder={`${savingsDefaults.importRate}`} onChange={(e) => set('importRate', optRate(e.target.value))} />
                </label>
                <label>Export rate (£/kWh)
                  <input type="number" min={0} step="0.001" value={q.exportRate ?? ''} placeholder={`${savingsDefaults.exportRate}`} onChange={(e) => set('exportRate', optRate(e.target.value))} />
                </label>
                <label>Home's annual electricity use (kWh)
                  <input type="number" min={0} value={q.annualUsageKwh ?? ''} placeholder="From their bills (optional)" onChange={(e) => set('annualUsageKwh', optRate(e.target.value))} />
                </label>
                <label>Used in the daytime (%)
                  <input type="number" min={0} max={100} value={q.daytimeUsePct ?? ''} placeholder={`${DAYTIME_USE_DEFAULT.residential} (typical home)`} disabled={!q.annualUsageKwh} onChange={(e) => set('daytimeUsePct', optRate(e.target.value))} />
                </label>
                <label>Used at home (%), to override
                  <input type="number" min={0} max={100} value={q.selfConsumptionPct ?? ''} placeholder={result ? `Auto: ${num(result.savings.selfConsumptionPct)}%` : 'Auto'} onChange={(e) => set('selfConsumptionPct', optRate(e.target.value))} />
                </label>
              </div>
              <p className="muted small">Blank fields use the standard figures. Take the unit rate from the client's bill; the export rate is their SEG tariff.</p>
              <p className="muted small">
                With the annual use entered, savings are worked out on an average day each month: solar covers the daytime use first,
                any surplus charges the battery for the evening, and the rest is exported. Use about 40% daytime for a household out at
                work, more if someone is home all day. Without it, {savingsDefaults.selfConsumptionPct.solar}% is assumed with no battery,
                rising to {savingsDefaults.selfConsumptionPct.battery}% when the battery holds an average day's generation.
                A share typed in "Used at home" overrides both, for the main option only.
              </p>
            </SavingsDialog>
            <label className="span2">Satellite panel layout for the quote (optional image{q.batteryOptions?.some((o) => optionArrangement(q, o).own) ? `, ${optionName({ name: q.optionName }, 0)}` : ''})
              <input type="file" accept="image/png,image/jpeg" onChange={async (e) => {
                const file = e.target.files?.[0];
                setImage('layout', file ? await readImage(file) : null);
              }} />
              {image && <span className="small muted">{image.name} · <button type="button" className="link" onClick={() => setImage('layout', null)}>Remove</button></span>}
            </label>
          </div>
        </section>

        <section className="card">
          <h2>Extras</h2>
          <p className="muted small">
            Non-standard works. <b>Cost</b> is what it costs us (added to the internal cost); <b>price</b> is what the client pays (added to the total).
            Choose whether the extra shows as its own priced line, or is listed as included with its price built into the solar line.
          </p>
          {q.extras.length > 0 && (
            <div className="extra res extra-head small muted"><span>Description</span><span>Our cost £</span><span>Price £</span><span>On the quote</span><span /></div>
          )}
          {q.extras.map((x) => (
            <div className="extra res" key={x.id}>
              <input placeholder="Description" value={x.description} onChange={(e) => setExtra(x.id, { description: e.target.value })} />
              <input type="number" min={0} placeholder="Cost £" title="Our cost, ex VAT" value={x.cost || ''} onChange={(e) => setExtra(x.id, { cost: +e.target.value })} />
              <input type="number" min={0} placeholder="Price £" title="Price to the client, ex VAT" value={x.price || ''} onChange={(e) => setExtra(x.id, { price: +e.target.value })} />
              <div className="seg" title="How this extra appears on the costing page">
                <button type="button" className={!x.included ? 'on' : ''} onClick={() => setExtra(x.id, { included: false })}>Own line</button>
                <button type="button" className={x.included ? 'on' : ''} onClick={() => setExtra(x.id, { included: true })}>Included</button>
              </div>
              <button className="link danger" onClick={() => set('extras', q.extras.filter((y) => y.id !== x.id))}>✕</button>
            </div>
          ))}
          <div className="chips">
            {(rs?.extrasPresets ?? []).map((x) => (
              <button key={x.description} className="chip"
                onClick={() => set('extras', [...q.extras, { id: uid(), description: x.description, price: x.price, cost: 0 }])}>
                + {x.description}{x.price ? ` (£${num(x.price)})` : ''}
              </button>
            ))}
            <button className="chip" onClick={() => set('extras', [...q.extras, { id: uid(), description: '', price: 0, cost: 0 }])}>+ Custom</button>
          </div>
        </section>

        <EvAddOnCard value={q.ev} onChange={(v) => set('ev', v)} ev={settings?.ev} />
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
                <option value={0}>0% (residential solar &amp; batteries)</option>
                <option value={5}>5%</option>
                <option value={20}>20% (standard)</option>
              </select>
            </label>
          </div>
          <h3>Payment schedule</h3>
          <PaymentScheduleEditor
            value={q.paymentSchedule}
            standard={rs?.paymentSchedule ?? []}
            onChange={(v) => set('paymentSchedule', v)}
          />
          <p className="muted small">Finance through the Warm Homes scheme will be added here once it's set up.</p>
        </section>

        {rs && (
          <section className="card">
            <h2>Price guide</h2>
            <p className="muted small">Solar only, from the residential model. Battery adds £{num(rs.systemTypes[0].batteryPer5kWh)} per 5 kWh.</p>
            <div className="scroll-x">
            <table className="lines guide">
              <thead><tr><th>kWp</th><th className="n">Pitched</th><th className="n">Flat</th><th className="n">Pitched + 5 kWh</th><th className="n">Pitched + 10 kWh</th></tr></thead>
              <tbody>
                {[2, 3, 4, 5, 6, 7, 8, 10].map((k) => {
                  const p = solarPrice(k, 'pitched', rs);
                  const b = rs.systemTypes[0].batteryPer5kWh;
                  return (
                    <tr key={k} className={Math.abs(k - kWp) < 0.5 ? 'hl' : ''}>
                      <td>{k}</td><td className="n">{money(p)}</td><td className="n">{money(solarPrice(k, 'flat', rs))}</td>
                      <td className="n">{money(p + b)}</td><td className="n">{money(p + 2 * b)}</td>
                    </tr>
                  );
                })}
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
            <input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} /> Show cost &amp; margin
          </label>
        </div>
        {!result ? <p className="muted">Calculating…</p> : (
          <>
            <div className="kpis two">
              <div><b>{num(result.kWp, 2)} kWp</b><span>Solar · {num(result.annualKwh)} kWh/yr</span></div>
              <div><b>{q.batteryKwh ? `${q.batteryKwh} kWh` : 'None'}</b><span>Battery</span></div>
            </div>
            <div className="kpis two">
              <div><b>{money(result.savings.annualSaving)}</b><span>Estimated saving a year · {num(result.savings.selfConsumptionPct)}% used at home</span></div>
              <div><b>{result.savings.paybackYears ? `${num(result.savings.paybackYears, 1)} years` : '—'}</b><span>Simple payback</span></div>
            </div>
            {result.inverter && <p className="small muted">Inverter: {result.inverter.brand} {result.inverter.acKw} kW hybrid, matched to the battery</p>}
            {result.options.length > 0 && (
              <table className="lines options-summary">
                <thead><tr><th>Option</th>{result.options.some((o) => o.ownPanels) && <th>Panels</th>}<th>Battery</th><th>Inverter</th><th className="n">Total</th><th className="n">Saving/yr</th><th className="n">Payback</th>{internal && <th className="n">Margin</th>}</tr></thead>
                <tbody>
                  {[{ ...result, name: optionName({ name: q.optionName }, 0), batteryKwh: q.batteryKwh, id: 'main' }, ...result.options].map((o) => (
                    <tr key={o.id}>
                      <td>{o.name}</td>
                      {result.options.some((x) => x.ownPanels) && <td>{num(o.kWp, 2)} kWp</td>}
                      <td>{o.batteryKwh ? `${o.batteryKwh} kWh` : 'None'}</td>
                      <td>{o.inverter?.acKw ? `${o.inverter.acKw} kW hybrid` : 'Standard'}</td>
                      <td className="n">{money(o.gross)}</td>
                      <td className="n">{money(o.savings.annualSaving)}</td>
                      <td className="n">{o.savings.paybackYears ? `${num(o.savings.paybackYears, 1)} yrs` : '—'}</td>
                      {internal && <td className="n">{o.marginPct != null ? `${num(o.marginPct, 1)}%` : '—'}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {result.options.length > 0 && <h3>{optionName({ name: q.optionName }, 0)}</h3>}
            <table className="lines">
              <tbody>
                {result.lines.map((l, i) => (
                  <tr key={i} className={l.included ? 'included-line' : undefined}>
                    <td>{l.included ? `↳ ${l.description}` : l.description}</td>
                    <td className="n">{l.included ? 'Included' : money(l.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="totals">
              {result.discount > 0 && <div><span>Subtotal</span><span>{money(result.subtotal)}</span></div>}
              {result.discount > 0 && <div className="good"><span>Discount</span><span>−{money(result.discount)}</span></div>}
              <div><span>Net</span><span>{money(result.net)}</span></div>
              {result.vatLines.map((v) => <div key={v.label}><span>{v.label}</span><span>{money(v.amount)}</span></div>)}
              <div className="grand"><span>Total</span><span>{money(result.gross)}</span></div>
              {internal && result.cost && (
                <div className="internal">
                  {result.cost.breakdown.map((c) => (
                    <div key={c.key ?? c.description} className="small muted cost-row">
                      <span>{c.description}</span>
                      <CostInput value={c.amount} overridden={c.overridden} standard={c.standard}
                        onSet={(v) => (c.key?.startsWith('extra:')
                          ? setExtra(c.key.slice(6), { cost: v ?? 0 })
                          : c.key?.startsWith('ev:') && q.ev
                          ? set('ev', evOverride(q.ev, c.key, v))
                          : set('costOverrides', withOverride(q.costOverrides, c.key ?? c.description, v)))} />
                    </div>
                  ))}
                  <p className="small muted">Click a cost to change it for this quote; ↺ restores the standard figure.</p>
                  <div><span>Estimated cost</span><span>{money(result.cost.total)}</span></div>
                  <div><span>Margin</span><span>{money(result.margin ?? 0)} ({num(result.marginPct ?? 0, 1)}%)</span></div>
                </div>
              )}
            </div>

            {result.optional.map((o) => (
              <p key={o.description} className="small optional-line">{o.description}: {money(o.amount)} + VAT = <b>{money(o.total)}</b> (not in the total)</p>
            ))}
            <h3>Payment schedule</h3>
            <table className="lines">
              <tbody>
                {result.payments.map((p) => (
                  <tr key={p.label}><td>{p.pct}% · {p.label}</td><td className="n">{money(p.amount)}</td></tr>
                ))}
              </tbody>
            </table>
            <SaveBar saving={saving} watch={q} disabled={!result} content={async () => {
              const qq = lockPrices(await quoteNo.take());
              setQ(() => qq);
              return content(qq);
            }} />
            <GeneratePdfButton
              onGenerated={(file) => { const c = content(pdfQuote.current); if (c) saving.save(c, { pdf: true, file }); }}
              project={q.client.address || q.client.name}
              kind={q.ev ? 'solar-ev' : 'solar'}
              disabled={!catalog || !settings || result.kWp <= 0}
              make={async () => {
                if (!catalog || !settings) return null;
                const qq = (pdfQuote.current = lockPrices(await quoteNo.take()));
                setQ(() => qq);
                return makeQuotePdf(residentialPdfData(qq, result, qq.priceLock?.settings ?? settings, qq.priceLock?.catalog ?? catalog, usedImages(qq)));
              }}
            />
            <TextSummaryButton
              disabled={!catalog || !settings || result.kWp <= 0}
              make={() => (catalog && settings
                ? residentialTextSummary(q, result, q.priceLock?.settings ?? settings, q.priceLock?.catalog ?? catalog)
                : null)}
            />
            {result.warnings.map((w) => <p key={w} className="warn">{w}</p>)}
          </>
        )}
      </aside>
    </main>
  );
}

const BATTERY_SIZES = [0, 5, 10, 15, 20, 25, 30];

type Img = { bytes: Uint8Array; type: 'png' | 'jpg'; name?: string };
type Images = Record<string, Img | undefined>;
const asImages = (v: Images | Img | null | undefined): Images => (!v ? {} : 'bytes' in v ? { layout: v as Img } : (v as Images));
const readImage = async (file: File): Promise<Img> =>
  ({ bytes: new Uint8Array(await file.arrayBuffer()), type: file.type === 'image/png' ? 'png' : 'jpg', name: file.name });

type Opt = NonNullable<ResidentialInput['batteryOptions']>[number];

/**
 * Other options: each is the main option with another battery and/or another panel arrangement
 * (panel, number of panels, facing) and its own layout image. Blank fields are the same as the main option.
 */
function QuoteOptions({ q, setQ, result, panels, sup, images, setImage }: {
  q: ResidentialInput;
  setQ: (f: (x: ResidentialInput) => ResidentialInput) => void;
  result: ResidentialResult | null;
  panels: Product[];
  sup: (p: Product) => string;
  images: Images;
  setImage: (key: string, v: Img | null) => void;
}) {
  const opts = q.batteryOptions ?? [];
  const mainName = optionName({ name: q.optionName }, 0);
  const setOpts = (f: (o: Opt[]) => Opt[]) => setQ((x) => ({ ...x, batteryOptions: f(x.batteryOptions ?? []) }));
  const setOpt = (id: string, v: Partial<Opt>) => setOpts((all) => all.map((x) => (x.id === id ? { ...x, ...v } : x)));
  const addBattery = () => setOpts((o) => {
    const biggest = Math.max(q.batteryKwh, ...o.map((x) => x.batteryKwh));
    return [...o, { id: uid(), batteryKwh: Math.min(30, biggest + 5) }];
  });
  const addPanels = () => setOpts((o) => [...o, { id: uid(), batteryKwh: q.batteryKwh, panelCount: q.panelCount + 2 }]);
  const remove = (id: string) => { setOpts((all) => all.filter((x) => x.id !== id)); setImage(id, null); };
  return (
    <div className="battery-options">
      <div className="bo-head">
        <b>Options</b>
        <span className="muted small">
          Alternatives the client can choose from, each priced separately. An option can change the battery, the panel arrangement, or both;
          blank fields are the same as {mainName}.
        </span>
      </div>
      {opts.length > 0 && (
        <div className="bo-row">
          <input value={q.optionName ?? ''} placeholder="Option A" onChange={(e) => setQ((x) => ({ ...x, optionName: e.target.value }))} />
          <span className="small">{q.panelCount} panels, {q.batteryKwh ? `${q.batteryKwh} kWh battery` : 'no battery'} (as chosen above)</span>
          <span className="small muted">{result ? `${num(result.kWp, 2)} kWp${result.inverter?.acKw ? ` · ${result.inverter.acKw} kW hybrid` : ''}` : ''}</span>
          <span className="n small">{result ? money(result.gross) : ''}</span>
          <span />
        </div>
      )}
      {opts.map((o, i) => {
        const r = result?.options.find((x) => x.id === o.id);
        const own = optionArrangement(q, o).own;
        const img = images[o.id];
        return (
          <div className="bo-option" key={o.id}>
            <div className="bo-row">
              <input value={o.name ?? ''} placeholder={`Option ${OPTION_LETTERS[i + 1] ?? i + 2}`} onChange={(e) => setOpt(o.id, { name: e.target.value })} />
              <select value={o.batteryKwh} onChange={(e) => setOpt(o.id, { batteryKwh: +e.target.value })}>
                {BATTERY_SIZES.map((k) => <option key={k} value={k}>{k ? `${k} kWh battery` : 'No battery'}</option>)}
              </select>
              <span className="small muted">{r ? `${num(r.kWp, 2)} kWp${r.inverter?.acKw ? ` · ${r.inverter.acKw} kW hybrid` : ''}` : ''}</span>
              <span className="n small">{r ? money(r.gross) : ''}</span>
              <button type="button" className="link danger" title="Remove this option" onClick={() => remove(o.id)}>✕</button>
            </div>
            <div className="bo-panels">
              <label className="small">Panels
                <input type="number" min={2} value={o.panelCount ?? ''} placeholder={`${q.panelCount} (same)`}
                  onChange={(e) => setOpt(o.id, { panelCount: e.target.value === '' ? null : +e.target.value })} />
              </label>
              <label className="small">Panel type
                <select value={o.panelSku ?? ''} onChange={(e) => setOpt(o.id, { panelSku: e.target.value || null })}>
                  <option value="">Same as {mainName}</option>
                  {panels.map((p) => <option key={p.sku} value={p.sku}>{p.brand} {p.name}{sup(p)}</option>)}
                </select>
              </label>
              <label className="small">Facing
                <select value={o.orientation ?? ''} onChange={(e) => setOpt(o.id, { orientation: (e.target.value || null) as Orientation | null })}>
                  <option value="">Same as {mainName}</option>
                  {Object.entries(ORIENTATION_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </select>
              </label>
              {own ? (
                <label className="small">Layout image (optional)
                  <input type="file" accept="image/png,image/jpeg" onChange={async (e) => {
                    const file = e.target.files?.[0];
                    setImage(o.id, file ? await readImage(file) : null);
                  }} />
                  {img && <span className="muted">{img.name} · <button type="button" className="link" onClick={() => setImage(o.id, null)}>Remove</button></span>}
                </label>
              ) : <span className="small muted bo-same">Same panels and layout as {mainName}</span>}
            </div>
          </div>
        );
      })}
      <div className="row">
        <button type="button" className="add" onClick={addPanels}>+ Add panel arrangement</button>
        <button type="button" className="add" onClick={addBattery}>+ Add battery option</button>
      </div>
    </div>
  );
}

/** Blank → null (use the standard figure) */
const optRate = (v: string) => (v === '' ? null : +v);
