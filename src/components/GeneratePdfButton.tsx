import { useState } from 'react';
import type { QuotePdfData } from '../../shared/quotePdf';
import { makeQuotePdf, pdfFileName, saveFile, type QuoteFileKind } from '../pdf';

export function GeneratePdfButton({ build, make, project, kind, disabled, onGenerated }: {
  build?: () => QuotePdfData | null;
  /** Makes the PDF directly (EV quotes use their own template) */
  make?: () => Promise<Blob | null>;
  project: string; disabled?: boolean;
  /** For the file name: solar, EV or both */
  kind?: QuoteFileKind;
  /** Called once the PDF has been made (used to autosave the quote) */
  onGenerated?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <div className="pdf-action">
      <button
        type="button"
        className="primary"
        disabled={disabled || busy}
        onClick={async () => {
          setBusy(true);
          setError('');
          try {
            const data = build?.();
            const pdf = make ? await make() : data ? await makeQuotePdf(data) : null;
            if (!pdf) return;
            onGenerated?.();
            await saveFile(pdf, pdfFileName(project, kind));
          } catch (e) {
            setError((e as Error).message || 'Could not create the PDF.');
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? 'Creating PDF…' : 'Generate quote PDF'}
      </button>
      {error && <p className="warn">{error}</p>}
    </div>
  );
}
