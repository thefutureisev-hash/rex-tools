import { useEffect, useState } from 'react';
import { IS_STATIC } from '../api';
import { encodeImages, newQuoteId, saveQuote, type ImageData, type QuoteKind } from '../quoteStore';

export interface SaveContent {
  title: string;
  client: string;
  reference: string;
  total: number;
  input: unknown;
  images: Record<string, ImageData | null | undefined>;
  /** Solar quote with EV charging */
  ev?: boolean;
}

/** A quote opened from the saved list, handed to the tab that edits it */
export interface IncomingQuote { kind: QuoteKind; id: string; input: unknown; images: Record<string, ImageData>; n: number }

const applied = new Set<number>();
/** The incoming quote for this tab, once only (tabs remount when switched) */
export function takeIncoming(inc: IncomingQuote | null | undefined, kind: QuoteKind): IncomingQuote | null {
  if (!inc || inc.kind !== kind || applied.has(inc.n)) return null;
  applied.add(inc.n);
  return inc;
}

const time = () => new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/** Keeps track of which saved quote a tab is editing, and saves it. */
export function useQuoteSaving(kind: QuoteKind) {
  const key = `rex-saved-id-${kind}`;
  const [id, setId] = useState<string | null>(() => {
    try { return localStorage.getItem(key); } catch { return null; }
  });
  const [status, setStatus] = useState('');
  useEffect(() => {
    try { if (id) localStorage.setItem(key, id); else localStorage.removeItem(key); } catch { /* ignore */ }
  }, [id, key]);

  const save = async (c: SaveContent, o: { pdf?: boolean; asNew?: boolean } = {}) => {
    const qid = (!o.asNew && id) || newQuoteId();
    setStatus('Saving…');
    try {
      const r = await saveQuote({
        id: qid, kind, title: c.title, client: c.client, reference: c.reference, total: c.total,
        input: c.input, images: encodeImages(c.images), pdf: o.pdf, ev: c.ev,
      });
      setId(qid);
      setStatus(r.where === 'server'
        ? `${o.pdf ? 'PDF created and quote saved' : 'Saved'} at ${time()}`
        : 'Saved on this device; it will upload when you are back online');
    } catch (e) {
      setStatus(`Not saved: ${(e as Error).message}`);
    }
  };
  return {
    id,
    status,
    save,
    /** Start a new, unsaved quote */
    reset: () => { setId(null); setStatus(''); },
    /** Now editing this saved quote */
    opened: (savedId: string) => { setId(savedId); setStatus('Opened from saved quotes'); },
  };
}

export function SaveBar({ saving, content, disabled }: {
  saving: ReturnType<typeof useQuoteSaving>;
  content: () => SaveContent | null | Promise<SaveContent | null>;
  disabled?: boolean;
}) {
  if (IS_STATIC) return null;
  const run = async (o: { asNew?: boolean } = {}) => { const c = await content(); if (c) saving.save(c, o); };
  return (
    <div className="save-bar">
      <button type="button" disabled={disabled} onClick={() => run()}>{saving.id ? 'Save' : 'Save quote'}</button>
      {saving.id && <button type="button" className="link" disabled={disabled} onClick={() => run({ asNew: true })}>Save as a new copy</button>}
      {saving.status && <span className={`small ${saving.status.startsWith('Not saved') ? 'warn-text' : 'muted'}`}>{saving.status}</span>}
    </div>
  );
}
