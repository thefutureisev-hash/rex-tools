/**
 * The Projects app: one short line per job, from first enquiry to handover. Monday.com stays the
 * master record for stage, value and dates; this app keeps what Monday doesn't: agents' reviews, and
 * enquiries that aren't on Monday yet.
 */

/** Where a job is: being sold, being delivered, waiting, or finished with */
export type Phase = 'enquiry' | 'project' | 'paused' | 'closed';
export type Recommendation = 'bid' | 'budget' | 'decline' | 'need-info';
export const RECOMMENDATION_LABEL: Record<Recommendation, string> = {
  bid: 'Bid', budget: 'Budget figure', decline: 'Decline', 'need-info': 'Need information',
};

export const CRITERIA = ['clientFit', 'margin', 'winChance', 'cashTerms', 'capacity'] as const;
export type Criterion = typeof CRITERIA[number];
export const CRITERION_LABEL: Record<Criterion, string> = {
  clientFit: 'Client fit', margin: 'Margin', winChance: 'Chance of winning', cashTerms: 'Cash terms', capacity: 'Capacity',
};

/** One finding, with where it came from (document and page, or the email) */
export interface Finding { text: string; source?: string }

export interface Review {
  id: string;
  at: string;
  /** Who saved it, e.g. "Claude for Jo" */
  by: string;
  recommendation: Recommendation;
  /** Out of 100; empty when a hard stop decided it */
  score?: number;
  scores?: Partial<Record<Criterion, { score: number; reason: string }>>;
  summary: string;
  scope: Finding[];
  quantities: Finding[];
  gaps: Finding[];
  risks: Finding[];
  keyDates: Finding[];
  questions: string[];
  notRead: string[];
  assumptions: string[];
  reply?: { to?: string; subject?: string; text: string; savedInDrafts: boolean };
}

/** What this app stores about a job: always for an enquiry not on Monday, otherwise once it has a review */
export interface Entry {
  id: string;
  createdAt: string;
  createdBy: string;
  title: string;
  client: string;
  address: string;
  type: string;
  received?: string;
  deadline?: string;
  /** The email it came from, so the same enquiry isn't added twice */
  sourceRef?: string;
  mondayItemId?: string;
  reviews: Review[];
}

/** One item read from a Monday board */
export interface MondayRecord {
  id: string;
  board: 'commercial' | 'residential' | 'live';
  name: string;
  url: string;
  createdAt: string;
  updatedAt: string;
  group: string;
  status: string;
  type: string;
  address: string;
  value: number | null;
  /** True when the value is an estimate rather than a quote */
  estimated?: boolean;
  received?: string;
  followUp?: string;
  /** Live projects */
  health?: string;
  nextAction?: string;
  installDate?: string;
  blocker?: string;
  enquiryIds?: string[];
}

/** One line in the app's lists */
export interface ProjectSummary {
  id: string;
  /** Every Monday item that is this job (its enquiry, then its live project) */
  mondayIds: string[];
  phase: Phase;
  title: string;
  client: string;
  address: string;
  market: 'Commercial' | 'Residential' | '';
  type: string;
  stage: string;
  value: number | null;
  estimated: boolean;
  received?: string;
  deadline?: string;
  /** What happens next, in a few words */
  next: string;
  health?: string;
  blocker?: string;
  mondayUrl?: string;
  updatedAt: string;
  review?: Pick<Review, 'id' | 'at' | 'recommendation' | 'score'> & { replyInDrafts: boolean };
  reviewCount: number;
}
export interface ProjectDetail extends ProjectSummary { reviews: Review[] }

export interface MondayState { configured: boolean; syncedAt: string | null; error: string | null }

export function phaseOf(r: MondayRecord): Phase {
  const s = r.status || r.group;
  if (r.board === 'live') {
    if (/^completed/i.test(s) || /^archive/i.test(r.group)) return 'closed';
    return 'project';
  }
  if (/^(lost|unqualified|complete)/i.test(s)) return 'closed';
  if (/^paused/i.test(s)) return 'paused';
  if (/^won/i.test(s)) return 'project';
  return 'enquiry';
}

/** "Newly Won / Awaiting Deposit - Project has been won but…" → the part before the explanation */
export const shortGroup = (g: string) => g.split(' - ')[0].trim();
const day = (d: string) => { const [y, m, n] = d.split('-'); return `${n}/${m}/${y}`; };

function nextFor(r: MondayRecord): string {
  if (r.nextAction) return r.nextAction;
  if (r.installDate) return `Installation ${day(r.installDate)}`;
  if (r.followUp) return `Follow up ${day(r.followUp)}`;
  return '';
}

const newestFirst = (a: Review, b: Review) => b.at.localeCompare(a.at);

/**
 * Joins the Monday boards and this app's own entries into one list. A live project and the enquiry it
 * is linked to are one job, keyed by the enquiry so its address here never changes when it is won.
 */
export function buildProjects(monday: MondayRecord[], entries: Entry[]): ProjectDetail[] {
  const enquiries = new Map(monday.filter((r) => r.board !== 'live').map((r) => [r.id, r]));
  const taken = new Set<string>();
  const jobs: { main: MondayRecord; enquiry?: MondayRecord }[] = [];
  for (const live of monday.filter((r) => r.board === 'live')) {
    // A second live project for the same enquiry stays a job of its own
    const enquiry = (live.enquiryIds ?? []).filter((id) => !taken.has(id)).map((id) => enquiries.get(id)).find(Boolean);
    if (enquiry) taken.add(enquiry.id);
    jobs.push({ main: live, enquiry });
  }
  for (const e of enquiries.values()) if (!taken.has(e.id)) jobs.push({ main: e, enquiry: e });

  const used = new Set<Entry>();
  const out = jobs.map(({ main, enquiry }): ProjectDetail => {
    const mondayIds = [...new Set([enquiry?.id, main.id].filter((x): x is string => !!x))];
    const mine = entries.filter((e) => e.mondayItemId && mondayIds.includes(e.mondayItemId));
    mine.forEach((e) => used.add(e));
    const reviews = mine.flatMap((e) => e.reviews).sort(newestFirst);
    const board = enquiry?.board ?? main.board;
    const valued = main.value != null ? main : enquiry;
    return {
      ...summarise(reviews),
      id: mondayIds[0], mondayIds, phase: phaseOf(main), title: main.name,
      client: mine.find((e) => e.client)?.client ?? '',
      address: main.address || enquiry?.address || mine.find((e) => e.address)?.address || '',
      market: board === 'commercial' ? 'Commercial' : board === 'residential' ? 'Residential' : /^residential/i.test(main.type) ? 'Residential' : /^commercial/i.test(main.type) ? 'Commercial' : '',
      type: main.type || enquiry?.type || '', stage: main.status || shortGroup(main.group),
      value: valued?.value ?? null, estimated: !!valued?.estimated,
      received: enquiry?.received ?? mine.find((e) => e.received)?.received, deadline: mine.find((e) => e.deadline)?.deadline,
      next: nextFor(main), health: main.health || undefined, blocker: main.blocker || undefined, mondayUrl: main.url, updatedAt: main.updatedAt,
      reviews,
    };
  });
  for (const e of entries) {
    // Linked to an item since deleted from Monday: still shown, so its reviews aren't lost
    if (used.has(e)) continue;
    const reviews = [...e.reviews].sort(newestFirst);
    out.push({
      ...summarise(reviews),
      id: e.id, mondayIds: [], phase: 'enquiry', title: e.title, client: e.client, address: e.address, market: '', type: e.type,
      stage: 'Not on Monday', value: null, estimated: false, received: e.received, deadline: e.deadline, next: '',
      updatedAt: reviews[0]?.at ?? e.createdAt, reviews,
    });
  }
  const date = (p: ProjectDetail) => (p.phase === 'enquiry' ? p.received ?? p.updatedAt : p.updatedAt);
  return out.sort((a, b) => date(b).localeCompare(date(a)));
}

function summarise(reviews: Review[]): Pick<ProjectSummary, 'review' | 'reviewCount'> {
  const r = reviews[0];
  return {
    reviewCount: reviews.length,
    ...(r ? { review: { id: r.id, at: r.at, recommendation: r.recommendation, score: r.score, replyInDrafts: !!r.reply?.savedInDrafts } } : {}),
  };
}
