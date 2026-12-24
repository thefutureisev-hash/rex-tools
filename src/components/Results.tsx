import { type ReactNode, useState } from 'react';
import { discountLabel } from '../../shared/discountLabel';
import type { Catalog, Line, QuoteResult } from '../../shared/types';
import { IS_STATIC, money, num } from '../api';
import { CostInput } from './CostInput';

function LineTable({ lines, internal, multiplier, onOverride }: {
  lines: Line[]; internal: boolean; multiplier?: number; onOverride?: (key: string, v: number | null) => void;
}) {
  return (
    <table className="lines">
      <thead>
        <tr>
          <th>Item</th>
          <th className="n">Qty</th>
          {internal && <th className="n">Cost</th>}
          <th className="n">Price{multiplier ? ' / plot' : ''}</th>
        </tr>
      </thead>
      <tbody>
        {lines.filter((l) => internal || l.sell !== 0).map((l, i) => (
          <tr key={i} className={l.category === 'package' ? 'pkg' : l.sell === 0 ? 'component' : ''}>
            <td>{l.description}</td>
            <td className="n">{num(l.qty)}</td>
            {internal && (
              <td className="n muted">
                {l.category === 'package' ? '' : onOverride && l.key
                  ? <CostInput value={l.cost} overridden={l.overridden} standard={l.standardCost} onSet={(v) => onOverride(l.key!, v)} />
                  : money(l.cost)}
              </td>
            )}
            <td className="n">{l.sell === 0 && l.cost > 0 ? 'incl.' : money(l.sell)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

interface Props {
  result: QuoteResult | null;
  catalog: Catalog | null;
  onRefresh: () => void;
  onUpload: (file: File) => void;
  uploading: boolean;
  canUpload?: boolean;
  pdfButton?: ReactNode;
  /** Override a cost line of a house type (per plot) */
  onOverride?: (houseTypeId: string, key: string, v: number | null) => void;
  /** Set a house type's number of plots (e.g. an alternative left at 0) */
  onSetPlots?: (houseTypeId: string, plots: number) => void;
}

export function Results({ result: full, catalog, onRefresh, onUpload, uploading, canUpload, pdfButton, onOverride, onSetPlots }: Props) {
  const [internal, setInternal] = useState(true);
  const [open, setOpen] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  if (!full) return <aside className="results"><p className="muted">Calculating…</p></aside>;
  // With alternative options, the figures below are for the option picked
  const options = full.options ?? [];
  const current = options.find((o) => o.key === picked) ?? options[0];
  const result = current?.result ?? full;
  const t = result.totals;

  return (
    <aside className="results">
      <div className="results-head">
        <h2>Pricing</h2>
        <label className="toggle">
          <input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} /> Show costs &amp; margin
        </label>
      </div>

      {options.length > 1 && (
        <>
          <p className="small muted">These options are alternatives: each has its own total. Pick one to see its breakdown.</p>
          <div className="scroll-x">
            <table className="lines dev-options">
              <thead>
                <tr>
                  <th>Option</th><th className="n">Units</th><th className="n">Total inc. VAT</th>
                  {internal && <><th className="n">Cost</th><th className="n">Safety net</th><th className="n">Profit</th></>}
                </tr>
              </thead>
              <tbody>
                {options.map((o) => {
                  const ot = o.result.totals;
                  return (
                    <tr key={o.key} className={o === current ? 'picked' : undefined} onClick={() => setPicked(o.key)}>
                      <td><button type="button" className="link strong">{o.name}</button>
                        <div className="small muted">{o.result.houseTypes.map((h) => h.name || 'Untitled').join(', ')}</div></td>
                      <td className="n">{num(ot.plots)}</td>
                      <td className="n">{money(ot.gross)}</td>
                      {internal && <>
                        <td className="n">{money(ot.cost)}</td>
                        <td className="n">{money(ot.contingency)}</td>
                        <td className={`n${ot.profit < 0 ? ' bad' : ''}`}>{money(ot.profit)}<div className="small muted">{num(ot.profitPct, 1)}%</div></td>
                      </>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="seg option-tabs">
            {options.map((o) => <button key={o.key} type="button" className={o === current ? 'on' : ''} onClick={() => setPicked(o.key)}>{o.name}</button>)}
          </div>
        </>
      )}

      <div className="kpis">
        <div><b>{num(t.plots)}</b><span>Plots</span></div>
        <div><b>{num(t.kWp, 1)}</b><span>kWp total</span></div>
        <div><b>{num(t.annualKwh / 1000, 0)} MWh</b><span>per year</span></div>
      </div>

      {result.houseTypes.map((h) => (
        <div key={h.id} className="ht">
          <button type="button" className="ht-row" onClick={() => setOpen(open === h.id ? null : h.id)}>
            <span>{open === h.id ? '▾' : '▸'} {h.name || 'Untitled'} <span className="muted">× {h.plots}</span></span>
            <span>{money(h.sellPerPlot)} <span className="muted">/ plot</span></span>
          </button>
          {open === h.id && (
            <>
              <LineTable lines={h.lines} internal={internal} multiplier={h.plots} onOverride={onOverride && ((k, v) => onOverride(h.id, k, v))} />
              {internal && onOverride && <p className="muted small">Costs are per plot. Click a cost to change it for this quote; ↺ restores the standard figure.</p>}
              {internal && <p className="muted small">{h.inverterReason}</p>}
            </>
          )}
          <div className="ht-total"><span>{h.plots} plots</span><span>{money(h.sellTotal)}</span></div>
          {h.plots === 0 && (
            <p className="small warn-inline">
              No plots, so it isn't priced{options.length < 2 ? ' or in the total. For an alternative, set its Option letter on the house type' : ''}.
              {onSetPlots && <> <button type="button" className="link" onClick={() => onSetPlots(h.id, 1)}>Set to 1 plot</button></>}
            </p>
          )}
        </div>
      ))}

      {result.projectLines.length > 0 && (
        <div className="ht">
          <div className="ht-row static"><span>Project extras</span></div>
          <LineTable lines={result.projectLines} internal={internal} />
        </div>
      )}

      {result.ev && (
        <div className="ht">
          <div className="ht-row static">
            <span>EV charging{result.ev.mode === 'optional' ? <span className="muted"> · optional extra, not in the total</span> : ''}</span>
            <span>{money(result.ev.result.net)}</span>
          </div>
          <table className="lines">
            <tbody>
              {result.ev.result.lines.map((l, i) => (
                <tr key={i}><td>{l.description}{l.qty > 1 ? ` × ${l.qty}` : ''}</td><td className="n">{money(l.amount)}</td></tr>
              ))}
              {result.ev.mode === 'optional' && <>
                <tr className="muted"><td>VAT ({result.ev.vatRate}%)</td><td className="n">{money(result.ev.result.vat)}</td></tr>
                <tr><td><b>Optional EV total</b></td><td className="n"><b>{money(result.ev.result.gross)}</b></td></tr>
              </>}
            </tbody>
          </table>
          {internal && (
            <p className="small muted">EV cost {money(result.ev.result.cost)} · profit {money(result.ev.result.profit)} ({num(result.ev.result.upliftPct, 1)}% on cost)</p>
          )}
        </div>
      )}

      <div className="totals">
        {result.ev?.mode === 'included' && t.solarNet != null && <div className="small muted"><span>Solar {t.discount > 0 ? '(after discount)' : ''}</span><span>{money(t.solarNet)}</span></div>}
        {result.ev?.mode === 'included' && <div className="small muted"><span>EV charging</span><span>{money(result.ev.result.net)}</span></div>}
        <div><span>Subtotal</span><span>{money(t.subtotal)}</span></div>
        {t.discount > 0 && <div className="good"><span>{discountLabel(t.discountPct)}</span><span>−{money(t.discount)}</span></div>}
        <div><span>Net</span><span>{money(t.net)}</span></div>
        <div><span>VAT ({t.net ? Math.round((t.vat / t.net) * 100) : 0}%)</span><span>{money(t.vat)}</span></div>
        <div className="grand"><span>Total</span><span>{money(t.gross)}</span></div>
        {internal && (
          <div className="internal">
            <div><span>Our cost</span><span>{money(t.cost)}</span></div>
            <div><span>Safety net</span><span>{money(t.contingency)}</span></div>
            <div><span>Profit after safety net</span><span>{money(t.profit)} ({num(t.profitPct, 1)}%)</span></div>
            {t.volumeDiscount > 0 && <div className="small muted"><span>Volume discount given ({t.plots} units)</span><span>−{money(t.volumeDiscount)}</span></div>}
            {t.unitTopUp > 0 && <div className="small muted"><span>Added to reach the minimum profit per unit</span><span>{money(t.unitTopUp)}</span></div>}
            {t.topUp > 0 && <div className="small muted"><span>Added to reach the minimum profit per project</span><span>{money(t.topUp)}</span></div>}
          </div>
        )}
      </div>

      {result.payments.length > 0 && (
        <>
          <h3>Payment schedule</h3>
          <table className="lines">
            <tbody>
              {result.payments.map((p, i) => (
                <tr key={i}><td>{p.pct}% · {p.label}</td><td className="n">{money(p.amount)}</td></tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      {pdfButton}

      <h3>Supplier availability</h3>
      <table className="lines">
        <thead><tr><th>Item</th><th className="n">Need</th><th className="n">Stock</th><th></th></tr></thead>
        <tbody>
          {result.availability.map((a) => (
            <tr key={a.sku}>
              <td>{a.name}</td>
              <td className="n">{num(a.required)}</td>
              <td className="n">{a.stock === null ? '–' : num(a.stock)}</td>
              <td className={`status ${a.status}`}>
                {a.status === 'unknown' ? 'Confirm'
                  : a.status === 'in_stock' ? 'In stock'
                  : a.status === 'partial' ? `Short, ${a.leadTimeDays || '?'}d`
                  : `${a.leadTimeDays}d lead`}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {catalog && (
        <div className="supplier">
          <div>
            <strong>{catalog.source}</strong>
            <span className="muted small">
              {catalog.priceDate
                ? ` · prices dated ${new Date(catalog.priceDate).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`
                : ` · loaded ${new Date(catalog.fetchedAt).toLocaleTimeString('en-GB')}`}
            </span>
          </div>
          <div className="supplier-actions">
            {!IS_STATIC && canUpload && <label className="link upload">
              {uploading ? 'Uploading…' : 'Upload supplier price list'}
              <input
                type="file"
                accept=".xlsx"
                disabled={uploading}
                onChange={(e) => { const f = e.target.files?.[0]; if (f) onUpload(f); e.target.value = ''; }}
              />
            </label>}
            {IS_STATIC ? <span className="muted small">Test version: prices are built in</span>
              : <button type="button" className="link" onClick={onRefresh}>Reload</button>}
          </div>
        </div>
      )}
      {full.warnings.map((w) => <p key={w} className="warn">{w}</p>)}
    </aside>
  );
}
