import { Fragment, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useDecisionPages, usePredictionPages } from '../api/hooks';
import type { Decision, RiskLevel } from '../api/types';
import { useScope } from '../scope/ScopeContext';
import { DecisionStamp, ReasonChips, RiskTag, ScoreBar } from '../components/Badges';
import { PageHeader, Panel, Segmented } from '../components/Panel';
import { ScopeBar } from '../components/ScopeBar';
import { Empty, ErrorState, Loading } from '../components/States';
import { DECISIONS, DECISION_META, RISK_LEVELS, RISK_META } from '../lib/decision';
import { dateTime, money } from '../lib/format';
import { reasonText } from '../lib/reasons';

export default function Decisions() {
  const { scope } = useScope();
  const [decision, setDecision] = useState<Decision | ''>('');
  const [risk, setRisk] = useState<RiskLevel | ''>('');
  const filters = { decision: decision || undefined, risk_level: risk || undefined };

  return (
    <>
      <PageHeader title="Decisions">
        {scope.source === 'live'
          ? 'Every decision returned by the decision service, newest first. Open one to see why it was made.'
          : 'Every scored transaction in the dataset, with its label. Sort by score to see what the model ranks riskiest.'}
      </PageHeader>
      <ScopeBar />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label>
          <span className="label">Decision</span>
          <select className="field w-40" value={decision} onChange={(e) => setDecision(e.target.value as Decision | '')}>
            <option value="">All decisions</option>
            {DECISIONS.map((d) => (
              <option key={d} value={d}>
                {DECISION_META[d].label}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className="label">Risk level</span>
          <select className="field w-40" value={risk} onChange={(e) => setRisk(e.target.value as RiskLevel | '')}>
            <option value="">All levels</option>
            {RISK_LEVELS.map((r) => (
              <option key={r} value={r}>
                {RISK_META[r].label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {scope.source === 'live' ? <LiveList filters={filters} /> : <DatasetList datasetId={scope.datasetId} filters={filters} />}
    </>
  );
}

function LiveList({ filters }: { filters: { decision?: string; risk_level?: string } }) {
  const q = useDecisionPages(filters);
  const rows = q.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <Panel title={`${rows.length}${q.hasNextPage ? '+' : ''} decisions`} flush>
      {q.isLoading ? (
        <div className="px-4 pb-4"><Loading rows={8} /></div>
      ) : q.error ? (
        <div className="px-4"><ErrorState error={q.error} retry={() => q.refetch()} /></div>
      ) : rows.length === 0 ? (
        <div className="px-4"><Empty title="No decisions match these filters." /></div>
      ) : (
        <div className="overflow-x-auto">
          <table className="table">
            <thead>
              <tr>
                <th className="pl-4">Transaction</th>
                <th>Decided</th>
                <th>Decision</th>
                <th>Risk</th>
                <th>Score</th>
                <th className="text-right">Amount</th>
                <th className="pr-4">Top reasons</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((d) => (
                <tr key={d.id}>
                  <td className="pl-4">
                    <Link to={`/decisions/${d.id}`} className="num font-medium underline decoration-rule underline-offset-4 hover:decoration-ink">
                      #{d.transaction_id}
                    </Link>
                    {d.degraded && <span className="ml-2 text-xs font-semibold text-step" title={d.degraded_reason ?? ''}>degraded</span>}
                  </td>
                  <td className="whitespace-nowrap text-ink-2">{dateTime(d.decided_at)}</td>
                  <td><DecisionStamp d={d.decision} /></td>
                  <td><RiskTag r={d.risk_level} /></td>
                  <td><ScoreBar v={d.score} d={d.decision} /></td>
                  <td className="num text-right">{money(d.amount)}</td>
                  <td className="pr-4"><ReasonChips codes={d.reason_codes} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {q.hasNextPage && (
        <div className="border-t border-rule px-4 py-3">
          <button type="button" className="btn" disabled={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>
            {q.isFetchingNextPage ? 'Loading…' : 'Load 50 more'}
          </button>
        </div>
      )}
    </Panel>
  );
}

function DatasetList({ datasetId, filters }: { datasetId?: number; filters: { decision?: string; risk_level?: string } }) {
  const [sort, setSort] = useState<'score' | 'event_ts'>('score');
  const [open, setOpen] = useState<string | null>(null);
  const q = usePredictionPages(datasetId, { ...filters, sort });
  const rows = q.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <Panel
      title={`${rows.length}${q.hasNextPage ? '+' : ''} scored transactions`}
      actions={
        <Segmented
          label="Sort by"
          value={sort}
          onChange={setSort}
          options={[
            { value: 'score', label: 'Highest score' },
            { value: 'event_ts', label: 'Event order' },
          ]}
        />
      }
      flush
    >
      {q.isLoading ? (
        <div className="px-4 pb-4"><Loading rows={8} /></div>
      ) : q.error ? (
        <div className="px-4"><ErrorState error={q.error} retry={() => q.refetch()} /></div>
      ) : rows.length === 0 ? (
        <div className="px-4"><Empty title="No transactions match these filters." /></div>
      ) : (
        <div className="overflow-x-auto">
          <table className="table">
            <thead>
              <tr>
                <th className="pl-4"><span className="sr-only">Expand</span></th>
                <th>Transaction</th>
                <th>Decision</th>
                <th>Risk</th>
                <th>Score</th>
                <th>Label</th>
                <th className="pr-4 text-right">Amount</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => {
                const isOpen = open === p.transaction_id;
                return (
                  <Fragment key={p.transaction_id}>
                    <tr>
                      <td className="pl-4 w-8">
                        <button
                          type="button"
                          className="rounded p-1 hover:bg-sunken"
                          aria-expanded={isOpen}
                          aria-label={`${isOpen ? 'Hide' : 'Show'} reasons for transaction ${p.transaction_id}`}
                          onClick={() => setOpen(isOpen ? null : p.transaction_id)}
                        >
                          {isOpen ? <ChevronDown aria-hidden className="size-4" /> : <ChevronRight aria-hidden className="size-4" />}
                        </button>
                      </td>
                      <td className="num font-medium">#{p.transaction_id}</td>
                      <td><DecisionStamp d={p.decision} /></td>
                      <td><RiskTag r={p.risk_level} /></td>
                      <td><ScoreBar v={p.score} d={p.decision} /></td>
                      <td>
                        {p.is_fraud == null ? (
                          <span className="text-ink-3">–</span>
                        ) : p.is_fraud ? (
                          <span className="font-semibold text-block">Fraud</span>
                        ) : (
                          <span className="text-ink-2">Legitimate</span>
                        )}
                      </td>
                      <td className="num pr-4 text-right">{money(p.amount)}</td>
                    </tr>
                    {isOpen && (
                      <tr>
                        <td />
                        <td colSpan={6} className="bg-paper pr-4">
                          <div className="drawer-in grid gap-4 py-2 md:grid-cols-2">
                            <div>
                              <p className="text-xs font-semibold text-ink-3">Reasons</p>
                              <ul className="mt-1 space-y-0.5 text-sm">
                                {(p.reason_codes ?? []).map((c) => <li key={c}>{reasonText(c)}</li>)}
                                {!p.reason_codes?.length && <li className="text-ink-3">None recorded</li>}
                              </ul>
                            </div>
                            <div>
                              <p className="text-xs font-semibold text-ink-3">Rules that fired or could not be evaluated</p>
                              <ul className="mt-1 space-y-0.5 text-sm">
                                {(p.rule_hits ?? []).filter((h) => h.result !== 'NO_HIT').map((h) => (
                                  <li key={h.rule_id}>
                                    <span className={h.result === 'HIT' ? 'font-semibold text-review' : 'text-ink-3'}>{h.result === 'HIT' ? 'Hit' : 'Unknown'}</span>{' '}
                                    {h.rule_id.replaceAll('_', ' ').toLowerCase()}
                                    {h.mode === 'SHADOW' && <span className="text-ink-3"> (shadow)</span>}
                                  </li>
                                ))}
                                {!(p.rule_hits ?? []).some((h) => h.result !== 'NO_HIT') && <li className="text-ink-3">No rule fired</li>}
                              </ul>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {q.hasNextPage && (
        <div className="border-t border-rule px-4 py-3">
          <button type="button" className="btn" disabled={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>
            {q.isFetchingNextPage ? 'Loading…' : 'Load 50 more'}
          </button>
        </div>
      )}
    </Panel>
  );
}
