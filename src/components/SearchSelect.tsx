import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

type Item = { value: string; label: string; group: string; disabled: boolean };

/** "455W" and "455 w" both match "455w"; "5kWh" matches "5 kwh" */
const norm = (s: string) => s.toLowerCase().replace(/(\d)\s+(?=[a-z²])/g, '$1').replace(/[()·,]/g, ' ');

/**
 * A drop-down with a search box: a drop-in for <select> that takes the same
 * <option> / <optgroup> children. Typing shortlists the options; every word typed
 * must appear in the option (or its group), so "455 trina" or "10mm swa" work.
 */
export function SearchSelect({ value, onChange, disabled, children, className, title }: {
  value: string | number;
  onChange: (e: { target: { value: string } }) => void;
  disabled?: boolean;
  children: ReactNode;
  className?: string;
  title?: string;
}) {
  const hidden = useRef<HTMLSelectElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<Item[]>([]);
  const [active, setActive] = useState(0);
  const [label, setLabel] = useState('');

  // The options live in a hidden <select>, so the list is read from the DOM
  const readItems = () => Array.from(hidden.current?.options ?? []).map((o) => ({
    value: o.value,
    label: o.text,
    group: o.parentElement instanceof HTMLOptGroupElement ? o.parentElement.label : '',
    disabled: o.disabled,
  }));
  useLayoutEffect(() => {
    const sel = hidden.current;
    if (!sel) return;
    const opt = Array.from(sel.options).find((o) => o.value === String(value));
    setLabel(opt?.text ?? '');
  });

  const tokens = norm(query).split(/\s+/).filter(Boolean);
  const shown = items.filter((i) => !i.disabled && tokens.every((t) => norm(`${i.label} ${i.group}`).includes(t)));

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  useEffect(() => {
    listRef.current?.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
  }, [active, open]);

  const start = () => {
    if (disabled) return;
    const all = readItems();
    setItems(all);
    setQuery('');
    setActive(Math.max(0, all.filter((i) => !i.disabled).findIndex((i) => i.value === String(value))));
    setOpen(true);
  };
  const pick = (v: string) => { setOpen(false); onChange({ target: { value: v } }); };

  let lastGroup: string | null = null;
  return (
    <div className={`search-select${open ? ' open' : ''}${className ? ` ${className}` : ''}`} ref={box} title={title}>
      <select ref={hidden} value={String(value)} onChange={() => {}} hidden tabIndex={-1} aria-hidden>{children}</select>
      {open ? (
        <input
          autoFocus
          className="ss-input"
          value={query}
          placeholder={label ? `${label} – type to search` : 'Type to search…'}
          onChange={(e) => { setQuery(e.target.value); setActive(0); }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(shown.length - 1, a + 1)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
            else if (e.key === 'Enter') { e.preventDefault(); if (shown[active]) pick(shown[active].value); }
            else if (e.key === 'Escape' || e.key === 'Tab') setOpen(false);
          }}
        />
      ) : (
        <button type="button" className="ss-button" disabled={disabled} onClick={start}
          onKeyDown={(e) => { if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') { e.preventDefault(); start(); } }}>
          <span>{label || '—'}</span>
        </button>
      )}
      {open && (
        <ul className="ss-list" ref={listRef} role="listbox">
          {shown.length === 0 && <li className="ss-empty">No matches</li>}
          {shown.map((i, n) => {
            const head = i.group !== lastGroup && i.group ? <li className="ss-group" key={`g-${n}`}>{i.group}</li> : null;
            lastGroup = i.group;
            return [
              head,
              <li
                key={`${i.value}-${n}`}
                role="option"
                aria-selected={i.value === String(value)}
                className={`${n === active ? 'on' : ''}${i.value === String(value) ? ' sel' : ''}`}
                onMouseDown={(e) => { e.preventDefault(); pick(i.value); }}
                onMouseEnter={() => setActive(n)}
              >{i.label}</li>,
            ];
          })}
        </ul>
      )}
    </div>
  );
}
