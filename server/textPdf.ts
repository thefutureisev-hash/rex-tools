import { PDFDocument, rgb, StandardFonts, type PDFFont } from 'pdf-lib';

/**
 * Turns plain text (with simple markdown: "#" headings, "-" bullets, blank lines between
 * paragraphs) into an A4 PDF. Used for procedures and records an AI assistant writes, so they
 * are stored like any other document an assessor might ask to see.
 */
export async function textToPdf(title: string, body: string, footer = ''): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.setTitle(title);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const W = 595.28, H = 841.89, M = 56, maxW = W - 2 * M;
  let page = doc.addPage([W, H]);
  let y = H - M;

  // The standard fonts only cover Western European characters: swap or drop the rest
  const ok = new Map<string, boolean>();
  const clean = (s: string, font: PDFFont) => [...s.replace(/\t/g, '    ').replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/[→⇒]/g, '>').replace(/←/g, '<').replace(/≤/g, '<=').replace(/≥/g, '>=').replace(/[✓✔]/g, 'Yes').replace(/[✗✘]/g, 'No')]
    .filter((ch) => {
      if (!ok.has(ch)) {
        try { font.widthOfTextAtSize(ch, 10); ok.set(ch, true); } catch { ok.set(ch, false); }
      }
      return ok.get(ch);
    }).join('');

  const wrap = (s: string, font: PDFFont, size: number, width: number) => {
    const lines: string[] = [];
    let line = '';
    for (const word of s.split(/ +/)) {
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) <= width || !line) line = next;
      else { lines.push(line); line = word; }
    }
    lines.push(line);
    return lines;
  };

  const write = (s: string, font: PDFFont, size: number, indent = 0, gapAfter = 4, bullet = false) => {
    const lines = wrap(clean(s, font), font, size, maxW - indent);
    for (const [i, l] of lines.entries()) {
      if (y < M + size + 20) { page = doc.addPage([W, H]); y = H - M; }
      if (bullet && i === 0) page.drawText('•', { x: M + indent - 10, y: y - size, size, font: regular });
      page.drawText(l, { x: M + indent, y: y - size, size, font, color: rgb(0.1, 0.13, 0.11) });
      y -= size * 1.4;
    }
    y -= gapAfter;
  };

  write(title, bold, 18, 0, 10);
  let para: string[] = [];
  const flush = () => { if (para.length) { write(para.join(' '), regular, 10.5, 0, 6); para = []; } };
  for (const raw of body.replace(/\r/g, '').split('\n')) {
    const line = raw.trimEnd();
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    const b = /^\s*[-*•]\s+(.*)$/.exec(line);
    const n = /^\s*(\d+[.)])\s+(.*)$/.exec(line);
    if (!line.trim()) flush();
    else if (h) { flush(); y -= 4; write(h[2].replace(/\*\*/g, ''), bold, h[1].length === 1 ? 14 : 12, 0, 4); }
    else if (b) { flush(); write(b[1].replace(/\*\*/g, ''), regular, 10.5, 14, 2, true); }
    else if (n) { flush(); write(`${n[1]} ${n[2].replace(/\*\*/g, '')}`, regular, 10.5, 14, 2); }
    else para.push(line.trim().replace(/\*\*/g, ''));
  }
  flush();

  if (footer) {
    const pages = doc.getPages();
    pages.forEach((pg, i) => pg.drawText(clean(`${footer} · Page ${i + 1} of ${pages.length}`, regular), { x: M, y: 28, size: 8, font: regular, color: rgb(0.4, 0.45, 0.42) }));
  }
  return Buffer.from(await doc.save());
}
