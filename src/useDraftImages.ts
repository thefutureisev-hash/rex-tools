import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { loadDraftImages, saveDraftImages, type QuoteKind } from './quoteStore';

/**
 * State for a quote's uploaded image(s) that survives a page refresh, like the rest
 * of the draft. Anything set before the stored copy has loaded (e.g. opening a saved
 * quote) wins over the stored copy.
 */
export function useDraftImages<T>(kind: QuoteKind, empty: T): [T, Dispatch<SetStateAction<T>>, boolean] {
  const [value, setValue] = useState<T>(empty);
  const [loaded, setLoaded] = useState(false);
  const touched = useRef(false);
  useEffect(() => {
    let live = true;
    loadDraftImages<T>(kind).then((v) => {
      if (live && !touched.current && v != null) setValue(v);
      if (live) setLoaded(true);
    }, () => { if (live) setLoaded(true); });
    return () => { live = false; };
  }, [kind]);
  useEffect(() => {
    if (!loaded) return;
    const isEmpty = value == null || (typeof value === 'object' && Object.keys(value as object).length === 0);
    void saveDraftImages(kind, isEmpty ? null : value);
  }, [kind, value, loaded]);
  const set: Dispatch<SetStateAction<T>> = (v) => { touched.current = true; setValue(v); };
  return [value, set, loaded];
}
