import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  cleanCounts, defaultPlan, isDone, periodKey, periodRange, progress, rangeTotal, rate, type LeadGenLog, type Task,
} from '../shared/leadgen';

describe('periods', () => {
  it('weeks run Monday to Sunday, months to the last day', () => {
    expect(periodRange('weekly', '2026-12-02')).toEqual(['2026-11-30', '2026-12-06']); // a Wednesday
    expect(periodRange('weekly', '2026-12-06')).toEqual(['2026-11-30', '2026-12-06']); // Sunday
    expect(periodRange('monthly', '2027-02-10')).toEqual(['2027-02-01', '2027-02-28']);
    expect(periodKey('weekly', '2026-12-04')).toBe('W2026-11-30');
    expect(periodKey('monthly', '2026-12-04')).toBe('2026-12');
  });

  it('a weekly task ticked on Monday stays done all week, not the next', () => {
    const t: Task = { id: 'a', title: 'x', cadence: 'weekly', done: { [periodKey('weekly', '2026-11-30')]: 'now' } };
    expect(isDone(t, '2026-12-06')).toBe(true);
    expect(isDone(t, '2026-12-07')).toBe(false);
  });
});

describe('numbers and targets', () => {
  const log: LeadGenLog = { days: {
    '2026-11-30': { outreach: { emails_sent: 60, replies: 3 } },
    '2026-12-01': { outreach: { emails_sent: 40 }, manual: { replies: 2, calls_booked: 1 } },
    '2026-11-29': { outreach: { emails_sent: 999 } }, // previous week
  } };

  it('adds manual and outreach numbers across the period', () => {
    expect(rangeTotal(log, 'emails_sent', '2026-11-30', '2026-12-06')).toBe(100);
    expect(rangeTotal(log, 'replies', '2026-11-30', '2026-12-06')).toBe(5);
    expect(rate(log, 'replies', 'emails_sent', '2026-11-30', '2026-12-06')).toBe(0.05);
    expect(rate(log, 'replies', 'nothing', '2026-11-30', '2026-12-06')).toBeNull();
  });

  it('judges progress against the pro-rata pace', () => {
    const plan = defaultPlan();
    const week = progress(plan, log, 'weekly', '2026-12-02'); // 3/7 of the week gone
    const sent = week.find((p) => p.metric.id === 'emails_sent')!;
    expect(sent.actual).toBe(100);
    expect(sent.state).toBe('hit'); // weekly target 25
    expect(week.find((p) => p.metric.id === 'replies')!.state).toBe('hit'); // 5 vs 3
    expect(week.find((p) => p.metric.id === 'site_visits')!.state).toBe('behind'); // 0 vs 2 × 3/7
    plan.metrics.find((m) => m.id === 'emails_sent')!.targets.weekly = 250;
    expect(progress(plan, log, 'weekly', '2026-12-02').find((p) => p.metric.id === 'emails_sent')!.state).toBe('behind'); // pace ≈ 107
    expect(progress(plan, log, 'daily', '2026-12-02').map((p) => p.metric.id)).toEqual(['contacted']);
  });

  it('tidies counts sent by the outreach app', () => {
    expect(cleanCounts({ 'Emails Sent': '12', replies: -1, x: 'abc', meetings: 2 })).toEqual({ emails_sent: 12, meetings: 2 });
    expect(cleanCounts([1, 2])).toEqual({});
  });
});

describe('outreach app connection', () => {
  let lg: typeof import('../server/leadgen');
  beforeAll(async () => {
    process.env.PRICE_DATA_DIR = await mkdtemp(path.join(tmpdir(), 'rex-leadgen-'));
    lg = await import('../server/leadgen');
  });
  const call = async (fn: (req: never, res: never) => Promise<void>, req: object) => {
    const out: { status: number; body: any } = { status: 200, body: null };
    const res = { status: (s: number) => { out.status = s; return res; }, json: (b: unknown) => { out.body = b; return res; } };
    await fn(req as never, res as never);
    return out;
  };
  const user = { id: 'user-1', email: 'a@b.c', name: 'A', role: 'admin' };

  it('takes numbers with a valid key, and refuses without one', async () => {
    const { token } = (await call(lg.createToken, { user })).body;
    expect(token).toMatch(/^rexlg_/);
    expect((await call(lg.ingest, { headers: { authorization: 'Bearer nope' }, body: {} })).status).toBe(401);

    const ok = await call(lg.ingest, { headers: { authorization: `Bearer ${token}` }, body: { date: '2026-12-01', metrics: { emails_sent: 30, linkedin_invites: 5 } } });
    expect(ok.body).toEqual({ ok: true, days: 1, newMetrics: ['linkedin_invites'] });
    // Running totals replace; "add" adds
    await call(lg.ingest, { headers: { authorization: `Bearer ${token}` }, body: { date: '2026-12-01', metrics: { emails_sent: 45 } } });
    await call(lg.ingest, { headers: { authorization: `Bearer ${token}` }, body: { mode: 'add', days: [{ date: '2026-12-01', metrics: { emails_sent: 5 } }] } });
    const log = await lg.loadLog('user-1');
    expect(log.days['2026-12-01'].outreach).toEqual({ emails_sent: 50, linkedin_invites: 5 });
    expect((await lg.loadPlan('user-1')).metrics.at(-1)).toEqual({ id: 'linkedin_invites', name: 'Linkedin invites', targets: {} });

    expect((await call(lg.ingest, { headers: { authorization: `Bearer ${token}` }, body: { date: '2026-13-40', metrics: { a: 1 } } })).status).toBe(400);

    // Hand-typed numbers sit alongside without touching the outreach ones
    await call(lg.saveDay, { user, params: { date: '2026-12-01' }, body: { values: { replies: 2 } } });
    expect((await lg.loadLog('user-1')).days['2026-12-01']).toEqual({ outreach: { emails_sent: 50, linkedin_invites: 5 }, manual: { replies: 2 } });

    await call(lg.deleteToken, { user });
    expect((await call(lg.ingest, { headers: { authorization: `Bearer ${token}` }, body: { metrics: { a: 1 } } })).status).toBe(401);
  });
});
