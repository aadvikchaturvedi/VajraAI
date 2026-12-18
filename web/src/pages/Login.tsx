import { useState } from 'react';
import { describeError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { GuillocheBand, Rosette } from '../components/Guilloche';

export default function Login() {
  const { login, notice } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <div className="grid min-h-dvh lg:grid-cols-[1.1fr_1fr]">
      <div className="relative hidden overflow-hidden border-r border-rule bg-surface lg:flex lg:flex-col lg:justify-between">
        <div className="absolute inset-0 flex flex-col justify-center gap-0 opacity-90" aria-hidden>
          {Array.from({ length: 6 }, (_, i) => (
            <GuillocheBand key={i} height={140} lines={10 + i} />
          ))}
        </div>
        <div className="relative flex items-center gap-3 p-10 text-ink">
          <Rosette size={44} />
          <span className="display text-2xl font-bold">Vajra</span>
        </div>
        <div className="relative p-10">
          <p className="display max-w-[14ch] text-[clamp(2.6rem,5vw,4.4rem)] font-semibold text-ink" style={{ fontVariationSettings: "'wdth' 75" }}>
            Every payment gets a decision and a&nbsp;reason.
          </p>
          <p className="mt-4 max-w-[44ch] text-ink-2">
            Real-time fraud decisions with reasons an analyst, an auditor and a customer can each read.
          </p>
        </div>
      </div>

      <main className="flex items-center justify-center px-4 py-12">
        <form
          className="w-full max-w-sm"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError(null);
            try {
              await login(email.trim(), password);
            } catch (err) {
              setError(describeError(err));
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="mb-8 flex items-center gap-2.5 text-ink lg:hidden">
            <Rosette size={36} />
            <span className="display text-2xl font-bold">Vajra</span>
          </div>
          <h1 className="display text-3xl font-semibold">Sign in</h1>
          <p className="mt-1 text-sm text-ink-2">Use the account your administrator created for you.</p>

          {notice && (
            <p role="status" className="mt-5 rounded-md border border-rule bg-sunken px-3 py-2 text-sm">
              {notice}
            </p>
          )}

          <label className="mt-6 block">
            <span className="label">Email</span>
            <input type="email" className="field h-10" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required autoFocus />
          </label>
          <label className="mt-4 block">
            <span className="label">Password</span>
            <input type="password" className="field h-10" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
          </label>
          {error && (
            <p role="alert" className="mt-3 text-sm text-block">
              {error === 'Invalid credentials.' ? 'That email and password do not match an active account.' : error}
            </p>
          )}
          <button type="submit" className="btn btn-ink mt-6 h-10 w-full justify-center" disabled={busy}>
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
          <p className="mt-4 text-xs text-ink-3">Five failed attempts in a minute pause sign-in for that email. Sessions end after 30 minutes without activity.</p>
        </form>
      </main>
    </div>
  );
}
