// ---------- Supplier catalogue ----------

/** 'bundle' = hybrid inverter + battery sold together */
export type ProductCategory = 'panel' | 'inverter' | 'battery' | 'bundle';

export interface Product {
  sku: string;
  supplier: string;
  category: ProductCategory;
  brand: string;
  name: string;
  /** Trade cost price, ex VAT, GBP */
  costPrice: number;
  /** Units the supplier reports in stock; null when the supplier doesn't publish stock */
  stock: number | null;
  /** Lead time when out of stock, in days */
  leadTimeDays: number;
  // panel
  watts?: number;
  // inverter
  acKw?: number;
  maxDcKw?: number;
  phase?: 1 | 3;
  hybrid?: boolean;
  // battery / bundle
  capacityKwh?: number;
  /** Caveats shown to the user when this product is chosen */
  notes?: string;
  /** Supplier product page */
  url?: string;
}

export interface Catalog {
  source: string;
  /** true when prices come from a live supplier feed, false for sample data */
  live: boolean;
  fetchedAt: string;
  /** Date the prices were taken, for price sheets (ISO date) */
  priceDate?: string;
  products: Product[];
}

// ---------- Quote input ----------

export type RoofType = 'pitched_tile' | 'pitched_slate' | 'in_roof' | 'flat' | 'metal';
export type Orientation = 'S' | 'SE_SW' | 'E_W' | 'E' | 'W' | 'N';
export type ProjectType = 'developer' | 'residential' | 'commercial' | 'ev';

export interface HouseTypeInput {
  id: string;
  /** e.g. "The Ashford – 3 bed semi" */
  name: string;
  /** Number of plots of this house type */
  plots: number;
  panelSku: string;
  panelCount: number;
  roofType: RoofType;
  orientation: Orientation;
  /** Panels facing other directions, for the generation estimate */
  split?: import('./pricing').DirectionSplit[] | null;
  /** Number of separate arrays (roof faces) the panels are split over */
  arrays: number;
  phase: 1 | 3;
  /** A standalone battery, or an inverter + battery bundle (which replaces the inverter) */
  batterySku: string | null;
  /** Force a specific inverter instead of auto-selecting */
  inverterSku: string | null;
  /** Estimated DC cable per plot, metres */
  dcCableMetres: number;
  /** Use dcCableMetres as the length (in whole reels) even when it is less than the per-panel allowance */
  dcCableExact?: boolean;
  /** Scaffolding / access cost per plot, our cost (0 when not needed) */
  scaffoldPerPlot: number;
  /** Who does the AC connection; default: the main contractor */
  acConnection?: AcConnection;
  /** Manual cost per line (per plot), by line key, replacing the standard cost */
  costOverrides?: Record<string, number>;
  /** A selling price per plot ex VAT typed in for this house type (its system, battery and access together), instead of the calculated one */
  pricePerPlot?: number | null;
  /** Panel / inverter / battery typed in by hand (used when the SKU is custom:<id>:<kind>) */
  custom?: import('./custom').CustomProducts;
  /**
   * Which option this house type belongs to ("A", "B"…; default "A"). House types in the same option
   * are added together; different options are alternatives, each priced and totalled on its own.
   */
  option?: string;
}

export type AcConnection = 'contractor' | 'existing_board' | 'new_board';

export interface ExtraInput {
  id: string;
  description: string;
  /** Cost to us, ex VAT, per unit */
  unitCost: number;
  qty: number;
  /** 'plot' = multiplied by every plot on the site, 'project' = once */
  per: 'plot' | 'project';
  /** Selling price per unit; when set it replaces cost + markup */
  unitPrice?: number | null;
}

export interface QuoteInput {
  projectType: ProjectType;
  project: {
    clientName: string;
    /** Person the quote is addressed to */
    contactName?: string;
    siteName: string;
    siteAddress: string;
    reference: string;
  };
  houseTypes: HouseTypeInput[];
  extras: ExtraInput[];
  discount: { type: 'percent' | 'amount'; value: number };
  /** Build the discount into the line prices on the PDF instead of showing it */
  hideDiscount?: boolean;
  /** Estimate: no site visit yet, so the PDF says assumptions were made (off = final, subject to DNO) */
  estimate?: boolean;
  /** Optional free text added to the scope of works on the PDF */
  scopeNotes?: string;
  /** A final price ex VAT typed in by hand: the lines are adjusted to add up to it, instead of a discount */
  priceOverride?: number | null;
  /** The reference is the next quote number, not yet taken (it is when saved or a PDF is made) */
  referenceAuto?: boolean;
  /** The price list and settings this quote was saved with; while set, it is priced with them */
  priceLock?: PriceLock | null;
  vatRate: number;
  /** Override the automatic multi-plot labour discount (percent); null = automatic */
  labourDiscountPct?: number | null;
  /** Payment stages for this quote; null = the default developer schedule */
  paymentSchedule?: PaymentStage[] | null;
  /** EV charging for the site, costed like a commercial EV job (null = none) */
  ev?: DeveloperEv | null;
  /**
   * AC works by REX. false: REX's work ends at the AC isolator and every house type is connected by others;
   * unset: as each house type's AC connection says.
   */
  acWorks?: boolean;
}

/** EV chargers on a developer quote: the commercial EV costing, included in the total or offered as an optional extra */
export type DeveloperEv = import('./evCommercial').EvCommercialParts & {
  mode: 'included' | 'optional';
  phase: 1 | 3;
  mounting: 'wall' | 'post' | 'mixed';
  newBoard?: boolean;
  /** VAT rate on the EV works; blank = the standard EV rate (settings) */
  vatRate?: number | null;
};

export interface DeveloperEvResult {
  mode: 'included' | 'optional';
  vatRate: number;
  result: import('./evCommercial').EvCommercialResult;
}

export interface PaymentStage {
  pct: number;
  label: string;
}

/**
 * Prices frozen on a saved quote: the price list and settings it was priced with,
 * so reopening it later shows the same figures even after new prices are uploaded.
 */
export interface PriceLock {
  /** When the prices were locked */
  at: string;
  settings: Settings;
  /** Not kept for EV-only quotes, which don't use the solar price list */
  catalog?: Catalog;
}

/** Lock a quote to the current price list and settings */
export const makePriceLock = (settings: Settings, catalog?: Catalog | null): PriceLock =>
  ({ at: new Date().toISOString(), settings, ...(catalog ? { catalog } : {}) });

// ---------- Settings ----------

export interface Settings {
  /** Markup on cost, percent, by line category */
  markup: Record<LineCategory, number>;
  mounting: Record<RoofType, { perPanel: number; perArray: number }>;
  /** Flat-roof east/west ballasted systems are priced separately */
  flatEastWestPerPanel: number;
  labour: {
    /**
     * Installation labour per system (plot) on a flat roof, as [panels, £] points.
     * Includes install, testing and commissioning; excludes scaffolding.
     * Interpolated between points; below the first point the first price applies.
     */
    flatCurve: [number, number][];
    /** £ per panel beyond the last point on the curve */
    beyondPerPanel: number;
    /** Multiplier on the flat-roof curve for each roof type */
    roofFactor: Record<RoofType, number>;
    batteryInstall: number;
    /** [minimum plots on the quote, % off labour] tiers */
    multiPlotDiscount: [number, number][];
  };
  ballast: { blockCost: number; blocksPerPanelSouth: number; blocksPerPanelEW: number };
  /** One-click optional extras offered on the form, with our default cost and, optionally, a fixed price */
  optionalExtras: { description: string; cost: number; price?: number; per: 'plot' | 'project' }[];
  developerPaymentSchedule: PaymentStage[];
  /**
   * AC connection by REX, per unit. "single" applies when the quote has one unit,
   * "multiple" when it has two or more.
   */
  acConnection: Record<'existing_board' | 'new_board', { label: string; single: { price: number; cost: number }; multiple: { price: number; cost: number } }>;
  /** One-click alternative payment terms offered on developer quotes */
  developerPaymentPresets: { name: string; stages: PaymentStage[] }[];
  /** Share of annual generation in each month, Jan–Dec (typical UK south-facing profile) */
  monthlyShare: number[];
  pdf: {
    validityDays: number;
    developer: { notes: string[]; included: string[]; excluded: string[] };
    residential: { notes: string[]; included: string[]; excluded: string[] };
    vatNotes: Record<string, string>;
  };
  /** Developer selling price for the solar system: perUnit + perPanel × panels, per plot */
  developerPricing: {
    perUnit: number;
    perPanel: number;
    /** Safety net added to costs before profit is measured, percent */
    contingencyPct: number;
    /** A quote whose profit (after the safety net) is below this gets a set-up charge to reach it */
    minProjectProfit: number;
    /** The set-up charge is rounded up to a multiple of this */
    topUpRounding: number;
    /** Each unit must make at least this profit after the safety net; its price is raised if not */
    minUnitProfit: number;
    /** [minimum units on the site, £ off per unit] */
    volumeDiscount: [number, number][];
    /** Added to perPanel for these roof types (e.g. in-roof) */
    roofAdjustmentPerPanel: Partial<Record<RoofType, number>>;
    /** Flat roofs: added to perPanel for east/west (back-to-back) and for every other direction (south-facing frames) */
    flatAdjustmentPerPanel?: { eastWest: number; south: number };
  };
  electrical: {
    /** DC isolator, generation meter, AC isolator and cabling, per plot */
    fixedPerPlot: number;
    /** Price of a 100 m reel of DC cable */
    dcCablePer100m: number;
    /** One reel for every this many panels (0 = by the metres typed in only) */
    panelsPerDcReel?: number;
    /** Every unit is costed with at least this much DC cable */
    minDcCableMetres: number;
  };
  perPlotCosts: { description: string; cost: number }[];
  /** kWh generated per kWp per year */
  specificYield: Record<Orientation, number>;
  /** Max DC:AC ratio when sizing inverters */
  maxDcAcRatio: { default: number; E_W: number };
  /** Single-phase export above this needs a G99 application (UK); REX does it at no charge */
  g98LimitKw: number;
  residential: import('./residential').ResidentialSettings;
  commercial: import('./commercial').CommercialSettings;
  ev: import('./ev').EvSettings;
  evCommercial: import('./evCommercial').EvCommercialSettings;
  heatPump: import('./heatPump').HeatPumpSettings;
  plugIn: import('./plugIn').PlugInSettings;
  /** Quote numbers: prefix and first number, e.g. REX-1001 */
  references?: { prefix: string; start: number };
}

// ---------- Result ----------

export type LineCategory = 'package' | 'connection' | 'panel' | 'inverter' | 'battery' | 'mounting' | 'electrical' | 'labour' | 'access' | 'extras';

export interface Line {
  description: string;
  category: LineCategory;
  qty: number;
  unitCost: number;
  cost: number;
  sell: number;
  sku?: string;
  /** Stable key for manual cost overrides */
  key?: string;
  /** The cost was entered manually; standardCost is what it would have been */
  overridden?: boolean;
  standardCost?: number;
}

export interface HouseTypeResult {
  id: string;
  name: string;
  plots: number;
  kWp: number;
  annualKwhPerPlot: number;
  inverter: Product | null;
  inverterReason: string;
  lines: Line[];
  costPerPlot: number;
  sellPerPlot: number;
  costTotal: number;
  sellTotal: number;
  /** Price reduction per unit for a large site (internal) */
  volumeDiscount: number;
  /** Added per unit to reach the minimum profit per unit (internal) */
  unitTopUp: number;
  warnings: string[];
}

export interface AvailabilityRow {
  sku: string;
  name: string;
  required: number;
  stock: number | null;
  leadTimeDays: number;
  status: 'in_stock' | 'partial' | 'out_of_stock' | 'unknown';
}

/** One alternative on a developer quote: its house types priced as a quote of their own */
export interface DeveloperOptionResult { key: string; name: string; result: QuoteResult }

export interface QuoteResult {
  /**
   * Set when the house types are split into alternative options (A, B…): each is priced on its own.
   * The totals, payments and project lines above are then Option A's.
   */
  options?: DeveloperOptionResult[];
  houseTypes: HouseTypeResult[];
  projectLines: Line[];
  /** EV charging, priced on its own (in the totals below when included) */
  ev?: DeveloperEvResult | null;
  totals: {
    plots: number;
    kWp: number;
    annualKwh: number;
    cost: number;
    subtotal: number;
    discount: number;
    /** The discount as a percentage, when it was given as one (null for a £ discount or none) */
    discountPct?: number | null;
    net: number;
    vat: number;
    gross: number;
    margin: number;
    marginPct: number;
    /** The safety net on costs */
    contingency: number;
    /** Net price less cost and safety net */
    profit: number;
    profitPct: number;
    /** Set-up charge added to reach the minimum profit (0 if none) */
    topUp: number;
    /** Total added across units to reach the minimum profit per unit */
    unitTopUp: number;
    /** Total volume discount given across units */
    volumeDiscount: number;
    labourDiscountPct: number;
    /** Solar alone, ex VAT (the net above includes EV charging when it is included) */
    solarNet?: number;
  };
  /** A site needs a G99 application (done by REX at no charge) */
  g99Required: boolean;
  availability: AvailabilityRow[];
  payments: { pct: number; label: string; amount: number }[];
  warnings: string[];
}
