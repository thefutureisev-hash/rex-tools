/** "Discount (10%)" when the discount was given as a percentage; just "Discount" for a £ discount */
export function discountLabel(pct?: number | null, word = 'Discount'): string {
  return pct && pct > 0 ? `${word} (${Number(pct.toFixed(2))}%)` : word;
}
