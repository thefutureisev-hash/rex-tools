import { describe, expect, it } from 'vitest';
import { computeMonday, londonDay, MONDAY_BOARDS as B, type MondayItem, type Seen } from '../server/monday';

const item = (id: string, created: string, cols: Record<string, string | null>, group?: string, name = `Item ${id}`): MondayItem => ({
  id, name, created_at: created, group: group ? { id: group, title: group } : null,
  column_values: Object.entries(cols).map(([k, text]) => ({ id: k, text })),
});
const P = B.prospecting;
const L = B.leads.cols;
const E = B.enquiryCols;

const boards = (extra: { leads?: MondayItem[]; enquiries?: MondayItem[]; prospecting?: MondayItem[] } = {}) => ({
  prospecting: { id: P.id, items: [
    item('p1', '2026-11-16T05:51:54Z', { [P.cols.outreachStatus]: null }, P.groups.actionable, 'Selsdon Building Contractors'),
    item('p2', '2026-11-16T05:51:54Z', {}, P.groups.coverage, 'COVERAGE REGISTER – South Croydon'), // not a prospect
    item('p3', '2026-11-13T05:49:55Z', { [P.cols.outreachStatus]: 'In Sequence', [P.cols.lastOutreach]: '2026-11-20' }, P.groups.actioned),
    ...(extra.prospecting ?? []),
  ] },
  leads: { id: B.leads.id, items: [
    // Real shape: an email sent at 13:02 UTC on 30 Oct, recorded in Outreach Control
    item('l1', '2026-10-29T13:39:48Z', {
      [L.dateAdded]: '2026-10-29 13:39', [L.lastContacted]: '2026-10-30 13:02', [L.sequenceState]: 'Awaiting approval', [L.status]: 'Cold Lead',
      [L.control]: JSON.stringify({ sent: [{ step: 1, sent_at: '2026-10-30T13:02:55Z' }], intent: null }), [L.followUpBy]: '2026-11-30',
    }),
    item('l2', '2026-10-30T13:00:34Z', { [L.dateAdded]: '2026-10-30 13:00', [L.sequenceState]: 'Awaiting approval', [L.status]: 'Unqualified Lead', [L.control]: 'not json', [L.followUpBy]: '2026-11-01' }),
    ...(extra.leads ?? []),
  ] },
  enquiries: [{ id: B.enquiries[0].id, name: 'Commercial', items: [
    item('e1', '2026-11-20T09:00:00Z', { [E.received]: '2026-11-19', [E.source]: 'Cold Outreach', [E.status]: 'Quotation Sent', [E.inspection]: '2026-11-24', [E.quoteSent]: '2026-11-26', [E.followUp]: '2026-12-01' }),
    item('e2', '2026-11-21T09:00:00Z', { [E.source]: 'Web', [E.status]: 'Won', [E.decision]: '2026-11-28' }),
    item('e3', '2026-12-02T08:00:00Z', { [E.received]: '2026-12-02', [E.status]: 'New Enquiry', [E.inspection]: '2026-12-09' }), // visit not happened yet
    ...(extra.enquiries ?? []),
  ] }],
});

describe('monday.com numbers', () => {
  it('reads dates as London calendar days', () => {
    expect(londonDay('2026-06-30T23:30:00Z')).toBe('2026-07-01'); // BST
    expect(londonDay('2026-12-01 23:30')).toBe('2026-12-01'); // GMT
    expect(londonDay('2026-11-19')).toBe('2026-11-19');
    expect(londonDay(null)).toBeNull();
  });

  it('counts dated events, including the past', () => {
    const seen: Seen = {};
    const { days } = computeMonday(boards(), seen, '2026-12-02');
    expect(days['2026-11-16']).toEqual({ prospects_found: 1 }); // coverage log not counted
    expect(days['2026-10-30']).toEqual({ emails_sent: 1, contacted: 1, leads_added: 1 });
    expect(days['2026-11-19']).toEqual({ enquiries: 1, outreach_enquiries: 1 });
    expect(days['2026-11-26']).toEqual({ quotes_sent: 1 });
    expect(days['2026-11-28']).toEqual({ deals_won: 1 }); // won, on its decision date
    expect(days['2026-12-09']).toBeUndefined(); // future site visit
    // e2 has no Date Received: its creation day is used
    expect(days['2026-11-21']).toEqual({ enquiries: 1 });
  });

  it('dates undated changes from the first sync that sees them, after a baseline', () => {
    const seen: Seen = {};
    const first = computeMonday(boards(), seen, '2026-12-01');
    // p3 was already enrolled at the first sync: the starting point, not counted
    expect(Object.values(first.days).some((d) => d.enrolled)).toBe(false);
    expect(seen['p:p3:enrolled']).toBe('baseline');

    const replied = item('l3', '2026-11-01T10:00:00Z', { [L.sequenceState]: 'Replied', [L.dateAdded]: '2026-11-01' });
    const second = computeMonday(boards({ leads: [replied] }), seen, '2026-12-02');
    expect(second.days['2026-12-02']).toMatchObject({ enrolled: 1, replies: 1 });
    // Seen again the next day: still counted on the 2nd, not again on the 3rd
    const third = computeMonday(boards({ leads: [replied] }), seen, '2026-12-03');
    expect(third.days['2026-12-02']).toMatchObject({ enrolled: 1, replies: 1 });
    expect(third.days['2026-12-03']).toBeUndefined();
  });

  it("lists what's waiting", () => {
    const { pipeline } = computeMonday(boards(), {}, '2026-12-02');
    const by = Object.fromEntries(pipeline.map((p) => [p.key, p]));
    expect(by.actionable).toMatchObject({ count: 1, names: ['Selsdon Building Contractors'] });
    expect(by.approval.count).toBe(2);
    expect(by.followup.count).toBe(1); // l1 is due; l2 is unqualified
    expect(by[`qualify-${B.enquiries[0].id}`].count).toBe(1);
    expect(by[`chase-${B.enquiries[0].id}`].count).toBe(1);
  });
});
