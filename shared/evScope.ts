/**
 * How much text fits in the boxes on the EV Scope of Works page, measured on the
 * template's fonts. Counted in lines (a new paragraph starts a new line), with a
 * little slack, so typed text never runs out of its box.
 */
export const SCOPE_SPACE = {
  /** The shaded intro box: 8 pt, ~129 characters a line, 118 pt high, 6 pt between paragraphs */
  intro: { perLine: 118, lineHeight: 10.56, gap: 6, height: 116 },
  /** Project summary, Electrical works and Warranty together: 7 lines of 7.8 pt text */
  summary: { perLine: 122, lines: 7 },
  /** Additional notes block (printed at 7 pt when long) */
  notes: { perLine: 140, lines: 7 },
};

const paras = (s: string) => s.split(/\n+/).map((p) => p.trim()).filter(Boolean);
const linesOf = (p: string, perLine: number) => Math.max(1, Math.ceil(p.length / perLine));

/** Intro box: fraction of the space used (over 1 = won't fit) */
export function introUse(text: string) {
  const s = SCOPE_SPACE.intro;
  const h = paras(text).reduce((t, p) => t + linesOf(p, s.perLine) * s.lineHeight + s.gap, 0);
  return h / s.height;
}

/** The three summary paragraphs: lines used, out of SCOPE_SPACE.summary.lines */
export const summaryLines = (texts: string[]) => texts.reduce((t, x) => t + (x.trim() ? linesOf(x.trim().replace(/\n+/g, ' '), SCOPE_SPACE.summary.perLine) : 0), 0);

/** Additional notes: lines used, out of SCOPE_SPACE.notes.lines */
export const notesLines = (text: string) => paras(text).reduce((t, p) => t + linesOf(p, SCOPE_SPACE.notes.perLine), 0);

export const SUMMARY_HEADINGS = ['Project summary', 'Electrical works', 'Warranty'] as const;

/** Scope written by hand instead of the automatic wording */
export interface EvScopeText { intro: string; summary: [string, string, string] }

/** The longest start of `text` that still fits (for pasting more than there is room for) */
export function fitText(text: string, fits: (s: string) => boolean): string {
  if (fits(text)) return text;
  let lo = 0, hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(text.slice(0, mid))) lo = mid; else hi = mid - 1;
  }
  return text.slice(0, lo);
}
