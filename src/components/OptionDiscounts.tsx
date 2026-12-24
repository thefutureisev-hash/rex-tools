import { money } from '../api';

type Discount = { type: 'percent' | 'amount'; value: number };
export interface OptionDiscountRow {
  id: string;
  name: string;
  /** Unset: the quote's discount */
  discount?: Discount | null;
  /** The option's discount in £ as priced, to show */
  amount?: number;
  /** Its final price ex VAT typed in, and the price ex VAT as calculated */
  price?: number | null;
  calculated?: number;
}

const label = (d: Discount) => (d.type === 'percent' ? `${d.value}%` : money(d.value));

/**
 * Each option's own discount: blank uses the main discount above, a value gives the option
 * its own (percent or £). Shown under the main discount when the quote has other options.
 */
export function OptionDiscounts({ rows, main, mainName, onChange, onPrice, beforeDiscount }: {
  rows: OptionDiscountRow[];
  main: Discount;
  /** The main option's name, e.g. "Option A" */
  mainName: string;
  onChange: (id: string, d: Discount | null) => void;
  /** Given: each option can also have a final price ex VAT typed in */
  onPrice?: (id: string, price: number | null) => void;
  /** The discount applies to the price typed in (it is the price before discount) */
  beforeDiscount?: boolean;
}) {
  const priceHead = beforeDiscount ? 'Price ex VAT before discount' : 'Final price ex VAT';
  if (!rows.length) return null;
  return (
    <div className="span2 option-discounts" style={onPrice ? { gridColumn: "1 / -1" } : undefined}>
      <b className="small">{!onPrice ? 'Discount per option' : beforeDiscount ? 'Price and discount per option' : 'Discount or price per option'}</b>
      <span className="small muted"> The discount{onPrice ? ' and final price' : ''} above {onPrice ? 'are' : 'is'} for {mainName}; leave an option blank to use the same discount, or give it its own{!onPrice ? '' : beforeDiscount ? '. Type a price to replace its calculated price (higher or lower); its discount then comes off that price' : ', or type its final price ex VAT (this replaces its calculated price and discount)'}.</span>
      <table className="lines">
        {onPrice && <thead><tr><th></th><th className="n">Discount</th><th></th><th className="n">{priceHead}</th></tr></thead>}
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td>{r.name}</td>
              <td className="n">
                <div className="row">
                  <input type="number" min={0} step="any" aria-label={`Discount for ${r.name}`} value={r.discount ? r.discount.value : ''}
                    placeholder={`Same (${label(main)})`}
                    onChange={(e) => onChange(r.id, e.target.value === '' ? null : { type: r.discount?.type ?? main.type, value: Math.max(0, +e.target.value) })} />
                  <select aria-label={`Discount type for ${r.name}`} value={r.discount?.type ?? main.type}
                    onChange={(e) => onChange(r.id, { type: e.target.value as Discount['type'], value: r.discount?.value ?? 0 })}>
                    <option value="percent">%</option>
                    <option value="amount">£</option>
                  </select>
                </div>
              </td>
              <td className="n small muted">{r.amount ? `−${money(r.amount)}` : ''}</td>
              {onPrice && (
                <td className="n">
                  <input type="number" min={0} step="any" aria-label={`${priceHead} for ${r.name}`} value={r.price || ''}
                    placeholder={r.calculated != null ? money(r.calculated) : "Calculated"} title="Blank: the calculated price (shown)"
                    onChange={(e) => onPrice(r.id, e.target.value === '' || +e.target.value <= 0 ? null : +e.target.value)} />
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
