/**
 * MCS compliance: the checklist every solar PV / battery job must complete, and the rules that
 * turn a project's dates into deadlines and warnings.
 *
 * The checklist follows the MCS documents in force in 2026: MIS 3002 (solar PV), MIS 3012
 * (battery storage), MCS 032 (pre-sale information and performance estimate, redeveloped
 * scheme), the Installer Operating Requirements (redeveloped scheme) / MCS 001-1 (current
 * scheme), plus the other filings a job needs (DNO G98/G99, Building Regulations through a
 * competent person scheme, BS 7671). See docs/mcs-compliance.md for the sources, and for the
 * points that must be checked against the current issue of each document.
 *
 * Everything here is pure (no I/O) so it can run in the browser and on the server and be tested.
 */

export type Tech = 'pv' | 'battery';
export type StageId = 'presale' | 'survey' | 'design' | 'contract' | 'preinstall' | 'install' | 'commission' | 'handover' | 'notify' | 'close';

export const STAGES: { id: StageId; label: string; short: string }[] = [
  { id: 'presale', label: '1. Enquiry & pre-sale information', short: 'Pre-sale' },
  { id: 'survey', label: '2. Site survey', short: 'Survey' },
  { id: 'design', label: '3. Design & performance estimate', short: 'Design' },
  { id: 'contract', label: '4. Quote, contract & customer protection', short: 'Contract' },
  { id: 'preinstall', label: '5. Before installation', short: 'Pre-install' },
  { id: 'install', label: '6. Installation', short: 'Install' },
  { id: 'commission', label: '7. Testing & commissioning', short: 'Commission' },
  { id: 'handover', label: '8. Handover', short: 'Handover' },
  { id: 'notify', label: '9. Registration & notifications', short: 'Notify' },
  { id: 'close', label: '10. File review & close', short: 'Close' },
];

/** The key dates of a job. Deadlines are counted from these. */
export interface ProjectDates {
  enquiry?: string;
  survey?: string;
  contractSigned?: string;
  installStart?: string;
  commissioned?: string;
  handover?: string;
}

export interface ProjectFacts {
  title: string;
  client: string;
  address: string;
  postcode: string;
  /** Quote reference, for finding the quote again */
  reference: string;
  quoteId?: string;
  tech: Tech[];
  /** Domestic (consumer) or commercial customer: consumer protection items only apply to domestic */
  customer: 'domestic' | 'commercial';
  pvKwp?: number;
  /** Total inverter AC rating, kW */
  inverterKw?: number;
  phase: 1 | 3;
  batteryKwh?: number;
  /** Where the battery goes: drives the location and fire detection checks */
  batteryLocation?: 'outside' | 'garage' | 'utility' | 'cupboard' | 'loft' | 'other' | '';
  /** Override of the G98/G99 decision (e.g. export limited, or a DNO-specific answer) */
  dnoRoute?: 'auto' | 'G98' | 'G99';
  /** Surveyor, designer, installer lead, technical supervisor (names) */
  team: { surveyor?: string; designer?: string; installer?: string; supervisor?: string };
  dates: ProjectDates;
  notes?: string;
}

export interface ItemState {
  status: 'open' | 'done' | 'na';
  note?: string;
  by?: string;
  at?: string;
}

export interface EvidenceFile {
  id: string;
  /** The checklist item (project files) or "section:rowId" (company files) it belongs to */
  ref: string;
  name: string;
  mime: string;
  bytes: number;
  at: string;
  by: string;
}

export interface LogEntry { at: string; by: string; text: string }

export interface Project {
  id: string;
  facts: ProjectFacts;
  items: Record<string, ItemState>;
  files: EvidenceFile[];
  log: LogEntry[];
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  closedAt?: string;
}

/** Time limits, in calendar days. Kept with the company records so an admin can change them. */
export interface ComplianceRules {
  /** Register the installation on the MCS Installation Database after commissioning */
  mcsRegistrationDays: number;
  /** Notify the DNO of a G98 installation after commissioning */
  g98Days: number;
  /** Send the DNO the G99 installation/commissioning document after commissioning */
  g99Days: number;
  /** Notify building control through the competent person scheme after completion */
  buildingRegsDays: number;
  /** Consumer cancellation period from the contract date */
  coolingOffDays: number;
  /** Warn this many days before something expires or falls due */
  warnDays: number;
}

export const DEFAULT_RULES: ComplianceRules = {
  // 10 days is the long-standing MCS rule; the redeveloped scheme is reported to allow longer.
  // Keep the stricter figure until the Installer Operating Requirements you work under say otherwise.
  mcsRegistrationDays: 10,
  g98Days: 28,
  g99Days: 28,
  buildingRegsDays: 30,
  coolingOffDays: 14,
  warnDays: 30,
};

// ---------------------------------------------------------------------------------------------
// The checklist
// ---------------------------------------------------------------------------------------------

export interface ItemDef {
  id: string;
  stage: StageId;
  title: string;
  /** What to do and what "done" looks like */
  detail: string;
  /** The requirement it comes from */
  ref: string;
  /** Proof the assessor will ask for: a file must be attached before it can be ticked */
  evidence?: 'file' | 'note';
  /** Which jobs it applies to; default: every job */
  applies?: (f: ProjectFacts) => boolean;
  /** Deadline, counted from one of the project's dates */
  due?: { from: keyof ProjectDates; days: (r: ComplianceRules) => number; label: string };
}

const hasPv = (f: ProjectFacts) => f.tech.includes('pv');
const hasBattery = (f: ProjectFacts) => f.tech.includes('battery');
const domestic = (f: ProjectFacts) => f.customer === 'domestic';

/**
 * G98 covers inverters up to 16 A per phase (3.68 kW single phase, about 11.04 kW three phase);
 * anything larger needs a G99 application and approval before it is installed. The AC rating of
 * all inverters counts, the battery inverter included.
 */
export function dnoRoute(f: ProjectFacts): 'G98' | 'G99' | 'unknown' {
  if (f.dnoRoute === 'G98' || f.dnoRoute === 'G99') return f.dnoRoute;
  if (!f.inverterKw) return 'unknown';
  const perPhaseLimit = 3.68;
  return f.inverterKw / (f.phase === 3 ? 3 : 1) > perPhaseLimit + 1e-9 ? 'G99' : 'G98';
}
const isG99 = (f: ProjectFacts) => dnoRoute(f) === 'G99';
const notG99 = (f: ProjectFacts) => dnoRoute(f) !== 'G99';

/** Battery places where PAS 63100 (through the IET Code of Practice) asks for fire detection or rules the place out */
const riskyBatteryPlace = (f: ProjectFacts) => hasBattery(f) && ['cupboard', 'loft', 'other', 'garage'].includes(f.batteryLocation ?? '');

export const CHECKLIST: ItemDef[] = [
  // 1. Pre-sale
  {
    id: 'enquiry-logged', stage: 'presale', title: 'Enquiry logged',
    detail: 'Record how and when the customer first contacted us and what they asked for. This is the start of the job file.',
    ref: 'Installer Operating Requirements (records)', evidence: 'note',
  },
  {
    id: 'presale-info', stage: 'presale', title: 'MCS pre-sale information given at first contact',
    detail: 'Give the customer the pre-sale information MCS 032 requires (what the system is, what affects performance, that estimates are not guarantees, what happens next) before any contract. Keep a copy of what was sent and the date.',
    ref: 'MCS 032 (pre-sale information); MIS 3002', evidence: 'file',
  },
  {
    id: 'consumer-protection-info', stage: 'presale', title: 'Consumer protection information given',
    detail: 'Current scheme: the RECC Consumer Code information. Redeveloped scheme: the MCS Customer Commitment. Note which one was given.',
    ref: 'RECC Consumer Code / MCS Customer Commitment', evidence: 'note', applies: domestic,
  },

  // 2. Survey
  {
    id: 'site-survey', stage: 'survey', title: 'Site survey completed',
    detail: 'Roof orientation, pitch, usable area and condition, access, scaffold needs, cable routes, inverter and isolator positions. If the survey was remote, tell the customer in writing that site conditions could change the estimate.',
    ref: 'MIS 3002; MCS 032', evidence: 'file', applies: hasPv,
  },
  {
    id: 'shading', stage: 'survey', title: 'Shade assessment (MCS method)',
    detail: 'Sun-path diagram from the base of each array, objects within 10 m plotted, shade factor worked out. Attach the diagram or the design software\'s shade report.',
    ref: 'MIS 3002 / MCS 032 shade methodology', evidence: 'file', applies: hasPv,
  },
  {
    id: 'structural', stage: 'survey', title: 'Roof structure and loading checked',
    detail: 'Rafter size and spacing, roof condition, dead load of the array, wind and snow loads (BS EN 1991) and fixing spacing. Use a roof kit tested to MCS 012 where required. Get an engineer\'s check if unsure.',
    ref: 'MIS 3002 (mechanical design); MCS 012', evidence: 'file', applies: hasPv,
  },
  {
    id: 'electrical-survey', stage: 'survey', title: 'Existing electrics surveyed',
    detail: 'Supply type and phases, earthing arrangement, main fuse rating, cut-out and meter condition, consumer unit (space, RCD protection, type), any existing generation. Photos of each.',
    ref: 'BS 7671; MIS 3002; MIS 3012', evidence: 'file',
  },
  {
    id: 'battery-location', stage: 'survey', title: 'Battery location assessed',
    detail: 'Not in an escape route or protected stair, not in a loft/roof void or bedroom, ventilation and temperature range within the manufacturer\'s limits, clear of flood risk and physical damage, wall strong enough. Note whether fire detection is needed.',
    ref: 'MIS 3012; IET Code of Practice for EESS; PAS 63100', evidence: 'file', applies: hasBattery,
  },
  {
    id: 'planning', stage: 'survey', title: 'Planning checked',
    detail: 'Permitted development limits, listed building, conservation area, flat roof projection. Record the outcome (and any application reference).',
    ref: 'Town & Country Planning (GPDO)', evidence: 'note', applies: hasPv,
  },

  // 3. Design
  {
    id: 'system-design', stage: 'design', title: 'System design recorded',
    detail: 'Panel layout, strings within inverter voltage and current limits at the coldest and hottest cell temperatures, DC:AC ratio, cable sizing and voltage drop, protective devices, isolator positions, fire safety of DC cable routes. Attach the design file and schematic.',
    ref: 'MIS 3002 (electrical design); BS 7671 Section 712', evidence: 'file', applies: hasPv,
  },
  {
    id: 'battery-design', stage: 'design', title: 'Battery system design recorded',
    detail: 'AC- or DC-coupled, battery and inverter compatibility, protection and isolation close to the battery, backup/EPS circuits and earthing in island mode, operating modes.',
    ref: 'MIS 3012; IET Code of Practice for EESS', evidence: 'file', applies: hasBattery,
  },
  {
    id: 'mcs-products', stage: 'design', title: 'Products are MCS certified',
    detail: 'Check panels, inverter and battery are on the MCS product directory. Note the product certificate numbers.',
    ref: 'Installer Operating Requirements; MIS 3002; MIS 3012', evidence: 'note',
  },
  {
    id: 'performance-estimate', stage: 'design', title: 'Performance estimate done the MCS way',
    detail: 'Annual generation from the MCS method (kWh/kWp for the postcode zone, orientation and pitch, times the shade factor), with the standard MCS wording that it is an estimate. Attach the estimate exactly as given to the customer.',
    ref: 'MCS 032 / MIS 3002 performance estimate', evidence: 'file', applies: hasPv,
  },
  {
    id: 'self-consumption', stage: 'design', title: 'Self-consumption and savings shown as estimates',
    detail: 'Any self-consumption, battery or savings figures must use the MCS method, state their assumptions and be labelled as estimates, not guarantees.',
    ref: 'MCS 032; RECC Consumer Code', evidence: 'note',
  },
  {
    id: 'g99-application', stage: 'design', title: 'G99 application sent to the DNO',
    detail: 'The inverter rating is over 16 A per phase, so the DNO must approve the connection before installation. Keep the application and its reference.',
    ref: 'ENA EREC G99', evidence: 'file', applies: isG99,
  },

  // 4. Contract
  {
    id: 'written-quote', stage: 'contract', title: 'Written quote issued',
    detail: 'Itemised price inc. VAT, product make and model, the performance estimate, timescales, payment schedule, deposit and how it is protected, guarantees and warranties, cancellation rights.',
    ref: 'MCS 032; RECC Consumer Code', evidence: 'file',
  },
  {
    id: 'contract-signed', stage: 'contract', title: 'Contract signed by the customer',
    detail: 'Signed contract with our terms. Enter the contract date in the project dates: it starts the cancellation period.',
    ref: 'Installer Operating Requirements; Consumer Contracts Regulations 2013', evidence: 'file',
  },
  {
    id: 'cancellation-rights', stage: 'contract', title: 'Cancellation rights given in writing',
    detail: 'At least 14 days to cancel, with the cancellation form. If the customer wants work to start sooner, get their request in writing (see "Early start request").',
    ref: 'Consumer Contracts Regulations 2013; RECC Consumer Code', evidence: 'note', applies: domestic,
  },
  {
    id: 'deposit-protected', stage: 'contract', title: 'Deposit within limits and protected',
    detail: 'Consumer code limits: deposit no more than 25% of the price, deposit plus advance payments no more than 60%, both insured. Record the amount and the insurer or policy.',
    ref: 'RECC Consumer Code', evidence: 'note', applies: domestic,
  },
  {
    id: 'financial-protection', stage: 'contract', title: 'Financial protection bought for this customer',
    detail: 'Redeveloped scheme: an MCS-approved financial protection product for every domestic customer. Current scheme: the insurance-backed guarantee for the workmanship warranty. Record the provider and policy number.',
    ref: 'Installer Operating Requirements (MCS Financial Protection Standard) / RECC', evidence: 'note', applies: domestic,
  },

  // 5. Before installation
  {
    id: 'g99-approved', stage: 'preinstall', title: 'G99 approval received',
    detail: 'Do not install until the DNO has approved the connection. Attach the DNO\'s offer/approval and note any export limit they set.',
    ref: 'ENA EREC G99', evidence: 'file', applies: isG99,
  },
  {
    id: 'early-start', stage: 'preinstall', title: 'Early start request (if starting inside 14 days)',
    detail: 'Only needed when work starts before the cancellation period ends: the customer\'s written request to start early. Mark N/A otherwise.',
    ref: 'Consumer Contracts Regulations 2013', evidence: 'file', applies: domestic,
  },
  {
    id: 'rams', stage: 'preinstall', title: 'Risk assessment and method statement',
    detail: 'Site-specific RAMS, working at height plan, scaffold handover certificate, asbestos check for older buildings.',
    ref: 'CDM 2015; Work at Height Regulations; Installer Operating Requirements', evidence: 'file',
  },
  {
    id: 'team-competent', stage: 'preinstall', title: 'Team and technical supervisor named and competent',
    detail: 'The installers and the technical supervisor for this technology are on the training register with current qualifications (battery work needs an approved battery qualification).',
    ref: 'Installer Operating Requirements 5.7 (supervision); MIS 3012', evidence: 'note',
  },

  // 6. Installation
  {
    id: 'install-photos', stage: 'install', title: 'Installation photos',
    detail: 'Roof fixings and flashings before panels cover them, rail and clamp spacing, cable routes and entry, inverter, isolators, meter, battery, consumer unit before and after. Assessors check work that is hidden later from these.',
    ref: 'Assessment evidence (MIS 3002 / MIS 3012)', evidence: 'file',
  },
  {
    id: 'serials', stage: 'install', title: 'Serial numbers recorded',
    detail: 'Serial numbers of the inverter(s), battery modules, and panels (or the pallet list). Check they match the design.',
    ref: 'MCS certificate; manufacturer warranties', evidence: 'note',
  },
  {
    id: 'supervision', stage: 'install', title: 'Technical supervisor check recorded',
    detail: 'The technical supervisor reviewed the work (on site or by photo review). Record who, when and what was checked.',
    ref: 'Installer Operating Requirements 5.7 (records of effective supervision)', evidence: 'note',
  },
  {
    id: 'labels', stage: 'install', title: 'Labels and signs fitted',
    detail: 'DC warning labels, dual-supply labels at the consumer unit and meter, labelled isolators, battery labels and emergency shutdown instructions.',
    ref: 'MIS 3002; MIS 3012; BS 7671', evidence: 'file',
  },
  {
    id: 'fire-detection', stage: 'install', title: 'Fire detection for the battery',
    detail: 'Where the battery is in a rarely used space (garage, cupboard, store), a smoke or heat detector suited to the space, interlinked with the home\'s alarms (BS 5839-6). Mark N/A with the reason if not needed.',
    ref: 'MIS 3012; PAS 63100', evidence: 'file', applies: riskyBatteryPlace,
  },

  // 7. Commissioning
  {
    id: 'pv-tests', stage: 'commission', title: 'PV array test report',
    detail: 'BS EN IEC 62446-1 tests for each string: polarity, open-circuit voltage, short-circuit or operating current, insulation resistance, continuity of protective conductors.',
    ref: 'MIS 3002; BS EN IEC 62446-1', evidence: 'file', applies: hasPv,
  },
  {
    id: 'eic', stage: 'commission', title: 'Electrical Installation Certificate (BS 7671)',
    detail: 'EIC with schedule of inspections and test results. For batteries: earth fault loop impedance and prospective fault current in every operating mode (grid and backup).',
    ref: 'BS 7671; MIS 3012', evidence: 'file',
  },
  {
    id: 'battery-commissioning', stage: 'commission', title: 'Battery commissioning checklist',
    detail: 'MIS 3012 model checklist: operating modes, charge/discharge, backup changeover, BMS communication, alarms and fire detection tested. A capacity test is recommended.',
    ref: 'MIS 3012; IET Code of Practice for EESS section 12', evidence: 'file', applies: hasBattery,
  },
  {
    id: 'grid-settings', stage: 'commission', title: 'Inverter grid protection settings verified',
    detail: 'G98/G99 protection settings and any export limit, as a screenshot or settings report.',
    ref: 'ENA EREC G98 / G99', evidence: 'file',
  },
  {
    id: 'test-instruments', stage: 'commission', title: 'Test instruments in calibration',
    detail: 'Note the instruments used (serial numbers). They must be in date on the calibration register.',
    ref: 'Installer Operating Requirements (calibration)', evidence: 'note',
  },
  {
    id: 'commissioning-record', stage: 'commission', title: 'Commissioning record signed',
    detail: 'Signed and dated commissioning record. Enter the commissioning date in the project dates: it starts the MCS and DNO deadlines.',
    ref: 'MIS 3002; MIS 3012', evidence: 'file',
  },

  // 8. Handover
  {
    id: 'handover-pack', stage: 'handover', title: 'Handover pack given to the customer',
    detail: 'Design summary and schematic, performance estimate, test reports and EIC, product manuals and warranties, maintenance requirements, shutdown and emergency procedure, DNO notification copy, guarantee and financial protection documents.',
    ref: 'MIS 3002 (document pack); MIS 3012', evidence: 'file',
  },
  {
    id: 'handover-declaration', stage: 'handover', title: 'Signed handover declaration',
    detail: 'The customer was shown how the system works, how to isolate it and what to do in an emergency, and signed to say they received the pack.',
    ref: 'MIS 3002 (handover declaration)', evidence: 'file',
  },
  {
    id: 'warranties-registered', stage: 'handover', title: 'Manufacturer warranties registered',
    detail: 'Register the panels, inverter and battery with the manufacturers in the customer\'s name where they require it.',
    ref: 'MIS 3002; MIS 3012', evidence: 'note',
  },

  // 9. Notifications (deadlines counted from commissioning)
  {
    id: 'mcs-certificate', stage: 'notify', title: 'Registered on the MCS Installation Database',
    detail: 'Register the installation and send the MCS certificate to the customer (they need it for the Smart Export Guarantee). Note the certificate number.',
    ref: 'Installer Operating Requirements / MCS 001-1', evidence: 'file',
    due: { from: 'commissioned', days: (r) => r.mcsRegistrationDays, label: 'MCS registration' },
  },
  {
    id: 'dno-g98', stage: 'notify', title: 'DNO notified (G98)',
    detail: 'G98 is "connect and notify": send the DNO the installation document after commissioning. Keep the submission and acknowledgement.',
    ref: 'ENA EREC G98', evidence: 'file', applies: notG99,
    due: { from: 'commissioned', days: (r) => r.g98Days, label: 'G98 notification' },
  },
  {
    id: 'dno-g99', stage: 'notify', title: 'G99 installation and commissioning document sent',
    detail: 'Send the DNO the G99 installation/commissioning document they ask for once the system is connected.',
    ref: 'ENA EREC G99', evidence: 'file', applies: isG99,
    due: { from: 'commissioned', days: (r) => r.g99Days, label: 'G99 commissioning document' },
  },
  {
    id: 'building-regs', stage: 'notify', title: 'Building Regulations notified (competent person scheme)',
    detail: 'Notify the work through our competent person scheme (Part P electrical, and structural if our scheme covers it) so the customer gets the Building Regulations compliance certificate.',
    ref: 'Building Regulations 2010 (Part P, Part A)', evidence: 'note',
    due: { from: 'commissioned', days: (r) => r.buildingRegsDays, label: 'Building Regulations notification' },
  },
  {
    id: 'protection-registered', stage: 'notify', title: 'Guarantee / financial protection certificate sent',
    detail: 'The financial protection (or insurance-backed guarantee) is registered with the provider and the certificate is sent to the customer.',
    ref: 'Installer Operating Requirements / RECC', evidence: 'file', applies: domestic,
  },

  // 10. Close
  {
    id: 'feedback', stage: 'close', title: 'Customer feedback asked for',
    detail: 'Ask the customer how the job went. Log any complaint in the complaints register, however small.',
    ref: 'Installer Operating Requirements (complaints and feedback)', evidence: 'note',
  },
  {
    id: 'file-review', stage: 'close', title: 'Job file reviewed by the technical supervisor',
    detail: 'Every item above is done or marked N/A with a reason, and every required file is attached. This is the file an assessor may pick.',
    ref: 'Installer Operating Requirements (records)', evidence: 'note',
  },
];

export const ITEM_BY_ID = new Map(CHECKLIST.map((d) => [d.id, d]));

export const applicableItems = (f: ProjectFacts) => CHECKLIST.filter((d) => !d.applies || d.applies(f));

// ---------------------------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------------------------

const DAY = 86_400_000;
const isDate = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const toMs = (d: string) => Date.parse(`${d}T00:00:00Z`);
export const addDays = (d: string, n: number) => new Date(toMs(d) + n * DAY).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string) => Math.round((toMs(to) - toMs(from)) / DAY);
export const today = () => new Date().toISOString().slice(0, 10);

// ---------------------------------------------------------------------------------------------
// Project status
// ---------------------------------------------------------------------------------------------

export interface Deadline {
  itemId: string;
  label: string;
  due: string;
  done: boolean;
  /** Days until due (negative when overdue) */
  daysLeft: number;
  state: 'done' | 'overdue' | 'soon' | 'ok';
}

export interface Flag {
  level: 'bad' | 'warn';
  text: string;
  itemId?: string;
}

export interface ProjectStatus {
  /** The first stage that still has open items ('close' when everything is done) */
  stage: StageId;
  done: number;
  total: number;
  /** Items ticked without the required file attached, or N/A without a reason */
  missingEvidence: string[];
  deadlines: Deadline[];
  flags: Flag[];
  /** Ready for an assessor: everything done or N/A with reason, evidence attached, no red flags */
  auditReady: boolean;
}

const itemDone = (s: ItemState | undefined) => s?.status === 'done' || s?.status === 'na';

export function projectStatus(p: Project, rules: ComplianceRules = DEFAULT_RULES, on = today()): ProjectStatus {
  const f = p.facts;
  const items = applicableItems(f);
  const state = (id: string) => p.items[id];
  const filesFor = (id: string) => p.files.filter((x) => x.ref === id).length;

  const missingEvidence = items.filter((d) => {
    const s = state(d.id);
    if (s?.status === 'na') return !s.note?.trim();
    if (s?.status !== 'done') return false;
    if (d.evidence === 'file') return filesFor(d.id) === 0;
    if (d.evidence === 'note') return !s.note?.trim();
    return false;
  }).map((d) => d.id);

  const deadlines: Deadline[] = [];
  for (const d of items) {
    if (!d.due) continue;
    const start = f.dates[d.due.from];
    if (!isDate(start)) continue;
    const due = addDays(start, d.due.days(rules));
    const done = itemDone(state(d.id));
    const daysLeft = daysBetween(on, due);
    deadlines.push({
      itemId: d.id, label: d.due.label, due, done, daysLeft,
      state: done ? 'done' : daysLeft < 0 ? 'overdue' : daysLeft <= 3 ? 'soon' : 'ok',
    });
  }

  const flags: Flag[] = [];
  for (const dl of deadlines) {
    if (dl.state === 'overdue') flags.push({ level: 'bad', itemId: dl.itemId, text: `${dl.label} is ${-dl.daysLeft} day${dl.daysLeft === -1 ? '' : 's'} overdue (was due ${dl.due}).` });
    else if (dl.state === 'soon') flags.push({ level: 'warn', itemId: dl.itemId, text: `${dl.label} due ${dl.daysLeft === 0 ? 'today' : `in ${dl.daysLeft} day${dl.daysLeft === 1 ? '' : 's'}`} (${dl.due}).` });
  }

  const installStarted = isDate(f.dates.installStart) || items.some((d) => d.stage === 'install' && state(d.id)?.status === 'done');
  if (installStarted && isG99(f) && state('g99-approved')?.status !== 'done') {
    flags.push({ level: 'bad', itemId: 'g99-approved', text: 'Installation has started without G99 approval from the DNO.' });
  }
  if (domestic(f) && isDate(f.dates.contractSigned) && isDate(f.dates.installStart)) {
    const coolingEnds = addDays(f.dates.contractSigned, rules.coolingOffDays);
    if (f.dates.installStart < coolingEnds && state('early-start')?.status !== 'done') {
      flags.push({ level: 'bad', itemId: 'early-start', text: `Work started on ${f.dates.installStart}, inside the cancellation period (ends ${coolingEnds}), without a written early start request on file.` });
    }
  }
  if (installStarted && state('contract-signed')?.status !== 'done') {
    flags.push({ level: 'bad', itemId: 'contract-signed', text: 'Installation has started but the signed contract is not on file.' });
  }
  if (installStarted && hasPv(f) && state('performance-estimate')?.status !== 'done') {
    flags.push({ level: 'warn', itemId: 'performance-estimate', text: 'The MCS performance estimate is not on file, but work has started: it must be given before the contract.' });
  }
  if (hasBattery(f) && f.batteryLocation === 'loft') {
    flags.push({ level: 'bad', itemId: 'battery-location', text: 'Battery planned for a loft: PAS 63100 says not to install batteries in lofts or roof voids. Choose another location.' });
  }
  if (dnoRoute(f) === 'unknown') {
    flags.push({ level: 'warn', text: 'Enter the inverter size so the app can tell whether a G99 application is needed.' });
  }
  if (isDate(f.dates.commissioned) && !isDate(f.dates.handover) && daysBetween(f.dates.commissioned, on) > 14) {
    flags.push({ level: 'warn', itemId: 'handover-pack', text: 'Commissioned more than two weeks ago and the handover date is not recorded.' });
  }
  for (const id of missingEvidence) {
    const d = ITEM_BY_ID.get(id)!;
    const s = state(id);
    flags.push({
      level: 'warn', itemId: id,
      text: s?.status === 'na' ? `"${d.title}" is marked N/A without a reason.` : `"${d.title}" is ticked but has no ${d.evidence === 'file' ? 'file attached' : 'note'}.`,
    });
  }

  const done = items.filter((d) => itemDone(state(d.id))).length;
  const stage = STAGES.find((st) => items.some((d) => d.stage === st.id && !itemDone(state(d.id))))?.id ?? 'close';
  return {
    stage, done, total: items.length, missingEvidence, deadlines, flags,
    auditReady: done === items.length && missingEvidence.length === 0 && !flags.some((x) => x.level === 'bad'),
  };
}

/** A blank project, with facts filled from whatever is known */
export function newProject(id: string, by: string, facts: Partial<ProjectFacts> = {}, at = new Date().toISOString()): Project {
  return {
    id,
    facts: {
      title: '', client: '', address: '', postcode: '', reference: '', tech: ['pv'], customer: 'domestic', phase: 1,
      team: {}, dates: { enquiry: at.slice(0, 10) }, dnoRoute: 'auto', batteryLocation: '',
      ...facts,
    },
    items: {}, files: [], log: [{ at, by, text: 'Project created' }],
    createdAt: at, createdBy: by, updatedAt: at,
  };
}

// ---------------------------------------------------------------------------------------------
// Company records (what the assessor checks about the business itself)
// ---------------------------------------------------------------------------------------------

export interface Certification {
  scheme: 'current' | 'redeveloped';
  certificationBody: string;
  mcsNumber: string;
  /** Operating scenario A–D (Installer Operating Requirements, Appendix A) */
  operatingScenario: string;
  /** reduced (every 3 years), standard (annual, 1 site per technology), enhanced (annual, 5 sites) */
  assessmentFrequency: 'reduced' | 'standard' | 'enhanced' | '';
  nextAssessment: string;
  installerAgreementSigned: string;
  annualDeclarationDue: string;
  consumerCode: string;
  consumerCodeRenewal: string;
  financialProtectionProvider: string;
  competentPersonScheme: string;
  competentPersonRenewal: string;
  publicLiabilityExpiry: string;
  employersLiabilityExpiry: string;
  licensee: string;
  mainContact: string;
  supervisorPv: string;
  supervisorBattery: string;
}

export interface StaffMember { id: string; name: string; role: string; started: string; employment: 'employee' | 'subcontractor'; tech: string; qualifications: string; expires: string; notes: string }
export interface Instrument { id: string; name: string; serial: string; calibrated: string; due: string; notes: string }
export interface Complaint { id: string; received: string; project: string; customer: string; nature: string; justified: '' | 'yes' | 'no'; rootCause: string; action: string; prevention: string; closed: string; escalated: string }
export interface NonConformity { id: string; raised: string; source: string; description: string; rootCause: string; correction: string; prevention: string; due: string; closed: string }
export interface ControlledDoc { id: string; title: string; version: string; owner: string; reviewed: string; nextReview: string }
export interface Subcontractor { id: string; name: string; trade: string; agreement: string; insuranceExpiry: string; competence: string }

export interface CompanyRecords {
  certification: Certification;
  staff: StaffMember[];
  instruments: Instrument[];
  complaints: Complaint[];
  nonConformities: NonConformity[];
  documents: ControlledDoc[];
  subcontractors: Subcontractor[];
  rules: ComplianceRules;
  files: EvidenceFile[];
  updatedAt?: string;
}

export const COMPANY_SECTIONS = ['certification', 'staff', 'instruments', 'complaints', 'nonConformities', 'documents', 'subcontractors', 'rules'] as const;
export type CompanySection = typeof COMPANY_SECTIONS[number];

/** The procedures an assessor will expect to see written down. Pre-filled on first use. */
export const STARTER_DOCUMENTS = [
  'Quality / operating procedures manual',
  'Sales and pre-sale information procedure',
  'Site survey procedure and form',
  'Design and performance estimate procedure',
  'Installation and supervision procedure',
  'Commissioning and handover procedure',
  'Complaints procedure',
  'Corrective and preventive action procedure',
  'Subcontractor control procedure',
  'Test equipment calibration procedure',
  'Training and competence procedure',
  'Health and safety policy and RAMS templates',
  'Document and record control procedure',
];

export function blankCompany(newId: () => string): CompanyRecords {
  return {
    certification: {
      scheme: 'current', certificationBody: '', mcsNumber: '', operatingScenario: '', assessmentFrequency: '', nextAssessment: '',
      installerAgreementSigned: '', annualDeclarationDue: '', consumerCode: 'RECC', consumerCodeRenewal: '', financialProtectionProvider: '',
      competentPersonScheme: '', competentPersonRenewal: '', publicLiabilityExpiry: '', employersLiabilityExpiry: '',
      licensee: '', mainContact: '', supervisorPv: '', supervisorBattery: '',
    },
    staff: [], instruments: [], complaints: [], nonConformities: [], subcontractors: [],
    documents: STARTER_DOCUMENTS.map((title) => ({ id: newId(), title, version: '', owner: '', reviewed: '', nextReview: '' })),
    rules: { ...DEFAULT_RULES },
    files: [],
  };
}

export interface CompanyAlert { level: 'bad' | 'warn'; section: CompanySection; text: string }

/** Expired or soon-due certificates, calibrations and qualifications; open complaints and non-conformities; gaps. */
export function companyAlerts(c: CompanyRecords, on = today()): CompanyAlert[] {
  const out: CompanyAlert[] = [];
  const warn = c.rules?.warnDays ?? DEFAULT_RULES.warnDays;
  const dated = (section: CompanySection, what: string, date: string, verb = 'expires') => {
    if (!isDate(date)) return;
    const left = daysBetween(on, date);
    if (left < 0) out.push({ level: 'bad', section, text: `${what} ${verb === 'expires' ? 'expired' : 'was due'} on ${date}.` });
    else if (left <= warn) out.push({ level: 'warn', section, text: `${what} ${verb} in ${left} day${left === 1 ? '' : 's'} (${date}).` });
  };
  const cert = c.certification;
  const s = 'certification' as const;
  dated(s, 'Next MCS assessment', cert.nextAssessment, 'is due');
  dated(s, 'MCS annual declaration', cert.annualDeclarationDue, 'is due');
  dated(s, 'Consumer code membership', cert.consumerCodeRenewal);
  dated(s, 'Competent person scheme registration', cert.competentPersonRenewal);
  dated(s, 'Public liability insurance', cert.publicLiabilityExpiry);
  dated(s, 'Employer\'s liability insurance', cert.employersLiabilityExpiry);
  const need: [keyof Certification, string][] = [
    ['mcsNumber', 'MCS certificate number'], ['certificationBody', 'certification body'], ['licensee', 'Licensee'],
    ['mainContact', 'Main Contact'], ['supervisorPv', 'technical supervisor for solar PV'], ['supervisorBattery', 'technical supervisor for batteries'],
    ['competentPersonScheme', 'competent person scheme (Part P)'], ['publicLiabilityExpiry', 'public liability insurance expiry'],
  ];
  if (cert.scheme === 'redeveloped') need.push(['installerAgreementSigned', 'date the MCS Installer Agreement was signed'], ['financialProtectionProvider', 'financial protection provider'], ['operatingScenario', 'operating scenario']);
  else need.push(['consumerCode', 'consumer code membership']);
  for (const [k, label] of need) if (!String(cert[k] ?? '').trim()) out.push({ level: 'warn', section: s, text: `Not recorded: ${label}.` });

  for (const m of c.staff) dated('staff', `${m.name || 'A team member'}'s qualification (${m.qualifications || 'unnamed'})`, m.expires);
  if (!c.staff.length) out.push({ level: 'warn', section: 'staff', text: 'The training register is empty.' });
  for (const i of c.instruments) dated('instruments', `Calibration of ${i.name || 'an instrument'}${i.serial ? ` (${i.serial})` : ''}`, i.due, 'is due');
  if (!c.instruments.length) out.push({ level: 'warn', section: 'instruments', text: 'No test instruments on the calibration register.' });
  for (const d of c.documents) dated('documents', `Review of "${d.title}"`, d.nextReview, 'is due');
  const unwritten = c.documents.filter((d) => !d.version.trim());
  if (unwritten.length === 1) out.push({ level: 'warn', section: 'documents', text: `"${unwritten[0].title}" has no version recorded (is it written?).` });
  else if (unwritten.length) out.push({ level: 'warn', section: 'documents', text: `${unwritten.length} procedures have no version recorded (are they written?): ${unwritten.map((d) => d.title).join('; ')}.` });
  for (const sc of c.subcontractors) dated('subcontractors', `${sc.name || 'A subcontractor'}'s insurance`, sc.insuranceExpiry);

  for (const x of c.complaints) {
    if (x.closed) {
      if (!x.rootCause.trim() || !x.prevention.trim()) out.push({ level: 'warn', section: 'complaints', text: `Closed complaint from ${x.received || 'unknown date'} has no root cause or preventive action recorded.` });
      continue;
    }
    const age = isDate(x.received) ? daysBetween(x.received, on) : 0;
    // RECC: customers can go to ADR after 8 weeks without a final answer
    out.push({ level: age > 56 ? 'bad' : 'warn', section: 'complaints', text: `Open complaint${x.customer ? ` (${x.customer})` : ''} received ${x.received || '?'}${age ? `, ${age} days ago` : ''}.` });
  }
  for (const n of c.nonConformities) {
    if (n.closed) continue;
    const overdue = isDate(n.due) && n.due < on;
    out.push({ level: overdue ? 'bad' : 'warn', section: 'nonConformities', text: `Open non-conformity: ${n.description || '(no description)'}${n.due ? `, due ${n.due}` : ''}.` });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Readiness across all jobs
// ---------------------------------------------------------------------------------------------

export interface Readiness {
  open: number;
  auditReady: number;
  overdue: number;
  redFlags: number;
  missingEvidence: number;
  upcoming: { projectId: string; title: string; deadline: Deadline }[];
}

export function readiness(projects: Project[], rules: ComplianceRules, on = today()): Readiness {
  const r: Readiness = { open: 0, auditReady: 0, overdue: 0, redFlags: 0, missingEvidence: 0, upcoming: [] };
  for (const p of projects) {
    const st = projectStatus(p, rules, on);
    if (!p.closedAt) r.open++;
    if (st.auditReady) r.auditReady++;
    r.overdue += st.deadlines.filter((d) => d.state === 'overdue').length;
    r.redFlags += st.flags.filter((f) => f.level === 'bad').length;
    r.missingEvidence += st.missingEvidence.length;
    for (const d of st.deadlines) if (!d.done) r.upcoming.push({ projectId: p.id, title: p.facts.title || p.facts.address || p.facts.client, deadline: d });
  }
  r.upcoming.sort((a, b) => a.deadline.due.localeCompare(b.deadline.due));
  return r;
}
