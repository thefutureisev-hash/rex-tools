/** Savings from solar generation, month by month: shared by residential and commercial quotes. */
const round2 = (n: number) => Math.round(n * 100) / 100;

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
}): Savings {
  const { annualKwh, selfConsumptionPct: selfPct, importRate, exportRate } = a;
  const usage = a.annualUsageKwh && a.annualUsageKwh > 0 ? a.annualUsageKwh : null;
  const shareTotal = a.monthlyShare.reduce((x, y) => x + y, 0) || 1;
  const months = a.monthlyShare.map((sh) => {
    const kwh = (annualKwh * sh) / shareTotal;
    const used = Math.min((kwh * selfPct) / 100, usage ? usage / 12 : Infinity);
    return { kwh, used, saving: used * importRate + (kwh - used) * exportRate };
  });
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
    annualKwh, annualKwhEntered: !!a.annualKwhEntered, selfConsumptionPct: selfPct, usedKwh, exportedKwh: annualKwh - usedKwh, annualSaving,
    paybackYears: annualSaving > 0 ? round2(a.net / annualSaving) : null,
    saving25: Math.round(saving25),
    monthlySaving: round2(annualSaving / 12),
    monthly: months.map((m) => ({ kwh: Math.round(m.kwh), usedKwh: Math.round(m.used), saving: round2(m.saving) })),
    bill,
  };
}
