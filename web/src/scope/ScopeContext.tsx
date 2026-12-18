import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';

// Global scope (P2-APP-5): live decisions, or one scored dataset.
export type Scope = { source: 'live' } | { source: 'dataset'; datasetId?: number };

interface Ctx {
  scope: Scope;
  setScope: (s: Scope) => void;
  query: { source: 'live' | 'dataset'; dataset_id?: number };
  key: string;
}

const ScopeCtx = createContext<Ctx | null>(null);

export function ScopeProvider({ children }: { children: ReactNode }) {
  const [scope, setScope] = useState<Scope>({ source: 'live' });
  const value = useMemo<Ctx>(() => {
    const query = scope.source === 'dataset' ? { source: 'dataset' as const, dataset_id: scope.datasetId } : { source: 'live' as const };
    return { scope, setScope, query, key: scope.source === 'dataset' ? `ds:${scope.datasetId ?? 'latest'}` : 'live' };
  }, [scope]);
  return <ScopeCtx.Provider value={value}>{children}</ScopeCtx.Provider>;
}

export function useScope() {
  const c = useContext(ScopeCtx);
  if (!c) throw new Error('useScope outside ScopeProvider');
  return c;
}
