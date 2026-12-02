import { createContext, useContext, type ReactNode } from 'react';
import { Lock } from 'lucide-react';
import { atLeast, hasAnyCap, hasCap, type AccessLevel, type Capability } from '@shared/access';
import { useSession } from './session';

/** Access level of the dashboard currently on screen (set by DashboardFrame). */
export const AccessCtx = createContext<AccessLevel>('export');

export function useDashAccess() {
  const level = useContext(AccessCtx);
  return { level, canDetail: atLeast(level, 'detail'), canExport: atLeast(level, 'export') };
}

export function useCaps() {
  const { user } = useSession();
  return {
    can: (c: Capability) => !!user && hasCap(user, c),
    any: !!user && hasAnyCap(user),
    isAdmin: user?.role === 'admin',
  };
}

/** Renders children only with Detail access; otherwise a compact locked notice. */
export function DetailOnly({ children, what = 'This section' }: { children: ReactNode; what?: string }) {
  const { canDetail } = useDashAccess();
  if (canDetail) return <>{children}</>;
  return (
    <div className="panel" style={{ padding: '14px 18px', display: 'flex', alignItems: 'center', gap: 10, color: 'var(--text-tertiary)', fontSize: 13 }}>
      <Lock size={15} /> {what} requires <b style={{ color: 'var(--text-secondary)' }}>Detail</b> access. Ask an administrator if you need it.
    </div>
  );
}
