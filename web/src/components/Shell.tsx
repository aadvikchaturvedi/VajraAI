import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import {
  Activity,
  BellRing,
  Database,
  FolderSearch,
  Gauge,
  KeyRound,
  ListChecks,
  LogOut,
  Menu,
  Microscope,
  Moon,
  ScrollText,
  ShieldCheck,
  Sun,
  X,
} from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { can, type Area } from '../auth/permissions';
import { useAlerts } from '../api/hooks';
import { Rosette } from './Guilloche';

const NAV: { to: string; label: string; area: Area; icon: typeof Gauge; group: string }[] = [
  { to: '/', label: 'Overview', area: 'overview', icon: Gauge, group: 'Monitor' },
  { to: '/decisions', label: 'Decisions', area: 'decisions', icon: Activity, group: 'Monitor' },
  { to: '/explorer', label: 'Analytics', area: 'explorer', icon: Microscope, group: 'Monitor' },
  { to: '/alerts', label: 'Alert queue', area: 'alerts', icon: BellRing, group: 'Investigate' },
  { to: '/cases', label: 'Cases', area: 'cases', icon: FolderSearch, group: 'Investigate' },
  { to: '/lists', label: 'Allow and block lists', area: 'lists', icon: ListChecks, group: 'Investigate' },
  { to: '/model', label: 'Model', area: 'model', icon: ShieldCheck, group: 'Govern' },
  { to: '/data', label: 'Datasets and jobs', area: 'data', icon: Database, group: 'Govern' },
  { to: '/audit', label: 'Audit trail', area: 'audit', icon: ScrollText, group: 'Govern' },
  { to: '/admin', label: 'Users and API keys', area: 'admin', icon: KeyRound, group: 'Govern' },
];

function useTheme() {
  const [theme, setTheme] = useState<'light' | 'dark' | null>(() => {
    try {
      return (localStorage.getItem('vajra-theme') as 'light' | 'dark' | null) ?? null;
    } catch {
      return null;
    }
  });
  useEffect(() => {
    if (theme) document.documentElement.dataset.theme = theme;
    else delete document.documentElement.dataset.theme;
    try {
      if (theme) localStorage.setItem('vajra-theme', theme);
    } catch {
      /* storage unavailable: theme still applies for this visit */
    }
  }, [theme]);
  const dark = theme ? theme === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
  return { dark, toggle: () => setTheme(dark ? 'light' : 'dark') };
}

export function Shell({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const loc = useLocation();
  const { dark, toggle } = useTheme();
  const alerts = useAlerts('OPEN');
  const openAlerts = can(user?.role, 'alerts') ? alerts.data?.items.length : undefined;

  useEffect(() => {
    setOpen(false);
    window.scrollTo(0, 0);
  }, [loc.pathname]);

  const items = NAV.filter((n) => can(user?.role, n.area));
  const groups = [...new Set(items.map((i) => i.group))];

  const nav = (
    <nav aria-label="Main" className="flex flex-1 flex-col gap-5 overflow-y-auto px-3 pb-4">
      {groups.map((g) => (
        <div key={g}>
          <p className="px-2 pb-1 text-xs font-medium text-ink-3">{g}</p>
          <ul className="space-y-px">
            {items
              .filter((i) => i.group === g)
              .map((i) => (
                <li key={i.to}>
                  <NavLink
                    to={i.to}
                    end={i.to === '/'}
                    className={({ isActive }) =>
                      `group flex items-center gap-2.5 rounded-md px-2 py-1.5 text-sm transition-colors ${
                        isActive ? 'bg-ink text-paper font-semibold' : 'text-ink-2 hover:bg-sunken hover:text-ink'
                      }`
                    }
                  >
                    <i.icon aria-hidden className="size-4 shrink-0" />
                    <span className="flex-1">{i.label}</span>
                    {i.to === '/alerts' && openAlerts != null && openAlerts > 0 && (
                      <span className="num rounded-full bg-review px-1.5 text-xs font-semibold text-paper" aria-label={`${openAlerts} open`}>
                        {openAlerts >= 200 ? '200+' : openAlerts}
                      </span>
                    )}
                  </NavLink>
                </li>
              ))}
          </ul>
        </div>
      ))}
    </nav>
  );

  const brand = (
    <div className="flex items-center gap-2.5 px-5 py-5 text-ink">
      <Rosette size={34} />
      <div className="leading-tight">
        <p className="display text-xl font-bold">Vajra</p>
        <p className="text-xs text-ink-3">Fraud decisioning</p>
      </div>
    </div>
  );

  const footer = (
    <div className="border-t border-rule px-4 py-3">
      <p className="truncate text-sm font-semibold text-ink">{user?.name}</p>
      <p className="truncate text-xs text-ink-3">
        {user?.email}, {user?.role.toLowerCase()}
      </p>
      <div className="mt-2.5 flex gap-2">
        <button type="button" onClick={toggle} className="btn h-8 px-2.5" aria-label={dark ? 'Use light theme' : 'Use dark theme'}>
          {dark ? <Sun aria-hidden className="size-3.5" /> : <Moon aria-hidden className="size-3.5" />}
        </button>
        <button type="button" onClick={() => logout()} className="btn h-8 flex-1 justify-center">
          <LogOut aria-hidden className="size-3.5" /> Sign out
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[15.5rem_1fr]">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 btn">
        Skip to content
      </a>
      <aside className="sticky top-0 hidden h-dvh flex-col border-r border-rule bg-surface lg:flex">
        {brand}
        {nav}
        {footer}
      </aside>

      <header className="sticky top-0 z-30 flex items-center justify-between border-b border-rule bg-surface px-4 py-2 lg:hidden">
        <div className="flex items-center gap-2 text-ink">
          <Rosette size={26} />
          <span className="display text-lg font-bold">Vajra</span>
        </div>
        <button type="button" className="btn h-9 w-9 justify-center p-0" aria-label="Open menu" aria-expanded={open} onClick={() => setOpen(true)}>
          <Menu aria-hidden className="size-4" />
        </button>
      </header>
      {open && (
        <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="Menu">
          <button type="button" aria-label="Close menu" className="absolute inset-0 bg-[color-mix(in_srgb,var(--ink)_35%,transparent)]" onClick={() => setOpen(false)} />
          <div className="drawer-in absolute right-0 top-0 flex h-full w-72 flex-col bg-surface">
            <div className="flex items-center justify-between pr-3">
              {brand}
              <button type="button" className="btn h-9 w-9 justify-center p-0" aria-label="Close menu" onClick={() => setOpen(false)}>
                <X aria-hidden className="size-4" />
              </button>
            </div>
            {nav}
            {footer}
          </div>
        </div>
      )}

      <main id="main" className="min-w-0 px-4 py-6 sm:px-8 lg:py-8">
        {children}
      </main>
    </div>
  );
}
