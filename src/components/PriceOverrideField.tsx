import { useEffect, useState } from 'react';
import { money } from '../api';

/**
 * "Final price ex VAT": a price typed in by hand that the quote is set to, instead of
 * a discount. Blank = the calculated price.
 */
export function PriceOverrideField({ value, onChange, calculated, label = 'Final price ex VAT (optional)', beforeDiscount }: {
  value: number | null | undefined;
  onChange: (v: number | null) => void;
  /** The calculated price, shown as the placeholder */
  calculated?: number;
  label?: string;
  /** The discount applies to the price typed in (it is the price before discount) */
  beforeDiscount?: boolean;
}) {
  const [draft, setDraft] = useState(value ? String(value) : '');
  useEffect(() => setDraft(value ? String(value) : ''), [value]);
  const commit = () => {
    const n = Number(draft.replace(/[£,\s]/g, ''));
    onChange(draft.trim() && Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null);
  };
  return (
    <label className="price-override">{label}
      <div className="row">
        <input
          inputMode="decimal"
          value={draft}
          placeholder={calculated ? `Calculated: ${money(calculated)}` : 'Calculated price'}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
        />
        {value ? <button type="button" className="link" onClick={() => onChange(null)}>Clear</button> : null}
      </div>
      <span className="small muted">
        {beforeDiscount
          ? (value ? 'Lines are adjusted to add up to this price; the discount below comes off it.' : 'Type a price (higher or lower than calculated) to set the quote to it; the discount below then comes off it.')
          : (value ? 'Lines are adjusted to add up to this price; no discount line. Discount is ignored.' : 'Type a price to set the quote to it instead of using a discount.')}
      </span>
    </label>
  );
}
