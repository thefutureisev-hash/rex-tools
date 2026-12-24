import { describe, expect, it } from 'vitest';
import { discountLabel } from '../shared/discountLabel';

describe('discountLabel', () => {
  it('adds the percentage only for a percentage discount', () => {
    expect(discountLabel(10)).toBe('Discount (10%)');
    expect(discountLabel(12.5)).toBe('Discount (12.5%)');
    expect(discountLabel(null)).toBe('Discount');
    expect(discountLabel(0)).toBe('Discount');
  });
});
