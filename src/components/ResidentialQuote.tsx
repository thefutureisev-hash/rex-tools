import { SavingsDialog } from './SavingsDialog';
import { discountLabel } from '../../shared/discountLabel';
import { DAYTIME_USE_DEFAULT } from '../../shared/savings';
import { SearchSelect } from './SearchSelect';
import { OptionDiscounts } from './OptionDiscounts';
import { useDraftImages } from '../useDraftImages';
import { PriceOverrideField } from './PriceOverrideField';
import { makePriceLock } from '../../shared/types';
import { PriceLockBanner } from './PriceLockBanner';
import { isCustomSku, newCustom } from '../../shared/custom';
import { choose, InverterOptions, MANUAL, ManualFields, selectValue } from './ManualProduct';
import { useQuoteNumber } from '../reference';
import { makeQuotePdf } from '../pdf';
import { ScopeNotes } from './ScopeNotes';
import { EvAddOnCard, evOverride } from './EvAddOnCard';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { batterySizes, systemBatteries, normaliseOptions, OPTION_LETTERS, optionName, variantName, type ResidentialArrangement, type ResidentialOptionResult, RESIDENTIAL_SAVINGS, solarPrice, withRoofDefaults, type ResidentialInput, type ResidentialResult, type ResidentialSettings } from '../../shared/residential';
import { dcCableReels, ORIENTATION_LABELS } from '../../shared/pricing';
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
  discountAfterPrice: true,
  vatRate: 0,
});

/** A new quote: pitched roof, so bird protection is listed as included */
const fresh = (panelSku = '', s?: ResidentialSettings | null) => withRoofDefaults(blank(panelSku), s, uid);

function loadDraft(): ResidentialInput {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (raw) return normaliseOptions({ ...blank(), ...JSON.parse(raw) });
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
  // Only the images still in use: Option A's, and each other panel arrangement's
  const usedImages = (qq: ResidentialInput): Images => Object.fromEntries(Object.entries(images).filter(([k, v]) => v
    && (k === 'layout' || (qq.arrangements ?? []).some((a) => a.id === k))));
  const saving = useQuoteSaving('residential');
  // A quote opened from the saved list
  useEffect(() => {
    const inc = takeIncoming(incoming, 'residential');
    if (!inc) return;
    setQ(normaliseOptions({ ...blank(), ...(inc.input as ResidentialInput) }));
    setRawImages(inc.images ?? {});
    saving.opened(inc.id);
  }, [incoming?.n]); // eslint-disable-line react-hooks/exhaustive-deps

  const products = catalog?.products ?? [];
  const panels = products.filter((p) => p.category === 'panel').sort((a, b) => (a.watts ?? 0) - (b.watts ?? 0) || a.costPrice - b.costPrice);
  const inverters = products.filter((p) => p.category === 'inverter');
  const sup = supplierLabel(products);
  const rs = settings?.residential;
  /** Battery sizes for the chosen system: Eleven Energy in 4.5 kWh modules, others in 5 kWh steps */
  const system = rs?.systemTypes.find((t) => t.id === q.systemTypeId) ?? rs?.systemTypes[0];
  const sizes = batterySizes(system, 30);
  const ownBatteries = systemBatteries(products, system);
  const withCurrent = (k: number) => (sizes.includes(k) ? sizes : [...sizes, k].sort((a, b) => a - b)); // keep an older quote's size
  /** An inverter picker for an option: automatic, or any inverter in the price list (closest sizes first) */
  const pickInverter: PickInverter = ({ value, onChange, kWp: size, hybrid, orientation: ori, auto }) => (
    <SearchSelect value={value ?? ''} title="Inverter for this option" onChange={(e) => onChange(e.target.value || null)}>
      <option value="">{auto}</option>
      <InverterOptions items={inverters} used={new Set(value ? [value] : [])} kWp={size} phase={1} hybrid={hybrid}
        maxRatio={(ori ?? 'S') === 'E_W' ? settings?.maxDcAcRatio.E_W ?? 1.5 : settings?.maxDcAcRatio.default ?? 1.3}
        render={(p) => <option key={p.sku} value={p.sku}>{p.brand} {p.name} ({money(p.costPrice)}){sup(p)}</option>} />
    </SearchSelect>
  );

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
          <h2>{q.arrangements?.length ? `${optionName({ name: q.optionName }, 0)}: system` : 'System'}</h2>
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
                {(['pitched', 'flat', 'mixed'] as const).map((r) => (
                  <button key={r} type="button" className={q.roof === r ? 'on' : ''} onClick={() => setQ((x) => withRoofDefaults({
                    ...x, roof: r, flatPanels: r === 'mixed' ? x.flatPanels ?? Math.floor(x.panelCount / 2) : x.flatPanels,
                  }, rs, uid))}>
                    {r === 'pitched' ? 'Pitched' : r === 'flat' ? `Flat (+${Math.round((rs?.flatRoofUplift ?? 0) * 100)}%)` : 'Mixed'}
                  </button>
                ))}
              </div>
            </label>
            {q.roof === 'mixed' && (
              <>
                <label>Panels on the flat roof
                  <input type="number" min={0} max={q.panelCount} value={q.flatPanels ?? ''}
                    onChange={(e) => set('flatPanels', e.target.value === '' ? null : Math.max(0, +e.target.value))} />
                  <span className="small muted">{Math.max(0, q.panelCount - (q.flatPanels ?? 0))} on the pitched roof · flat-roof uplift on the flat share</span>
                </label>
                <label>Flat-roof panels face
                  <select value={q.flatOrientation ?? 'S'} onChange={(e) => set('flatOrientation', e.target.value as Orientation)}>
                    <option value="S">South (ballasted, with windbreakers)</option>
                    <option value="E_W">East / west (back-to-back)</option>
                  </select>
                </label>
              </>
            )}
            <label title="Bought in 100 m reels. More than the standard allowance adds the extra reels to the price (cost plus markup); blank uses the standard">DC cable (m)
              <input type="number" min={10} step={10} value={q.dcCableMetres ?? ''}
                placeholder={settings ? `Standard (${dcCableReels(q.panelCount, settings.residential.cost.dcCableMetres, settings) * 100} m)` : 'Standard'}
                onChange={(e) => set('dcCableMetres', e.target.value === '' ? null : Math.max(0, +e.target.value))} />
              {q.dcCableMetres ? <span className="small muted">{Math.ceil(q.dcCableMetres / 100)} × 100 m reel{Math.ceil(q.dcCableMetres / 100) === 1 ? '' : 's'}</span> : null}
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
                {withCurrent(q.batteryKwh).filter((k) => k <= 20 || k === q.batteryKwh).map((k) => <option key={k} value={k}>{k ? `${k} kWh` : 'No battery'}</option>)}
                <option value={MANUAL}>Other / enter manually…</option>
              </select>
            </label>
            <label className="span2">Inverter
              <SearchSelect
                value={q.custom?.inverter ? MANUAL : q.inverterSku ?? ''}
                onChange={(e) => setQ((x) => {
                  const v = e.target.value;
                  if (v === MANUAL) return { ...x, inverterSku: null, custom: { ...(x.custom ?? {}), inverter: x.custom?.inverter ?? newCustom.inverter() } };
                  const { inverter: _drop, ...rest } = x.custom ?? {};
                  return { ...x, inverterSku: v || null, custom: rest };
                })}
              >
                <option value="">Automatic ({system?.brand ? `${system.brand} hybrid, right size for the ${q.batteryKwh ? 'array and battery' : 'array'}` : q.batteryKwh ? 'hybrid matched to the battery' : 'sized to the array'})</option>
                <option value={MANUAL}>Enter manually…</option>
                <InverterOptions items={inverters} brand={system?.brand} used={new Set(q.inverterSku ? [q.inverterSku] : [])} kWp={kWp} phase={1} hybrid={q.batteryKwh > 0 || !!system?.brand}
                  maxRatio={(q.orientation ?? 'S') === 'E_W' ? settings?.maxDcAcRatio.E_W ?? 1.5 : settings?.maxDcAcRatio.default ?? 1.3}
                  render={(p) => <option key={p.sku} value={p.sku}>{p.brand} {p.name} ({money(p.costPrice)}){sup(p)}</option>} />
              </SearchSelect>
            </label>
            {ownBatteries.length > 0 && q.batteryKwh > 0 && !q.custom?.battery && (
              <label className="span2">{system?.brand} battery
                <select value={q.batterySku && ownBatteries.some((b) => b.sku === q.batterySku) ? q.batterySku : ownBatteries[0].sku} onChange={(e) => set('batterySku', e.target.value)}>
                  {ownBatteries.map((b) => <option key={b.sku} value={b.sku}>{b.name} ({b.capacityKwh} kWh per module){sup(b)}</option>)}
                </select>
              </label>
            )}
            {q.custom?.battery && <ManualFields kind="battery" custom={q.custom} onChange={(c) => setQ((x) => ({ ...x, custom: c, batteryKwh: c.battery?.kWh ?? x.batteryKwh }))} />}
            {q.custom?.inverter && <ManualFields kind="inverter" custom={q.custom} onChange={(c) => set('custom', c)} />}
            <BatteryList sizes={sizes}
              group={optionName({ name: q.optionName }, 0)} baseKwh={q.batteryKwh} list={q.batteryOptions ?? []}
              setList={(f) => setQ((x) => ({ ...x, batteryOptions: f(x.batteryOptions ?? []) }))}
              mainTotal={result?.gross} mainInverter={result?.inverter?.acKw} results={result?.options ?? []}
              kWp={kWp} orientation={q.orientation} pickInverter={pickInverter}
              name={q.optionName} onName={(v) => setQ((x) => ({ ...x, optionName: v }))} />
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
            <label className="span2">Satellite panel layout for the quote (optional image{q.arrangements?.length ? `, ${optionName({ name: q.optionName }, 0)}` : ''})
              <input type="file" accept="image/png,image/jpeg" onChange={async (e) => {
                const file = e.target.files?.[0];
                setImage('layout', file ? await readImage(file) : null);
              }} />
              {image && <span className="small muted">{image.name} · <button type="button" className="link" onClick={() => setImage('layout', null)}>Remove</button></span>}
            </label>
          </div>
        </section>

        {(q.arrangements ?? []).map((a, i) => (
          <ArrangementCard key={a.id} sizes={sizes} a={a} index={i + 1} q={q} setQ={setQ} result={result} panels={panels} sup={sup}
            image={images[a.id]} setImage={(v) => setImage(a.id, v)} pickInverter={pickInverter} />
        ))}
        <button type="button" className="add add-arrangement" onClick={() => setQ((x) => ({
          ...x, arrangements: [...(x.arrangements ?? []), { id: uid(), batteryKwh: x.batteryKwh, panelCount: x.panelCount + 2 }],
        }))}>
          + Add Option {OPTION_LETTERS[(q.arrangements?.length ?? 0) + 1] ?? ''}: another panel arrangement
        </button>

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
            <PriceOverrideField value={q.priceOverride} onChange={(v) => setQ((x) => ({ ...x, priceOverride: v, discountAfterPrice: true }))}
              calculated={q.discountAfterPrice ? result?.subtotal : result?.net} beforeDiscount={!!q.discountAfterPrice}
              label={`Price ex VAT${result?.options.length ? ` for ${result.mainName}` : ''}${q.discountAfterPrice ? ', before discount' : ''} (optional)`} />
            <label>Discount
              <div className="row">
                <input type="number" min={0} value={q.discount.value} onChange={(e) => setQ((x) => ({ ...x, discount: { ...x.discount, value: +e.target.value }, discountAfterPrice: true }))} />
                <select value={q.discount.type} onChange={(e) => setQ((x) => ({ ...x, discount: { ...x.discount, type: e.target.value as 'percent' | 'amount' }, discountAfterPrice: true }))}>
                  <option value="percent">%</option>
                  <option value="amount">£</option>
                </select>
              </div>
            </label>
            <OptionDiscounts
              main={q.discount} mainName={result?.mainName ?? optionName({ name: q.optionName }, 0)}
              rows={(result?.options ?? []).map((o) => {
                const price = findOption(q, o.id)?.priceOverride ?? null;
                return {
                  id: o.id, name: o.relation === 'addition' ? `${o.name} (in addition)` : o.name, discount: findOption(q, o.id)?.discount ?? null,
                  amount: o.discount, price, calculated: price ? undefined : q.discountAfterPrice ? o.subtotal : o.net,
                };
              })}
              beforeDiscount={!!q.discountAfterPrice}
              onChange={(id, d) => setQ((x) => ({ ...withOption(x, id, { discount: d }), discountAfterPrice: true }))}
              onPrice={(id, v) => setQ((x) => ({ ...withOption(x, id, { priceOverride: v }), discountAfterPrice: true }))} />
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
            {result.inverter && <p className="small muted">Inverter: {result.inverter.brand} {result.inverter.name}{result.inverterChosen ? ' (chosen)' : ', matched to the battery'}</p>}
            {result.options.length > 0 && (
              <table className="lines options-summary">
                <thead><tr><th>Option</th>{result.options.some((o) => o.group !== 'main') && <th>Panels</th>}<th>Battery</th><th>Inverter</th><th className="n">Total</th><th className="n">Saving/yr</th><th className="n">Payback</th>{internal && <th className="n">Margin</th>}</tr></thead>
                <tbody>
                  {[{ ...result, name: result.mainName, batteryKwh: q.batteryKwh, id: 'main' }, ...result.options].map((o) => (
                    <tr key={o.id}>
                      <td>{o.name}{'relation' in o && o.relation === 'addition' ? ' (in addition)' : ''}</td>
                      {result.options.some((x) => x.group !== 'main') && <td>{num(o.kWp, 2)} kWp</td>}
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
            {result.options.length > 0 && <h3>{result.mainName}</h3>}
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
              {result.discount > 0 && <div className="good"><span>{discountLabel(result.discountPct)}</span><span>−{money(result.discount)}</span></div>}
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


type Img = { bytes: Uint8Array; type: 'png' | 'jpg'; name?: string };
type Images = Record<string, Img | undefined>;
const asImages = (v: Images | Img | null | undefined): Images => (!v ? {} : 'bytes' in v ? { layout: v as Img } : (v as Images));
const readImage = async (file: File): Promise<Img> =>
  ({ bytes: new Uint8Array(await file.arrayBuffer()), type: file.type === 'image/png' ? 'png' : 'jpg', name: file.name });

type Disc = { type: 'percent' | 'amount'; value: number };
type OptionPricing = { discount?: Disc | null; priceOverride?: number | null };
/** An option's own discount and price, wherever it sits: Option A's battery options, an arrangement, or an arrangement's battery options */
function findOption(q: ResidentialInput, id: string): OptionPricing | null {
  for (const o of q.batteryOptions ?? []) if (o.id === id) return o;
  for (const a of q.arrangements ?? []) {
    if (a.id === id) return a;
    for (const b of a.batteryOptions ?? []) if (b.id === id) return b;
  }
  return null;
}
function withOption(q: ResidentialInput, id: string, change: OptionPricing): ResidentialInput {
  return {
    ...q,
    batteryOptions: (q.batteryOptions ?? []).map((o) => (o.id === id ? { ...o, ...change } : o)),
    arrangements: (q.arrangements ?? []).map((a) => (a.id === id ? { ...a, ...change } : {
      ...a, batteryOptions: (a.batteryOptions ?? []).map((b) => (b.id === id ? { ...b, ...change } : b)),
    })),
  };
}

type Bat = { id: string; name?: string; batteryKwh: number; inverterSku?: string | null };
type PickInverter = (p: { value: string | null | undefined; onChange: (v: string | null) => void; kWp: number; hybrid: boolean; orientation?: Orientation | null; auto: string }) => ReactNode;

/** One panel arrangement's battery options: each the same panels with another battery, priced separately */
function BatteryList({ sizes, group, baseKwh, list, setList, results, mainTotal, mainInverter, name, onName, kWp, orientation, pickInverter }: {
  sizes: number[]; group: string; baseKwh: number; list: Bat[]; setList: (f: (l: Bat[]) => Bat[]) => void;
  results: ResidentialOptionResult[]; mainTotal?: number; mainInverter?: number | null;
  /** The arrangement's size and facing, for the inverter choice */
  kWp: number; orientation?: Orientation | null; pickInverter: PickInverter;
  /** The arrangement's own name, editable here when it has battery options */
  name?: string; onName: (v: string) => void;
}) {
  const set = (id: string, v: Partial<Bat>) => setList((all) => all.map((x) => (x.id === id ? { ...x, ...v } : x)));
  const add = () => setList((o) => {
    const top = Math.max(baseKwh, ...o.map((x) => x.batteryKwh));
    return [...o, { id: uid(), batteryKwh: sizes.find((k) => k > top) ?? sizes[sizes.length - 1] }];
  });
  return (
    <div className="battery-options">
      <div className="bo-head">
        <b>{group}: battery options</b>
        <span className="muted small">The same panels with another battery; each is priced separately, with the inverter matched to its battery unless you choose one.</span>
      </div>
      {list.length > 0 && (
        <div className="bo-row">
          <input value={name ?? ''} placeholder={group} title="Name of this panel arrangement" onChange={(e) => onName(e.target.value)} />
          <span className="small">{variantName(group, baseKwh, true)} (as chosen above)</span>
          <span className="small muted">{mainInverter ? `${mainInverter} kW hybrid` : ''}</span>
          <span className="n small">{mainTotal != null ? money(mainTotal) : ''}</span>
          <span />
        </div>
      )}
      {list.map((o) => {
        const r = results.find((x) => x.id === o.id);
        return (
          <div className="bo-row" key={o.id}>
            <input value={o.name ?? ''} placeholder={variantName(group, o.batteryKwh, true)} onChange={(e) => set(o.id, { name: e.target.value })} />
            <select value={o.batteryKwh} onChange={(e) => set(o.id, { batteryKwh: +e.target.value })}>
              {(sizes.includes(o.batteryKwh) ? sizes : [...sizes, o.batteryKwh].sort((x, y) => x - y)).map((k) => <option key={k} value={k}>{k ? `${k} kWh battery` : 'No battery'}</option>)}
            </select>
            {pickInverter({
              value: o.inverterSku, onChange: (v) => set(o.id, { inverterSku: v }), kWp, hybrid: o.batteryKwh > 0, orientation,
              auto: `Auto: ${r?.inverter?.acKw ? `${r.inverter.acKw} kW hybrid` : r?.inverterName ?? 'standard inverter'}`,
            })}
            <span className="n small">{r ? money(r.gross) : ''}</span>
            <button type="button" className="link danger" title="Remove this battery option" onClick={() => setList((all) => all.filter((x) => x.id !== o.id))}>✕</button>
          </div>
        );
      })}
      <button type="button" className="add" onClick={add}>+ Add battery option to {group}</button>
    </div>
  );
}

/** Option B, C…: another panel arrangement, with its own battery, battery options and layout image */
function ArrangementCard({ sizes, a, index, q, setQ, result, panels, sup, image, setImage, pickInverter }: {
  sizes: number[]; a: ResidentialArrangement; index: number; q: ResidentialInput; pickInverter: PickInverter;
  setQ: (f: (x: ResidentialInput) => ResidentialInput) => void;
  result: ResidentialResult | null; panels: Product[]; sup: (p: Product) => string;
  image: Img | undefined; setImage: (v: Img | null) => void;
}) {
  const group = optionName(a, index);
  const mainName = optionName({ name: q.optionName }, 0);
  const set = (v: Partial<ResidentialArrangement>) => setQ((x) => ({ ...x, arrangements: (x.arrangements ?? []).map((y) => (y.id === a.id ? { ...y, ...v } : y)) }));
  const remove = () => { setQ((x) => ({ ...x, arrangements: (x.arrangements ?? []).filter((y) => y.id !== a.id) })); setImage(null); };
  const mine = result?.options.filter((o) => o.group === a.id) ?? [];
  const first = mine.find((o) => o.first);
  const add = a.relation === 'addition';
  return (
    <section className="card arrangement">
      <div className="card-head">
        <h2>{group}: {add ? `extra panels in addition to ${mainName}` : 'another panel arrangement'}</h2>
        <ConfirmButton label="Remove" confirmLabel="Click again to remove" onConfirm={remove} />
      </div>
      <div className="grid">
        <label className="span2">Pricing
          <div className="seg">
            <button type="button" className={!add ? 'on' : ''} onClick={() => set({ relation: 'alternative' })}>OR: a separate option with its own price</button>
            <button type="button" className={add ? 'on' : ''} onClick={() => set({ relation: 'addition', panelSku: null, panelCount: a.panelCount && a.panelCount < q.panelCount ? a.panelCount : 4, batteryOptions: [] })}>AND: extra panels added to {mainName}</button>
          </div>
        </label>
        <label>Name<input value={a.name ?? ''} placeholder={`Option ${OPTION_LETTERS[index] ?? index + 1}`} onChange={(e) => set({ name: e.target.value })} /></label>
        <label>{add ? 'Extra panels' : 'Number of panels'}
          <input type="number" min={add ? 1 : 2} value={a.panelCount ?? ''} placeholder={add ? 'e.g. 4' : `${q.panelCount} (as ${mainName})`}
            onChange={(e) => set({ panelCount: e.target.value === '' ? null : +e.target.value })} />
        </label>
        <label>{add ? 'Extra size' : 'System size'}<input value={first ? `${add ? '+' : ''}${num(first.kWp, 2)} kWp` : ''} readOnly tabIndex={-1} /></label>
        {!add && <label className="span2">Panel
          <select value={a.panelSku ?? ''} onChange={(e) => set({ panelSku: e.target.value || null })}>
            <option value="">Same as {mainName}</option>
            {panels.map((p) => <option key={p.sku} value={p.sku}>{p.brand} {p.name}{sup(p)}</option>)}
          </select>
        </label>}
        <label>Orientation
          <select value={a.orientation ?? ''} onChange={(e) => set({ orientation: (e.target.value || null) as Orientation | null })}>
            <option value="">Same as {mainName}</option>
            {Object.entries(ORIENTATION_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </label>
        {!add && <label>Battery
          <select value={a.batteryKwh} onChange={(e) => set({ batteryKwh: +e.target.value })}>
            {(sizes.includes(a.batteryKwh) ? sizes : [...sizes, a.batteryKwh].sort((x, y) => x - y)).map((k) => <option key={k} value={k}>{k ? `${k} kWh` : 'No battery'}</option>)}
          </select>
        </label>}
        <label className="span2">{add ? `Inverter for ${mainName} with these panels` : 'Inverter'}
          {pickInverter({
            value: a.inverterSku, onChange: (v) => set({ inverterSku: v }),
            kWp: add ? (result?.kWp ?? 0) + (first?.kWp ?? 0) : first?.kWp ?? 0,
            hybrid: (add ? q.batteryKwh : a.batteryKwh) > 0, orientation: a.orientation || q.orientation,
            auto: add
              ? `Automatic (${mainName}'s if big enough${first?.inverter ? `; needs ${first.inverter.acKw} kW` : ''})`
              : `Automatic (${first?.inverter?.acKw ? `${first.inverter.acKw} kW hybrid` : first?.inverterName ?? 'sized to the array'})`,
          })}
          {add && first && first.lines.length > 1 && <span className="small muted">Includes {first.lines[1].description.toLowerCase()} (shown as included on the quote)</span>}
        </label>
        <label>{add ? `Adds to ${mainName}` : 'Total'}<input value={first ? `${add ? '+ ' : ''}${money(first.gross)}` : ''} readOnly tabIndex={-1} /></label>
        {add && <p className="span2 small muted">Same panel as {mainName}, on another roof face. Priced as {mainName} with these panels added, less {mainName} on its own, plus any bigger inverter the extra panels need; it goes with whichever battery option is chosen.</p>}
        {!add && <BatteryList sizes={sizes} group={group} baseKwh={a.batteryKwh} list={a.batteryOptions ?? []}
          setList={(f) => set({ batteryOptions: f(a.batteryOptions ?? []) })}
          results={mine} mainTotal={first?.gross} mainInverter={first?.inverter?.acKw}
          kWp={first?.kWp ?? 0} orientation={a.orientation || q.orientation} pickInverter={pickInverter}
          name={a.name} onName={(v) => set({ name: v })} />}
        <label className="span2">Satellite panel layout for {group} (optional image)
          <input type="file" accept="image/png,image/jpeg" onChange={async (e) => {
            const file = e.target.files?.[0];
            setImage(file ? await readImage(file) : null);
          }} />
          {image && <span className="small muted">{image.name} · <button type="button" className="link" onClick={() => setImage(null)}>Remove</button></span>}
        </label>
      </div>
    </section>
  );
}

/** Blank → null (use the standard figure) */
const optRate = (v: string) => (v === '' ? null : +v);
