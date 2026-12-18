import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, setToken, setUnauthorizedHandler } from '../api/client';
import type { User } from '../api/types';

// Token is kept in memory only (P2-APP-2). platform-api has no refresh endpoint yet, so a
// page reload returns to the login screen; that is the intended behaviour until it does.
interface Ctx {
  user: User | null;
  login: (email: string, password: string) => Promise<void>;
  logout: (reason?: string) => void;
  notice: string | null;
}
const AuthCtx = createContext<Ctx | null>(null);

const IDLE_MS = 30 * 60_000;

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const qc = useQueryClient();

  const logout = useCallback(
    (reason?: string) => {
      setToken(null);
      setUser(null);
      qc.clear();
      setNotice(reason ?? null);
    },
    [qc],
  );

  useEffect(() => {
    setUnauthorizedHandler(() => logout('Your session ended. Sign in again to continue.'));
    return () => setUnauthorizedHandler(null);
  }, [logout]);

  // Sign out after a period without interaction.
  useEffect(() => {
    if (!user) return;
    let t = window.setTimeout(() => logout('You were signed out after 30 minutes without activity.'), IDLE_MS);
    const reset = () => {
      window.clearTimeout(t);
      t = window.setTimeout(() => logout('You were signed out after 30 minutes without activity.'), IDLE_MS);
    };
    const evs = ['pointerdown', 'keydown'] as const;
    evs.forEach((e) => window.addEventListener(e, reset, { passive: true }));
    return () => {
      window.clearTimeout(t);
      evs.forEach((e) => window.removeEventListener(e, reset));
    };
  }, [user, logout]);

  const login = useCallback(async (email: string, password: string) => {
    const r = await api<{ token: string; user: User }>('/auth/login', { method: 'POST', body: { email, password } });
    setToken(r.token);
    setNotice(null);
    setUser(r.user);
  }, []);

  const value = useMemo(() => ({ user, login, logout, notice }), [user, login, logout, notice]);
  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>;
}

export function useAuth() {
  const c = useContext(AuthCtx);
  if (!c) throw new Error('useAuth outside AuthProvider');
  return c;
}
