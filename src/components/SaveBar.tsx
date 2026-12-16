import { useEffect, useRef, useState } from 'react';
import { IS_STATIC } from '../api';
import { encodeImages, newQuoteId, saveQuote, uploadPdf, type ImageData, type QuoteKind } from '../quoteStore';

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

  /** The quote as last saved, to tell whether autosave has anything to do */
  const saved = useRef<string | null>(null);
  const save = async (c: SaveContent, o: { pdf?: boolean; asNew?: boolean; auto?: boolean; file?: { pdf: Blob; name: string } } = {}) => {
    const qid = (!o.asNew && id) || newQuoteId();
    setStatus('Saving…');
    try {
      const r = await saveQuote({
        id: qid, kind, title: c.title, client: c.client, reference: c.reference, total: c.total,
        input: c.input, images: encodeImages(c.images), pdf: o.pdf, ev: c.ev,
      });
      setId(qid);
      saved.current = JSON.stringify(c.input);
      setStatus(r.where === 'server'
        ? `${o.pdf ? 'PDF created and quote saved' : o.auto ? 'Auto-saved' : 'Saved'} at ${time()}`
        : 'Saved on this device; it will upload when you are back online');
      // Keep the PDF on the server, which copies it to Google Drive when connected
      if (o.file && r.where === 'server') {
        const b = await uploadPdf(qid, o.file.pdf, o.file.name).catch(() => null);
        const t = `PDF created and quote saved at ${time()}`;
        if (b?.drive === 'backed-up') setStatus(`${t}; backed up to Google Drive`);
        else if (b?.drive === 'failed') setStatus(`${t}; Google Drive backup failed (see Team & data)`);
      }
    } catch (e) {
      setStatus(`Not saved: ${(e as Error).message}`);
    }
  };
  return {
    id,
    status,
    save,
    saved,
    /** Start a new, unsaved quote */
    reset: () => { setId(null); setStatus(''); },
    /** Now editing this saved quote */
    opened: (savedId: string) => { setId(savedId); setStatus('Opened from saved quotes'); },
  };
}

/** How often a quote with unsaved changes is saved automatically */
export const AUTOSAVE_MS = 10 * 60 * 1000;

export function SaveBar({ saving, content, disabled, watch }: {
  saving: ReturnType<typeof useQuoteSaving>;
  content: () => SaveContent | null | Promise<SaveContent | null>;
  disabled?: boolean;
  /** The quote being edited: autosave runs when it differs from what was last saved */
  watch: unknown;
}) {
  const run = async (o: { asNew?: boolean; auto?: boolean } = {}) => { const c = await content(); if (c) await saving.save(c, o); };
  // What counts as "no changes": the quote as opened, started or last saved
  useEffect(() => {
    saving.saved.current = JSON.stringify(watch);
  }, [saving.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const latest = useRef({ run, watch, disabled });
  latest.current = { run, watch, disabled };
  useEffect(() => {
    if (IS_STATIC) return;
    const t = setInterval(() => {
      const { run, watch, disabled } = latest.current;
      if (disabled || JSON.stringify(watch) === saving.saved.current) return;
      void run({ auto: true });
    }, AUTOSAVE_MS);
    return () => clearInterval(t);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (IS_STATIC) return null;
  return (
    <div className="save-bar">
      <button type="button" disabled={disabled} onClick={() => run()}>{saving.id ? 'Save' : 'Save quote'}</button>
      {saving.id && <button type="button" className="link" disabled={disabled} onClick={() => run({ asNew: true })}>Save as a new copy</button>}
      {saving.status && <span className={`small ${saving.status.startsWith('Not saved') ? 'warn-text' : 'muted'}`}>{saving.status}</span>}
      <span className="small muted">Changes save automatically every 10 minutes.</span>
    </div>
  );
}
