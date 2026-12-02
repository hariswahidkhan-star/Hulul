import { useState, type FormEvent } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { Lock } from 'lucide-react';
import { useSession } from '../lib/session';
import { Alert } from '../components/ui';

export default function Login() {
  const { user, login, loading } = useSession();
  const nav = useNavigate();
  const loc = useLocation() as { state?: { from?: string } };
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!loading && user) return <Navigate to={loc.state?.from ?? '/'} replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(email, password);
      nav(loc.state?.from ?? '/', { replace: true });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-wrap">
      <div className="login-art">
        <div className="brand" style={{ border: 0, padding: 0 }}>
          <img className="brand-logo" src="/hulul-mark.png" alt="" width={36} height={36} />
          <div>
            <div className="brand-name" style={{ color: '#fff' }}>Hulul</div>
            <div className="brand-sub">Financial Intelligence</div>
          </div>
        </div>
        <div style={{ position: 'relative', zIndex: 1 }}>
          <h2>One reconciled view of payables, receivables and performance.</h2>
          <p>Every figure is computed from your source workbooks and traceable back to them — with validation and reconciliation on every upload.</p>
        </div>
        <div style={{ fontSize: 12, color: '#7f8fb2', position: 'relative', zIndex: 1 }}>Confidential — authorised users only</div>
      </div>
      <div className="login-form">
        <form className="login-card" onSubmit={submit}>
          <img src="/hulul-logo.png" alt="Hulul حلول" style={{ height: 64, width: 'auto', alignSelf: 'flex-start', marginBottom: 8 }} />
          <div>
            <h1 style={{ fontSize: 22 }}>Sign in</h1>
            <p className="muted" style={{ margin: '6px 0 0' }}>Use the account issued by your platform administrator.</p>
          </div>
          {error && <Alert kind="bad">{error}</Alert>}
          <label className="field">
            <span className="field-label">Email</span>
            <input className="input" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} style={{ height: 40 }} />
          </label>
          <label className="field">
            <span className="field-label">Password</span>
            <input className="input" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} style={{ height: 40 }} />
          </label>
          <button className="btn btn-primary" type="submit" disabled={busy} style={{ height: 40, justifyContent: 'center' }}>
            <Lock size={15} /> {busy ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
        <a className="login-privacy" href="/privacy">Privacy notice — AI assistant</a>
      </div>
    </div>
  );
}
