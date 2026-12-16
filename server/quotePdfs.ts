import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import bold from '../node_modules/roboto-fontface/fonts/roboto/Roboto-Bold.woff';
import medium from '../node_modules/roboto-fontface/fonts/roboto/Roboto-Medium.woff';
import regular from '../node_modules/roboto-fontface/fonts/roboto/Roboto-Regular.woff';
import { priceCommercial, type CommercialInput } from '../shared/commercial';
import { priceEv, type EvInput } from '../shared/ev';
import { priceEvCommercial, type EvCommercialInput } from '../shared/evCommercial';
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

/** The PDF for a saved quote, or null for a kind that has no PDF (heat pumps) */
export async function buildSavedQuotePdf(qt: SavedQuote, images: SavedImages | null): Promise<{ name: string; data: Uint8Array } | null> {
  const lock = (qt.input as { priceLock?: PriceLock | null }).priceLock;
  const [current, currentSettings] = await Promise.all([getCatalog(), getSettings()]);
  const catalog = lock?.catalog ?? current;
  const settings = lock?.settings ?? currentSettings;
  // Dated as when its PDF was made (or it was last saved)
  const date = new Date(qt.pdfAt ?? qt.updatedAt);
  const name = pdfFileName(qt.title, qt.kind === 'ev' || qt.kind === 'ev-commercial' ? 'ev' : qt.ev ? 'solar-ev' : 'solar', date);
  const solar = async (data: Parameters<typeof buildQuotePdf>[0]) => buildQuotePdf(data, { template: await template('solar'), ...(await fonts()) });
  const ev = async (data: Parameters<typeof buildEvPdf>[0]) => buildEvPdf(data, { template: await template('ev'), ...(await fonts()) });
  let bytes: Uint8Array;
  switch (qt.kind) {
    case 'developer': {
      const input = qt.input as QuoteInput;
      bytes = await solar(developerPdfData(input, priceQuote(input, catalog, settings), settings, catalog, image(images, 'layout'), date));
      break;
    }
    case 'residential': {
      const input = qt.input as ResidentialInput;
      bytes = await solar(residentialPdfData(input, priceResidential(input, catalog, settings), settings, catalog, image(images, 'layout'), date));
      break;
    }
    case 'commercial': {
      const input = qt.input as CommercialInput;
      const all = Object.fromEntries(Object.keys(images ?? {}).map((k) => [k, image(images, k)]));
      bytes = await solar(commercialPdfData(input, priceCommercial(input, catalog, settings), settings, all, date));
      break;
    }
    case 'ev': {
      const input = qt.input as EvInput;
      bytes = await ev(evPdfData(input, priceEv(input, settings.ev), settings, image(images, 'sitePlan'), date));
      break;
    }
    case 'ev-commercial': {
      const input = qt.input as EvCommercialInput;
      bytes = await ev(evCommercialPdfData(input, priceEvCommercial(input, settings.ev, settings.evCommercial ?? currentSettings.evCommercial), settings, image(images, 'sitePlan'), date));
      break;
    }
    default:
      return null;
  }
  return { name, data: bytes };
}
