import { useEffect, useState } from 'react';
import { money } from '../api';
import { deleteQuote, listQuotes, syncOutbox, type QuoteKind, type SavedQuoteSummary } from '../quoteStore';
import { ConfirmButton } from './ConfirmButton';

const KIND_LABEL: Record<QuoteKind, string> = { developer: 'Developer', residential: 'Residential', commercial: 'Commercial', ev: 'EV – Residential', 'ev-commercial': 'EV – Commercial' };
const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

export function SavedQuotes({ onOpen, isAdmin, me }: { onOpen: (q: SavedQuoteSummary) => void; isAdmin: boolean; me: string }) {
  const [quotes, setQuotes] = useState<SavedQuoteSummary[] | null>(null);
  const [offline, setOffline] = useState(false);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('');
  const [kind, setKind] = useState<QuoteKind | ''>('');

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
  const shown = (quotes ?? []).filter((q) => (!kind || q.kind === kind)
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
                    </td>
                    <td>{KIND_LABEL[q.kind]}{q.ev ? ' + EV' : ''}</td>
                    <td className="n">{money(q.total)}</td>
                    <td>
                      {q.pending ? <span className="tag pending">On this device</span>
                        : q.status === 'issued' ? <span className="tag issued">PDF created</span> : <span className="tag">Draft</span>}
                    </td>
                    <td className="small">{when(q.updatedAt)}<div className="muted">{q.updatedBy}</div></td>
                    <td className="n">
                      {(isAdmin || q.createdBy === me || q.pending) && (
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
