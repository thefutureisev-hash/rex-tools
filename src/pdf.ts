import bold from 'roboto-fontface/fonts/roboto/Roboto-Bold.woff?inline';
import medium from 'roboto-fontface/fonts/roboto/Roboto-Medium.woff?inline';
import regular from 'roboto-fontface/fonts/roboto/Roboto-Regular.woff?inline';
import { buildEvPdf, type EvPdfData } from '../shared/evPdf';
import { buildQuotePdf, type QuotePdfData } from '../shared/quotePdf';

/** Builds the quote PDF in the browser and saves it. */

const fromDataUri = (uri: string) => Uint8Array.from(atob(uri.slice(uri.indexOf(',') + 1)), (c) => c.charCodeAt(0));

const templates: Partial<Record<'solar' | 'ev', Uint8Array>> = {};
async function loadTemplate(kind: 'solar' | 'ev' = 'solar'): Promise<Uint8Array> {
  const cached = templates[kind];
  if (cached) return cached;
  // The test page publishes the template as a file next to it
  const r = await fetch(__STATIC__ ? (kind === 'ev' ? 'ev-quote-template.pdf' : 'solar-quote-template.pdf') : `/api/template/${kind}`);
  if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? 'Could not load the quotation template.');
  return (templates[kind] = new Uint8Array(await r.arrayBuffer()));
}

const fonts = () => ({ regular: fromDataUri(regular), medium: fromDataUri(medium), bold: fromDataUri(bold) });

export async function makeQuotePdf(data: QuotePdfData): Promise<Blob> {
  const bytes = await buildQuotePdf(data, { template: await loadTemplate('solar'), ...fonts() });
  return new Blob([bytes as BlobPart], { type: 'application/pdf' });
}

export async function makeEvPdf(data: EvPdfData): Promise<Blob> {
  const bytes = await buildEvPdf(data, { template: await loadTemplate('ev'), ...fonts() });
  return new Blob([bytes as BlobPart], { type: 'application/pdf' });
}

export type QuoteFileKind = 'solar' | 'ev' | 'solar-ev';
const KIND_NAME: Record<QuoteFileKind, string> = { solar: 'Solar PV Quotation', ev: 'EV Charging Quotation', 'solar-ev': 'Solar PV & EV Charging Quotation' };

/** e.g. "REX Solar PV Quotation - 12 Example Road - 2026-11-30.pdf" */
export const pdfFileName = (project: string, kind: QuoteFileKind = 'solar', date = new Date()) =>
  `REX ${KIND_NAME[kind]} - ${(project || 'Quote').replace(/[\\/:*?"<>|]+/g, ' ').trim()} - ${date.toISOString().slice(0, 10)}.pdf`;

interface ClaudeViewer { use(name: string): Promise<unknown> }
interface Downloads { save(r: { filename: string; data: Blob }): Promise<unknown> }

/**
 * Saves the file. Inside the claude.ai viewer (the test page) browser downloads are blocked,
 * so the viewer's downloads capability asks the person to confirm instead.
 */
export async function saveFile(blob: Blob, name: string) {
  const viewer = (window as unknown as { claude?: ClaudeViewer }).claude;
  if (viewer?.use) {
    const downloads = (await viewer.use('downloads')) as Downloads | null;
    if (downloads) {
      try {
        await downloads.save({ filename: name, data: blob });
      } catch (e) {
        const code = (e as { code?: string }).code;
        if (code === 'declined') return;
        throw new Error((e as { message?: string }).message || 'The PDF could not be saved here.');
      }
      return;
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
