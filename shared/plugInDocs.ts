import type { EvPdfData } from './evPdf';
import { BRAND_LABEL, plugInSystemText, type PlugInInput, type PlugInResult } from './plugIn';
import { round2, scaleLinesTo } from './pricing';
import { longDate } from './quoteDocs';
import type { Settings } from './types';

type Image = { bytes: Uint8Array; type: 'png' | 'jpg' };

const PENDING = 'This quotation has been prepared without a site visit, using assumptions about where the battery and any panels will go and the home’s electrics. The price may vary slightly once a site visit has been carried out.';

/** The plug-in battery quote, on the EV/renewables template (cover, scope, optional photo or plan, costing) */
export function plugInPdfData(input: PlugInInput, result: PlugInResult, settings: Settings, sitePlan?: Image, date = new Date()): EvPdfData {
  const s = settings.plugIn;
  const system = plugInSystemText(input);
  const brand = input.brand === 'other' ? 'the manufacturer' : BRAND_LABEL[input.brand];
  const until = new Date(date.getTime() + settings.pdf.validityDays * 86_400_000);
  const supplied = !input.clientSupplied;
  const labour = result.lines.filter((l) => l.kind === 'labour' && l.description).map((l) => l.description);
  const materials = result.lines.filter((l) => l.kind === 'material' && l.description);

  // A hidden discount is built into the line prices
  let rows = result.clientLines.map((l) => ({ description: l.description, detail: l.detail, qty: l.qty, amount: l.amount }));
  let { subtotal, discount } = result;
  if (input.hideDiscount && discount && subtotal) {
    rows = scaleLinesTo(rows, result.net);
    subtotal = result.net;
    discount = 0;
  }
  return {
    clientName: input.client.name,
    address: input.client.address,
    date: longDate(date),
    reference: input.reference,
    scope: {
      intro: [
        `${input.client.name || 'The client'} is looking to ${supplied ? 'have' : 'install their'} ${system} ${supplied ? 'supplied and installed ' : ''}at ${input.client.address || 'their home'}.`,
        `A plug-in battery stores electricity${input.panels ? ' from its solar panels and' : ''} from the grid when it is cheaper, and powers the home through a standard socket when it is needed, managed through the ${brand} app.`,
      ],
      summary: [
        { heading: 'Project summary', text: `${supplied ? 'Supply and installation' : 'Installation'} of ${system}, set up and commissioned with the ${brand} app.` },
        { heading: 'Installation', text: labour.length ? `${labour.join('; ')}.` : 'Positioning, connection, set-up and commissioning of the battery.' },
        { heading: 'Warranty', text: `Our workmanship is guaranteed for 2 years from completion. The battery${input.panels ? ' and panels' : ''} ${supplied ? 'are' : 'remain'} covered by ${brand}’s manufacturer warranty${supplied ? '' : ' as supplied to the client'}.` },
      ],
      works: [
        `${supplied ? 'Supply and installation' : 'Installation'} of ${system}.`,
        ...materials.filter((m) => supplied || !/battery/i.test(m.description)).map((m) => `${m.description}${m.qty > 1 ? ` × ${round2(m.qty)}` : ''}.`),
        ...labour.map((l) => `${l}.`),
        `Set-up in the ${brand} app, testing and handover.`,
      ],
      assumptions: [input.estimate ? PENDING : 'This quotation is final.', ...s.pdf.notes].join(' '),
      notes: input.scopeNotes?.trim() || undefined,
    },
    sitePlan,
    battery: true,
    rows,
    subtotal,
    discount,
    vatRate: input.vatRate,
    vat: result.vat,
    total: result.gross,
    payments: result.payments,
    pricingNotes: [
      `This quotation is valid for ${settings.pdf.validityDays} days, until ${longDate(until)}.`,
      'Anything not described in the scope of works is not included.',
      input.estimate ? 'Prepared without a site visit; the price may vary slightly once a visit has been carried out.' : 'Final price.',
    ],
  };
}
