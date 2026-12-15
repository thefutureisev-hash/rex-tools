import { chargerBand } from '../../shared/ev';
import type { DeveloperEv as DeveloperEvInput, DeveloperEvResult, Settings } from '../../shared/types';
import { money, num, uid } from '../api';
import type { EvCommercialParts } from '../../shared/evCommercial';
import { EvJobEditor } from './EvJobEditor';

export const newDeveloperEv = (settings: Settings | null): DeveloperEvInput => ({
  mode: 'included',
  phase: 1,
  mounting: 'wall',
  newBoard: false,
  chargers: [{ id: uid(), chargerId: settings?.ev.chargers.find((c) => chargerBand(c) === '7')?.id ?? settings?.ev.chargers[0]?.id ?? '', qty: 1 }],
  materials: [],
  labour: [],
  other: [],
  groundworks: [],
  profit: { mode: 'perCharger', value: settings?.evCommercial?.profitPerCharger ?? 500, worksPct: settings?.evCommercial?.worksUpliftPct },
  priceOverride: null,
  vatRate: null,
});

/** EV charging on a developer quote: switched on here, then costed like a commercial EV job */
export function DeveloperEv({ value, onChange, settings, result, quoteVat }: {
  value: DeveloperEvInput | null | undefined;
  onChange: (v: DeveloperEvInput | null) => void;
  settings: Settings | null;
  result: DeveloperEvResult | null | undefined;
  quoteVat: number;
}) {
  const ev = settings?.ev;
  const s = settings?.evCommercial;
  const set = <K extends keyof DeveloperEvInput>(k: K, v: DeveloperEvInput[K]) => { if (value) onChange({ ...value, [k]: v }); };
  const setPart = <K extends keyof EvCommercialParts>(k: K, v: EvCommercialParts[K]) => { if (value) onChange({ ...value, [k]: v }); };
  const r = result?.result ?? null;
  return (
    <>
      <section className="card">
        <div className="card-head">
          <h2>EV charging</h2>
          <label className="toggle">
            <input type="checkbox" checked={!!value} disabled={!ev || !s} onChange={(e) => onChange(e.target.checked ? newDeveloperEv(settings) : null)} /> Add EV chargers
          </label>
        </div>
        {!value && <p className="muted small">Chargers for the plots or the site, costed the same way as a commercial EV quote: chargers, materials, labour, groundworks and profit.</p>}
        {value && (
          <div className="grid">
            <label className="span2">On the quote
              <div className="seg">
                <button type="button" className={value.mode === 'included' ? 'on' : ''} onClick={() => set('mode', 'included')}>Included in the total</button>
                <button type="button" className={value.mode === 'optional' ? 'on' : ''} onClick={() => set('mode', 'optional')}>Optional extra (priced separately)</button>
              </div>
            </label>
            <label>Supply
              <div className="seg">
                <button type="button" className={value.phase === 1 ? 'on' : ''} onClick={() => set('phase', 1)}>Single-phase</button>
                <button type="button" className={value.phase === 3 ? 'on' : ''} onClick={() => set('phase', 3)}>Three-phase</button>
              </div>
            </label>
            <label>Mounting
              <div className="seg">
                <button type="button" className={value.mounting === 'wall' ? 'on' : ''} onClick={() => set('mounting', 'wall')}>Wall</button>
                <button type="button" className={value.mounting === 'post' ? 'on' : ''} onClick={() => set('mounting', 'post')}>Posts</button>
                <button type="button" className={value.mounting === 'mixed' ? 'on' : ''} onClick={() => set('mounting', 'mixed')}>Both</button>
              </div>
            </label>
            <label title={`The solar is at ${quoteVat}%`}>VAT on EV works %
              <input type="number" min={0} step="any" placeholder={`${s?.vatRate ?? 20} (standard)`} value={value.vatRate ?? ''}
                onChange={(e) => set('vatRate', e.target.value === '' ? null : +e.target.value)} />
            </label>
            <label>EV price ex VAT (optional)
              <input type="number" min={0} step="any" placeholder={r ? `calculated ${money(r.subtotal)}` : 'calculated'} value={value.priceOverride ?? ''}
                onChange={(e) => set('priceOverride', e.target.value === '' ? null : +e.target.value)} />
            </label>
            <label className="toggle span2">
              <input type="checkbox" checked={!!value.newBoard} onChange={(e) => set('newBoard', e.target.checked)} /> New distribution board (otherwise the existing board is used)
            </label>
          </div>
        )}
        {value && r && (
          <p className="small">
            <b>EV charging {money(r.net)} ex VAT</b> · {num(r.chargers)} charger{r.chargers === 1 ? '' : 's'} · cost {money(r.cost)} · profit {money(r.profit)}
            {value.mode === 'optional' ? ' · shown as an optional extra, not in the total' : ' · included in the total'}
          </p>
        )}
      </section>
      {value && ev && s && <EvJobEditor value={value} set={setPart} ev={ev} s={s} view={r} prefix="EV" />}
    </>
  );
}
