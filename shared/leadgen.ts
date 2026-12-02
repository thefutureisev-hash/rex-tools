/**
 * Lead generation tracker: daily, weekly and monthly tasks, targets for the
 * numbers that matter (emails sent, replies, meetings…), places to find leads,
 * and ideas to try. Numbers come from the outreach app (pushed to
 * /api/leadgen/ingest) and/or are typed in by hand; the two are kept apart and
 * added together.
 */

export type Cadence = 'daily' | 'weekly' | 'monthly';
export const CADENCES: Cadence[] = ['daily', 'weekly', 'monthly'];
export const CADENCE_LABEL: Record<Cadence, string> = { daily: 'Today', weekly: 'This week', monthly: 'This month' };

export interface Metric {
  /** Short id, also what the outreach app sends (e.g. "emails_sent") */
  id: string;
  name: string;
  targets: Partial<Record<Cadence, number>>;
}

export interface Task {
  id: string;
  title: string;
  /** Recurring every day/week/month, or a one-off with an optional due date */
  cadence: Cadence | 'once';
  due?: string;
  notes?: string;
  /** Period key (see periodKey) → when it was ticked off */
  done: Record<string, string>;
  archived?: boolean;
}

export type PlaceStatus = 'to-try' | 'active' | 'paused' | 'dropped';
export const PLACE_STATUS: Record<PlaceStatus, string> = { 'to-try': 'To try', active: 'Working it', paused: 'Paused', dropped: 'Dropped' };

/** Somewhere leads come from: a directory, LinkedIn group, area, trade body, event… */
export interface Place {
  id: string;
  name: string;
  kind: string;
  url?: string;
  status: PlaceStatus;
  leads: number;
  lastWorked?: string;
  notes?: string;
}

export type IdeaStatus = 'new' | 'testing' | 'working' | 'parked' | 'dropped';
export const IDEA_STATUS: Record<IdeaStatus, string> = { new: 'New', testing: 'Testing', working: 'Working', parked: 'Parked', dropped: "Didn't work" };

export interface Idea {
  id: string;
  title: string;
  detail?: string;
  status: IdeaStatus;
  /** 1 (small) to 3 (big) */
  impact: 1 | 2 | 3;
  createdAt: string;
  /** Progress notes, newest last */
  log: { at: string; text: string }[];
}

export interface LeadGenPlan {
  metrics: Metric[];
  tasks: Task[];
  places: Place[];
  ideas: Idea[];
}

export type LogSource = 'manual' | 'outreach' | 'monday';
export const LOG_SOURCES: LogSource[] = ['manual', 'outreach', 'monday'];
/** date (YYYY-MM-DD) → source → metric id → number */
export interface LeadGenLog {
  days: Record<string, Partial<Record<LogSource, Record<string, number>>>>;
}

export const defaultPlan = (): LeadGenPlan => ({
  metrics: [
    { id: 'prospects_found', name: 'Prospects found (AI research)', targets: { weekly: 15, monthly: 60 } },
    { id: 'enrolled', name: 'Prospects enrolled in outreach', targets: { weekly: 5, monthly: 20 } },
    { id: 'emails_sent', name: 'Emails sent', targets: { weekly: 25, monthly: 100 } },
    { id: 'contacted', name: 'Leads contacted', targets: { daily: 3, weekly: 15, monthly: 60 } },
    { id: 'replies', name: 'Replies', targets: { weekly: 3, monthly: 12 } },
    { id: 'enquiries', name: 'Enquiries received', targets: { monthly: 20 } },
    { id: 'outreach_enquiries', name: 'Enquiries from cold outreach', targets: { monthly: 4 } },
    { id: 'site_visits', name: 'Site visits', targets: { weekly: 2, monthly: 8 } },
    { id: 'quotes_sent', name: 'Quotes sent', targets: { weekly: 2, monthly: 8 } },
    { id: 'deals_won', name: 'Jobs won', targets: { monthly: 3 } },
  ],
  tasks: [
    { id: 't1', title: 'Clear the monday.com to-dos: prospects to review, emails to approve, follow-ups due', cadence: 'daily', done: {} },
    { id: 't2', title: 'Add 20 new prospects to the outreach list', cadence: 'daily', done: {} },
    { id: 't3', title: 'Follow up everyone who replied but hasn\'t booked', cadence: 'weekly', done: {} },
    { id: 't4', title: 'Review numbers against targets and pick one idea to test', cadence: 'weekly', done: {} },
    { id: 't5', title: 'Review which places brought leads; drop the dead ones', cadence: 'monthly', done: {} },
  ],
  places: [],
  ideas: [],
});

// ---------- dates and periods (all local calendar dates, YYYY-MM-DD) ----------

const pad = (n: number) => String(n).padStart(2, '0');
export const dayKey = (d: Date = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const parseDay = (s: string) => {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
};
export const addDays = (s: string, n: number) => {
  const d = parseDay(s);
  d.setDate(d.getDate() + n);
  return dayKey(d);
};
export const isDay = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && dayKey(parseDay(s)) === s;

/** First and last day of the day/week (Monday to Sunday)/month that holds `day` */
export function periodRange(cadence: Cadence, day: string): [string, string] {
  if (cadence === 'daily') return [day, day];
  const d = parseDay(day);
  if (cadence === 'weekly') {
    const start = addDays(day, -((d.getDay() + 6) % 7));
    return [start, addDays(start, 6)];
  }
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0);
  return [`${day.slice(0, 7)}-01`, dayKey(last)];
}

/** Key a recurring task's tick is stored under: the day, "W" + the week's Monday, or the month */
export function periodKey(cadence: Cadence | 'once', day: string): string {
  if (cadence === 'once') return 'once';
  if (cadence === 'daily') return day;
  if (cadence === 'weekly') return `W${periodRange('weekly', day)[0]}`;
  return day.slice(0, 7);
}

export const isDone = (t: Task, day: string) => !!t.done[periodKey(t.cadence, day)];

/** How far through the period we are (0–1), counting today as done */
export function periodElapsed(cadence: Cadence, day: string): number {
  const [a, b] = periodRange(cadence, day);
  const len = Math.round((parseDay(b).getTime() - parseDay(a).getTime()) / 86_400_000) + 1;
  const gone = Math.round((parseDay(day).getTime() - parseDay(a).getTime()) / 86_400_000) + 1;
  return gone / len;
}

// ---------- numbers ----------

/** One metric's value on a day: manual + outreach */
export function dayValue(log: LeadGenLog, metric: string, day: string, source?: LogSource): number {
  const d = log.days[day];
  if (!d) return 0;
  if (source) return d[source]?.[metric] ?? 0;
  return LOG_SOURCES.reduce((sum, s) => sum + (d[s]?.[metric] ?? 0), 0);
}

export function rangeTotal(log: LeadGenLog, metric: string, from: string, to: string): number {
  let sum = 0;
  for (const [day, d] of Object.entries(log.days)) {
    if (day < from || day > to) continue;
    sum += LOG_SOURCES.reduce((n, s) => n + (d[s]?.[metric] ?? 0), 0);
  }
  return sum;
}

export interface Progress {
  metric: Metric;
  cadence: Cadence;
  actual: number;
  target: number;
  /** actual / target */
  ratio: number;
  /** Where we should be by now, pro rata through the period */
  expected: number;
  /** 'hit' target met; 'on-track' at or above pro-rata pace; 'behind' otherwise */
  state: 'hit' | 'on-track' | 'behind';
}

export function progress(plan: LeadGenPlan, log: LeadGenLog, cadence: Cadence, day: string): Progress[] {
  const [from, to] = periodRange(cadence, day);
  const elapsed = periodElapsed(cadence, day);
  return plan.metrics.filter((m) => (m.targets[cadence] ?? 0) > 0).map((metric) => {
    const target = metric.targets[cadence]!;
    const actual = rangeTotal(log, metric.id, from, to);
    const expected = target * elapsed;
    return {
      metric, cadence, actual, target, ratio: actual / target, expected,
      state: actual >= target ? 'hit' : actual >= expected - 1e-9 ? 'on-track' : 'behind',
    };
  });
}

/** Conversion between two metrics over a range, e.g. replies ÷ emails sent */
export function rate(log: LeadGenLog, num: string, den: string, from: string, to: string): number | null {
  const d = rangeTotal(log, den, from, to);
  return d > 0 ? rangeTotal(log, num, from, to) / d : null;
}

// ---------- tidying input from the browser or the outreach app ----------

export const metricId = (s: string) => String(s).trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
export const prettyName = (id: string) => id.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

/** Numbers from the outreach app: { metric: count }, ignoring anything that isn't a sensible count */
export function cleanCounts(v: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const [k, n] of Object.entries(v as Record<string, unknown>)) {
    const id = metricId(k);
    const num = typeof n === 'string' ? Number(n) : n;
    if (id && typeof num === 'number' && Number.isFinite(num) && num >= 0 && num < 1e7) out[id] = Math.round(num * 100) / 100;
  }
  return out;
}
