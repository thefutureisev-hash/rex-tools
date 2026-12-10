import { useEffect, useState } from 'react';
import { uid } from '../../api';
import { companyAlerts, DEFAULT_RULES, type Certification, type CompanyRecords, type CompanySection, type ComplianceRules } from '../../../shared/mcs';
import { companyFileUrl, deleteCompanyFile, getCompany, saveCompanySection, uploadCompanyFile } from '../../complianceApi';
import { ConfirmButton } from '../ConfirmButton';

type Field = { key: string; label: string; type?: 'text' | 'date' | 'long' | 'select'; options?: [string, string][]; wide?: boolean };
type RowSection = Exclude<CompanySection, 'certification' | 'rules'>;

const SECTIONS: { id: RowSection; title: string; intro: string; noun: string; fields: Field[] }[] = [
  {
    id: 'staff', title: 'Training and competence register', noun: 'person',
    intro: 'Everyone who surveys, designs, installs or supervises, employees and subcontractors alike: start date, qualifications (e.g. solar PV, battery storage, 18th Edition, inspection & testing) and when they expire. Attach the certificates.',
    fields: [
      { key: 'name', label: 'Name' }, { key: 'role', label: 'Role' },
      { key: 'employment', label: 'Employment', type: 'select', options: [['employee', 'Employee'], ['subcontractor', 'Subcontractor']] },
      { key: 'started', label: 'Started', type: 'date' }, { key: 'tech', label: 'Works on (PV, battery…)' },
      { key: 'expires', label: 'Earliest expiry', type: 'date' },
      { key: 'qualifications', label: 'Qualifications and card numbers', type: 'long', wide: true }, { key: 'notes', label: 'Training notes', type: 'long', wide: true },
    ],
  },
  {
    id: 'instruments', title: 'Test instrument calibration', noun: 'instrument',
    intro: 'Multifunction tester, insulation tester, PV tester, clamp meter… Calibrate at least yearly, label the instrument, and attach the calibration certificate.',
    fields: [
      { key: 'name', label: 'Instrument' }, { key: 'serial', label: 'Serial number' },
      { key: 'calibrated', label: 'Last calibrated', type: 'date' }, { key: 'due', label: 'Calibration due', type: 'date' },
      { key: 'notes', label: 'Notes', type: 'long', wide: true },
    ],
  },
  {
    id: 'complaints', title: 'Complaints log', noun: 'complaint',
    intro: 'Log every complaint, justified or not: when it came in, what it was, the root cause, what was done, and what stops it happening again. If it is not resolved in 8 weeks the customer can take it to dispute resolution.',
    fields: [
      { key: 'received', label: 'Received', type: 'date' }, { key: 'customer', label: 'Customer' }, { key: 'project', label: 'Job / reference' },
      { key: 'justified', label: 'Justified?', type: 'select', options: [['', '–'], ['yes', 'Yes'], ['no', 'No']] },
      { key: 'closed', label: 'Closed', type: 'date' }, { key: 'escalated', label: 'Escalated to (ADR, MCS…)' },
      { key: 'nature', label: 'What the complaint was', type: 'long', wide: true }, { key: 'rootCause', label: 'Root cause', type: 'long', wide: true },
      { key: 'action', label: 'Action taken', type: 'long', wide: true }, { key: 'prevention', label: 'What stops it happening again', type: 'long', wide: true },
    ],
  },
  {
    id: 'nonConformities', title: 'Non-conformities and corrective actions', noun: 'non-conformity',
    intro: 'From assessments, internal reviews, complaints or site checks. For each: the root cause, the correction, and the preventive action, with evidence. The certification body needs these closed by their deadline.',
    fields: [
      { key: 'raised', label: 'Raised', type: 'date' }, { key: 'source', label: 'Source (assessment, internal…)' },
      { key: 'due', label: 'Close by', type: 'date' }, { key: 'closed', label: 'Closed', type: 'date' },
      { key: 'description', label: 'What was found', type: 'long', wide: true }, { key: 'rootCause', label: 'Root cause', type: 'long', wide: true },
      { key: 'correction', label: 'Correction', type: 'long', wide: true }, { key: 'prevention', label: 'Preventive action', type: 'long', wide: true },
    ],
  },
  {
    id: 'documents', title: 'Procedures (document control)', noun: 'procedure',
    intro: 'The written procedures the assessor will ask for, with the current version and review dates. Attach the current version of each.',
    fields: [
      { key: 'title', label: 'Procedure', wide: true }, { key: 'version', label: 'Version' }, { key: 'owner', label: 'Owner' },
      { key: 'reviewed', label: 'Last reviewed', type: 'date' }, { key: 'nextReview', label: 'Next review', type: 'date' },
    ],
  },
  {
    id: 'subcontractors', title: 'Subcontractors', noun: 'subcontractor',
    intro: 'Firms who do MCS work for us: the agreement, their insurance, and how we know they are competent. We remain responsible for their work.',
    fields: [
      { key: 'name', label: 'Company' }, { key: 'trade', label: 'Work they do' },
      { key: 'agreement', label: 'Agreement signed', type: 'date' }, { key: 'insuranceExpiry', label: 'Insurance expires', type: 'date' },
      { key: 'competence', label: 'Competence evidence', type: 'long', wide: true },
    ],
  },
];

const CERT_FIELDS: Field[] = [
  { key: 'scheme', label: 'MCS scheme', type: 'select', options: [['current', 'Current scheme (MCS 001-1)'], ['redeveloped', 'Redeveloped scheme (Installer Operating Requirements)']] },
  { key: 'certificationBody', label: 'Certification body' }, { key: 'mcsNumber', label: 'MCS certificate number' },
  { key: 'operatingScenario', label: 'Operating scenario (A–D)' },
  { key: 'assessmentFrequency', label: 'Assessment frequency', type: 'select', options: [['', '–'], ['reduced', 'Reduced (every 3 years)'], ['standard', 'Standard (yearly)'], ['enhanced', 'Enhanced (yearly, 5 sites)']] },
  { key: 'nextAssessment', label: 'Next assessment', type: 'date' },
  { key: 'installerAgreementSigned', label: 'MCS Installer Agreement signed', type: 'date' }, { key: 'annualDeclarationDue', label: 'Annual declaration due', type: 'date' },
  { key: 'licensee', label: 'Licensee' }, { key: 'mainContact', label: 'Main Contact' },
  { key: 'supervisorPv', label: 'Technical supervisor: solar PV' }, { key: 'supervisorBattery', label: 'Technical supervisor: battery' },
  { key: 'consumerCode', label: 'Consumer code' }, { key: 'consumerCodeRenewal', label: 'Consumer code renewal', type: 'date' },
  { key: 'financialProtectionProvider', label: 'Financial protection / IBG provider' },
  { key: 'competentPersonScheme', label: 'Competent person scheme (Part P)' }, { key: 'competentPersonRenewal', label: 'CPS renewal', type: 'date' },
  { key: 'publicLiabilityExpiry', label: 'Public liability insurance expires', type: 'date' }, { key: 'employersLiabilityExpiry', label: 'Employer\'s liability expires', type: 'date' },
];

const RULE_FIELDS: { key: keyof ComplianceRules; label: string }[] = [
  { key: 'mcsRegistrationDays', label: 'MCS registration (days after commissioning)' },
  { key: 'g98Days', label: 'G98 notification (days after commissioning)' },
  { key: 'g99Days', label: 'G99 commissioning document (days)' },
  { key: 'buildingRegsDays', label: 'Building Regulations notification (days)' },
  { key: 'coolingOffDays', label: 'Cancellation period (days, at least 14)' },
  { key: 'warnDays', label: 'Warn before expiry (days)' },
];

export function CompanyRecordsView({ company, isAdmin, onChange }: { company: CompanyRecords; isAdmin: boolean; onChange: (c: CompanyRecords) => void }) {
  const alerts = companyAlerts(company);
  const alertsFor = (s: CompanySection) => alerts.filter((a) => a.section === s);
  return (
    <>
      <CertificationCard company={company} canEdit={isAdmin} alerts={alertsFor('certification').map((a) => a.text)} onChange={onChange} />
      {SECTIONS.map((s) => (
        <RowsCard key={s.id} section={s} company={company} canEdit={isAdmin || s.id === 'complaints' || s.id === 'nonConformities'}
          alerts={alertsFor(s.id).map((a) => ({ level: a.level, text: a.text }))} onChange={onChange} />
      ))}
      <RulesCard rules={company.rules} canEdit={isAdmin} onChange={onChange} />
    </>
  );
}

function useSaver(onChange: (c: CompanyRecords) => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const save = async <K extends CompanySection>(section: K, value: CompanyRecords[K]) => {
    setBusy(true); setError(''); setSaved(false);
    try {
      onChange(await saveCompanySection(section, value));
      setSaved(true);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, saved, save, setSaved };
}

function Input({ field, value, onChange, disabled }: { field: Field; value: string; onChange: (v: string) => void; disabled: boolean }) {
  if (field.type === 'select') {
    return <select value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>{field.options!.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>;
  }
  if (field.type === 'long') return <textarea rows={2} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} />;
  return <input type={field.type === 'date' ? 'date' : 'text'} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} />;
}

function CertificationCard({ company, canEdit, alerts, onChange }: { company: CompanyRecords; canEdit: boolean; alerts: string[]; onChange: (c: CompanyRecords) => void }) {
  const [c, setC] = useState<Certification>(company.certification);
  useEffect(() => setC(company.certification), [company.certification]);
  const s = useSaver(onChange);
  const dirty = JSON.stringify(c) !== JSON.stringify(company.certification);
  return (
    <section className="card">
      <div className="card-head"><h2>Certification, roles and insurance</h2></div>
      <p className="muted small">Who holds the MCS roles, the certificates the business depends on and when they renew. The assessor will want the Main Contact and the relevant technical supervisor available on the day.</p>
      {alerts.length > 0 && <ul className="flags">{alerts.map((a, i) => <li key={i} className={a.includes('expired') || a.includes('was due') ? 'bad' : 'warn'}>{a}</li>)}</ul>}
      <div className="grid">
        {CERT_FIELDS.map((f) => (
          <label key={f.key}>{f.label}<Input field={f} disabled={!canEdit} value={String(c[f.key as keyof Certification] ?? '')} onChange={(v) => { s.setSaved(false); setC({ ...c, [f.key]: v }); }} /></label>
        ))}
      </div>
      <Files company={company} refKey="certification:main" canEdit={canEdit} onChange={onChange} label="Certificates (MCS, CPS, insurance, consumer code)" />
      {canEdit && <SaveRow busy={s.busy} dirty={dirty} saved={s.saved} error={s.error} onSave={() => s.save('certification', c)} />}
    </section>
  );
}

function RowsCard({ section, company, canEdit, alerts, onChange }: {
  section: typeof SECTIONS[number]; company: CompanyRecords; canEdit: boolean; alerts: { level: string; text: string }[]; onChange: (c: CompanyRecords) => void;
}) {
  type Row = Record<string, string>;
  const stored = company[section.id] as unknown as Row[];
  const [rows, setRows] = useState<Row[]>(stored);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => setRows(stored), [stored]);
  const s = useSaver(onChange);
  const dirty = JSON.stringify(rows) !== JSON.stringify(stored);
  const blank = (): Row => Object.fromEntries([['id', uid() + uid()], ...section.fields.map((f) => [f.key, f.type === 'select' ? f.options![0][0] : ''])]);
  const summary = (r: Row) => section.fields.filter((f) => f.type !== 'long').slice(0, 4).map((f) => (f.type === 'select' ? f.options!.find(([v]) => v === r[f.key])?.[1] : r[f.key])).filter(Boolean).join(' · ');
  const savedIds = new Set(stored.map((r) => r.id));

  return (
    <section className="card">
      <div className="card-head"><h2>{section.title}</h2><span className="muted small">{rows.length}</span></div>
      <p className="muted small">{section.intro}</p>
      {alerts.length > 0 && <ul className="flags">{alerts.map((a, i) => <li key={i} className={a.level}>{a.text}</li>)}</ul>}
      {rows.map((r, i) => (
        <div key={r.id} className="record">
          <div className="record-head">
            <button type="button" className="link plain" onClick={() => setOpen(open === r.id ? null : r.id)}>{summary(r) || `New ${section.noun}`}</button>
            {canEdit && <ConfirmButton label="Remove" confirmLabel={`Remove this ${section.noun}?`} onConfirm={() => setRows(rows.filter((x) => x.id !== r.id))} />}
          </div>
          {open === r.id && (
            <>
              <div className="grid">
                {section.fields.map((f) => (
                  <label key={f.key} className={f.wide ? 'span2' : ''}>{f.label}
                    <Input field={f} disabled={!canEdit} value={r[f.key] ?? ''} onChange={(v) => { s.setSaved(false); setRows(rows.map((x, j) => (j === i ? { ...x, [f.key]: v } : x))); }} />
                  </label>
                ))}
              </div>
              {savedIds.has(r.id) ? <Files company={company} refKey={`${section.id}:${r.id}`} canEdit={canEdit} onChange={onChange} /> : <p className="muted small">Save to attach files.</p>}
            </>
          )}
        </div>
      ))}
      {canEdit && (
        <>
          <button className="link" onClick={() => { const r = blank(); setRows([...rows, r]); setOpen(r.id); }}>+ Add {section.noun}</button>
          <SaveRow busy={s.busy} dirty={dirty} saved={s.saved} error={s.error} onSave={() => s.save(section.id, rows as never)} />
        </>
      )}
    </section>
  );
}

function RulesCard({ rules, canEdit, onChange }: { rules: ComplianceRules; canEdit: boolean; onChange: (c: CompanyRecords) => void }) {
  const [r, setR] = useState(rules);
  useEffect(() => setR(rules), [rules]);
  const s = useSaver(onChange);
  const dirty = JSON.stringify(r) !== JSON.stringify(rules);
  return (
    <section className="card">
      <div className="card-head"><h2>Time limits</h2>{canEdit && <button className="link" onClick={() => setR({ ...DEFAULT_RULES })}>Reset to defaults</button>}</div>
      <p className="muted small">
        Calendar days used to work out each job's deadlines. MCS registration is set to the long-standing 10 days. The redeveloped scheme is reported to allow longer,
        but change it only once your certification body confirms the figure for the scheme you are on.
      </p>
      <div className="grid">
        {RULE_FIELDS.map((f) => (
          <label key={f.key}>{f.label}<input type="number" min={1} disabled={!canEdit} value={r[f.key]} onChange={(e) => { s.setSaved(false); setR({ ...r, [f.key]: Math.round(Number(e.target.value)) || 1 }); }} /></label>
        ))}
      </div>
      {canEdit && <SaveRow busy={s.busy} dirty={dirty} saved={s.saved} error={s.error} onSave={() => s.save('rules', r)} />}
    </section>
  );
}

function Files({ company, refKey, canEdit, onChange, label = 'Files' }: { company: CompanyRecords; refKey: string; canEdit: boolean; onChange: (c: CompanyRecords) => void; label?: string }) {
  const files = company.files.filter((f) => f.ref === refKey);
  const [error, setError] = useState('');
  const refresh = async () => onChange(await getCompany());
  const upload = async (list: FileList | null) => {
    if (!list) return;
    setError('');
    try {
      for (const file of Array.from(list)) await uploadCompanyFile(refKey, file);
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <div className="company-files">
      <span className="muted small">{label}: </span>
      {files.map((f) => (
        <span key={f.id} className="file-chip">
          <a href={companyFileUrl(f.id)} target="_blank" rel="noreferrer">{f.name}</a>
          {canEdit && <ConfirmButton label="×" confirmLabel="Remove?" onConfirm={() => deleteCompanyFile(f.id).then(refresh).catch((e) => setError(e.message))} />}
        </span>
      ))}
      {!files.length && <span className="muted small">none </span>}
      {canEdit && <label className="upload">Attach<input type="file" multiple onChange={(e) => { upload(e.target.files); e.target.value = ''; }} /></label>}
      {error && <p className="warn">{error}</p>}
    </div>
  );
}

function SaveRow({ busy, dirty, saved, error, onSave }: { busy: boolean; dirty: boolean; saved: boolean; error: string; onSave: () => void }) {
  return (
    <div className="save-bar">
      <button className="primary" disabled={busy || !dirty} onClick={onSave}>{busy ? 'Saving…' : 'Save changes'}</button>
      {dirty && <span className="warn-text small">Unsaved changes</span>}
      {saved && !dirty && <span className="good-text small">Saved</span>}
      {error && <span className="bad small">{error}</span>}
    </div>
  );
}
