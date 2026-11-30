import { useEffect, useRef } from 'react';

/** Quote numbers from the server: the next one to show, and taking one for good. */

async function call(method: 'GET' | 'POST'): Promise<string | null> {
  try {
    const r = await fetch(method === 'GET' ? '/api/references/next' : '/api/references', { method, credentials: 'same-origin' });
    if (!r.ok) return null;
    return (await r.json()).reference ?? null;
  } catch {
    return null; // offline: the quote keeps its number field as it is
  }
}

export const peekReference = () => call('GET');
export const allocateReference = () => call('POST');


/**
 * A quote's number: a new (blank) quote shows the next number; it's taken for good
 * by take() when the quote is saved or a PDF is made. Typing a reference turns this off.
 */
export function useQuoteNumber<Q extends { referenceAuto?: boolean }>(
  q: Q, setQ: (f: (x: Q) => Q) => void, get: (x: Q) => string, put: (x: Q, ref: string) => Q,
) {
  const latest = useRef(q);
  latest.current = q;
  const empty = !get(q);
  useEffect(() => {
    if (!empty && !q.referenceAuto) return;
    let live = true;
    peekReference().then((r) => {
      if (live && r) setQ((x) => (!get(x) || x.referenceAuto ? { ...put(x, r), referenceAuto: true } : x));
    });
    return () => { live = false; };
  }, [empty]); // eslint-disable-line react-hooks/exhaustive-deps

  return {
    auto: !!q.referenceAuto,
    /** The reference typed by hand */
    typed: (v: string) => setQ((x) => ({ ...put(x, v), referenceAuto: false })),
    /** Takes the shown number for good (if it's still the automatic one); returns the quote to use */
    take: async (): Promise<Q> => {
      const cur = latest.current;
      if (!cur.referenceAuto && get(cur)) return cur;
      const r = await allocateReference();
      if (!r) return cur;
      const next = { ...put(cur, r), referenceAuto: false };
      latest.current = next;
      setQ(() => next);
      return next;
    },
  };
}
