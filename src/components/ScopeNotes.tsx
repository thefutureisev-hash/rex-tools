/** Optional free text the team adds to the scope of works on the PDF */
export function ScopeNotes({ value, onChange, many }: { value: string | undefined; onChange: (v: string) => void; many?: boolean }) {
  const n = (value ?? '').length;
  return (
    <section className="card">
      <h2>Additional scope notes <span className="muted small">(optional)</span></h2>
      <textarea
        className="scope-notes"
        rows={4}
        maxLength={1200}
        placeholder="Anything else to include in the scope of works, e.g. specific cable route, client-supplied items, access arrangements…"
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value)}
      />
      <p className="muted small">
        Shown under "Additional notes" on the Scope of Works page{many ? ' of every option' : ''}. {n > 0 ? `${n} / 1200 characters; long notes are printed smaller to fit.` : ''}
      </p>
    </section>
  );
}
