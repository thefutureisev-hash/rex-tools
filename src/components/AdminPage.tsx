import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import {
  addUser, backUpAllToDrive, changeOwnPassword, disconnectDrive, getDriveStatus, type DriveStatus, listConnections, revokeConnection, type AiConnection, getDataStatus, listDataChanges, undoDataChange, type DataChange, listUsers, removeEvSupplierList, removeSupplierList, removeUser, resetPassword, setUserRole, uploadExtraProducts, uploadEvPriceList, uploadPriceList, uploadTemplate,
  type DataStatus, type User,
} from '../api';
import { ConfirmButton } from './ConfirmButton';

/** Team logins and the private data files (admins); own password (everyone). The MCS app shows the team and password only. */
export function AdminPage({ me, onDataChanged, teamOnly = false, roleLabels, onUsersChanged, children, aiText }: {
  me: User; onDataChanged: () => void; teamOnly?: boolean; roleLabels?: [string, string]; onUsersChanged?: (u: User[]) => void; children?: ReactNode;
  /** Show the AI assistants card with this explanation (the quote builder has its own) */
  aiText?: ReactNode;
}) {
  const isAdmin = me.role === 'admin';
  const [users, setUsers] = useState<User[]>([]);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [form, setForm] = useState({ name: '', email: '', role: 'staff' as User['role'], password: '' });
  const [pw, setPw] = useState({ current: '', password: '' });
  const [resetFor, setResetFor] = useState<{ id: string; password: string } | null>(null);

  const refresh = () => { if (isAdmin) listUsers().then((u) => { setUsers(u); onUsersChanged?.(u); }).catch((e) => setError(e.message)); };
  useEffect(refresh, [isAdmin]);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setError('');
    setNotice('');
    try {
      await fn();
      setNotice(ok);
      refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <main className="admin">
      {notice && <p className="notice">{notice}</p>}
      {error && <p className="error">{error}</p>}

      {isAdmin && !teamOnly && (
        <section className="card">
          <h2>Templates</h2>
          <p className="muted small">Fill one of these in with a supplier's prices, then upload it under Data files below. Each has a "How to fill in" tab.</p>
          <div className="template-links">
            <a className="button" href="/rex-price-list-template.xlsx" download="REX price list template.xlsx">⬇ Solar price list template (panels, inverters, batteries)</a>
            <a className="button" href="/rex-ev-price-list-template.xlsx" download="REX EV charger price list template.xlsx">⬇ EV charger price list template</a>
          </div>
        </section>
      )}

      {isAdmin && (
        <section className="card">
          <h2>Team</h2>
          <div className="scroll-x">
            <table className="lines team">
              <thead><tr><th>Name</th><th>Email</th><th>Role</th><th></th></tr></thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.id}>
                    <td>{u.name}{u.id === me.id ? ' (you)' : ''}</td>
                    <td>{u.email}</td>
                    <td>
                      {u.id === me.id ? 'Admin' : (
                        <select
                          className="role-select"
                          aria-label={`Role for ${u.name}`}
                          value={u.role}
                          onChange={(e) => {
                            const role = e.target.value as User['role'];
                            run(() => setUserRole(u.id, role), `${u.name} is now ${role === 'admin' ? 'an admin' : 'staff'}.`);
                          }}
                        >
                          <option value="staff">Staff</option>
                          <option value="admin">Admin</option>
                        </select>
                      )}
                    </td>
                    <td className="n"><div className="actions">
                      {resetFor?.id === u.id ? (
                        <form className="inline" onSubmit={(e) => { e.preventDefault(); run(() => resetPassword(u.id, resetFor.password), `New password set for ${u.name}.`).then(() => setResetFor(null)); }}>
                          <input type="text" placeholder="New password" aria-label="New password" value={resetFor.password} minLength={10}
                            onChange={(e) => setResetFor({ id: u.id, password: e.target.value })} />
                          <button className="link" type="submit">Save</button>
                          <button className="link" type="button" onClick={() => setResetFor(null)}>Cancel</button>
                        </form>
                      ) : (
                        <>
                          {u.id !== me.id && <button className="link" onClick={() => setResetFor({ id: u.id, password: '' })}>Set password</button>}
                          {u.id !== me.id && <ConfirmButton label="Remove" confirmLabel="Click again to remove" onConfirm={() => run(() => removeUser(u.id), `${u.name} removed.`)} />}
                        </>
                      )}
                    </div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h3>Add a team member</h3>
          <form className="grid" onSubmit={(e: FormEvent) => {
            e.preventDefault();
            run(() => addUser(form), `${form.name} can now sign in with ${form.email}. Give them the password you set; they can change it on this page.`)
              .then(() => setForm({ name: '', email: '', role: 'staff', password: '' }));
          }}>
            <label htmlFor="add-name">Name<input id="add-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required /></label>
            <label htmlFor="add-email">Email<input id="add-email" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required /></label>
            <label htmlFor="add-role">Role
              <select id="add-role" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as User['role'] })}>
                <option value="staff">{roleLabels?.[0] ?? (teamOnly ? 'Staff (job files, complaints)' : 'Staff (quotes only)')}</option>
                <option value="admin">{roleLabels?.[1] ?? (teamOnly ? 'Admin (team and company records too)' : 'Admin (team and data too)')}</option>
              </select>
            </label>
            <label htmlFor="add-password">Temporary password<input id="add-password" type="text" minLength={10} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required /></label>
            <div><button type="submit" className="primary">Add</button></div>
          </form>
        </section>
      )}

      {children}

      {isAdmin && !teamOnly && (
        <section className="card">
          <h2>Data files</h2>
          <p className="muted small">These are stored on the server only, never in GitHub.</p>
          <DataFiles onDataChanged={onDataChanged} />
        </section>
      )}

      {isAdmin && !teamOnly && <DriveBackup />}

      {(!teamOnly || aiText) && <AiConnections me={me} users={users} text={aiText} />}

      <section className="card">
        <h2>Change your password</h2>
        <form className="grid" onSubmit={(e: FormEvent) => {
          e.preventDefault();
          run(() => changeOwnPassword(pw.current, pw.password), 'Your password has been changed.').then(() => setPw({ current: '', password: '' }));
        }}>
          <label htmlFor="pw-current">Current password<input id="pw-current" type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} required /></label>
          <label htmlFor="pw-new">New password<input id="pw-new" type="password" autoComplete="new-password" minLength={10} value={pw.password} onChange={(e) => setPw({ ...pw, password: e.target.value })} required /></label>
          <div><button type="submit" className="primary">Change password</button></div>
        </form>
      </section>
    </main>
  );
}

/** Google Drive backup of quote PDFs and details */
function DriveBackup() {
  const [st, setSt] = useState<DriveStatus | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const load = () => getDriveStatus().then((s) => { setSt(s); return s; }).catch((e) => { setError((e as Error).message); return null; });
  useEffect(() => {
    // Back from Google's sign-in page
    const r = new URLSearchParams(window.location.search).get('drive');
    if (r) {
      if (r === 'connected') setNotice('Google Drive is connected. New quote PDFs will be backed up automatically.');
      else setError(r.replace(/^error:/, ''));
      window.history.replaceState(null, '', window.location.pathname);
    }
    load();
  }, []);
  // Follow a "back up all" while it runs
  useEffect(() => {
    if (!st?.job?.running) return;
    const t = setTimeout(load, 2000);
    return () => clearTimeout(t);
  }, [st]);
  const job = st?.job;
  return (
    <section className="card">
      <h2>Google Drive backup</h2>
      <p className="muted small">
        Every quote PDF you generate is copied to Google Drive, into a folder for the project (its name and address) inside <b>REX Quotes</b>,
        with a costing sheet beside it: every cost, the price, margin and profit. The sheet is internal: don't share the folder with clients.
        The app can only see the files it puts there.
      </p>
      {notice && <p className="notice">{notice}</p>}
      {error && <p className="error">{error}</p>}
      {!st ? <p className="muted">Loading…</p> : !st.configured ? (
        <p className="warn">Not set up on the server yet: add {st.missing.join(' and ')} to the website's environment variables in Hostinger.</p>
      ) : !st.connected ? (
        <p><a className="button primary" href="/api/drive/connect">Connect Google Drive</a></p>
      ) : (
        <>
          <p className="small">
            Connected to <b>{st.email || 'a Google account'}</b> by {st.connectedBy} on {when(st.connectedAt)}.
            {' '}{st.backedUpQuotes} quote{st.backedUpQuotes === 1 ? '' : 's'} backed up{st.lastBackupAt ? `, latest ${when(st.lastBackupAt)}` : ''}.
            {st.folderId && <> <a href={`https://drive.google.com/drive/folders/${st.folderId}`} target="_blank" rel="noreferrer">Open the folder</a></>}
          </p>
          {st.lastError && <p className="warn small">Last backup failed ({when(st.lastError.at)}): {st.lastError.message}</p>}
          {job && (
            <p className="small muted">
              {job.running ? `Backing up… ${job.done} of ${job.total}` : `Back up all: ${job.done - job.failed} of ${job.total} done${job.failed ? `, ${job.failed} failed (${job.message})` : ''}, ${when(job.finishedAt)}.`}
            </p>
          )}
          <div className="row-actions">
            <button type="button" disabled={!!job?.running} onClick={async () => {
              setError(''); setNotice('');
              try { await backUpAllToDrive(); await load(); } catch (e) { setError((e as Error).message); }
            }}>Back up all saved quotes</button>
            <a className="button" href="/api/drive/connect">Reconnect</a>
            <ConfirmButton label="Disconnect" confirmLabel="Disconnect Google Drive?" onConfirm={async () => {
              try { await disconnectDrive(); await load(); } catch (e) { setError((e as Error).message); }
            }} />
          </div>
          <p className="small muted">
            "Back up all" puts every saved quote's PDF and costing sheet in Drive. Quotes generated before the backup existed have their PDF rebuilt,
            dated as issued; quotes that were never issued are marked "(draft)".
          </p>
        </>
      )}
    </section>
  );
}

/** AI assistants connected to the quote builder (admins see everyone's) */
function AiConnections({ me, users, text }: { me: User; users: User[]; text?: ReactNode }) {
  const [list, setList] = useState<AiConnection[] | null>(null);
  const [error, setError] = useState('');
  const load = () => listConnections().then(setList).catch((e) => setError((e as Error).message));
  useEffect(() => { load(); }, []);
  const name = (id: string) => (id === me.id ? 'you' : users.find((u) => u.id === id)?.name || users.find((u) => u.id === id)?.email || 'a former user');
  const url = `${window.location.origin}/mcp`;
  return (
    <section className="card">
      <h2>AI assistants</h2>
      <p className="muted small">
        {text ?? <>
          Claude or ChatGPT can read a project (drawings, design reports, emails) and save it here as a draft quote for review.
          They can look up products and check prices, but never see costs or margins, and can't issue quotes or make PDFs.
          To connect, add a custom connector in Claude or ChatGPT with this address, then sign in with your quote builder login:
        </>}
      </p>
      <p><code className="mcp-url">{url}</code> <button type="button" className="link" onClick={() => navigator.clipboard?.writeText(url)}>Copy</button></p>
      {error && <p className="error">{error}</p>}
      {!list ? <p className="muted">Loading…</p> : list.length === 0 ? <p className="muted small">No assistants connected{me.role === 'admin' ? '' : ' to your login'}.</p> : (
        <div className="scroll-x">
          <table className="lines">
            <thead><tr><th>Assistant</th>{me.role === 'admin' && <th>For</th>}<th>Connected</th><th>Last used</th><th></th></tr></thead>
            <tbody>
              {list.map((c) => (
                <tr key={c.id}>
                  <td>{c.clientName}<div className="small muted">{c.redirectHost}</div></td>
                  {me.role === 'admin' && <td>{name(c.userId)}</td>}
                  <td className="small">{when(c.createdAt)}</td>
                  <td className="small">{when(c.lastUsedAt) || '–'}</td>
                  <td className="n">
                    <ConfirmButton label="Remove" confirmLabel="Remove?" onConfirm={async () => {
                      try { await revokeConnection(c.id); await load(); } catch (e) { setError((e as Error).message); }
                    }} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

const when = (iso?: string | null) =>
  iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';

/** The three private data files: what's loaded now, and an upload with its own status line. */
function DataFiles({ onDataChanged }: { onDataChanged: () => void }) {
  const [status, setStatus] = useState<DataStatus | null>(null);
  const [loadError, setLoadError] = useState('');
  const [changes, setChanges] = useState<DataChange[]>([]);
  const [undoNote, setUndoNote] = useState('');
  const load = () => {
    listDataChanges().then(setChanges).catch(() => {});
    return getDataStatus().then((s) => { setStatus(s); setLoadError(''); }).catch((e) => setLoadError(e.message));
  };
  useEffect(() => { load(); }, []);

  const ms = status?.midsummer;
  const tpl = status?.template;
  const extra = status?.extraProducts;
  const evTpl = status?.evTemplate;
  return (
    <>
      {loadError && <p className="warn">Could not read what is loaded: {loadError}</p>}
      <UploadRow
        label="Supplier price list: panels, inverters, batteries (.xlsx)"
        accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        current={status
          ? (status.suppliers.length
            ? `Loaded: ${status.suppliers.map((s) => `${s.name} (${s.products} products, prices ${s.priceDate ?? 'undated'})`).join('; ')}`
            : 'None yet')
          : 'Checking…'}
        upload={async (f) => {
          const r = await uploadPriceList(f);
          const done = r.suppliers.map((s) => `${s.name}: ${s.products} products`).join('; ');
          return `Done${r.kind === 'midsummer' ? ' (Midsummer prices updated; other suppliers kept)' : ' (all solar supplier prices replaced)'}: ${done}.${r.skipped.length ? ` Skipped ${r.skipped.length} row${r.skipped.length > 1 ? 's' : ''}: ${r.skipped.slice(0, 8).join('; ')}${r.skipped.length > 8 ? '…' : ''}` : ''}`;
        }}
        after={() => { load(); onDataChanged(); }}
      />
      <p className="small muted">
        Upload the solar price list template (see Templates above) with every supplier on it, Midsummer included: it replaces all
        solar supplier prices. Midsummer's own price sheet is also accepted here and updates just the Midsummer prices.
      </p>
      {status?.suppliers.map((s) => (
        <div key={s.slug} className="supplier-row small">
          <span><b>{s.name}</b> · {s.products} products · prices {s.priceDate ?? 'undated'} · uploaded {when(s.updatedAt)}</span>
          <ConfirmButton label="Remove" confirmLabel={`Remove ${s.name}?`} onConfirm={async () => { await removeSupplierList(s.slug); load(); onDataChanged(); }} />
        </div>
      ))}
      <UploadRow
        label="EV charger & materials price lists (REX EV template .xlsx)"
        accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        current={status
          ? (status.evSuppliers.length
            ? `Loaded: ${status.evSuppliers.map((s) => `${s.name} (${s.chargers} chargers, ${s.materials} materials, prices ${s.priceDate ?? 'undated'})`).join('; ')}`
            : 'None yet: EV quotes use the 4 built-in chargers (Easee and NexBlue, 7 and 22 kW)')
          : 'Checking…'}
        upload={async (f) => {
          const r = await uploadEvPriceList(f);
          const done = r.suppliers.map((s) => `${s.name}: ${s.chargers} chargers, ${s.materials} materials`).join('; ');
          return `Done: ${done}.${r.skipped.length ? ` Skipped ${r.skipped.length} row${r.skipped.length > 1 ? 's' : ''}: ${r.skipped.slice(0, 8).join('; ')}` : ''}`;
        }}
        after={() => { load(); onDataChanged(); }}
      />
      {status?.evSuppliers.map((s) => (
        <div key={s.slug} className="supplier-row small">
          <span><b>{s.name}</b> · {s.chargers} chargers · {s.materials} materials · prices {s.priceDate ?? 'undated'} · uploaded {when(s.updatedAt)}</span>
          <ConfirmButton label="Remove" confirmLabel={`Remove ${s.name}?`} onConfirm={async () => { await removeEvSupplierList(s.slug); load(); onDataChanged(); }} />
        </div>
      ))}
      <UploadRow
        label="Quotation templates (prepared PDFs: solar or EV)"
        accept=".pdf,application/pdf"
        current={status
          ? [
              `Solar: ${tpl ? (tpl.problem ? `wrong file loaded: ${tpl.problem}` : `loaded ${(tpl.bytes / 1_048_576).toFixed(1)} MB (uploaded ${when(tpl.updatedAt)})`) : 'not uploaded yet'}`,
              `EV: ${evTpl ? (evTpl.problem ? `wrong file loaded: ${evTpl.problem}` : `loaded ${(evTpl.bytes / 1_048_576).toFixed(1)} MB (uploaded ${when(evTpl.updatedAt)})`) : 'not uploaded yet'}`,
            ].join(' · ')
          : 'Checking…'}
        upload={async (f) => { const r = await uploadTemplate(f); return `Done: ${r.kind === 'ev' ? 'EV' : 'solar'} quotation template saved.`; }}
        after={() => { load(); onDataChanged(); }}
      />
      <UploadRow
        label="Extra products (.json)"
        accept=""
        current={status ? (extra ? `Loaded: ${extra.products} products (uploaded ${when(extra.updatedAt)})` : 'Not uploaded yet') : 'Checking…'}
        upload={async (f) => { const r = await uploadExtraProducts(f); return `Done: ${r.products} extra products loaded.`; }}
        after={() => { load(); onDataChanged(); }}
      />
      <h3>Recent changes</h3>
      <p className="muted small">The price lists and templates as they were before each of the last 10 changes are kept, so the latest change can be undone.</p>
      {undoNote && <p className="notice-inline small">{undoNote}</p>}
      {changes.length === 0 ? <p className="muted small">No changes recorded yet.</p> : (
        <table className="lines">
          <tbody>
            {changes.map((c, i) => (
              <tr key={c.id}>
                <td>{c.label}<div className="small muted">{when(c.at)} · {c.by}</div></td>
                <td className="n">
                  {i === 0 && (
                    <ConfirmButton label="Undo" confirmLabel="Click again to undo" onConfirm={async () => {
                      try {
                        const r = await undoDataChange();
                        setUndoNote(`Undone: ${r.undone.label}. The previous data is back.`);
                      } catch (e) {
                        setUndoNote((e as Error).message);
                      }
                      load(); onDataChanged();
                    }} />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

function UploadRow({ label, accept, current, upload, after }: {
  label: string;
  accept: string;
  current: string;
  upload: (f: File) => Promise<string>;
  after: () => void;
}) {
  const [state, setState] = useState<{ kind: 'idle' | 'busy' | 'ok' | 'error'; text: string }>({ kind: 'idle', text: '' });
  return (
    <div className="upload-block">
      <label className="upload-row">
        <span>
          {label}
          <span className={`small ${current.startsWith('Loaded') ? 'good-text' : 'muted'} block`}>{current}</span>
        </span>
        <input type="file" accept={accept || undefined} disabled={state.kind === 'busy'} onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          setState({ kind: 'busy', text: `Uploading ${f.name} (${(f.size / 1_048_576).toFixed(1)} MB)…` });
          try {
            setState({ kind: 'ok', text: await upload(f) });
            after();
          } catch (err) {
            setState({ kind: 'error', text: `Upload failed: ${(err as Error).message}` });
          }
        }} />
      </label>
      {state.kind !== 'idle' && (
        <p className={state.kind === 'error' ? 'warn' : state.kind === 'ok' ? 'notice-inline' : 'muted small'} role="status">{state.text}</p>
      )}
    </div>
  );
}

