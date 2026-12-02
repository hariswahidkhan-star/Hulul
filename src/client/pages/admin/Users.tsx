import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { KeyRound, ShieldCheck, SlidersHorizontal, UserPlus } from 'lucide-react';
import type { AccessLevel, Capability, Permissions } from '@shared/access';
import { api } from '../../lib/api';
import { useSession } from '../../lib/session';
import { Alert, Drawer, Loader, Modal, Panel, Segmented, Toggle, toast } from '../../components/ui';
import { fmtWhen } from './DataSources';

interface U {
  id: number;
  email: string;
  name: string;
  role: 'admin' | 'viewer';
  active: number;
  mustChangePassword: number;
  createdAt: string;
  lastLoginAt: string | null;
  permissions: Permissions;
}
interface Meta {
  levels: { value: AccessLevel; label: string; short: string; description: string }[];
  capabilities: { value: Capability; label: string; description: string }[];
  modules: { id: string; title: string; shortTitle: string; category: string }[];
}

const LEVEL_BADGE: Record<AccessLevel, string> = { none: 'badge-info', summary: 'badge-accent', detail: 'badge-warn', export: 'badge-good' };
const emptyPerms = (): Permissions => ({ dashboards: {}, defaultLevel: 'none', capabilities: [] });

/** Permission editor shared by the create and edit flows. */
function PermissionEditor({ meta, role, setRole, perms, setPerms, canGrantAdmin }: {
  meta: Meta; role: 'admin' | 'viewer'; setRole: (r: 'admin' | 'viewer') => void; perms: Permissions; setPerms: (p: Permissions) => void; canGrantAdmin: boolean;
}) {
  const levelOf = (id: string) => perms.dashboards[id as keyof Permissions['dashboards']] ?? perms.defaultLevel;
  const setLevel = (id: string, l: AccessLevel) => setPerms({ ...perms, dashboards: { ...perms.dashboards, [id]: l } });
  const setAll = (l: AccessLevel) => setPerms({ ...perms, dashboards: Object.fromEntries(meta.modules.map((m) => [m.id, l])) as Permissions['dashboards'], defaultLevel: l === 'none' ? 'none' : perms.defaultLevel });
  const toggleCap = (c: Capability) => setPerms({ ...perms, capabilities: perms.capabilities.includes(c) ? perms.capabilities.filter((x) => x !== c) : [...perms.capabilities, c] });
  const opts = meta.levels.map((l) => ({ value: l.value, label: l.short }));
  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="field">
        <span className="field-label">Account type</span>
        <Segmented value={role} onChange={(r) => (r === 'admin' && !canGrantAdmin ? toast('Only full administrators can grant administrator rights', true) : setRole(r))}
          options={[{ value: 'viewer', label: 'Custom access' }, { value: 'admin', label: 'Full administrator' }]} />
      </div>
      {role === 'admin' ? (
        <Alert kind="warn">Full administrators can see every dashboard at the highest level and use every administration function, including managing other administrators.</Alert>
      ) : (
        <>
          <section>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
              <h3 style={{ fontSize: 13.5 }}>Dashboard access</h3>
              <span className="muted" style={{ fontSize: 12 }}>Set all to:</span>
              {meta.levels.map((l) => <button key={l.value} type="button" className="btn-link" style={{ fontSize: 12 }} onClick={() => setAll(l.value)}>{l.short}</button>)}
            </div>
            <table className="dt">
              <thead><tr><th>Dashboard</th><th>Level</th></tr></thead>
              <tbody>
                {meta.modules.map((m) => (
                  <tr key={m.id}>
                    <td><span className="cell-strong">{m.title}</span><span className="cell-sub">{m.category}</span></td>
                    <td><Segmented value={levelOf(m.id)} onChange={(l) => setLevel(m.id, l)} options={opts} /></td>
                  </tr>
                ))}
                <tr>
                  <td><span className="cell-strong">Dashboards added in future</span><span className="cell-sub">Default level for new modules</span></td>
                  <td><Segmented value={perms.defaultLevel} onChange={(l) => setPerms({ ...perms, defaultLevel: l })} options={opts} /></td>
                </tr>
              </tbody>
            </table>
            <div className="muted" style={{ fontSize: 12, marginTop: 8, lineHeight: 1.6 }}>
              {meta.levels.map((l) => <div key={l.value}><b>{l.label}:</b> {l.description}</div>)}
            </div>
          </section>
          <section>
            <h3 style={{ fontSize: 13.5, marginBottom: 8 }}>Administration rights</h3>
            {meta.capabilities.map((c) => (
              <div key={c.value} style={{ display: 'flex', gap: 12, alignItems: 'flex-start', padding: '8px 0', borderBottom: '1px solid var(--hairline)' }}>
                <Toggle on={perms.capabilities.includes(c.value)} onChange={() => toggleCap(c.value)} label={c.label} />
                <div><div className="cell-strong" style={{ fontSize: 13 }}>{c.label}</div><div className="muted" style={{ fontSize: 12 }}>{c.description}</div></div>
              </div>
            ))}
          </section>
        </>
      )}
    </div>
  );
}

export default function UsersAdmin() {
  const { user: me } = useSession();
  const [users, setUsers] = useState<U[] | null>(null);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [view, setView] = useState<'list' | 'matrix'>('list');
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<U | null>(null);
  const [resetFor, setResetFor] = useState<U | null>(null);
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [role, setRole] = useState<'admin' | 'viewer'>('viewer');
  const [perms, setPerms] = useState<Permissions>(emptyPerms);
  const [pw, setPw] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const isAdmin = me?.role === 'admin';
  const load = useCallback(() => void api.get<{ users: U[] } & Meta>('/api/admin/users').then((r) => {
    setUsers(r.users);
    setMeta({ levels: r.levels, capabilities: r.capabilities, modules: r.modules });
  }), []);
  useEffect(load, [load]);

  const startCreate = () => {
    setErr(null);
    setForm({ name: '', email: '', password: '' });
    setRole('viewer');
    setPerms({ dashboards: Object.fromEntries((meta?.modules ?? []).map((m) => [m.id, 'summary'])) as Permissions['dashboards'], defaultLevel: 'none', capabilities: [] });
    setCreating(true);
  };
  const startEdit = (u: U) => {
    setErr(null);
    setRole(u.role);
    setPerms(JSON.parse(JSON.stringify(u.permissions)));
    setEditing(u);
  };
  const create = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    try {
      await api.send('POST', '/api/admin/users', { ...form, role, permissions: perms });
      toast(`${form.email} added — they will set their own password at first sign-in`);
      setCreating(false);
      load();
    } catch (e2) {
      setErr((e2 as Error).message);
    }
  };
  const saveEdit = async () => {
    if (!editing) return;
    setErr(null);
    try {
      await api.send('PATCH', `/api/admin/users/${editing.id}`, { role, permissions: perms });
      toast(`Access updated for ${editing.email}`);
      setEditing(null);
      load();
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const setActive = async (u: U, active: boolean) => {
    try {
      await api.send('PATCH', `/api/admin/users/${u.id}`, { active });
      toast(active ? 'User enabled' : 'User disabled and signed out');
      load();
    } catch (e) {
      toast((e as Error).message, true);
    }
  };
  const reset = async () => {
    setErr(null);
    try {
      await api.send('POST', `/api/admin/users/${resetFor!.id}/reset-password`, { password: pw });
      toast('Temporary password set; the user must change it at next sign-in');
      setResetFor(null);
      setPw('');
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const levelLabel = useMemo(() => Object.fromEntries((meta?.levels ?? []).map((l) => [l.value, l.short])), [meta]);

  if (!users || !meta) return <Loader />;
  const levelOf = (u: U, id: string): AccessLevel => (u.role === 'admin' ? 'export' : u.permissions.dashboards[id as keyof Permissions['dashboards']] ?? u.permissions.defaultLevel);
  const manageable = (u: U) => isAdmin || u.role !== 'admin';

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">Administration</div>
          <h1 className="page-title">Users & access</h1>
          <div className="page-sub">Grant each person exactly the dashboards and depth of information they need, plus any administration rights.</div>
        </div>
        <div className="head-actions">
          <Segmented value={view} onChange={setView} options={[{ value: 'list', label: 'Users' }, { value: 'matrix', label: 'Access matrix' }]} />
          <button className="btn btn-primary" onClick={startCreate}><UserPlus size={15} /> Add user</button>
        </div>
      </div>

      {view === 'list' ? (
        <Panel flush>
          <div className="table-wrap">
            <table className="dt">
              <thead><tr><th>User</th><th>Access</th><th>Status</th><th>Last sign-in</th><th className="num">Actions</th></tr></thead>
              <tbody>
                {users.map((u) => {
                  const counts = meta.levels.filter((l) => l.value !== 'none').map((l) => ({ l, n: meta.modules.filter((m) => levelOf(u, m.id) === l.value).length })).filter((x) => x.n);
                  return (
                    <tr key={u.id}>
                      <td><span className="cell-strong">{u.name}{u.id === me?.id && <span className="badge badge-accent" style={{ marginLeft: 6 }}>You</span>}</span><span className="cell-sub">{u.email}</span></td>
                      <td>
                        {u.role === 'admin' ? (
                          <span className="badge badge-good"><ShieldCheck size={12} /> Full administrator</span>
                        ) : (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                            {counts.length ? counts.map(({ l, n }) => <span key={l.value} className={`badge ${LEVEL_BADGE[l.value]}`}>{l.short} × {n}</span>) : <span className="badge badge-info">No dashboards</span>}
                            {u.permissions.capabilities.map((c) => <span key={c} className="badge badge-warn">{meta.capabilities.find((x) => x.value === c)?.label}</span>)}
                          </div>
                        )}
                      </td>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <Toggle on={!!u.active} onChange={(a) => manageable(u) && u.id !== me?.id && setActive(u, a)} label={`Active ${u.email}`} />
                          <span className="muted" style={{ fontSize: 12 }}>{u.active ? 'Active' : 'Disabled'}{u.mustChangePassword ? ' · must change password' : ''}</span>
                        </div>
                      </td>
                      <td>{fmtWhen(u.lastLoginAt)}</td>
                      <td className="num">
                        <div style={{ display: 'inline-flex', gap: 4 }}>
                          <button className="btn btn-sm" disabled={!manageable(u) || u.id === me?.id} onClick={() => startEdit(u)} title={u.id === me?.id ? 'You cannot change your own access' : undefined}><SlidersHorizontal size={13} /> Access</button>
                          <button className="btn btn-sm" disabled={!manageable(u)} onClick={() => { setErr(null); setResetFor(u); }}><KeyRound size={13} /> Password</button>
                          <button className="btn btn-sm btn-ghost" disabled={!manageable(u)} title="Erase this user's AI conversations, notes, attachments and voice records" onClick={async () => { if (confirm(`Erase all AI assistant data of ${u.email}? This cannot be undone.`)) { try { await api.send('DELETE', `/api/admin/users/${u.id}/ai-data`); toast('AI data erased'); } catch (e) { toast((e as Error).message, true); } } }}>Erase AI data</button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Panel>
      ) : (
        <Panel flush title="Access matrix" sub="Who can see what, at which level. Click a row to edit.">
          <div className="table-wrap">
            <table className="dt">
              <thead><tr><th>User</th>{meta.modules.map((m) => <th key={m.id}>{m.shortTitle}</th>)}<th>Admin rights</th></tr></thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.id} className={manageable(u) && u.id !== me?.id ? 'clickable' : ''} onClick={() => manageable(u) && u.id !== me?.id && startEdit(u)}>
                    <td><span className="cell-strong">{u.name}</span><span className="cell-sub">{u.email}{u.active ? '' : ' · disabled'}</span></td>
                    {meta.modules.map((m) => { const l = levelOf(u, m.id); return <td key={m.id}><span className={`badge ${LEVEL_BADGE[l]}`}>{levelLabel[l]}</span></td>; })}
                    <td>{u.role === 'admin' ? <span className="badge badge-good">All</span> : u.permissions.capabilities.map((c) => meta.capabilities.find((x) => x.value === c)?.label).join(', ') || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}

      <Drawer open={creating} onClose={() => setCreating(false)} title="Add user" sub="Set their details, then choose exactly what they can see and do.">
        <form id="new-user" onSubmit={create} className="stack" style={{ gap: 16 }}>
          {err && <Alert kind="bad">{err}</Alert>}
          <div className="form-grid">
            <label className="field full"><span className="field-label">Full name</span><input className="input" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
            <label className="field"><span className="field-label">Email (username)</span><input className="input" type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
            <label className="field"><span className="field-label">Temporary password</span><input className="input" type="password" required minLength={10} autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></label>
            <div className="full muted" style={{ fontSize: 12 }}>The user must change this password at first sign-in. Minimum 10 characters with letters and numbers.</div>
          </div>
          <PermissionEditor meta={meta} role={role} setRole={setRole} perms={perms} setPerms={setPerms} canGrantAdmin={isAdmin} />
          <div><button className="btn btn-primary" type="submit"><UserPlus size={15} /> Create user</button></div>
        </form>
      </Drawer>

      <Drawer open={!!editing} onClose={() => setEditing(null)} title={`Access — ${editing?.name ?? ''}`} sub={editing?.email}>
        {err && <Alert kind="bad">{err}</Alert>}
        <PermissionEditor meta={meta} role={role} setRole={setRole} perms={perms} setPerms={setPerms} canGrantAdmin={isAdmin} />
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn btn-primary" onClick={saveEdit}>Save access</button>
          <button className="btn" onClick={() => setEditing(null)}>Cancel</button>
        </div>
        <div className="muted" style={{ fontSize: 12 }}>Changes apply on the user's next page load. Every change is recorded in the audit log.</div>
      </Drawer>

      <Modal open={!!resetFor} onClose={() => setResetFor(null)} title={`Reset password — ${resetFor?.email}`} footer={<><button className="btn" onClick={() => setResetFor(null)}>Cancel</button><button className="btn btn-primary" onClick={reset}>Set temporary password</button></>}>
        {err && <Alert kind="bad">{err}</Alert>}
        <label className="field"><span className="field-label">Temporary password</span><input className="input" type="password" minLength={10} autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></label>
        <div className="muted" style={{ fontSize: 12 }}>All of the user's sessions are signed out. They must choose a new password at next sign-in.</div>
      </Modal>
    </>
  );
}
