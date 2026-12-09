/** Savings from solar generation, month by month: shared by residential and commercial quotes. */
const round2 = (n: number) => Math.round(n * 100) / 100;

const DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
/** Share of a battery's capacity that can be used, and the energy that comes back out of what goes in */
export const BATTERY_USABLE = 0.9;
export const BATTERY_ROUND_TRIP = 0.9;
/** Default share of the client's electricity used in the daytime (while the panels generate), percent */
export const DAYTIME_USE_DEFAULT = { commercial: 70, residential: 40 };

export interface Savings {
  annualKwh: number;
  /** true when the generation figure came from the design software */
  annualKwhEntered: boolean;
  selfConsumptionPct: number;
  usedKwh: number;
  exportedKwh: number;
  annualSaving: number;
  paybackYears: number | null;
  saving25: number;
  /** Average saving per month */
  monthlySaving: number;
  /** Month by month, Jan–Dec */
  monthly: { kwh: number; usedKwh: number; saving: number }[];
  /** With the client's annual usage: their bill for the electricity before and after (energy only) */
  bill: { usageKwh: number; before: number; after: number; reductionPct: number } | null;
  /**
   * 'daily': worked out from the client's usage on an average day each month (daytime use first, then the
   * battery for the evening); 'flat': a set share of generation used on site
   */
  method: 'flat' | 'daily';
  /** With the daily method: share of use in the daytime, percent, and the battery's usable capacity, kWh */
  daytimePct?: number;
  usableBatteryKwh?: number;
}

export function estimateSavings(a: {
  annualKwh: number;
  annualKwhEntered?: boolean;
  selfConsumptionPct: number;
  importRate: number;
  exportRate: number;
  /** The client's annual electricity use: solar used on site in a month can't be more than they use that month */
  annualUsageKwh?: number | null;
  /** Price ex VAT, for the payback */
  net: number;
  degradationPct: number;
  monthlyShare: number[];
  /**
   * With the client's usage, work it out day by day instead of using selfConsumptionPct: solar supplies
   * the daytime use first; any surplus charges the battery, which supplies the evening and night use.
   */
  daily?: { daytimePct: number; batteryKwh: number } | null;
}): Savings {
  const { annualKwh, importRate, exportRate } = a;
  const usage = a.annualUsageKwh && a.annualUsageKwh > 0 ? a.annualUsageKwh : null;
  const shareTotal = a.monthlyShare.reduce((x, y) => x + y, 0) || 1;
  const daily = usage && a.daily ? a.daily : null;
  const usable = daily ? daily.batteryKwh * BATTERY_USABLE : 0;
  const months = a.monthlyShare.map((sh, m) => {
    const kwh = (annualKwh * sh) / shareTotal;
    let used: number;
    if (daily) {
      const days = DAYS[m] ?? 30;
      const gen = kwh / days;
      const use = usage! / 365;
      const day = (use * Math.min(100, Math.max(0, daily.daytimePct))) / 100;
      const direct = Math.min(gen, day);
      // The battery charges from the surplus, only as much as the evening needs, and loses a little
      const charge = Math.min(gen - direct, usable, (use - day) / BATTERY_ROUND_TRIP);
      used = (direct + charge * BATTERY_ROUND_TRIP) * days;
      const exported = kwh - (direct + charge) * days;
      return { kwh, used, exported, saving: used * importRate + exported * exportRate };
    }
    used = Math.min((kwh * a.selfConsumptionPct) / 100, usage ? usage / 12 : Infinity);
    return { kwh, used, exported: kwh - used, saving: used * importRate + (kwh - used) * exportRate };
  });
  const selfPct = daily ? (annualKwh > 0 ? Math.round((months.reduce((t, m) => t + m.used, 0) / annualKwh) * 100) : 0) : a.selfConsumptionPct;
  const usedKwh = Math.round(months.reduce((t, m) => t + m.used, 0));
  const annualSaving = round2(months.reduce((t, m) => t + m.saving, 0));
  const bill = usage
    ? (() => {
        const before = round2(usage * importRate);
        const after = round2(Math.max(0, usage - usedKwh) * importRate);
        return { usageKwh: Math.round(usage), before, after, reductionPct: before > 0 ? Math.round(((before - after) / before) * 100) : 0 };
      })()
    : null;
  let saving25 = 0;
  for (let y = 0; y < 25; y++) saving25 += annualSaving * (1 - a.degradationPct / 100) ** y;
  return {
    annualKwh, annualKwhEntered: !!a.annualKwhEntered, selfConsumptionPct: selfPct, usedKwh, exportedKwh: Math.round(months.reduce((t, m) => t + m.exported, 0)), annualSaving,
    paybackYears: annualSaving > 0 ? round2(a.net / annualSaving) : null,
    saving25: Math.round(saving25),
    monthlySaving: round2(annualSaving / 12),
    monthly: months.map((m) => ({ kwh: Math.round(m.kwh), usedKwh: Math.round(m.used), saving: round2(m.saving) })),
    bill,
    method: daily ? 'daily' : 'flat',
    ...(daily ? { daytimePct: daily.daytimePct, usableBatteryKwh: round2(usable) } : {}),
  };
}
