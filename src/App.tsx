import { PriceOverrideField } from './components/PriceOverrideField';
import { useDraftImages } from './useDraftImages';
import { makePriceLock } from '../shared/types';
import { PriceLockBanner } from './components/PriceLockBanner';
import { UpdateBanner } from './components/UpdateBanner';
import { customSku, isCustomSku } from '../shared/custom';
import { useQuoteNumber } from './reference';
import { makeQuotePdf } from './pdf';
import { ScopeNotes } from './components/ScopeNotes';
import { DeveloperEv } from './components/DeveloperEv';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Catalog, ExtraInput, Product, Settings, HouseTypeInput, QuoteInput, QuoteResult } from '../shared/types';
import { calculate, fetchCatalog, fetchSettings, IS_STATIC, uid, uploadPriceList, type User } from './api';
import { HouseTypeCard } from './components/HouseTypeCard';
import { developerPdfData, developerTextSummary } from '../shared/quoteDocs';
import { acWorksOn } from '../shared/pricing';
import { TextSummaryButton } from './components/TextSummaryButton';
import { AdminPage } from './components/AdminPage';
import { ConfirmButton } from './components/ConfirmButton';
import { EvQuote } from './components/EvQuote';
import { EvCommercialQuote } from './components/EvCommercialQuote';
import { HeatPumpQuote } from './components/HeatPumpQuote';
import { PlugInQuote } from './components/PlugInQuote';
import { ConnectionStatus } from './components/ConnectionStatus';
import { withOverride } from './components/CostInput';
import { GeneratePdfButton } from './components/GeneratePdfButton';
import { PaymentScheduleEditor } from './components/PaymentScheduleEditor';
import { CommercialQuote } from './components/CommercialQuote';
import { ResidentialQuote } from './components/ResidentialQuote';
import { Results } from './components/Results';
import { SavedQuotes } from './components/SavedQuotes';
import { SaveBar, useQuoteSaving, type IncomingQuote, type SaveContent } from './components/SaveBar';
import { openQuote, type SavedQuoteSummary } from './quoteStore';

const DRAFT_KEY = 'rex-quote-draft';

/**
 * Best-value panel (lowest £/W) of a domestic size, without a caveat such as
 * "only sold with mounting". 500W+ panels are too large for most house roofs.
 */
export const defaultPanel = (products: Product[]) => {
  const all = products.filter((p) => p.category === 'panel' && p.watts);
  const domestic = all.filter((p) => p.watts! <= 500);
  const panels = domestic.length ? domestic : all;
  const pool = panels.filter((p) => !p.notes).length ? panels.filter((p) => !p.notes) : panels;
  return pool.sort((a, b) => a.costPrice / a.watts! - b.costPrice / b.watts!)[0]?.sku ?? '';
};

const newHouseType = (n: number, panelSku = ''): HouseTypeInput => ({
  id: uid(), name: `House type ${n}`, plots: 1, panelSku, panelCount: 8,
  roofType: 'pitched_tile', orientation: 'S', arrays: 1, phase: 1,
  batterySku: null, inverterSku: null, dcCableMetres: 100, scaffoldPerPlot: 0,
});

const blankQuote = (): QuoteInput => ({
  projectType: 'developer',
  project: { clientName: '', siteName: '', siteAddress: '', reference: '' },
  houseTypes: [newHouseType(1)],
  extras: [],
  discount: { type: 'percent', value: 0 },
  vatRate: 0,
  // AC works by REX unless switched off: each house type is connected to the existing board unless set
  acWorks: true,
});

function loadDraft(): QuoteInput {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (raw) {
      const q = JSON.parse(raw) as QuoteInput;
      // Fill in fields added since the draft was saved
      q.houseTypes = q.houseTypes.map((h) => ({ ...h, dcCableMetres: h.dcCableMetres || 100, scaffoldPerPlot: h.scaffoldPerPlot ?? 0 }));
      return q;
    }
  } catch { /* ignore */ }
  return blankQuote();
}

type Tab = 'developer' | 'residential' | 'commercial' | 'ev' | 'ev-commercial' | 'plug-in' | 'heat-pump' | 'saved' | 'admin';

export default function App({ user, onSignOut, hubUrl = '' }: { user: User; onSignOut: () => void; hubUrl?: string }) {
  const isAdmin = user.role === 'admin';
  const [quote, setQuote] = useState<QuoteInput>(loadDraft);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [result, setResult] = useState<QuoteResult | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [uploading, setUploading] = useState(false);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [tab, setTab] = useState<Tab>(() => {
    // Back from connecting Google Drive
    if (new URLSearchParams(window.location.search).has('drive')) return 'admin';
    try {
      const t = localStorage.getItem('rex-tab');
      return t === 'residential' || t === 'commercial' || t === 'ev' || t === 'ev-commercial' || t === 'plug-in' || t === 'heat-pump' || t === 'saved' ? t : 'developer';
    } catch { return 'developer'; }
  });
  useEffect(() => { try { localStorage.setItem('rex-tab', tab); } catch { /* ignore */ } }, [tab]);

  const loadCatalog = useCallback(async (refresh = false) => {
    try {
      const c = await fetchCatalog(refresh);
      setCatalog(c);
      // Default the panel, and clear any choices the new price list no longer has
      const skus = new Set(c.products.map((p) => p.sku));
      const firstPanel = defaultPanel(c.products);
      setQuote((q) => ({
        ...q,
        houseTypes: q.houseTypes.map((h) => ({
          ...h,
          // Hand-entered products (custom:…) are kept
          panelSku: skus.has(h.panelSku) || isCustomSku(h.panelSku) ? h.panelSku : firstPanel,
          batterySku: h.batterySku && (skus.has(h.batterySku) || isCustomSku(h.batterySku)) ? h.batterySku : null,
          inverterSku: h.inverterSku && (skus.has(h.inverterSku) || isCustomSku(h.inverterSku)) ? h.inverterSku : null,
        })),
      }));
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => { loadCatalog(); }, [loadCatalog]);
  useEffect(() => { fetchSettings().then(setSettings).catch(() => {}); }, []);

  // Re-price shortly after each change, and keep a draft in the browser
  useEffect(() => {
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify(quote)); } catch { /* ignore */ }
    if (!catalog) return;
    const t = setTimeout(() => {
      calculate(quote).then((r) => { setResult(r); setError(''); }).catch((e) => setError(e.message));
    }, 250);
    return () => clearTimeout(t);
  }, [quote, catalog]);

  // The layout image stays in memory only (not saved with the draft)
  const [layout, setLayout] = useDraftImages<{ bytes: Uint8Array; type: 'png' | 'jpg'; name?: string } | null>('developer', null);
  const devSaving = useQuoteSaving('developer');
  const [incoming, setIncoming] = useState<IncomingQuote | null>(null);
  const devNum = useQuoteNumber(quote, setQuote, (x) => x.project.reference, (x, reference) => ({ ...x, project: { ...x.project, reference } }));
  const pdfQuote = useRef(quote);
  // Saving (or making a PDF) locks the quote to today's prices, unless it already is
  const lockPrices = (qq: QuoteInput): QuoteInput => (qq.priceLock || !settings || !catalog ? qq : { ...qq, priceLock: makePriceLock(settings, catalog) });
  const devContent = (qq: QuoteInput = quote): SaveContent | null => (result ? {
    title: qq.project.siteName || qq.project.siteAddress || qq.project.clientName || 'Developer quote',
    client: qq.project.clientName, reference: qq.project.reference, total: result.totals.gross,
    input: qq, images: { layout },
  } : null);
  const openSaved = async (s: SavedQuoteSummary) => {
    try {
      const q = await openQuote(s.id);
      if (q.kind === 'developer') {
        setQuote({ ...blankQuote(), ...(q.input as QuoteInput) });
        setLayout(q.images.layout ?? null);
        devSaving.opened(s.id);
      } else {
        setIncoming({ kind: q.kind, id: s.id, input: q.input, images: q.images, n: Date.now() });
      }
      setTab(q.kind);
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  };
  // A link to a saved quote (e.g. from an AI assistant): /?quote=<id>
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('quote');
    if (!id) return;
    window.history.replaceState(null, '', window.location.pathname);
    openSaved({ id } as SavedQuoteSummary);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const setProject = (k: keyof QuoteInput['project'], v: string) =>
    setQuote((q) => ({ ...q, project: { ...q.project, [k]: v } }));
  const setHouse = (i: number, h: HouseTypeInput) =>
    setQuote((q) => ({ ...q, houseTypes: q.houseTypes.map((x, j) => (j === i ? h : x)) }));
  const setExtra = (i: number, e: ExtraInput) =>
    setQuote((q) => ({ ...q, extras: q.extras.map((x, j) => (j === i ? e : x)) }));

  const products = catalog?.products ?? [];
  const firstPanel = defaultPanel(products);
  // Products already picked in this quote, shown first in every house type's lists
  const usedProducts = {
    panel: new Set(quote.houseTypes.map((h) => h.panelSku).filter((s) => s && !isCustomSku(s))),
    inverter: new Set([...quote.houseTypes.map((h) => h.inverterSku), ...(result?.houseTypes.map((r) => r.inverter?.sku) ?? [])].filter((s): s is string => !!s && !isCustomSku(s))),
    battery: new Set(quote.houseTypes.map((h) => h.batterySku).filter((s): s is string => !!s && !isCustomSku(s))),
  };

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">Rexperts <span>Quote Builder</span></div>
        <nav className="tabs">
          <button className={tab === 'developer' ? 'active' : ''} onClick={() => setTab('developer')}>Solar – Developer</button>
          <button className={tab === 'residential' ? 'active' : ''} onClick={() => setTab('residential')}>Solar – Residential</button>
          <button className={tab === 'commercial' ? 'active' : ''} onClick={() => setTab('commercial')}>Solar – Commercial</button>
          <button className={tab === 'ev' ? 'active' : ''} onClick={() => setTab('ev')}>EV – Residential</button>
          <button className={tab === 'ev-commercial' ? 'active' : ''} onClick={() => setTab('ev-commercial')}>EV – Commercial</button>
          <button className={tab === 'plug-in' ? 'active' : ''} onClick={() => setTab('plug-in')}>Plug-in battery</button>
          <button className={tab === 'heat-pump' ? 'active' : ''} onClick={() => setTab('heat-pump')}>Heat pump <span className="soon">Preview</span></button>
          {!IS_STATIC && <button className={tab === 'saved' ? 'active' : ''} onClick={() => setTab('saved')}>Saved quotes</button>}
        </nav>
        {!IS_STATIC && <ConnectionStatus />}
        {!IS_STATIC && (
          <div className="account">
            {hubUrl && <a className="link" href={hubUrl}>All apps</a>}
            <button className={`link${tab === 'admin' ? ' current' : ''}`} onClick={() => setTab('admin')}>{isAdmin ? 'Team & data' : 'Account'}</button>
            <span className="who" title={user.email}>{user.name}</span>
            <button className="link" onClick={onSignOut}>Sign out</button>
          </div>
        )}
      </header>
      {!IS_STATIC && <UpdateBanner />}

      {error && <p className="error">{error}</p>}
      {notice && <p className="notice" onClick={() => setNotice('')}>{notice}</p>}

      {tab === 'residential' && <ResidentialQuote catalog={catalog} settings={settings} incoming={incoming} />}
      {tab === 'commercial' && <CommercialQuote catalog={catalog} settings={settings} incoming={incoming} />}
      {tab === 'ev' && <EvQuote settings={settings} incoming={incoming} />}
      {tab === 'ev-commercial' && <EvCommercialQuote settings={settings} incoming={incoming} />}
      {tab === 'plug-in' && <PlugInQuote settings={settings} incoming={incoming} />}
      {tab === 'heat-pump' && <HeatPumpQuote settings={settings} incoming={incoming} />}
      {tab === 'saved' && <SavedQuotes onOpen={openSaved} isAdmin={isAdmin} me={user.name || user.email} meId={user.id} />}
      {tab === 'admin' && <AdminPage me={user} onDataChanged={() => { loadCatalog(true); fetchSettings().then(setSettings).catch(() => {}); }} />}

      {tab === 'developer' && (
      <main className="layout">
        <div className="form">
          <PriceLockBanner lock={quote.priceLock} onUnlock={() => setQuote((q) => ({ ...q, priceLock: null }))} />
          <section className="card">
            <div className="card-head">
              <h2>Project</h2>
              <ConfirmButton
                label="New quote"
                confirmLabel="Click again to clear"
                onConfirm={() => { setQuote({ ...blankQuote(), houseTypes: [newHouseType(1, firstPanel)] }); setLayout(null); devSaving.reset(); }}
              />
            </div>
            <div className="grid">
              <label>Developer / client<input value={quote.project.clientName} onChange={(e) => setProject('clientName', e.target.value)} /></label>
              <label>Contact name<input value={quote.project.contactName ?? ''} onChange={(e) => setProject('contactName', e.target.value)} /></label>
              <label>Our reference<input value={quote.project.reference} onChange={(e) => devNum.typed(e.target.value)} />{devNum.auto && <span className="small muted">Next number, kept when saved</span>}</label>
              <label>Site / development name<input value={quote.project.siteName} onChange={(e) => setProject('siteName', e.target.value)} /></label>
              <label>Site address<input value={quote.project.siteAddress} onChange={(e) => setProject('siteAddress', e.target.value)} /></label>
              <label className="toggle span2 site-visit">
                <input type="checkbox" checked={!!quote.estimate} onChange={(e) => setQuote((q) => ({ ...q, estimate: e.target.checked }))} />
                {quote.estimate ? 'Estimate, no site visit yet: the quote says assumptions were made and the price may vary slightly' : 'Estimate, no site visit yet (tick to add this note; otherwise the quote is final, subject to DNO approval)'}
              </label>
              <label className="toggle span2">
                <input type="checkbox" checked={acWorksOn(quote)} onChange={(e) => {
                  const on = e.target.checked;
                  setQuote((q) => ({
                    ...q, acWorks: on,
                    // On: connect to the existing fuse board unless a house type says otherwise; off: by others at the isolator
                    houseTypes: q.houseTypes.map((h) => ({ ...h, acConnection: on ? (h.acConnection && h.acConnection !== 'contractor' ? h.acConnection : 'existing_board') : 'contractor' })),
                  }));
                }} />
                {acWorksOn(quote)
                  ? 'AC works by REX: AC cable to the fuse board and connection (set the connection for each house type below)'
                  : 'AC works off: REX stops at the AC isolator; AC cable, connection and board works by others (stated on the quote)'}
              </label>
              <label className="span2">Satellite panel layout for the quote (optional image)
                <input type="file" accept="image/png,image/jpeg" onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (!file) { setLayout(null); return; }
                  setLayout({ bytes: new Uint8Array(await file.arrayBuffer()), type: file.type === 'image/png' ? 'png' : 'jpg', name: file.name });
                }} />
                {layout && <span className="small muted">{layout.name} · <button type="button" className="link" onClick={() => setLayout(null)}>Remove</button></span>}
              </label>
            </div>
          </section>

          <h2 className="section-title">House types</h2>
          {quote.houseTypes.map((h, i) => (
            <HouseTypeCard
              key={h.id}
              acOff={!acWorksOn(quote)}
              value={h}
              used={usedProducts}
              settings={settings}
              products={products}
              result={result?.houseTypes.find((r) => r.id === h.id)}
              onChange={(v) => setHouse(i, v)}
              onDuplicate={() => setQuote((q) => {
                const copy = { ...h, id: uid(), name: `${h.name} (copy)` };
                const hs = [...q.houseTypes];
                hs.splice(i + 1, 0, copy);
                return { ...q, houseTypes: hs };
              })}
              onRemove={quote.houseTypes.length > 1
                ? () => setQuote((q) => ({ ...q, houseTypes: q.houseTypes.filter((x) => x.id !== h.id) }))
                : undefined}
            />
          ))}
          <button
            className="add"
            onClick={() => setQuote((q) => {
              // A new house type starts with the first one's panel
              const first = q.houseTypes[0];
              const h = newHouseType(q.houseTypes.length + 1, first?.panelSku && !isCustomSku(first.panelSku) ? first.panelSku : firstPanel);
              if (first && isCustomSku(first.panelSku) && first.custom?.panel) { h.panelSku = customSku(h.id, 'panel'); h.custom = { panel: { ...first.custom.panel } }; }
              // With AC works on, a new house type is connected by REX like the first one (or to the existing board)
              if (acWorksOn(q)) h.acConnection = first?.acConnection && first.acConnection !== 'contractor' ? first.acConnection : 'existing_board';
              return { ...q, houseTypes: [...q.houseTypes, h] };
            })}
          >+ Add house type</button>

          <section className="card">
            <h2>Extra costs</h2>
            <p className="muted small">Enter our cost, and a selling price if it's fixed (otherwise markup is added). "Per plot" items are multiplied by every plot on the site.</p>
            {quote.extras.map((x, i) => (
              <div className="extra" key={x.id}>
                <input placeholder="Description, e.g. bird mesh" value={x.description} onChange={(e) => setExtra(i, { ...x, description: e.target.value })} />
                <input type="number" min={0} step="0.01" placeholder="Cost £" title="Our cost per unit" value={x.unitCost || ''} onChange={(e) => setExtra(i, { ...x, unitCost: +e.target.value })} />
                <input type="number" min={0} step="0.01" placeholder="Price: auto" title="Selling price per unit (blank = cost + markup)" value={x.unitPrice ?? ''} onChange={(e) => setExtra(i, { ...x, unitPrice: e.target.value === '' ? null : +e.target.value })} />
                <input type="number" min={0} value={x.qty} onChange={(e) => setExtra(i, { ...x, qty: +e.target.value })} />
                <select value={x.per} onChange={(e) => setExtra(i, { ...x, per: e.target.value as ExtraInput['per'] })}>
                  <option value="plot">per plot</option>
                  <option value="project">per project</option>
                </select>
                <button className="link danger" onClick={() => setQuote((q) => ({ ...q, extras: q.extras.filter((y) => y.id !== x.id) }))}>✕</button>
              </div>
            ))}
            <div className="chips">
              {(settings?.optionalExtras ?? []).map((x) => (
                <button key={x.description} className="chip" onClick={() => setQuote((q) => ({
                  ...q, extras: [...q.extras, { id: uid(), description: x.description, unitCost: x.cost, unitPrice: x.price ?? null, qty: 1, per: x.per }],
                }))}>+ {x.description}{x.price || x.cost ? ` (£${x.price ?? x.cost}${x.per === 'plot' ? '/plot' : ''})` : ''}</button>
              ))}
              <button className="chip" onClick={() => setQuote((q) => ({ ...q, extras: [...q.extras, { id: uid(), description: '', unitCost: 0, qty: 1, per: 'plot' }] }))}>+ Custom</button>
            </div>
          </section>

          <DeveloperEv value={quote.ev} onChange={(v) => setQuote((q) => ({ ...q, ev: v }))} settings={quote.priceLock?.settings ?? settings}
            result={result?.ev} quoteVat={quote.vatRate} />

          <ScopeNotes value={quote.scopeNotes} onChange={(v) => setQuote((q) => ({ ...q, scopeNotes: v }))} />

          <section className="card">
            <h2>Discount, VAT &amp; payment terms</h2>
            <div className="grid">
              <label>Multi-plot labour discount
                <div className="row">
                  <input
                    type="number" min={0} max={100}
                    value={quote.labourDiscountPct ?? ''}
                    placeholder={`Auto: ${result?.totals.labourDiscountPct ?? 0}%`}
                    onChange={(e) => setQuote((q) => ({ ...q, labourDiscountPct: e.target.value === '' ? null : +e.target.value }))}
                  />
                  <span className="unit">%</span>
                </div>
              </label>
              <PriceOverrideField value={quote.priceOverride} onChange={(v) => setQuote((q) => ({ ...q, priceOverride: v }))} calculated={result?.totals.net} />
              <label>Discount
                <div className="row">
                  <input type="number" min={0} value={quote.discount.value} onChange={(e) => setQuote((q) => ({ ...q, discount: { ...q.discount, value: +e.target.value } }))} />
                  <select value={quote.discount.type} onChange={(e) => setQuote((q) => ({ ...q, discount: { ...q.discount, type: e.target.value as 'percent' | 'amount' } }))}>
                    <option value="percent">%</option>
                    <option value="amount">£</option>
                  </select>
                </div>
              </label>
            <label className="toggle span2">
              <input type="checkbox" checked={!!quote.hideDiscount} onChange={(e) => setQuote((q) => ({ ...q, hideDiscount: e.target.checked }))} /> Hide the discount on the PDF (prices shown already reduced)
            </label>
              <label>VAT rate
                <select value={quote.vatRate} onChange={(e) => setQuote((q) => ({ ...q, vatRate: +e.target.value }))}>
                  <option value={0}>0% (new-build / energy-saving materials)</option>
                  <option value={5}>5%</option>
                  <option value={20}>20% (standard)</option>
                </select>
              </label>
            </div>
            <h3>Payment schedule</h3>
            <PaymentScheduleEditor
              value={quote.paymentSchedule}
              standard={settings?.developerPaymentSchedule ?? []}
              presets={settings?.developerPaymentPresets}
              onChange={(v) => setQuote((q) => ({ ...q, paymentSchedule: v }))}
            />
          </section>
        </div>

        <Results
          onSetPlots={(id, plots) => setQuote((q) => ({ ...q, houseTypes: q.houseTypes.map((h) => (h.id === id ? { ...h, plots } : h)) }))}
          pdfButton={
            <>
            <SaveBar saving={devSaving} watch={quote} disabled={!result} content={async () => {
              const qq = lockPrices(await devNum.take());
              setQuote(() => qq);
              return devContent(qq);
            }} />
            <GeneratePdfButton
              onGenerated={(file) => { const c = devContent(pdfQuote.current); if (c) devSaving.save(c, { pdf: true, file }); }}
              project={quote.project.siteName || quote.project.clientName}
              disabled={!result || !catalog || !settings || result.totals.plots === 0}
              make={async () => {
                if (!result || !catalog || !settings) return null;
                const qq = (pdfQuote.current = lockPrices(await devNum.take()));
                setQuote(() => qq);
                return makeQuotePdf(developerPdfData(qq, result, qq.priceLock?.settings ?? settings, qq.priceLock?.catalog ?? catalog, layout ? { bytes: layout.bytes, type: layout.type } : undefined));
              }}
            />
            <TextSummaryButton
              disabled={!result || !catalog || !settings || result.totals.plots === 0}
              make={() => (result && catalog && settings
                ? developerTextSummary(quote, result, quote.priceLock?.settings ?? settings, quote.priceLock?.catalog ?? catalog)
                : null)}
            />
            </>
          }
          result={result}
          catalog={catalog}
          onOverride={(id, key, v) => setQuote((q) => ({
            ...q, houseTypes: q.houseTypes.map((h) => (h.id === id ? { ...h, costOverrides: withOverride(h.costOverrides, key, v) } : h)),
          }))}
          onRefresh={() => loadCatalog(true)}
          uploading={uploading}
          canUpload={isAdmin}
          onUpload={async (file) => {
            setUploading(true);
            try {
              const r = await uploadPriceList(file);
              setNotice(`Supplier prices loaded${r.kind === 'midsummer' ? ' (Midsummer only)' : ''}: ${r.suppliers.map((s) => `${s.name} ${s.products} products`).join(', ')}.${r.skipped.length ? ` ${r.skipped.length} rows skipped; see Team & data.` : ''}`);
              setError('');
              await loadCatalog(true);
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setUploading(false);
            }
          }}
        />
      </main>
      )}
    </div>
  );
}
