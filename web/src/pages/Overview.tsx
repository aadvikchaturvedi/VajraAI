import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { useAuth } from '../auth/AuthContext';
import { can } from '../auth/permissions';
import { useEvaluation, useOverview, useRiskDistribution, useTapeRows, useTimeseries, useTopEntities , useIsLabelled } from '../api/hooks';
import type { Decision, Overview as OverviewT } from '../api/types';
import { useScope } from '../scope/ScopeContext';
import { DecisionTape } from '../components/DecisionTape';
import { PageHeader, Panel, Segmented } from '../components/Panel';
import { ScopeBar } from '../components/ScopeBar';
import { Empty, Q } from '../components/States';
import { ChartTip, Legend, axis, grid } from '../components/charts';
import { Token } from '../components/Badges';
import { DECISIONS, DECISION_META, RISK_META } from '../lib/decision';
import { bucketLabel, int, money, pct, short } from '../lib/format';

export default function Overview() {
  const { user } = useAuth();
  const { scope, key: scopeKey } = useScope();
  const ov = useOverview();
  const seeRows = can(user?.role, 'decisions');
  const tape = useTapeRows(seeRows);
  const champ = useEvaluation('champion');
  const live = scope.source === 'live';

  return (
    <>
      <PageHeader title="Overview">
        What the decision engine has done{live ? ' on live traffic' : ' on the scored dataset'}: every transaction gets Allow, Step-up, Review or
        Block, and Review and Block raise an alert for an analyst.
      </PageHeader>
      <ScopeBar meta={ov.data} />

      {seeRows && (
        <Panel
          className="mb-6"
          title="Decision tape"
          description={`The ${tape.data?.length ?? ''} ${live ? 'most recent decisions' : 'earliest transactions in the dataset, in event order'}. Height is the calibrated fraud score${live ? '' : '; a dot marks transactions labelled fraud'}.`}
          table={
            tape.data && (
              <table className="table">
                <thead>
                  <tr>
                    <th>Transaction</th>
                    <th>Decision</th>
                    <th className="text-right">Score</th>
                    <th className="text-right">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {tape.data
                    .slice()
                    .reverse()
                    .map((r) => (
                      <tr key={r.key}>
                        <td className="num">{r.id ? <Link className="underline" to={`/decisions/${r.id}`}>#{r.txn}</Link> : `#${r.txn}`}</td>
                        <td>{DECISION_META[r.decision].label}</td>
                        <td className="num text-right">{r.score?.toFixed(3) ?? '–'}</td>
                        <td className="num text-right">{money(r.amount)}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            )
          }
        >
          <Q q={tape} isEmpty={(d) => d.length === 0} rows={6} empty={<Empty title="No decisions yet.">Send a transaction to POST /decisions on the decision service, or replay a dataset.</Empty>}>
            {(rows) => <DecisionTape rows={rows} live={live} thresholds={champ.data?.evaluation.thresholds} />}
          </Q>
        </Panel>
      )}

      <Q q={ov} rows={3}>
        {(o) => <Figures o={o} />}
      </Q>

      <div className="mt-6 grid gap-6 xl:grid-cols-3">
        <DecisionsOverTime key={scopeKey} className="xl:col-span-2" />
        <Q q={ov} rows={5}>
          {(o) => <DecisionMix o={o} />}
        </Q>
      </div>

      <div className="mt-6 grid gap-6 xl:grid-cols-2">
        <RiskPanel />
        <TopCards />
      </div>
    </>
  );
}

function Figures({ o }: { o: OverviewT }) {
  const flaggedShare = o.volume ? o.flagged_count / o.volume : null;
  const items: { label: string; value: string; note: string; tone?: string; to?: string }[] = [
    { label: 'Transactions screened', value: int(o.volume), note: `${short(o.amount)} in value` },
    { label: 'Flagged for review or block', value: int(o.flagged_count), note: `${pct(flaggedShare, 2)} of volume, ${short(o.flagged_amount)} in value`, tone: 'var(--review)' },
    o.source === 'dataset'
      ? o.labelled_rows > 0
        ? { label: 'Labelled fraud rate', value: pct(o.fraud_rate, 2), note: `${int(o.labelled_rows)} labelled rows` }
        : { label: 'Labelled fraud rate', value: 'No labels', note: 'this dataset has no fraud labels' }
      : { label: 'Degraded decisions', value: pct(o.degraded_rate, 2), note: 'decided without the model', tone: o.degraded_rate && o.degraded_rate > 0.01 ? 'var(--step)' : undefined },
    { label: 'Open alerts', value: int(o.open_alerts), note: 'waiting for an analyst', to: '/alerts' },
    { label: 'Open cases', value: int(o.open_cases), note: 'under investigation or awaiting a checker', to: '/cases' },
  ];
  return (
    <dl className="grid grid-cols-2 overflow-hidden rounded-lg border border-rule bg-surface sm:grid-cols-3 xl:grid-cols-5">
      {items.map((i) => (
        <div key={i.label} className="border-b border-r border-rule px-4 py-3.5 last:border-r-0 xl:border-b-0">
          <dt className="text-sm text-ink-3">{i.label}</dt>
          <dd className="display num mt-1 text-3xl font-semibold" style={{ color: i.tone ?? 'var(--ink)' }}>
            {i.to ? (
              <Link to={i.to} className="hover:underline decoration-2 underline-offset-4">
                {i.value}
              </Link>
            ) : (
              i.value
            )}
          </dd>
          <dd className="mt-0.5 text-xs text-ink-3">{i.note}</dd>
        </div>
      ))}
    </dl>
  );
}

function DecisionMix({ o }: { o: OverviewT }) {
  const total = DECISIONS.reduce((s, d) => s + o.decision_mix[d], 0);
  return (
    <Panel title="Decision mix" description="Share of transactions by outcome.">
      {total === 0 ? (
        <Empty title="No decisions in this scope." />
      ) : (
        <>
          <div className="flex h-4 overflow-hidden rounded-sm" role="img" aria-label={DECISIONS.map((d) => `${DECISION_META[d].label} ${pct(o.decision_mix[d] / total)}`).join(', ')}>
            {DECISIONS.map((d) => (
              <span key={d} style={{ width: `${(o.decision_mix[d] / total) * 100}%`, background: DECISION_META[d].color }} />
            ))}
          </div>
          <table className="table mt-3">
            <tbody>
              {DECISIONS.map((d) => (
                <tr key={d}>
                  <td className="pl-0">
                    <span className="inline-flex items-center gap-2 font-medium">
                      <span aria-hidden className="size-2.5 rounded-sm" style={{ background: DECISION_META[d].color }} />
                      {DECISION_META[d].label}
                    </span>
                    <span className="block text-xs text-ink-3">{DECISION_META[d].help}</span>
                  </td>
                  <td className="num text-right">{int(o.decision_mix[d])}</td>
                  <td className="num pr-0 text-right text-ink-2">{pct(o.decision_mix[d] / total, 2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </Panel>
  );
}

function DecisionsOverTime({ className }: { className?: string }) {
  const { scope } = useScope();
  const [interval, setIv] = useState<'hour' | 'day' | 'week'>(scope.source === 'live' ? 'hour' : 'day');
  const ts = useTimeseries(interval);
  const relative = ts.data?.time_basis === 'relative';
  const labelled = useIsLabelled();
  const origin = ts.data?.items[0]?.bucket;
  const data = (ts.data?.items ?? []).map((b) => ({ ...b, label: bucketLabel(b.bucket, interval, relative, origin) }));
  const keys: [keyof (typeof data)[number], Decision][] = [
    ['allow', 'ALLOW'],
    ['step_up', 'STEP_UP'],
    ['review', 'REVIEW'],
    ['block', 'BLOCK'],
  ];
  return (
    <Panel
      className={className}
      title="Decisions over time"
      description={relative ? 'Bucketed on the dataset’s relative timeline.' : 'Bucketed by when the decision was made.'}
      actions={
        <Segmented
          label="Bucket size"
          value={interval}
          onChange={setIv}
          options={[
            { value: 'hour', label: 'Hour' },
            { value: 'day', label: 'Day' },
            { value: 'week', label: 'Week' },
          ]}
        />
      }
      table={
        <table className="table">
          <thead>
            <tr>
              <th>Bucket</th>
              <th className="text-right">Volume</th>
              {keys.map(([, d]) => (
                <th key={d} className="text-right">
                  {DECISION_META[d].label}
                </th>
              ))}
              {labelled && <th className="text-right">Labelled fraud</th>}
            </tr>
          </thead>
          <tbody>
            {data.map((b) => (
              <tr key={b.bucket}>
                <td>{b.label}</td>
                <td className="num text-right">{int(b.volume)}</td>
                {keys.map(([k, d]) => (
                  <td key={d} className="num text-right">
                    {int(b[k] as number)}
                  </td>
                ))}
                {labelled && <td className="num text-right">{int(b.fraud)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      }
    >
      <Q q={ts} rows={6} isEmpty={(d) => d.items.length === 0} empty={<Empty title="No decisions in this scope yet." />}>
        {() =>
          data.length === 1 ? (
            <p className="py-6 text-sm text-ink-2">
              {interval === 'hour'
                ? 'Every decision in this scope was made within the same hour. The shape over time appears as traffic builds up.'
                : `Everything in this scope falls in one ${interval}. Pick a smaller bucket to see the shape over time.`}
            </p>
          ) : (
            <>
              <div className="h-64">
                <ResponsiveContainer>
                  <BarChart data={data} margin={{ top: 8, right: 4, bottom: 0, left: -12 }} barCategoryGap={data.length > 60 ? 0 : '18%'}>
                    <CartesianGrid {...grid} />
                    <XAxis dataKey="label" {...axis} minTickGap={24} />
                    <YAxis {...axis} tickFormatter={(v) => short(v)} />
                    <Tooltip
                      cursor={{ fill: 'var(--sunken)' }}
                      content={({ active, payload, label }) => (
                        <ChartTip
                          active={active}
                          label={label}
                          rows={[...(payload ?? [])].reverse().map((p) => ({ name: String(p.name), value: int(p.value as number), color: p.color }))}
                        />
                      )}
                    />
                    {keys.map(([k, d]) => (
                      <Bar key={d} dataKey={k as string} name={DECISION_META[d].label} stackId="d" fill={DECISION_META[d].color} isAnimationActive={false} />
                    ))}
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <div className="mt-2">
                <Legend items={keys.map(([, d]) => ({ label: DECISION_META[d].label, color: DECISION_META[d].color }))} />
              </div>
            </>
          )
        }
      </Q>
    </Panel>
  );
}

function RiskPanel() {
  const rd = useRiskDistribution();
  const labelled = useIsLabelled();
  return (
    <Panel
      title="Risk levels"
      description={labelled ? 'Transactions per risk level, with how many were labelled fraud. Higher levels should hold a much larger fraud share.' : 'Transactions per risk level.'}
      table={
        rd.data && (
          <table className="table">
            <thead>
              <tr>
                <th>Risk level</th>
                <th className="text-right">Transactions</th>
                <th className="text-right">Value</th>
                {labelled && <th className="text-right">Labelled fraud</th>}
                {labelled && <th className="text-right">Fraud share</th>}
              </tr>
            </thead>
            <tbody>
              {rd.data.items.map((r) => (
                <tr key={r.risk_level}>
                  <td>{RISK_META[r.risk_level].label}</td>
                  <td className="num text-right">{int(r.count)}</td>
                  <td className="num text-right">{money(r.amount)}</td>
                  {labelled && <td className="num text-right">{int(r.fraud)}</td>}
                  {labelled && <td className="num text-right">{pct(r.count ? (r.fraud ?? 0) / r.count : null)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        )
      }
    >
      <Q q={rd} isEmpty={(d) => d.items.length === 0}>
        {(d) => {
          const max = Math.max(...d.items.map((r) => r.count), 1);
          return (
            <ul className="space-y-3 pt-1">
              {d.items.map((r) => {
                const share = r.count ? (r.fraud ?? 0) / r.count : 0;
                return (
                  <li key={r.risk_level} className="grid grid-cols-[5.5rem_1fr_auto] items-center gap-3">
                    <span className="text-sm font-medium">{RISK_META[r.risk_level].label}</span>
                    <span className="relative h-5 rounded-sm bg-sunken" aria-hidden>
                      <span className="absolute inset-y-0 left-0 rounded-sm" style={{ width: `${Math.max(0.6, (r.count / max) * 100)}%`, background: RISK_META[r.risk_level].color, opacity: 0.85 }} />
                    </span>
                    <span className="num w-36 text-right text-sm">
                      {int(r.count)}
                      {labelled && <span className="text-ink-3"> ({pct(share)} fraud)</span>}
                    </span>
                  </li>
                );
              })}
            </ul>
          );
        }}
      </Q>
    </Panel>
  );
}

function TopCards() {
  const te = useTopEntities('card', 8);
  const labelled = useIsLabelled();
  return (
    <Panel title="Cards with the most flags" description="Ranked by Review and Block outcomes. Card numbers are tokenised and shown masked." flush>
      <Q q={te} isEmpty={(d) => d.items.length === 0} empty={<div className="px-4"><Empty title="No card activity in this scope." /></div>}>
        {(d) => (
          <div className="overflow-x-auto">
            <table className="table">
              <thead>
                <tr>
                  <th className="pl-4">Card</th>
                  <th className="text-right">Transactions</th>
                  <th className="text-right">Flagged</th>
                  <th className="text-right">Top score</th>
                  {labelled && <th className="text-right">Fraud</th>}
                  <th className="pr-4 text-right">Value</th>
                </tr>
              </thead>
              <tbody>
                {d.items.map((r) => (
                  <tr key={r.entity}>
                    <td className="pl-4">
                      <Token value={r.entity} />
                    </td>
                    <td className="num text-right">{int(r.count)}</td>
                    <td className="num text-right font-semibold" style={{ color: r.flagged ? 'var(--review)' : undefined }}>
                      {int(r.flagged)}
                    </td>
                    <td className="num text-right">{r.max_score?.toFixed(3) ?? '–'}</td>
                    {labelled && <td className="num text-right">{int(r.fraud)}</td>}
                    <td className="num pr-4 text-right">{money(r.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Q>
    </Panel>
  );
}

