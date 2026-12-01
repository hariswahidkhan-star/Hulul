import { lazy, Suspense, type ComponentType, type LazyExoticComponent, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation, useParams } from 'react-router-dom';
import { SessionProvider, useSession } from './lib/session';
import { Shell } from './components/Shell';
import { Loader, ToastHost, Empty } from './components/ui';
import { ErrorBoundary } from './components/ErrorBoundary';
import Login from './pages/Login';
import Home from './pages/Home';
import ChangePassword from './pages/ChangePassword';

const ApDashboard = lazy(() => import('./dashboards/ApDashboard'));
const ArDashboard = lazy(() => import('./dashboards/ArDashboard'));
const KpiDashboard = lazy(() => import('./dashboards/KpiDashboard'));
const CashFlowDashboard = lazy(() => import('./dashboards/CashFlowDashboard'));
const UnbilledDashboard = lazy(() => import('./dashboards/UnbilledDashboard'));
const PocDashboard = lazy(() => import('./dashboards/PocDashboard'));
const AdminOverview = lazy(() => import('./pages/admin/Overview'));
const DataSources = lazy(() => import('./pages/admin/DataSources'));
const DatasetDetail = lazy(() => import('./pages/admin/DatasetDetail'));
const DashboardsAdmin = lazy(() => import('./pages/admin/Dashboards'));
const UsersAdmin = lazy(() => import('./pages/admin/Users'));
const AuditLog = lazy(() => import('./pages/admin/Audit'));
const SettingsAdmin = lazy(() => import('./pages/admin/Settings'));

/**
 * Dashboard registry for the client. Adding a module = one line here plus the page component.
 */
const DASHBOARDS: Record<string, LazyExoticComponent<ComponentType>> = {
  'ap-aging': ApDashboard,
  'ar-aging': ArDashboard,
  'financial-kpis': KpiDashboard,
  'cash-flow': CashFlowDashboard,
  'unbilled-revenue': UnbilledDashboard,
  'projects-poc': PocDashboard,
};

function RequireAuth({ children, admin }: { children: ReactNode; admin?: boolean }) {
  const { user, loading } = useSession();
  const loc = useLocation();
  if (loading) return <Loader label="Starting…" />;
  if (!user) return <Navigate to="/login" replace state={{ from: loc.pathname + loc.search }} />;
  if (user.mustChangePassword && loc.pathname !== '/account/password') return <Navigate to="/account/password" replace />;
  if (admin && user.role !== 'admin') return <Navigate to="/" replace />;
  return <>{children}</>;
}

function DashboardRoute() {
  const { id } = useParams();
  const { platform, user } = useSession();
  const Comp = id ? DASHBOARDS[id] : undefined;
  const d = platform?.dashboards.find((x) => x.moduleId === id);
  if (!Comp || !d || (!d.enabled && user?.role !== 'admin')) {
    return <div className="panel"><Empty title="Dashboard not available">This dashboard does not exist or has been disabled by an administrator.</Empty></div>;
  }
  return <Comp key={id} />;
}

const page = (el: ReactNode) => (
  <ErrorBoundary>
    <Suspense fallback={<Loader />}>{el}</Suspense>
  </ErrorBoundary>
);

export function App() {
  return (
    <SessionProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route element={<RequireAuth><Shell /></RequireAuth>}>
            <Route index element={page(<Home />)} />
            <Route path="d/:id" element={page(<DashboardRoute />)} />
            <Route path="account/password" element={page(<ChangePassword />)} />
            <Route path="admin" element={<RequireAuth admin>{page(<AdminOverview />)}</RequireAuth>} />
            <Route path="admin/data" element={<RequireAuth admin>{page(<DataSources />)}</RequireAuth>} />
            <Route path="admin/data/:id" element={<RequireAuth admin>{page(<DatasetDetail />)}</RequireAuth>} />
            <Route path="admin/dashboards" element={<RequireAuth admin>{page(<DashboardsAdmin />)}</RequireAuth>} />
            <Route path="admin/users" element={<RequireAuth admin>{page(<UsersAdmin />)}</RequireAuth>} />
            <Route path="admin/audit" element={<RequireAuth admin>{page(<AuditLog />)}</RequireAuth>} />
            <Route path="admin/settings" element={<RequireAuth admin>{page(<SettingsAdmin />)}</RequireAuth>} />
            <Route path="*" element={<div className="panel"><Empty title="Page not found">The page you requested does not exist.</Empty></div>} />
          </Route>
        </Routes>
      </BrowserRouter>
      <ToastHost />
    </SessionProvider>
  );
}
