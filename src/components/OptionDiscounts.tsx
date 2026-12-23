import { money } from '../api';

type Discount = { type: 'percent' | 'amount'; value: number };
export interface OptionDiscountRow {
  id: string;
  name: string;
  /** Unset: the quote's discount */
  discount?: Discount | null;
  /** The option's discount in £ as priced, to show */
  amount?: number;
}

const label = (d: Discount) => (d.type === 'percent' ? `${d.value}%` : money(d.value));

/**
 * Each option's own discount: blank uses the main discount above, a value gives the option
 * its own (percent or £). Shown under the main discount when the quote has other options.
 */
export function OptionDiscounts({ rows, main, mainName, onChange }: {
  rows: OptionDiscountRow[];
  main: Discount;
  /** The main option's name, e.g. "Option A" */
  mainName: string;
  onChange: (id: string, d: Discount | null) => void;
}) {
  if (!rows.length) return null;
  return (
    <div className="span2 option-discounts">
      <b className="small">Discount per option</b>
      <span className="small muted"> The discount above is for {mainName}; leave an option blank to use the same, or give it its own.</span>
      <table className="lines">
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
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
