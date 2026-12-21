import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import bold from '../node_modules/roboto-fontface/fonts/roboto/Roboto-Bold.woff';
import medium from '../node_modules/roboto-fontface/fonts/roboto/Roboto-Medium.woff';
import regular from '../node_modules/roboto-fontface/fonts/roboto/Roboto-Regular.woff';
import { priceCommercial, type CommercialInput } from '../shared/commercial';
import { priceEv, type EvInput } from '../shared/ev';
import { priceEvCommercial, type EvCommercialInput } from '../shared/evCommercial';
import { pricePlugIn, type PlugInInput } from '../shared/plugIn';
import { plugInPdfData } from '../shared/plugInDocs';
import { buildEvPdf, EV_TEMPLATE } from '../shared/evPdf';
import { pdfFileName } from '../shared/fileName';
import { priceQuote } from '../shared/pricing';
import { commercialPdfData, developerPdfData, evCommercialPdfData, evPdfData, residentialPdfData } from '../shared/quoteDocs';
import { buildQuotePdf } from '../shared/quotePdf';
import { priceResidential, type ResidentialInput } from '../shared/residential';
import type { PriceLock, QuoteInput } from '../shared/types';
import type { SavedImages, SavedQuote } from './quotes';
import { getSettings } from './settings';
import { readPrivateFile } from './storage';
import { getCatalog } from './suppliers';

/**
 * Builds a saved quote's PDF on the server, the same way the app does in the
 * browser: priced with the prices it was saved with, on the uploaded template.
 * Used to back up quotes whose PDF was made before the backup existed.
 */

// The fonts are bundled into the server build (imported by path, so esbuild embeds them with its binary loader); under tests they are read from node_modules
const require = createRequire(import.meta.url);
async function font(bundled: unknown, file: string): Promise<Uint8Array> {
  if (bundled instanceof Uint8Array) return bundled;
  return new Uint8Array(await readFile(require.resolve(`roboto-fontface/fonts/roboto/${file}`)));
}
let fontsP: Promise<{ regular: Uint8Array; medium: Uint8Array; bold: Uint8Array }> | null = null;
const fonts = () => (fontsP ??= Promise.all([
  font(regular, 'Roboto-Regular.woff'), font(medium, 'Roboto-Medium.woff'), font(bold, 'Roboto-Bold.woff'),
]).then(([r, m, b]) => ({ regular: r, medium: m, bold: b })));

type Image = { bytes: Uint8Array; type: 'png' | 'jpg' };
const image = (images: SavedImages | null, key: string): Image | undefined => {
  const i = images?.[key];
  return i ? { bytes: new Uint8Array(Buffer.from(i.data, 'base64')), type: i.type } : undefined;
};

async function template(kind: 'solar' | 'ev') {
  const t = await readPrivateFile(kind === 'ev' ? EV_TEMPLATE.file : 'templates/solar-quote-template.pdf');
  if (!t) throw new Error(`The ${kind === 'ev' ? 'EV ' : ''}quotation template has not been uploaded.`);
  return new Uint8Array(t);
}

/** The prices a saved quote is priced with: the ones locked when it was saved, else today's */
async function pricesFor(qt: SavedQuote) {
  const lock = (qt.input as { priceLock?: PriceLock | null }).priceLock;
  const [current, currentSettings] = await Promise.all([getCatalog(), getSettings()]);
  return { catalog: lock?.catalog ?? current, settings: lock?.settings ?? currentSettings, currentSettings };
}

export type PricedQuote =
  | { kind: 'developer'; input: QuoteInput; result: ReturnType<typeof priceQuote> }
  | { kind: 'residential'; input: ResidentialInput; result: ReturnType<typeof priceResidential> }
  | { kind: 'commercial'; input: CommercialInput; result: ReturnType<typeof priceCommercial> }
  | { kind: 'ev'; input: EvInput; result: ReturnType<typeof priceEv> }
  | { kind: 'ev-commercial'; input: EvCommercialInput; result: ReturnType<typeof priceEvCommercial> }
  | { kind: 'plug-in'; input: PlugInInput; result: ReturnType<typeof pricePlugIn> };

/** A saved quote priced as the app prices it (null for kinds without pricing here, e.g. heat pumps) */
export async function priceSavedQuote(qt: SavedQuote): Promise<PricedQuote | null> {
  const { catalog, settings, currentSettings } = await pricesFor(qt);
  switch (qt.kind) {
    case 'developer': { const input = qt.input as QuoteInput; return { kind: 'developer', input, result: priceQuote(input, catalog, settings) }; }
    case 'residential': { const input = qt.input as ResidentialInput; return { kind: 'residential', input, result: priceResidential(input, catalog, settings) }; }
    case 'commercial': { const input = qt.input as CommercialInput; return { kind: 'commercial', input, result: priceCommercial(input, catalog, settings) }; }
    case 'ev': { const input = qt.input as EvInput; return { kind: 'ev', input, result: priceEv(input, settings.ev) }; }
    case 'ev-commercial': {
      const input = qt.input as EvCommercialInput;
      return { kind: 'ev-commercial', input, result: priceEvCommercial(input, settings.ev, settings.evCommercial ?? currentSettings.evCommercial) };
    }
    case 'plug-in': {
      const input = qt.input as PlugInInput;
      return { kind: 'plug-in', input, result: pricePlugIn(input, settings.plugIn ?? currentSettings.plugIn) };
    }
    default: return null;
  }
}

/** The PDF for a saved quote, or null for a kind that has no PDF (heat pumps) */
export async function buildSavedQuotePdf(qt: SavedQuote, images: SavedImages | null): Promise<{ name: string; data: Uint8Array } | null> {
  const priced = await priceSavedQuote(qt);
  if (!priced) return null;
  const { catalog, settings } = await pricesFor(qt);
  // Dated as when its PDF was made (or it was last saved)
  const date = new Date(qt.pdfAt ?? qt.updatedAt);
  const name = pdfFileName(qt.title, qt.kind === 'ev' || qt.kind === 'ev-commercial' ? 'ev' : qt.kind === 'plug-in' ? 'battery' : qt.ev ? 'solar-ev' : 'solar', date);
  const solar = async (data: Parameters<typeof buildQuotePdf>[0]) => buildQuotePdf(data, { template: await template('solar'), ...(await fonts()) });
  const ev = async (data: Parameters<typeof buildEvPdf>[0]) => buildEvPdf(data, { template: await template('ev'), ...(await fonts()) });
  let bytes: Uint8Array;
  switch (priced.kind) {
    case 'developer':
      bytes = await solar(developerPdfData(priced.input, priced.result, settings, catalog, image(images, 'layout'), date));
      break;
    case 'residential': {
      // "layout" for the main option, and each option's id for its own layout image
      const all = Object.fromEntries(Object.keys(images ?? {}).map((k) => [k, image(images, k)]));
      bytes = await solar(residentialPdfData(priced.input, priced.result, settings, catalog, all, date));
      break;
    }
    case 'commercial': {
      const all = Object.fromEntries(Object.keys(images ?? {}).map((k) => [k, image(images, k)]));
      bytes = await solar(commercialPdfData(priced.input, priced.result, settings, all, date));
      break;
    }
    case 'ev':
      bytes = await ev(evPdfData(priced.input, priced.result, settings, image(images, 'sitePlan'), date));
      break;
    case 'ev-commercial':
      bytes = await ev(evCommercialPdfData(priced.input, priced.result, settings, image(images, 'sitePlan'), date));
      break;
    case 'plug-in':
      bytes = await ev(plugInPdfData(priced.input, priced.result, { ...settings, plugIn: settings.plugIn ?? (await getSettings()).plugIn }, image(images, 'sitePlan'), date));
      break;
  }
  return { name, data: bytes };
}
