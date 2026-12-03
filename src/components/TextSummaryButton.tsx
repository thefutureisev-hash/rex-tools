import { useState } from 'react';

/** Shows a plain-text summary of the quote, to copy into an email or tender portal */
export function TextSummaryButton({ make, disabled }: { make: () => string | null; disabled?: boolean }) {
  const [text, setText] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const el = document.querySelector<HTMLTextAreaElement>('.text-summary textarea');
      el?.select();
      document.execCommand('copy');
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <div className="text-summary">
      <button type="button" disabled={disabled} onClick={() => setText(text === null ? make() : null)}>
        {text === null ? 'Text summary' : 'Hide text summary'}
      </button>
      {text !== null && (
        <>
          <p className="muted small">What's included and the final price only, without line or unit prices. You can edit it here before copying.</p>
          <textarea rows={16} value={text} onChange={(e) => setText(e.target.value)} />
          <div className="row">
            <button type="button" className="primary" onClick={copy}>{copied ? 'Copied ✓' : 'Copy text'}</button>
            <button type="button" onClick={() => setText(make())}>Refresh</button>
          </div>
        </>
      )}
    </div>
  );
}
