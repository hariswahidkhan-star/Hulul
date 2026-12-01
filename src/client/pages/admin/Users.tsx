import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { KeyRound, UserPlus } from 'lucide-react';
import { api } from '../../lib/api';
import { useSession } from '../../lib/session';
import { Alert, Loader, Modal, Panel, Toggle, toast } from '../../components/ui';
import { fmtWhen } from './DataSources';

interface U { id: number; email: string; name: string; role: 'admin' | 'viewer'; active: number; mustChangePassword: number; createdAt: string; lastLoginAt: string | null }

export default function UsersAdmin() {
  const { user: me } = useSession();
  const [users, setUsers] = useState<U[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [resetFor, setResetFor] = useState<U | null>(null);
  const [form, setForm] = useState({ name: '', email: '', role: 'viewer', password: '' });
  const [pw, setPw] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => void api.get<{ users: U[] }>('/api/admin/users').then((r) => setUsers(r.users)), []);
  useEffect(load, [load]);

  const patch = async (u: U, body: Partial<{ role: string; active: boolean }>) => {
    try {
      await api.send('PATCH', `/api/admin/users/${u.id}`, body);
      toast('User updated');
      load();
    } catch (e) {
      toast((e as Error).message, true);
    }
  };
  const create = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    try {
      await api.send('POST', '/api/admin/users', form);
      toast(`${form.email} added — they will set their own password at first sign-in`);
      setCreating(false);
      setForm({ name: '', email: '', role: 'viewer', password: '' });
      load();
    } catch (e2) {
      setErr((e2 as Error).message);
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

  if (!users) return <Loader />;
  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">Administration</div>
          <h1 className="page-title">Users & access</h1>
          <div className="page-sub">Administrators manage data, dashboards and users. Viewers can use all enabled dashboards and download Excel reports.</div>
        </div>
        <div className="head-actions"><button className="btn btn-primary" onClick={() => { setErr(null); setCreating(true); }}><UserPlus size={15} /> Add user</button></div>
      </div>
      <Panel flush>
        <div className="table-wrap">
          <table className="dt">
            <thead><tr><th>User</th><th>Role</th><th>Status</th><th>Last sign-in</th><th>Created</th><th className="num">Actions</th></tr></thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id}>
                  <td><span className="cell-strong">{u.name}{u.id === me?.id && <span className="badge badge-accent" style={{ marginLeft: 6 }}>You</span>}</span><span className="cell-sub">{u.email}</span></td>
                  <td>
                    <select className="select" value={u.role} onChange={(e) => patch(u, { role: e.target.value })} disabled={u.id === me?.id} aria-label={`Role for ${u.email}`}>
                      <option value="viewer">Viewer</option>
                      <option value="admin">Administrator</option>
                    </select>
                  </td>
                  <td><div style={{ display: 'flex', alignItems: 'center', gap: 8 }}><Toggle on={!!u.active} onChange={(active) => patch(u, { active })} label={`Active ${u.email}`} /><span className="muted" style={{ fontSize: 12 }}>{u.active ? 'Active' : 'Disabled'}{u.mustChangePassword ? ' · must change password' : ''}</span></div></td>
                  <td>{fmtWhen(u.lastLoginAt)}</td>
                  <td>{fmtWhen(u.createdAt)}</td>
                  <td className="num"><button className="btn btn-sm" onClick={() => { setErr(null); setResetFor(u); }}><KeyRound size={13} /> Reset password</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      <Modal open={creating} onClose={() => setCreating(false)} title="Add user" footer={<><button className="btn" onClick={() => setCreating(false)}>Cancel</button><button className="btn btn-primary" type="submit" form="new-user">Create user</button></>}>
        <form id="new-user" onSubmit={create} className="form-grid">
          {err && <div className="full"><Alert kind="bad">{err}</Alert></div>}
          <label className="field full"><span className="field-label">Full name</span><input className="input" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
          <label className="field full"><span className="field-label">Email</span><input className="input" type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
          <label className="field"><span className="field-label">Role</span><select className="select" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}><option value="viewer">Viewer</option><option value="admin">Administrator</option></select></label>
          <label className="field"><span className="field-label">Temporary password</span><input className="input" type="password" required minLength={10} autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></label>
          <div className="full muted" style={{ fontSize: 12 }}>The user must change this password at first sign-in. Minimum 10 characters with letters and numbers.</div>
        </form>
      </Modal>
      <Modal open={!!resetFor} onClose={() => setResetFor(null)} title={`Reset password — ${resetFor?.email}`} footer={<><button className="btn" onClick={() => setResetFor(null)}>Cancel</button><button className="btn btn-primary" onClick={reset}>Set temporary password</button></>}>
        {err && <Alert kind="bad">{err}</Alert>}
        <label className="field"><span className="field-label">Temporary password</span><input className="input" type="password" minLength={10} autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></label>
        <div className="muted" style={{ fontSize: 12 }}>All of the user's sessions are signed out. They must choose a new password at next sign-in.</div>
      </Modal>
    </>
  );
}
