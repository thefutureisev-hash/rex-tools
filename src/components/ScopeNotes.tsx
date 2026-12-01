import { fitText, notesLines, SCOPE_SPACE } from '../../shared/evScope';

/** Optional free text the team adds to the scope of works on the PDF */
export function ScopeNotes({ value, onChange, many, fitEv }: {
  value: string | undefined;
  onChange: (v: string) => void;
  many?: boolean;
  /** Limit the text to what fits in the notes block of the EV Scope of Works page */
  fitEv?: boolean;
}) {
  const n = (value ?? '').length;
  const lines = notesLines(value ?? '');
  const max = SCOPE_SPACE.notes.lines;
  return (
    <section className="card">
      <h2>Additional scope notes <span className="muted small">(optional)</span></h2>
      <textarea
        className="scope-notes"
        rows={4}
        maxLength={1200}
        placeholder="Anything else to include in the scope of works, e.g. specific cable route, client-supplied items, access arrangements…"
        value={value ?? ''}
        onChange={(e) => {
          let v = e.target.value;
          if (fitEv && notesLines(v) > max && v.length > n) v = fitText(v, (s) => notesLines(s) <= max);
          onChange(v);
        }}
      />
      <p className="muted small">
        Shown under "Additional notes" on the Scope of Works page{many ? ' of every option' : ''}.{' '}
        {fitEv
          ? (n > 0 ? `${lines} of ${max} lines used${lines >= max ? ' (full)' : ''}.` : `Up to ${max} lines.`)
          : (n > 0 ? `${n} / 1200 characters; long notes are printed smaller to fit.` : '')}
      </p>
    </section>
  );
}
