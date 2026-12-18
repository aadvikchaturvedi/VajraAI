import { useState } from 'react';
import { ShieldCheck, ShieldX } from 'lucide-react';
import { api, describeError } from '../api/client';
import { useAudit } from '../api/hooks';
import type { AuditVerify } from '../api/types';
import { PageHeader, Panel } from '../components/Panel';
import { Empty, ErrorState, Loading } from '../components/States';
import { dateTime, int } from '../lib/format';

export default function Audit() {
  const [action, setAction] = useState('');
  const [applied, setApplied] = useState<string | undefined>();
  const q = useAudit(applied);
  const rows = q.data?.pages.flatMap((p) => p.items) ?? [];
  const [verify, setVerify] = useState<{ state: 'idle' | 'running' | 'done' | 'error'; result?: AuditVerify; error?: unknown }>({ state: 'idle' });

  const runVerify = async () => {
    setVerify({ state: 'running' });
    try {
      setVerify({ state: 'done', result: await api<AuditVerify>('/audit/verify') });
    } catch (e) {
      setVerify({ state: 'error', error: e });
    }
  };

  return (
    <>
      <PageHeader title="Audit trail">
        Every sign-in, job, case change, list change and role change, in order. Each entry carries the hash of the one before it, so any edit or deletion breaks the chain.
      </PageHeader>

      <Panel title="Chain integrity" className="mb-6">
        <div className="flex flex-wrap items-center gap-4">
          <button type="button" className="btn btn-ink" onClick={runVerify} disabled={verify.state === 'running'}>
            {verify.state === 'running' ? 'Verifying…' : 'Verify the chain'}
          </button>
          <div aria-live="polite" className="text-sm">
            {verify.state === 'done' && verify.result?.ok && (
              <span className="inline-flex items-center gap-2 text-allow">
                <ShieldCheck aria-hidden className="size-5" />
                <span>
                  <span className="font-semibold">Intact.</span> {int(verify.result.rows)} entries recomputed, last hash{' '}
                  <span className="num">{verify.result.last_hash?.slice(0, 16)}…</span>
                </span>
              </span>
            )}
            {verify.state === 'done' && verify.result && !verify.result.ok && (
              <span className="inline-flex items-center gap-2 text-block">
                <ShieldX aria-hidden className="size-5" />
                <span>
                  <span className="font-semibold">Broken at entry {verify.result.first_broken_seq}</span> ({verify.result.problem?.toLowerCase().replaceAll('_', ' ')}). Escalate to compliance.
                </span>
              </span>
            )}
            {verify.state === 'error' && <span className="text-block">{describeError(verify.error)}</span>}
            {verify.state === 'idle' && <span className="text-ink-3">Recomputes every hash from the first entry.</span>}
          </div>
        </div>
      </Panel>

      <form
        className="mb-4 flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setApplied(action.trim() || undefined);
        }}
      >
        <label>
          <span className="label">Action</span>
          <input className="field w-64" value={action} onChange={(e) => setAction(e.target.value)} placeholder="For example: case.transition" pattern="[a-z_.]{1,64}" />
        </label>
        <button type="submit" className="btn">Filter</button>
        {applied && (
          <button type="button" className="btn" onClick={() => { setAction(''); setApplied(undefined); }}>
            Clear
          </button>
        )}
      </form>

      <Panel title="Entries" flush>
        {q.isLoading ? (
          <div className="px-4 pb-4"><Loading rows={8} /></div>
        ) : q.error ? (
          <div className="px-4"><ErrorState error={q.error} retry={() => q.refetch()} /></div>
        ) : rows.length === 0 ? (
          <div className="px-4"><Empty title="No entries match." /></div>
        ) : (
          <div className="overflow-x-auto">
            <table className="table">
              <thead>
                <tr>
                  <th className="pl-4">Entry</th>
                  <th>When</th>
                  <th>Actor</th>
                  <th>Action</th>
                  <th>Target</th>
                  <th>Details</th>
                  <th className="pr-4">Hash</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={String(r.seq)}>
                    <td className="num pl-4 text-ink-2">{String(r.seq)}</td>
                    <td className="whitespace-nowrap">{dateTime(r.ts)}</td>
                    <td>{r.actor}</td>
                    <td className="font-medium">{r.action}</td>
                    <td className="text-ink-2">{r.target ?? '–'}</td>
                    <td className="max-w-xs truncate text-xs text-ink-3" title={JSON.stringify(r.details)}>
                      {Object.keys(r.details).length ? JSON.stringify(r.details) : '–'}
                    </td>
                    <td className="num pr-4 text-xs text-ink-3" title={r.hash}>{r.hash.slice(0, 10)}…</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {q.hasNextPage && (
          <div className="border-t border-rule px-4 py-3">
            <button type="button" className="btn" onClick={() => q.fetchNextPage()} disabled={q.isFetchingNextPage}>
              {q.isFetchingNextPage ? 'Loading…' : 'Load older entries'}
            </button>
          </div>
        )}
      </Panel>
    </>
  );
}
