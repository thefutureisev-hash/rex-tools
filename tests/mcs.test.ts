import { describe, expect, it } from 'vitest';
import {
  applicableItems, blankCompany, companyAlerts, DEFAULT_RULES, dnoRoute, newProject, projectStatus, readiness,
  type Project, type ProjectFacts,
} from '../shared/mcs';

let n = 0;
const id = () => `id-${++n}`;
const job = (facts: Partial<ProjectFacts> = {}): Project => newProject('job-1', 'Tester', { inverterKw: 3.6, ...facts }, '2026-11-01T09:00:00Z');
const ids = (p: Project) => applicableItems(p.facts).map((d) => d.id);
/** Tick every item with the evidence it needs */
function completeAll(p: Project) {
  for (const d of applicableItems(p.facts)) {
    p.items[d.id] = { status: 'done', note: 'done', by: 'Tester', at: '2026-11-02T00:00:00Z' };
    if (d.evidence === 'file') p.files.push({ id: id(), ref: d.id, name: 'x.pdf', mime: 'application/pdf', bytes: 1, at: '', by: 'Tester' });
  }
  return p;
}

describe('which checks a job gets', () => {
  it('gives battery checks only to jobs with a battery', () => {
    expect(ids(job())).not.toContain('battery-location');
    const b = job({ tech: ['pv', 'battery'], batteryLocation: 'garage' });
    expect(ids(b)).toEqual(expect.arrayContaining(['battery-location', 'battery-design', 'battery-commissioning', 'fire-detection']));
    expect(ids(job({ tech: ['pv', 'battery'], batteryLocation: 'outside' }))).not.toContain('fire-detection');
  });

  it('leaves PV-only checks off a battery-only retrofit', () => {
    const b = job({ tech: ['battery'] });
    expect(ids(b)).not.toContain('performance-estimate');
    expect(ids(b)).not.toContain('pv-tests');
    expect(ids(b)).toContain('eic');
  });

  it('leaves consumer protection items off business customers', () => {
    expect(ids(job())).toContain('deposit-protected');
    expect(ids(job({ customer: 'commercial' }))).not.toContain('deposit-protected');
  });

  it('works out G98 or G99 from the inverter size per phase', () => {
    expect(dnoRoute(job({ inverterKw: 3.68 }).facts)).toBe('G98');
    expect(dnoRoute(job({ inverterKw: 5 }).facts)).toBe('G99');
    expect(dnoRoute(job({ inverterKw: 10, phase: 3 }).facts)).toBe('G98');
    expect(dnoRoute(job({ inverterKw: 12, phase: 3 }).facts)).toBe('G99');
    expect(dnoRoute(job({ inverterKw: 5, dnoRoute: 'G98' }).facts)).toBe('G98');
    expect(dnoRoute(job({ inverterKw: undefined }).facts)).toBe('unknown');
    expect(ids(job({ inverterKw: 5 }))).toEqual(expect.arrayContaining(['g99-application', 'g99-approved', 'dno-g99']));
    expect(ids(job({ inverterKw: 5 }))).not.toContain('dno-g98');
    expect(ids(job())).toContain('dno-g98');
  });
});

describe('deadlines', () => {
  it('counts MCS, DNO and Building Regulations deadlines from commissioning', () => {
    const p = job();
    p.facts.dates.commissioned = '2026-11-10';
    const st = projectStatus(p, DEFAULT_RULES, '2026-11-15');
    const due = Object.fromEntries(st.deadlines.map((d) => [d.itemId, d]));
    expect(due['mcs-certificate'].due).toBe('2026-11-20');
    expect(due['mcs-certificate'].daysLeft).toBe(5);
    expect(due['dno-g98'].due).toBe('2026-12-08');
    expect(due['building-regs'].due).toBe('2026-12-10');
  });

  it('flags an overdue MCS registration in red, and clears it once done', () => {
    const p = job();
    p.facts.dates.commissioned = '2026-11-01';
    const st = projectStatus(p, DEFAULT_RULES, '2026-11-20');
    expect(st.deadlines.find((d) => d.itemId === 'mcs-certificate')!.state).toBe('overdue');
    expect(st.flags.some((f) => f.level === 'bad' && f.itemId === 'mcs-certificate')).toBe(true);
    p.items['mcs-certificate'] = { status: 'done', note: 'MCS-123' };
    p.files.push({ id: id(), ref: 'mcs-certificate', name: 'cert.pdf', mime: 'application/pdf', bytes: 1, at: '', by: '' });
    expect(projectStatus(p, DEFAULT_RULES, '2026-11-20').flags.some((f) => f.itemId === 'mcs-certificate')).toBe(false);
  });

  it('uses the time limits from the company records', () => {
    const p = job();
    p.facts.dates.commissioned = '2026-11-01';
    const st = projectStatus(p, { ...DEFAULT_RULES, mcsRegistrationDays: 30 }, '2026-11-20');
    expect(st.deadlines.find((d) => d.itemId === 'mcs-certificate')!.due).toBe('2026-12-01');
  });
});

describe('red flags', () => {
  it('flags installing a G99 system before approval', () => {
    const p = job({ inverterKw: 6 });
    p.facts.dates.installStart = '2026-11-20';
    expect(projectStatus(p, DEFAULT_RULES, '2026-11-21').flags.some((f) => f.itemId === 'g99-approved' && f.level === 'bad')).toBe(true);
  });

  it('flags starting inside the cancellation period without a written request', () => {
    const p = job();
    p.facts.dates.contractSigned = '2026-11-01';
    p.facts.dates.installStart = '2026-11-08';
    const flag = () => projectStatus(p, DEFAULT_RULES, '2026-11-09').flags.find((f) => f.itemId === 'early-start' && f.level === 'bad');
    expect(flag()?.level).toBe('bad');
    p.items['early-start'] = { status: 'done' };
    expect(flag()).toBeUndefined();
    p.facts.dates.installStart = '2026-11-15'; // after 14 days: fine
    delete p.items['early-start'];
    expect(flag()).toBeUndefined();
  });

  it('flags a battery planned for a loft', () => {
    const p = job({ tech: ['pv', 'battery'], batteryLocation: 'loft' });
    expect(projectStatus(p).flags.some((f) => f.itemId === 'battery-location' && f.level === 'bad')).toBe(true);
  });

  it('treats a tick without its evidence as missing', () => {
    const p = job();
    p.items['site-survey'] = { status: 'done' };
    p.items['planning'] = { status: 'na', note: '' };
    const st = projectStatus(p);
    expect(st.missingEvidence).toEqual(expect.arrayContaining(['site-survey', 'planning']));
  });
});

describe('a complete file', () => {
  it('is audit-ready only when every item is done with evidence and nothing is red', () => {
    const p = completeAll(job({ tech: ['pv', 'battery'], batteryLocation: 'garage', inverterKw: 5 }));
    p.facts.dates = { contractSigned: '2026-11-01', installStart: '2026-11-20', commissioned: '2026-11-21', handover: '2026-11-21' };
    const st = projectStatus(p, DEFAULT_RULES, '2026-12-01');
    expect(st.flags).toEqual([]);
    expect(st.auditReady).toBe(true);
    expect(st.stage).toBe('close');
    expect(st.done).toBe(st.total);

    p.files = p.files.filter((f) => f.ref !== 'eic');
    expect(projectStatus(p, DEFAULT_RULES, '2026-12-01').auditReady).toBe(false);
  });

  it('shows the first stage with open items as the current stage', () => {
    const p = job();
    expect(projectStatus(p).stage).toBe('presale');
    for (const d of applicableItems(p.facts).filter((x) => x.stage === 'presale')) p.items[d.id] = { status: 'na', note: 'n/a' };
    expect(projectStatus(p).stage).toBe('survey');
  });

  it('adds up readiness across jobs', () => {
    const a = job();
    a.facts.dates.commissioned = '2026-11-01';
    const b = completeAll(job());
    b.facts.dates.commissioned = '2026-11-01';
    const r = readiness([a, b], DEFAULT_RULES, '2026-11-20');
    expect(r.auditReady).toBe(1);
    expect(r.overdue).toBe(1);
    expect(r.upcoming[0].deadline.itemId).toBe('mcs-certificate');
  });
});

describe('company records', () => {
  it('starts with the procedures an assessor expects, and lists what is missing', () => {
    const c = blankCompany(id);
    expect(c.documents.map((d) => d.title)).toContain('Complaints procedure');
    const alerts = companyAlerts(c, '2026-12-01');
    expect(alerts.some((a) => a.text.includes('MCS certificate number'))).toBe(true);
    expect(alerts.some((a) => a.section === 'staff')).toBe(true);
    expect(alerts.some((a) => a.section === 'instruments')).toBe(true);
  });

  it('warns before calibration and qualifications run out, and goes red once they have', () => {
    const c = blankCompany(id);
    c.instruments.push({ id: id(), name: 'MFT', serial: 'A1', calibrated: '2025-12-01', due: '2026-12-20', notes: '' });
    c.staff.push({ id: id(), name: 'Sam', role: 'Installer', started: '2024-01-01', employment: 'employee', tech: 'PV', qualifications: 'Battery storage', expires: '2026-11-30', notes: '' });
    const alerts = companyAlerts(c, '2026-12-01');
    expect(alerts.find((a) => a.section === 'instruments')).toMatchObject({ level: 'warn' });
    expect(alerts.find((a) => a.section === 'staff')).toMatchObject({ level: 'bad' });
  });

  it('keeps complaints on the list until closed with a root cause and prevention', () => {
    const c = blankCompany(id);
    const complaint = { id: id(), received: '2026-09-01', project: '', customer: 'A', nature: 'Leak', justified: 'yes' as const, rootCause: '', action: '', prevention: '', closed: '', escalated: '' };
    c.complaints.push(complaint);
    expect(companyAlerts(c, '2026-12-01').find((a) => a.section === 'complaints')!.level).toBe('bad'); // over 8 weeks
    complaint.closed = '2026-12-01';
    expect(companyAlerts(c, '2026-12-01').find((a) => a.section === 'complaints')!.text).toMatch(/root cause/);
    complaint.rootCause = 'Flashing'; complaint.prevention = 'Photo check of flashings';
    expect(companyAlerts(c, '2026-12-01').some((a) => a.section === 'complaints')).toBe(false);
  });
});
