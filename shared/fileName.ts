export type QuoteFileKind = 'solar' | 'ev' | 'solar-ev' | 'battery';
const KIND_NAME: Record<QuoteFileKind, string> = { solar: 'Solar PV Quotation', ev: 'EV Charging Quotation', 'solar-ev': 'Solar PV & EV Charging Quotation', battery: 'Plug-In Battery Quotation' };

/** e.g. "REX Solar PV Quotation - 12 Example Road - 2026-11-30.pdf" */
export const pdfFileName = (project: string, kind: QuoteFileKind = 'solar', date = new Date()) =>
  `REX ${KIND_NAME[kind]} - ${(project || 'Quote').replace(/[\\/:*?"<>|]+/g, ' ').trim()} - ${date.toISOString().slice(0, 10)}.pdf`;
