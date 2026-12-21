import { useEffect, useState } from 'react';
import { money } from '../api';
import { deleteQuote, listQuotes, syncOutbox, type QuoteKind, type SavedQuoteSummary } from '../quoteStore';
import { ConfirmButton } from './ConfirmButton';

const KIND_LABEL: Record<QuoteKind, string> = { developer: 'Developer', residential: 'Residential', commercial: 'Commercial', ev: 'EV – Residential', 'ev-commercial': 'EV – Commercial', 'heat-pump': 'Heat pump', 'plug-in': 'Plug-in battery' };
const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

export function SavedQuotes({ onOpen, isAdmin, me, meId }: { onOpen: (q: SavedQuoteSummary) => void; isAdmin: boolean; me: string; meId: string }) {
  const [quotes, setQuotes] = useState<SavedQuoteSummary[] | null>(null);
  const [offline, setOffline] = useState(false);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('');
  const [kind, setKind] = useState<QuoteKind | ''>('');
  const [aiOnly, setAiOnly] = useState(false);

  const load = async () => {
    try {
      await syncOutbox();
      const r = await listQuotes();
      setQuotes(r.quotes);
      setOffline(r.offline);
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  };
  useEffect(() => { load(); }, []);

  const f = filter.trim().toLowerCase();
  const toReview = (quotes ?? []).filter((q) => q.aiDraft && !q.aiDraft.reviewedAt).length;
  const shown = (quotes ?? []).filter((q) => (!kind || q.kind === kind) && (!aiOnly || (q.aiDraft && !q.aiDraft.reviewedAt))
    && (!f || [q.title, q.client, q.reference, q.createdBy, q.updatedBy].some((s) => s?.toLowerCase().includes(f))));

  return (
    <main className="admin">
      <section className="card">
        <div className="card-head">
          <h2>Saved quotes</h2>
          <button type="button" className="link" onClick={load}>Refresh</button>
        </div>
        <p className="muted small">
          Quotes are saved when you press Save and automatically whenever a PDF is created.
          {offline && ' You are offline: this list is from the last time this device was online, plus anything saved here since.'}
        </p>
        <div className="grid">
          <label>Search<input value={filter} placeholder="Client, site, reference, person…" onChange={(e) => setFilter(e.target.value)} /></label>
          <label>Type
            <select value={kind} onChange={(e) => setKind(e.target.value as QuoteKind | '')}>
              <option value="">All</option>
              {Object.entries(KIND_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </label>
        </div>
        {toReview > 0 && (
          <label className="toggle ai-filter">
            <input type="checkbox" checked={aiOnly} onChange={(e) => setAiOnly(e.target.checked)} />
            Only AI drafts waiting for review ({toReview})
          </label>
        )}
        {error && <p className="error">{error}</p>}
        {!quotes ? <p className="muted">Loading…</p> : shown.length === 0 ? <p className="muted">No saved quotes{f || kind ? ' match' : ' yet'}.</p> : (
          <div className="scroll-x">
            <table className="lines saved">
              <thead>
                <tr><th>Quote</th><th>Type</th><th className="n">Total</th><th>Status</th><th>Last saved</th><th></th></tr>
              </thead>
              <tbody>
                {shown.map((q) => (
                  <tr key={q.id}>
                    <td>
                      <button type="button" className="link strong" onClick={() => onOpen(q)}>{q.title}</button>
                      <div className="small muted">{[q.client, q.reference].filter(Boolean).join(' · ')}</div>
                      {q.aiDraft?.notes && !q.aiDraft.reviewedAt && <div className="small ai-notes"><b>Notes from {q.aiDraft.by}:</b> {q.aiDraft.notes}</div>}
                    </td>
                    <td>{KIND_LABEL[q.kind]}{q.ev ? ' + EV' : ''}</td>
                    <td className="n">{money(q.total)}</td>
                    <td>
                      {q.pending ? <span className="tag pending">On this device</span>
                        : q.status === 'issued' ? <span className="tag issued">PDF created</span>
                        : q.aiDraft && !q.aiDraft.reviewedAt ? <span className="tag ai" title={`Saved by ${q.aiDraft.by}`}>AI draft – needs review</span>
                        : <span className="tag">Draft</span>}
                      {q.aiDraft?.reviewedAt && <div className="small muted">From {q.aiDraft.by}</div>}
                    </td>
                    <td className="small">{when(q.updatedAt)}<div className="muted">{q.updatedBy}</div></td>
                    <td className="n">
                      {(isAdmin || q.createdBy === me || q.aiDraft?.for === meId || q.pending) && (
                        <ConfirmButton label="Delete" confirmLabel="Delete?" onConfirm={async () => {
                          try { await deleteQuote(q.id); await load(); } catch (e) { setError((e as Error).message); }
                        }} />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}
