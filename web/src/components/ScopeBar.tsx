import { useEffect, useState } from 'react';
import { Clock, Info } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { can } from '../auth/permissions';
import { useDatasets } from '../api/hooks';
import { useScope } from '../scope/ScopeContext';
import type { ScopeMeta } from '../api/types';
import { Segmented } from './Panel';

// Scope selector plus the provenance of what is on screen: as_of, staleness, time basis (P2-APP-5, P2-APP-9).
export function ScopeBar({ meta, staleAfterMs = 60_000 }: { meta?: ScopeMeta; staleAfterMs?: number }) {
  const { scope, setScope } = useScope();
  const { user } = useAuth();
  const canList = can(user?.role, 'data');
  const ds = useDatasets(canList);
  const scored = (ds.data?.items ?? []).filter((d) => d.active_prediction_set_id != null);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => tick((x) => x + 1), 10_000);
    return () => window.clearInterval(t);
  }, []);
  const age = meta ? Date.now() - new Date(meta.as_of).getTime() : 0;
  const stale = scope.source === 'live' && meta && age > staleAfterMs;

  return (
    <div className="mb-6 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-rule bg-surface px-3 py-2">
      <Segmented
        label="Data scope"
        value={scope.source}
        onChange={(v) => setScope(v === 'live' ? { source: 'live' } : { source: 'dataset', datasetId: scored[0] ? Number(scored[0].id) : undefined })}
        options={[
          { value: 'live', label: 'Live decisions' },
          { value: 'dataset', label: 'Scored dataset' },
        ]}
      />
      {scope.source === 'dataset' && canList && scored.length > 0 && (
        <label className="flex items-center gap-2 text-sm">
          <span className="text-ink-3">Dataset</span>
          <select
            className="field h-8 w-auto"
            value={scope.datasetId ?? ''}
            onChange={(e) => setScope({ source: 'dataset', datasetId: Number(e.target.value) })}
          >
            {scored.map((d) => (
              <option key={String(d.id)} value={String(d.id)}>
                {d.name} ({Number(d.row_count ?? 0).toLocaleString('en-IN')} rows)
              </option>
            ))}
          </select>
        </label>
      )}
      {scope.source === 'dataset' && !canList && <span className="text-sm text-ink-3">Latest scored dataset</span>}

      <div className="ml-auto flex flex-wrap items-center gap-3 text-xs text-ink-3">
        {scope.source === 'live' && (
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="live-dot size-1.5 rounded-full bg-allow" />
            Refreshes every 15 s
          </span>
        )}
        {meta?.time_basis === 'relative' && (
          <span className="inline-flex items-center gap-1" title="IEEE-CIS event times are offsets from an unknown start date.">
            <Info aria-hidden className="size-3.5" /> Times are relative (offset unknown)
          </span>
        )}
        {meta?.model_version && <span>Scored by {meta.model_version}</span>}
        {meta && (
          <span className={`inline-flex items-center gap-1 ${stale ? 'font-semibold text-step' : ''}`}>
            <Clock aria-hidden className="size-3.5" />
            {stale ? 'Stale: ' : 'As of '}
            {new Date(meta.as_of).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
          </span>
        )}
      </div>
    </div>
  );
}
