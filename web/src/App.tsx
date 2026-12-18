import { lazy, Suspense, type ReactNode } from 'react';
import { Link, Route, Routes } from 'react-router-dom';
import { useAuth } from './auth/AuthContext';
import { can, type Area } from './auth/permissions';
import { Shell } from './components/Shell';
import { Loading } from './components/States';
import Login from './pages/Login';
import Overview from './pages/Overview';

const Decisions = lazy(() => import('./pages/Decisions'));
const DecisionDetail = lazy(() => import('./pages/DecisionDetail'));
const Alerts = lazy(() => import('./pages/Alerts'));
const Cases = lazy(() => import('./pages/Cases'));
const CaseDetail = lazy(() => import('./pages/CaseDetail'));
const Explorer = lazy(() => import('./pages/Explorer'));
const Model = lazy(() => import('./pages/Model'));
const Lists = lazy(() => import('./pages/Lists'));
const Data = lazy(() => import('./pages/Data'));
const Admin = lazy(() => import('./pages/Admin'));
const Audit = lazy(() => import('./pages/Audit'));

function Guard({ area, children }: { area: Area; children: ReactNode }) {
  const { user } = useAuth();
  if (!can(user?.role, area)) {
    return (
      <div className="max-w-prose py-16">
        <h1 className="display text-3xl font-semibold">You don’t have access to this page.</h1>
        <p className="mt-2 text-ink-2">Your role is {user?.role.toLowerCase()}. Ask an administrator if you need it changed.</p>
        <Link to="/" className="btn mt-4">Back to the overview</Link>
      </div>
    );
  }
  return <>{children}</>;
}

export default function App() {
  const { user } = useAuth();
  if (!user) return <Login />;
  const g = (area: Area, el: ReactNode) => <Guard area={area}>{el}</Guard>;
  return (
    <Shell>
      <Suspense fallback={<Loading rows={6} />}>
        <Routes>
          <Route path="/" element={<Overview />} />
          <Route path="/decisions" element={g('decisions', <Decisions />)} />
          <Route path="/decisions/:id" element={g('decisions', <DecisionDetail />)} />
          <Route path="/alerts" element={g('alerts', <Alerts />)} />
          <Route path="/cases" element={g('cases', <Cases />)} />
          <Route path="/cases/:id" element={g('cases', <CaseDetail />)} />
          <Route path="/explorer" element={g('explorer', <Explorer />)} />
          <Route path="/model" element={g('model', <Model />)} />
          <Route path="/lists" element={g('lists', <Lists />)} />
          <Route path="/data" element={g('data', <Data />)} />
          <Route path="/admin" element={g('admin', <Admin />)} />
          <Route path="/audit" element={g('audit', <Audit />)} />
          <Route
            path="*"
            element={
              <div className="max-w-prose py-16">
                <h1 className="display text-3xl font-semibold">There’s no page at this address.</h1>
                <Link to="/" className="btn mt-4">Back to the overview</Link>
              </div>
            }
          />
        </Routes>
      </Suspense>
    </Shell>
  );
}
