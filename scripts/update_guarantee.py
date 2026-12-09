"""
Rewrites the workmanship guarantee on the solar template's Notes & Exclusions page (page 10),
keeping everything else, including the template id the app checks.

  python3 -I scripts/update_guarantee.py <solar-prepared.pdf> <DMSans-Regular.ttf> <out.pdf>

The template's text is DM Sans 9.75 pt, #243447; the two body lines under the
"Workmanship guarantee" heading are replaced in place.
"""
import sys

import pymupdf

LINES = [
    'REX guarantees its installation workmanship for three years from completion against faults caused by',
    'faulty workmanship. It does not cover accidental damage, misuse, negligence or alterations by others.',
]
INK = (0x24 / 255, 0x34 / 255, 0x47 / 255)


def main(src, font_path, out_path):
    doc = pymupdf.open(src)
    page = doc[9]
    spans = [s for b in page.get_text('dict')['blocks'] for l in b.get('lines', []) for s in l['spans']]
    head = next((i for i, s in enumerate(spans) if s['text'].strip() == 'Workmanship guarantee'), None)
    if head is None:
        sys.exit('No "Workmanship guarantee" heading on page 10.')
    body = spans[head + 1:head + 3]
    if len(body) != 2 or 'guarantee' not in body[0]['text']:
        sys.exit('The guarantee wording is not where expected; check the template.')
    origins = [s['origin'] for s in body]
    size = body[0]['size']
    for s in body:
        x0, y0, x1, y1 = s['bbox']
        page.add_redact_annot(pymupdf.Rect(x0 - 1, y0, max(x1, 545) + 1, y1 - 0.5), fill=False)
    page.apply_redactions(images=pymupdf.PDF_REDACT_IMAGE_NONE, graphics=pymupdf.PDF_REDACT_LINE_ART_NONE,
                          text=pymupdf.PDF_REDACT_TEXT_REMOVE)
    page.insert_font(fontname='dms', fontfile=font_path)
    font = pymupdf.Font(fontfile=font_path)
    for (x, y), text in zip(origins, LINES):
        if font.text_length(text, size) > 505:
            sys.exit(f'Line too long: {text}')
        page.insert_text((x, y), text, fontsize=size, fontname='dms', color=INK)
    doc.save(out_path, garbage=3, deflate=True)
    print(f'Saved {out_path}')


if __name__ == '__main__':
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    main(*sys.argv[1:4])
