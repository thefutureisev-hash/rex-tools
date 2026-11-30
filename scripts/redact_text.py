"""
Removes the text inside the given areas of a PDF (the template's placeholder text),
leaving pictures and shapes as they are. Used by prepare-template.mts before the
areas are patched, so the hidden placeholder figures are not left in the file.

  python3 redact_text.py <in.pdf> <out.pdf> <areas.json>

areas.json: {"<page index>": [[x0, y0, x1, y1], ...]} in points from the top-left.
"""
import json
import sys

import pymupdf

src, out, areas_file = sys.argv[1:4]
areas = json.load(open(areas_file))
doc = pymupdf.open(src)
removed = 0
for index, boxes in areas.items():
    page = doc[int(index)]
    for x0, y0, x1, y1 in boxes:
        rect = pymupdf.Rect(x0, y0, x1, y1)
        removed += len([w for w in page.get_text('words') if pymupdf.Rect(w[:4]).intersects(rect)])
        page.add_redact_annot(rect, fill=False)
    page.apply_redactions(
        images=pymupdf.PDF_REDACT_IMAGE_NONE,
        graphics=pymupdf.PDF_REDACT_LINE_ART_NONE,
        text=pymupdf.PDF_REDACT_TEXT_REMOVE,
    )
doc.save(out, garbage=3, deflate=True)
print(f'Removed {removed} placeholder words')
