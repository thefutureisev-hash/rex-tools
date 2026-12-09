import { useRef, type ReactNode } from 'react';

/**
 * The savings inputs (rates, the client's usage) kept off the main form: a one-line summary with a button
 * that opens them in a pop-up.
 */
export function SavingsDialog({ summary, children }: { summary: ReactNode; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  return (
    <div className="savings-dialog">
      <div className="sd-summary">
        <span className="small">{summary}</span>
        <button type="button" className="link" onClick={() => ref.current?.showModal()}>Edit usage &amp; savings…</button>
      </div>
      <dialog ref={ref} onClick={(e) => { if (e.target === ref.current) ref.current?.close(); }}>
        <form method="dialog" className="sd-body" onSubmit={(e) => { e.preventDefault(); ref.current?.close(); }}>
          <div className="card-head">
            <h2>Usage &amp; savings</h2>
            <button type="button" className="link" aria-label="Close" onClick={() => ref.current?.close()}>✕</button>
          </div>
          {children}
          <div className="sd-actions"><button type="submit" className="primary">Done</button></div>
        </form>
      </dialog>
    </div>
  );
}
