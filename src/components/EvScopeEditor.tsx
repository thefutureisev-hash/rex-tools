import { fitText, introUse, SCOPE_SPACE, summaryLines, SUMMARY_HEADINGS, type EvScopeText } from '../../shared/evScope';

/** A small "space used" bar under a box */
function Meter({ used, label }: { used: number; label: string }) {
  const pct = Math.min(100, Math.round(used * 100));
  return (
    <div className="fit-meter">
      <div className="bar"><span style={{ width: `${pct}%` }} className={pct >= 100 ? 'full' : pct >= 85 ? 'near' : ''} /></div>
      <span className="small muted">{label}</span>
    </div>
  );
}

/**
 * The top of the Scope of Works page: filled in automatically for a standard
 * installation, or written by hand. Typing stops once a box is full, so the text
 * always fits on the page.
 */
export function EvScopeEditor({ value, onChange, auto }: {
  value: EvScopeText | null | undefined;
  onChange: (v: EvScopeText | null) => void;
  /** The automatic wording, used to start from when writing by hand */
  auto: () => EvScopeText;
}) {
  const manual = !!value;
  const introPct = value ? introUse(value.intro) : 0;
  const lines = value ? summaryLines(value.summary) : 0;
  const max = SCOPE_SPACE.summary.lines;

  const setIntro = (intro: string) => {
    if (!value) return;
    // Let deletions through even when full; block anything that would overflow
    if (introUse(intro) > 1 && intro.length > value.intro.length) intro = fitText(intro, (s) => introUse(s) <= 1);
    onChange({ ...value, intro });
  };
  const setSummary = (k: number, text: string) => {
    if (!value) return;
    const withText = (s: string) => value.summary.map((x, i) => (i === k ? s : x)) as EvScopeText['summary'];
    if (summaryLines(withText(text)) > max && text.length > value.summary[k].length) text = fitText(text, (s) => summaryLines(withText(s)) <= max);
    onChange({ ...value, summary: withText(text) });
  };

  return (
    <section className="card">
      <h2>Scope of works</h2>
      <label className="toggle">
        <input type="checkbox" checked={manual} onChange={(e) => onChange(e.target.checked ? auto() : null)} />
        Write the scope myself
      </label>
      {!manual ? (
        <p className="muted small">Filled in automatically for a standard installation, from the charger, extras and options. Tick to write it yourself, starting from the automatic wording.</p>
      ) : (
        <>
          <label className="scope-box">Introduction <span className="muted small">(the shaded box; a blank line starts a new paragraph)</span>
            <textarea rows={6} value={value!.intro} onChange={(e) => setIntro(e.target.value)} />
          </label>
          <Meter used={introPct} label={introPct >= 1 ? 'Box full' : `${Math.round(introPct * 100)}% of the box used`} />
          {SUMMARY_HEADINGS.map((h, k) => (
            <label key={h} className="scope-box">{h}
              <textarea rows={2} value={value!.summary[k]} onChange={(e) => setSummary(k, e.target.value)} />
            </label>
          ))}
          <Meter used={lines / max} label={`${lines} of ${max} lines used by these three${lines >= max ? ' (full)' : ''}`} />
          <p className="muted small">
            Leave a paragraph empty to leave it out. Untick to go back to the automatic wording (your text is cleared).
          </p>
        </>
      )}
    </section>
  );
}
