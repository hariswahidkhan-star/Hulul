import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { DashboardConfig, DatasetMeta, ModuleMeta } from '@shared/types';
import { api } from './api';
import type { AccessLevel, Permissions } from '@shared/access';

export interface SessionUser {
  id: number;
  email: string;
  name: string;
  role: 'admin' | 'viewer';
  mustChangePassword: boolean;
  permissions: Permissions;
}

export type PlatformDashboard = ModuleMeta & DashboardConfig & { dataset: DatasetMeta | null; access: AccessLevel };

export interface Platform {
  settings: Record<string, string>;
  dashboards: PlatformDashboard[];
  ai?: { enabled: boolean; configured: boolean; voice: boolean; owner?: boolean };
}

interface SessionCtx {
  user: SessionUser | null;
  platform: Platform | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
}

const Ctx = createContext<SessionCtx | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [platform, setPlatform] = useState<Platform | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const p = await api.get<Platform & { user: SessionUser }>('/api/platform');
      setUser(p.user);
      setPlatform({ settings: p.settings, dashboards: p.dashboards });
    } catch {
      setUser(null);
      setPlatform(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    const onUnauth = () => {
      setUser(null);
      setPlatform(null);
    };
    window.addEventListener('hfi:unauthorized', onUnauth);
    return () => window.removeEventListener('hfi:unauthorized', onUnauth);
  }, [refresh]);

  const login = useCallback(async (email: string, password: string) => {
    await api.send('POST', '/api/auth/login', { email, password });
    await refresh();
  }, [refresh]);

  const logout = useCallback(async () => {
    await api.send('POST', '/api/auth/logout');
    setUser(null);
    setPlatform(null);
  }, []);

  const value = useMemo(() => ({ user, platform, loading, login, logout, refresh }), [user, platform, loading, login, logout, refresh]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession() {
  const c = useContext(Ctx);
  if (!c) throw new Error('useSession outside provider');
  return c;
}
