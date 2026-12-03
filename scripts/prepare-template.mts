/**
 * Prepares REX's Canva quotation template for quote generation by hiding its
 * placeholder text, then saves it to PRICE_DATA_DIR/templates/solar-quote-template.pdf
 * (and prints where it went). Upload that file on the Team & data page.
 *
 *   PRICE_DATA_DIR=... npx tsx scripts/prepare-template.mts <template.pdf> [solar|ev]
 *
 * Each area in TEMPLATE.patches (shared/quotePdf.ts) is rebuilt from the pixels just
 * left of it, which keeps flat backgrounds and horizontal edges intact.
 * Needs pdftoppm (poppler) and python3 with Pillow. Re-run when the Canva template
 * changes; if its layout changes, update TEMPLATE in shared/quotePdf.ts.
 */
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';
import { PRIVATE_DIR, writePrivateFile } from '../server/storage';
import { EV_TEMPLATE_V2 } from '../shared/evPdf';
import { pageTop, TEMPLATE } from '../shared/quotePdf';

const src = process.argv[2];
if (!src) throw new Error('Usage: prepare-template.mts <template.pdf> [solar|ev]');
const kind = process.argv[3] ?? 'solar';
const T = kind === 'ev'
  ? { id: EV_TEMPLATE_V2.id, pageCount: EV_TEMPLATE_V2.pageCount, patches: EV_TEMPLATE_V2.patches, removeText: EV_TEMPLATE_V2.removeText, file: EV_TEMPLATE_V2.file }
  : { id: TEMPLATE.id, pageCount: 11, patches: TEMPLATE.patches, removeText: {} as Record<number, number[][]>, file: 'templates/solar-quote-template.pdf' };
const work = await mkdtemp(path.join(tmpdir(), 'rex-template-'));
const here = path.dirname(fileURLToPath(import.meta.url));

// First take the placeholder text out of the patched areas, so it isn't left hidden in the file
const clean = path.join(work, 'clean.pdf');
const areas: Record<string, number[][]> = {};
for (const [i, boxes] of Object.entries(T.patches)) areas[i] = [...Object.values(boxes)];
for (const [i, boxes] of Object.entries(T.removeText)) areas[i] = [...(areas[i] ?? []), ...boxes];
await writeFile(path.join(work, 'areas.json'), JSON.stringify(areas));
execFileSync('python3', ['-I', path.join(here, 'redact_text.py'), src, clean, path.join(work, 'areas.json')], { stdio: 'inherit' });

const doc = await PDFDocument.load(await readFile(clean));
const pages = doc.getPages();
if (pages.length !== T.pageCount) console.warn(`Expected ${T.pageCount} pages, found ${pages.length}: check the template layout.`);

for (const [index, boxes] of Object.entries(T.patches)) {
  const i = Number(index);
  const png = path.join(work, `page-${i}`);
  execFileSync('pdftoppm', ['-r', '300', '-png', '-f', String(i + 1), '-l', String(i + 1), '-singlefile', clean, png]);
  const regions = Object.entries(boxes).map(([name, box]) => ({ name: `p${i}-${name}`, box }));
  await writeFile(path.join(work, `regions-${i}.json`), JSON.stringify(regions));
  execFileSync('python3', ['-I', path.join(here, 'template_patches.py'), `${png}.png`, work, path.join(work, `regions-${i}.json`)], { stdio: 'inherit' });

  const page = pages[i];
  const H = pageTop(page);
  for (const { name, box: [x0, y0, x1, y1] } of regions) {
    const img = await doc.embedPng(await readFile(path.join(work, `${name}.png`)));
    page.drawImage(img, { x: x0, y: H - y1, width: x1 - x0, height: y1 - y0 });
  }
}

doc.setSubject(T.id); // marks the file as the prepared template
await writePrivateFile(T.file, await doc.save({ updateFieldAppearances: false }));
console.log(`Saved ${path.join(PRIVATE_DIR, T.file)}`);
