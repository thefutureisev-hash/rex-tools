import { useEffect, useMemo, useState } from 'react';
import { discountLabel } from '../../shared/discountLabel';
import {
  FUELS, PROPERTY_AGES, PROPERTY_TYPES, estimateHeatLoss, priceHeatPump,
  type HeatPumpInput, type HeatingFuel, type PropertyAge, type PropertyType,
} from '../../shared/heatPump';
import { makePriceLock, type Settings } from '../../shared/types';
import { money, num, uid } from '../api';
import { useQuoteNumber } from '../reference';
import { ConfirmButton } from './ConfirmButton';
import { CostInput, withOverride } from './CostInput';
import { PaymentScheduleEditor } from './PaymentScheduleEditor';
import { PriceLockBanner } from './PriceLockBanner';
import { PriceOverrideField } from './PriceOverrideField';
import { SaveBar, takeIncoming, useQuoteSaving, type IncomingQuote, type SaveContent } from './SaveBar';
import { ScopeNotes } from './ScopeNotes';

const DRAFT_KEY = 'rex-heat-pump-draft';

const blank = (settings?: Settings | null): HeatPumpInput => ({
  client: { name: '', address: '', phone: '', email: '' },
  reference: '',
  property: { type: 'semi', bedrooms: 3, floorAreaM2: null, age: '1919to1990', currentFuel: 'gas' },
  heatLossKw: null,
  unitId: null,
  cylinderId: settings?.heatPump?.cylinders[1]?.id ?? 'cyl-200',
  radiators: 0,
  labourDays: null,
  busGrant: true,
  extras: [],
  discount: { type: 'percent', value: 0 },
  vatRate: settings?.heatPump?.vatRate ?? 0,
  estimate: true,
});

function loadDraft(): HeatPumpInput {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (raw) return { ...blank(), ...JSON.parse(raw) };
  } catch { /* ignore */ }
  return blank();
}

const optNum = (v: string) => (v === '' ? null : +v);

/** Air source heat pump quotes (preview: placeholder pricing, no PDF template yet) */
export function HeatPumpQuote({ settings, incoming }: { settings: Settings | null; incoming?: IncomingQuote | null }) {
  const [q, setQ] = useState<HeatPumpInput>(loadDraft);
  const [internal, setInternal] = useState(true);
  const saving = useQuoteSaving('heat-pump');
  const hp = (q.priceLock?.settings ?? settings)?.heatPump;

  useEffect(() => {
    const inc = takeIncoming(incoming, 'heat-pump');
    if (!inc) return;
    setQ({ ...blank(settings), ...(inc.input as HeatPumpInput) });
    saving.opened(inc.id);
  }, [incoming?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { try { localStorage.setItem(DRAFT_KEY, JSON.stringify(q)); } catch { /* ignore */ } }, [q]);

  const result = useMemo(() => (hp ? priceHeatPump(q, hp) : null), [q, hp]);
  const set = <K extends keyof HeatPumpInput>(k: K, v: HeatPumpInput[K]) => setQ((x) => ({ ...x, [k]: v }));
  const setClient = (k: keyof HeatPumpInput['client'], v: string) => setQ((x) => ({ ...x, client: { ...x.client, [k]: v } }));
  const setProp = <K extends keyof HeatPumpInput['property']>(k: K, v: HeatPumpInput['property'][K]) =>
    setQ((x) => ({ ...x, property: { ...x.property, [k]: v } }));
  const setExtra = (i: number, k: 'description' | 'cost' | 'price', v: string) =>
    set('extras', q.extras.map((x, j) => (j === i ? { ...x, [k]: k === 'description' ? v : +v } : x)));
  const quoteNo = useQuoteNumber(q, setQ, (x) => x.reference, (x, reference) => ({ ...x, reference }));
  const lockPrices = (qq: HeatPumpInput): HeatPumpInput => (qq.priceLock || !settings ? qq : { ...qq, priceLock: makePriceLock(settings) });
  const content = (qq: HeatPumpInput = q): SaveContent | null => (result ? {
    title: qq.client.address || qq.client.name || 'Heat pump quote', client: qq.client.name, reference: qq.reference,
    total: result.clientPays, input: qq, images: {},
  } : null);

  if (!hp) return <main className="layout"><p className="muted">Loading…</p></main>;
  const estimate = estimateHeatLoss(q.property, hp);

  return (
    <main className="layout">
      <div className="form">
        <p className="notice preview-note">
          <b>Preview.</b> Air source heat pump quotes are being set up: the products and costs are placeholders (£0 until the price list is ready),
          and there is no PDF template yet. You can work quotes out and save them now.
        </p>
        <PriceLockBanner lock={q.priceLock} onUnlock={() => setQ((x) => ({ ...x, priceLock: null }))} />
        <section className="card">
          <div className="card-head">
            <h2>Client</h2>
            <ConfirmButton label="New quote" confirmLabel="Click again to clear" onConfirm={() => { setQ(blank(settings)); saving.reset(); }} />
          </div>
          <div className="grid">
            <label>Name<input value={q.client.name} onChange={(e) => setClient('name', e.target.value)} /></label>
            <label>Phone<input value={q.client.phone} onChange={(e) => setClient('phone', e.target.value)} /></label>
            <label className="span2">Property address<input value={q.client.address} onChange={(e) => setClient('address', e.target.value)} /></label>
            <label>Email<input value={q.client.email} onChange={(e) => setClient('email', e.target.value)} /></label>
            <label>Our reference<input value={q.reference} onChange={(e) => quoteNo.typed(e.target.value)} />{quoteNo.auto && <span className="small muted">Next number, kept when saved</span>}</label>
            <label className="toggle span2 site-visit">
              <input type="checkbox" checked={!!q.estimate} onChange={(e) => set('estimate', e.target.checked)} />
              Estimate, no survey yet: the price depends on the heat loss survey
            </label>
          </div>
        </section>

        <section className="card">
          <h2>Property</h2>
          <div className="grid">
            <label>Property type
              <select value={q.property.type} onChange={(e) => setProp('type', e.target.value as PropertyType)}>
                {Object.entries(PROPERTY_TYPES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
            </label>
            <label>Bedrooms<input type="number" min={0} value={q.property.bedrooms} onChange={(e) => setProp('bedrooms', Math.max(0, +e.target.value))} /></label>
            <label>Built
              <select value={q.property.age} onChange={(e) => setProp('age', e.target.value as PropertyAge)}>
                {Object.entries(PROPERTY_AGES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
            </label>
            <label>Floor area (m²)<input type="number" min={0} value={q.property.floorAreaM2 ?? ''} onChange={(e) => setProp('floorAreaM2', optNum(e.target.value))} /></label>
            <label>Current heating
              <select value={q.property.currentFuel} onChange={(e) => setProp('currentFuel', e.target.value as HeatingFuel)}>
                {Object.entries(FUELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
            </label>
            <label>Heat loss from survey (kW)
              <input type="number" min={0} step={0.1} value={q.heatLossKw ?? ''} placeholder={estimate ? `Estimate: ${num(estimate, 1)}` : 'From the survey'}
                onChange={(e) => set('heatLossKw', optNum(e.target.value))} />
            </label>
          </div>
          <p className="muted small">Without a survey, heat loss is roughly estimated from the floor area ({hp.heatLossWPerM2[q.property.age]} W/m² for this age of property).</p>
        </section>

        <section className="card">
          <h2>System</h2>
          <div className="grid">
            <label className="span2">Heat pump
              <select value={q.unitId ?? ''} onChange={(e) => set('unitId', e.target.value || null)}>
                <option value="">Auto: smallest that covers the heat loss{result?.unit && !q.unitId ? ` (${result.unit.kw} kW)` : ''}</option>
                {hp.units.map((u) => <option key={u.id} value={u.id}>{u.brand} {u.name} (cost £{num(u.cost)})</option>)}
              </select>
            </label>
            <label>Hot water cylinder
              <select value={q.cylinderId ?? ''} onChange={(e) => set('cylinderId', e.target.value || null)}>
                <option value="">None (keep existing)</option>
                {hp.cylinders.map((c) => <option key={c.id} value={c.id}>{c.name} (cost £{num(c.cost)})</option>)}
              </select>
            </label>
            <label>Radiators to replace<input type="number" min={0} value={q.radiators} onChange={(e) => set('radiators', Math.max(0, +e.target.value))} /></label>
            <label>Labour days<input type="number" min={0} step={0.5} value={q.labourDays ?? ''} placeholder={String(hp.defaultLabourDays)} onChange={(e) => set('labourDays', optNum(e.target.value))} /></label>
            <label className="toggle span2">
              <input type="checkbox" checked={q.busGrant} onChange={(e) => set('busGrant', e.target.checked)} />
              Boiler Upgrade Scheme grant (£{num(hp.busGrant)} off the client's price)
            </label>
          </div>
        </section>

        <section className="card">
          <h2>Extras</h2>
          <p className="muted small">Anything beyond a standard installation. Enter our cost and the price to the client.</p>
          {q.extras.map((x, i) => (
            <div className="extra com" key={x.id}>
              <input placeholder="Description" value={x.description} onChange={(e) => setExtra(i, 'description', e.target.value)} />
              <input type="number" min={0} placeholder="Cost £" title="Our cost" value={x.cost || ''} onChange={(e) => setExtra(i, 'cost', e.target.value)} />
              <input type="number" min={0} placeholder="Price £" title="Price to the client" value={x.price || ''} onChange={(e) => setExtra(i, 'price', e.target.value)} />
              <button className="link danger" onClick={() => set('extras', q.extras.filter((y) => y.id !== x.id))}>✕</button>
            </div>
          ))}
          <div className="chips">
            {hp.extrasPresets.map((x) => (
              <button key={x.description} className="chip" onClick={() => set('extras', [...q.extras, { id: uid(), ...x }])}>+ {x.description}</button>
            ))}
            <button className="chip" onClick={() => set('extras', [...q.extras, { id: uid(), description: '', cost: 0, price: 0 }])}>+ Extra</button>
          </div>
        </section>

        <ScopeNotes value={q.scopeNotes} onChange={(v) => set('scopeNotes', v)} />

        <section className="card">
          <h2>Discount, VAT &amp; payment terms</h2>
          <div className="grid">
            <PriceOverrideField value={q.priceOverride} onChange={(v) => set('priceOverride', v)} calculated={result?.net} label="Final price ex VAT (optional)" />
            <label>Margin on cost (%)
              <input type="number" min={0} value={q.marginPct ?? ''} placeholder={String(hp.marginPct)} onChange={(e) => set('marginPct', optNum(e.target.value))} />
            </label>
            <label>Discount
              <div className="row">
                <input type="number" min={0} value={q.discount.value} onChange={(e) => set('discount', { ...q.discount, value: +e.target.value })} />
                <select value={q.discount.type} onChange={(e) => set('discount', { ...q.discount, type: e.target.value as 'percent' | 'amount' })}>
                  <option value="percent">%</option>
                  <option value="amount">£</option>
                </select>
              </div>
            </label>
            <label>VAT rate
              <select value={q.vatRate} onChange={(e) => set('vatRate', +e.target.value)}>
                <option value={0}>0% (energy-saving materials)</option>
                <option value={5}>5%</option>
                <option value={20}>20% (standard)</option>
              </select>
            </label>
          </div>
          <h3>Payment schedule</h3>
          <PaymentScheduleEditor value={q.paymentSchedule} standard={hp.paymentSchedule} onChange={(v) => set('paymentSchedule', v)} />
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
            <p className="small muted">
              Heat loss {result.heatLossKw ? `${num(result.heatLossKw, 1)} kW${result.heatLossEstimated ? ' (rough estimate)' : ''}` : 'not known yet'}
              {result.unit ? ` · ${result.unit.kw} kW heat pump` : ''}
            </p>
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
              <div><span>Total</span><span>{money(result.gross)}</span></div>
              {result.grant > 0 && <div className="good"><span>Boiler Upgrade Scheme grant</span><span>−{money(result.grant)}</span></div>}
              <div className="grand"><span>Client pays</span><span>{money(result.clientPays)}</span></div>
              {internal && (
                <div className="internal">
                  {result.costLines.map((c) => (
                    <div key={c.key} className="small muted cost-row">
                      <span>{c.description}</span>
                      <CostInput value={c.amount} overridden={c.overridden} standard={c.standard}
                        onSet={(v) => set('costOverrides', withOverride(q.costOverrides, c.key, v))} />
                    </div>
                  ))}
                  <p className="small muted">Click a figure to type our cost for this quote; ↺ restores the setting.</p>
                  <div><span>Cost</span><span>{money(result.cost)}</span></div>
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
            <SaveBar saving={saving} watch={q} content={async () => {
              const qq = lockPrices(await quoteNo.take());
              setQ(() => qq);
              return content(qq);
            }} />
            <p className="small muted">PDF quotes for heat pumps are coming: the template is still to be designed.</p>
            {result.warnings.map((w) => <p key={w} className="warn">{w}</p>)}
          </>
        )}
      </aside>
    </main>
  );
}
