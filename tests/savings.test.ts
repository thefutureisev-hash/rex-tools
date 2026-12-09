import { describe, expect, it } from 'vitest';
import settingsJson from '../data/settings.json';
import { estimateSavings } from '../shared/savings';

const monthlyShare = (settingsJson as unknown as { monthlyShare: number[] }).monthlyShare;
const run = (batteryKwh: number, daytimePct = 40, usage = 3500, annualKwh = 3567) => estimateSavings({
  annualKwh, selfConsumptionPct: 0, importRate: 0.27, exportRate: 0.15, annualUsageKwh: usage, net: 8000,
  degradationPct: 0.5, monthlyShare, daily: { daytimePct, batteryKwh },
});

describe('savings from the client usage, day by day', () => {
  it('uses solar for daytime use first, then the battery for the evening', () => {
    const none = run(0);
    expect(none.method).toBe('daily');
    expect(none.usedKwh).toBeLessThanOrEqual(3500 * 0.4 + 1);
    const five = run(5);
    expect(five.usedKwh).toBeGreaterThan(none.usedKwh);
    expect(none.usedKwh + none.exportedKwh).toBe(3567);
    // With a battery, a little is lost in storage
    expect(five.usedKwh + five.exportedKwh).toBeLessThan(3567);
  });

  it('gives less for each extra battery, and nothing once it can no longer fill or empty', () => {
    const [a, b, c, d] = [0, 5, 10, 20].map((k) => run(k).annualSaving);
    expect(b - a).toBeGreaterThan(c - b);
    expect(d - c).toBeLessThan(5);
  });

  it('shows little gain from a battery where nearly everything is used in the daytime', () => {
    const office = (k: number) => run(k, 95, 40000, 26300).annualSaving;
    expect(office(10) - office(0)).toBeLessThan(100);
  });

  it('keeps the flat share without the client usage', () => {
    const r = estimateSavings({ annualKwh: 1000, selfConsumptionPct: 50, importRate: 0.3, exportRate: 0.1, annualUsageKwh: null, net: 1000, degradationPct: 0, monthlyShare, daily: { daytimePct: 40, batteryKwh: 10 } });
    expect(r.method).toBe('flat');
    expect(r.usedKwh).toBe(500);
  });
});
