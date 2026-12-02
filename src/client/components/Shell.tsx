import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  AlertTriangle, ArrowDownLeft, ClipboardList, Receipt, Sparkles, ArrowUpRight, Briefcase, Database, FileText, Wallet, FileClock, Gauge, LayoutDashboard, LayoutGrid, LogOut, Menu, Moon, Settings, ShieldCheck, Sun, Users,
} from 'lucide-react';
import { useSession } from '../lib/session';
import { hasAnyCap, type Capability } from '@shared/access';
import { useTheme } from '../lib/theme';
import { Assistant } from '../assistant/Assistant';
import { NotificationBell } from './Notifications';

export const ICONS: Record<string, (p: { size?: number }) => ReactNode> = {
  ArrowUpRight: (p) => <ArrowUpRight {...p} />,
  ArrowDownLeft: (p) => <ArrowDownLeft {...p} />,
  Gauge: (p) => <Gauge {...p} />,
  Wallet: (p) => <Wallet {...p} />,
  FileClock: (p) => <FileText {...p} />,
  Briefcase: (p) => <Briefcase {...p} />,
};

export function ModuleIcon({ name, size = 18 }: { name: string; size?: number }) {
  const I = ICONS[name] ?? ((p: { size?: number }) => <LayoutDashboard {...p} />);
  return <>{I({ size })}</>;
}

export function Shell() {
  const { user, platform, logout } = useSession();
  const [theme, setTheme] = useTheme();
  const [navOpen, setNavOpen] = useState(false);
  const loc = useLocation();
  const nav = useNavigate();
  useEffect(() => setNavOpen(false), [loc.pathname]);
  if (!user || !platform) return null;
  const can = (c: Capability) => user.role === 'admin' || user.permissions.capabilities.includes(c);
  const anyCap = hasAnyCap(user);
  const canPay = can('pay_submit') || can('pay_review');
  const initials = user.name.split(/\s+/).map((s) => s[0]).slice(0, 2).join('').toUpperCase();
  const company = platform.settings.companyName;

  return (
    <div className={`shell ${navOpen ? 'nav-open' : ''}`}>
      <aside className="sidebar" aria-label="Primary navigation">
        <div className="brand">
          <img className="brand-logo" src="/hulul-mark.png" alt="" width={32} height={32} />
          <div>
            <div className="brand-name">{company}</div>
            <div className="brand-sub">{platform.settings.platformName}</div>
          </div>
        </div>
        <nav className="nav">
          <NavLink to="/" end>
            <LayoutGrid size={17} /> Overview
          </NavLink>
          <div className="nav-section">Dashboards</div>
          {platform.dashboards
            .filter((d) => d.enabled)
            .map((d) => (
              <NavLink key={d.moduleId} to={`/d/${d.moduleId}`}>
                <ModuleIcon name={d.icon} size={17} /> {d.title.replace('Accounts Payable', 'AP').replace('Accounts Receivable', 'AR')}
                {!d.dataset && <span className="nav-badge">no data</span>}
              </NavLink>
            ))}
          {(canPay || !can('data')) && (
            <>
              <div className="nav-section">Workspace</div>
              {canPay && (
                <NavLink to="/payments">
                  <Receipt size={17} /> Payment requests
                </NavLink>
              )}
              {!can('data') && (
                <NavLink to="/issues">
                  <ClipboardList size={17} /> My data issues
                </NavLink>
              )}
            </>
          )}
          {anyCap && (
            <>
              <div className="nav-section">Administration</div>
              <NavLink to="/admin" end>
                <ShieldCheck size={17} /> Control centre
              </NavLink>
              {can('data') && (
                <NavLink to="/admin/data">
                  <Database size={17} /> Data sources
                </NavLink>
              )}
              {can('data') && (
                <NavLink to="/issues">
                  <AlertTriangle size={17} /> Data issues
                </NavLink>
              )}
              {can('config') && (
                <NavLink to="/admin/dashboards">
                  <LayoutDashboard size={17} /> Dashboards
                </NavLink>
              )}
              {can('users') && (
                <NavLink to="/admin/users">
                  <Users size={17} /> Users & access
                </NavLink>
              )}
              {can('audit') && (
                <NavLink to="/admin/audit">
                  <FileClock size={17} /> Audit log
                </NavLink>
              )}
              {platform.ai?.owner && (
                <NavLink to="/admin/ai">
                  <Sparkles size={17} /> AI providers &amp; spend
                </NavLink>
              )}
              {can('config') && (
                <NavLink to="/admin/settings">
                  <Settings size={17} /> Settings
                </NavLink>
              )}
            </>
          )}
        </nav>
        <div className="sidebar-foot">
          <div className="avatar" aria-hidden>
            {initials}
          </div>
          <div className="user-meta">
            <div className="user-name" title={user.email}>
              {user.name}
            </div>
            <div className="user-role">{user.role === 'admin' ? 'Administrator' : anyCap ? 'Manager' : 'User'}</div>
          </div>
          <button className="icon-btn" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`} title="Toggle theme">
            {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
          </button>
          <button
            className="icon-btn"
            onClick={async () => {
              await logout();
              nav('/login');
            }}
            aria-label="Sign out"
            title="Sign out"
          >
            <LogOut size={16} />
          </button>
        </div>
      </aside>
      <div className="main">
        <header className="topbar">
          <button className="icon-btn menu-btn" onClick={() => setNavOpen((o) => !o)} aria-label="Open navigation">
            <Menu size={18} />
          </button>
          <Crumbs />
          <NotificationBell />
        </header>
        <main className="content" id="main">
          <Outlet />
        </main>
      </div>
      <Assistant />
    </div>
  );
}

function Crumbs() {
  const loc = useLocation();
  const { platform } = useSession();
  const parts = loc.pathname.split('/').filter(Boolean);
  let trail: string[] = ['Overview'];
  if (parts[0] === 'd') trail = ['Dashboards', platform?.dashboards.find((d) => d.moduleId === parts[1])?.title ?? parts[1]];
  if (parts[0] === 'admin') {
    const names: Record<string, string> = { ai: 'AI providers & spend', issues: 'Data issues', data: 'Data sources', dashboards: 'Dashboards', users: 'Users & access', audit: 'Audit log', settings: 'Settings' };
    trail = ['Administration', parts[1] ? names[parts[1]] ?? parts[1] : 'Control centre'];
    if (parts[2]) trail.push(`Version detail`);
  }
  if (parts[0] === 'issues') trail = ['Workspace', 'Data issues'];
  if (parts[0] === 'payments') trail = ['Workspace', 'Payment requests'];
  if (parts[0] === 'account') trail = ['Account', 'Change password'];
  return (
    <div className="crumbs">
      {trail.map((t, i) => (
        <span key={i} style={{ display: 'contents' }}>
          {i > 0 && <span aria-hidden>/</span>}
          {i === trail.length - 1 ? <strong>{t}</strong> : <span>{t}</span>}
        </span>
      ))}
    </div>
  );
}
