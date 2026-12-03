"""
Builds the EV quotation template (v3) from the prepared solar template, so EV quotes
share the solar proposal's look. The EV template is used only for the next-steps
content and the EV project photos, which are copied across as vector clips.

  python3 -I scripts/make_ev_template.py <solar-prepared.pdf> <ev-prepared.pdf> <out.pdf>

Pages of the result (EV_TEMPLATE_V3.pages in shared/evPdf.ts):
  0 cover, retitled "EV Charging Proposal"   5 project costing (page number removed)
  1 about REX                                6 next steps
  2 our services                             7 recent project: Epping Forest
  3 scope of works (blank, number removed)   8 recent project: Windsor
  4 blank page (site plan, options, title    9 recent work: commercial solar
    drawn by the app)
Needs PyMuPDF. Fonts: Roboto from node_modules (WOFF, converted here) and DejaVu Sans
Bold from the system (the solar template's heading font).
"""
import io
import os
import struct
import sys
import zlib

import pymupdf

SUBJECT = 'rex-template:ev-master:v3'
HERE = os.path.dirname(os.path.abspath(__file__))
ROBOTO = os.path.join(HERE, '..', 'node_modules', 'roboto-fontface', 'fonts', 'roboto')
DEJAVU_BOLD = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'

HEADING = (0x15 / 255, 0x3a / 255, 0x2d / 255)  # solar page titles, #153a2d
SUBHEAD = (0x24 / 255, 0x78 / 255, 0x4a / 255)  # solar scope heading, #24784a
MUTED = (0x63 / 255, 0x71 / 255, 0x6c / 255)


def woff_to_ttf(path):
    """WOFF 1.0 to a plain TrueType font (MuPDF can't read WOFF)."""
    data = open(path, 'rb').read()
    sig, flavor, _len, num, _r, _total = struct.unpack('>4sIIHHI', data[:20])
    assert sig == b'wOFF', path
    tables = []
    for i in range(num):
        tag, off, clen, olen, csum = struct.unpack('>4sIIII', data[44 + i * 20:64 + i * 20])
        raw = data[off:off + clen]
        tables.append((tag, raw if clen == olen else zlib.decompress(raw), csum))
    es = max(k for k in range(16) if 2 ** k <= num)
    out = io.BytesIO()
    out.write(struct.pack('>IHHHH', flavor, num, 2 ** es * 16, es, num * 16 - 2 ** es * 16))
    offset = 12 + num * 16
    body = b''
    for tag, t, csum in tables:
        out.write(struct.pack('>4sIII', tag, csum, offset + len(body), len(t)))
        body += t + b'\0' * (-len(t) % 4)
    out.write(body)
    return out.getvalue()


def write(page, xy, text, size, font, color):
    """Text in an embedded font: font is ('name', bytes) or ('name', path)."""
    name, src = font
    if isinstance(src, bytes):
        page.insert_font(fontname=name, fontbuffer=src)
    else:
        page.insert_font(fontname=name, fontfile=src)
    page.insert_text(xy, text, fontsize=size, fontname=name, color=color)


def redact(page, boxes):
    """Removes the text in these areas, leaving the artwork underneath."""
    for b in boxes:
        page.add_redact_annot(pymupdf.Rect(*b), fill=False)
    page.apply_redactions(images=pymupdf.PDF_REDACT_IMAGE_NONE, graphics=pymupdf.PDF_REDACT_LINE_ART_NONE,
                          text=pymupdf.PDF_REDACT_TEXT_REMOVE)


def main(solar_path, ev_path, out_path):
    solar = pymupdf.open(solar_path)
    ev = pymupdf.open(ev_path)
    if solar.page_count != 11 or ev.page_count != 11:
        sys.exit('Expected the prepared 11-page solar and EV templates.')
    roboto = woff_to_ttf(os.path.join(ROBOTO, 'Roboto-Regular.woff'))

    # Page numbers and solar-only wording come out of the pages the app numbers itself
    redact(solar[0], [(40, 283, 420, 390)])                       # cover title
    redact(solar[4], [(530, 800, 560, 820)])                      # scope: number
    # The scope page's row labels are drawn as outlines: cover them with the page colour
    solar[4].draw_rect(pymupdf.Rect(30, 195, 566, 672), color=None, fill=(0.9608, 0.9686, 0.9569), overlay=True)
    redact(solar[5], [(40, 100, 560, 142)])                       # layout: title
    redact(solar[7], [(530, 800, 560, 820), (40, 730, 560, 772)])  # costing: number, footnote
    redact(solar[10], [(530, 778, 560, 796)])                     # photos: number (footer sits higher here)

    out = pymupdf.open()
    for i in [0, 1, 2, 4, 5, 7]:
        out.insert_pdf(solar, from_page=i, to_page=i)

    # Cover title, as on the solar cover (Roboto 43 pt, white)
    cover = out[0]
    for text, top in [('EV Charging', 285.8), ('Proposal', 335.3)]:
        write(cover, (42.0, top + 0.928 * 43), text, 43, ('roboto', roboto), (1, 1, 1))

    def blank(title):
        out.insert_pdf(solar, from_page=5, to_page=5)
        page = out[-1]
        write(page, (42.0, 105 + 0.928 * 28.5), title, 28.5, ('dvb', DEJAVU_BOLD), HEADING)
        return page

    # Next steps: the EV template's content under a solar-style title
    page = blank('Next steps')
    page.show_pdf_page(pymupdf.Rect(0, 180, 595.5, 790), ev, 7, clip=pymupdf.Rect(0, 180, 595.5, 790))

    # Recent EV projects: each photo panel with its project name
    for pno, name, line in [
        (8, 'Epping Forest – 10 charger installation', None),
        (9, 'Residential development – Windsor', '28 × 22 kW charger installation at a residential development'),
    ]:
        page = blank('Recent project work')
        write(page, (42.0, 176 + 0.928 * 16), name, 16, ('dvb', DEJAVU_BOLD), SUBHEAD)
        top = 206
        if line:
            write(page, (42.0, 204 + 0.928 * 10.5), line, 10.5, ('roboto', roboto), MUTED)
            top = 226
        clip = pymupdf.Rect(40, 268, 556, 762)
        w = 513
        h = clip.height * w / clip.width
        page.show_pdf_page(pymupdf.Rect(41, top, 41 + w, top + h), ev, pno, clip=clip)

    out.insert_pdf(solar, from_page=10, to_page=10)
    out.set_metadata({**out.metadata, 'subject': SUBJECT, 'title': 'REX EV quotation template'})
    out.save(out_path, garbage=3, deflate=True)
    print(f'Saved {out_path} ({out.page_count} pages)')


if __name__ == '__main__':
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    main(*sys.argv[1:4])
