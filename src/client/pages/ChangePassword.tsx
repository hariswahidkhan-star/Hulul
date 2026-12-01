import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import { useSession } from '../lib/session';
import { Alert, Panel, toast } from '../components/ui';

export default function ChangePassword() {
  const { user, refresh } = useSession();
  const nav = useNavigate();
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (next !== confirm) return setError('The new passwords do not match.');
    try {
      await api.send('POST', '/api/auth/password', { currentPassword: cur, newPassword: next });
      toast('Password updated');
      await refresh();
      nav('/');
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <div style={{ maxWidth: 520 }}>
      <div className="page-head">
        <div>
          <div className="eyebrow">Account</div>
          <h1 className="page-title">Change password</h1>
        </div>
      </div>
      {user?.mustChangePassword && (
        <div style={{ marginBottom: 14 }}>
          <Alert kind="warn">Your password was set by an administrator. Choose a new password to continue.</Alert>
        </div>
      )}
      <Panel>
        <form onSubmit={submit} className="stack" style={{ gap: 12, paddingTop: 10 }}>
          {error && <Alert kind="bad">{error}</Alert>}
          <label className="field"><span className="field-label">Current password</span><input className="input" type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} required /></label>
          <label className="field"><span className="field-label">New password</span><input className="input" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} required minLength={10} /></label>
          <label className="field"><span className="field-label">Confirm new password</span><input className="input" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required /></label>
          <div className="muted" style={{ fontSize: 12 }}>At least 10 characters, including letters and numbers.</div>
          <div><button className="btn btn-primary" type="submit">Update password</button></div>
        </form>
      </Panel>
    </div>
  );
}
