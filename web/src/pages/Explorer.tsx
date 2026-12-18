import { useState } from 'react';
import { Bar, BarChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { useBreakdown, useEvaluation, useRuleHits, useScoreHistogram, useTopEntities , useIsLabelled } from '../api/hooks';
import type { Dimension, EntityKind, RuleHitRow } from '../api/types';
import { useScope } from '../scope/ScopeContext';
import { Token } from '../components/Badges';
import { PageHeader, Panel, Segmented } from '../components/Panel';
import { ScopeBar } from '../components/ScopeBar';
import { Empty, Q } from '../components/States';
import { ChartTip, Legend, axis, grid } from '../components/charts';
import { DECISION_META } from '../lib/decision';
import { int, money, pct, short } from '../lib/format';
import { reasonText } from '../lib/reasons';

export default function Explorer() {
  const hist = useScoreHistogram(40);
  return (
    <>
      <PageHeader title="Analytics">
        Where the risk sits: how scores spread, which segments get flagged, which entities repeat and which rules carry their weight.
      </PageHeader>
      <ScopeBar meta={hist.data} />
      <div className="space-y-6">
        <Histogram />
        <div className="grid gap-6 xl:grid-cols-2">
          <Breakdowns />
          <Entities />
        </div>
        <Rules />
      </div>
    </>
  );
}

function Histogram() {
  const q = useScoreHistogram(40);
  const champ = useEvaluation('champion');
  const [scale, setScale] = useState<'log' | 'linear'>('log');
  const labelled = useIsLabelled();
  const th = champ.data?.evaluation.thresholds;
  const data = (q.data?.items ?? []).map((b) => ({
    mid: +((b.lo + b.hi) / 2).toFixed(3),
    range: `${b.lo.toFixed(3)}–${b.hi.toFixed(3)}`,
    count: b.count,
    // log scale cannot draw zero; clamp to a sliver and keep the real value for the tooltip
    fraud: b.fraud ?? 0,
    legit: b.legit ?? 0,
  }));
  return (
    <Panel
      title="Score distribution"
      description={
        labelled
          ? 'Calibrated scores in 40 bins, split by label. A good model pushes fraud to the right and keeps legitimate traffic near zero.'
          : 'Calibrated scores in 40 bins. Dashed lines are the champion’s step-up, review and block cut-offs.'
      }
      actions={
        <Segmented
          label="Vertical scale"
          value={scale}
          onChange={setScale}
          options={[
            { value: 'log', label: 'Log' },
            { value: 'linear', label: 'Linear' },
          ]}
        />
      }
      table={
        <table className="table">
          <thead>
            <tr>
              <th>Score range</th>
              <th className="text-right">Transactions</th>
              {labelled && <th className="text-right">Fraud</th>}
              {labelled && <th className="text-right">Legitimate</th>}
            </tr>
          </thead>
          <tbody>
            {data.map((b) => (
              <tr key={b.range}>
                <td className="num">{b.range}</td>
                <td className="num text-right">{int(b.count)}</td>
                {labelled && <td className="num text-right">{int(b.fraud)}</td>}
                {labelled && <td className="num text-right">{int(b.legit)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      }
    >
      <Q q={q} rows={6} isEmpty={(d) => d.total === 0} empty={<Empty title="No scored transactions in this scope." />}>
        {(d) => (
          <>
            <div className="h-72">
              <ResponsiveContainer>
                <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: -6 }} barCategoryGap={1}>
                  <CartesianGrid {...grid} />
                  <XAxis dataKey="mid" type="number" domain={[0, 1]} ticks={[0, 0.2, 0.4, 0.6, 0.8, 1]} {...axis} />
                  <YAxis
                    {...axis}
                    scale={scale === 'log' ? 'log' : 'linear'}
                    domain={scale === 'log' ? [0.8, 'auto'] : [0, 'auto']}
                    allowDataOverflow
                    tickFormatter={(v) => short(v)}
                  />
                  <Tooltip
                    cursor={{ fill: 'var(--sunken)' }}
                    content={({ active, payload }) => {
                      const p = payload?.[0]?.payload as (typeof data)[number] | undefined;
                      return (
                        <ChartTip
                          active={active}
                          label={p ? `Score ${p.range}` : ''}
                          rows={
                            p
                              ? labelled
                                ? [
                                    { name: 'Fraud', value: int(p.fraud), color: 'var(--fraud)' },
                                    { name: 'Legitimate', value: int(p.legit), color: 'var(--legit)' },
                                  ]
                                : [{ name: 'Transactions', value: int(p.count), color: 'var(--ink-2)' }]
                              : []
                          }
                        />
                      );
                    }}
                  />
                  {th &&
                    (['step_up', 'review', 'block'] as const).map((k) => (
                      <ReferenceLine key={k} x={th[k]} stroke={DECISION_META[k === 'step_up' ? 'STEP_UP' : k === 'review' ? 'REVIEW' : 'BLOCK'].color} strokeDasharray="4 4" />
                    ))}
                  {labelled ? (
                    <>
                      <Bar dataKey="legit" stackId="s" fill="var(--legit)" isAnimationActive={false} />
                      <Bar dataKey="fraud" stackId="s" fill="var(--fraud)" isAnimationActive={false} />
                    </>
                  ) : (
                    <Bar dataKey="count" fill="var(--ink-2)" isAnimationActive={false} />
                  )}
                </BarChart>
              </ResponsiveContainer>
            </div>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <Legend
                items={[
                  ...(labelled
                    ? [
                        { label: 'Labelled fraud', color: 'var(--fraud)' },
                        { label: 'Labelled legitimate', color: 'var(--legit)' },
                      ]
                    : [{ label: 'Transactions', color: 'var(--ink-2)' }]),
                  { label: 'Step-up cut-off', color: 'var(--step)', dashed: true },
                  { label: 'Review cut-off', color: 'var(--review)', dashed: true },
                  { label: 'Block cut-off', color: 'var(--block)', dashed: true },
                ]}
              />
              <span className="num text-xs text-ink-3">
                {int(d.total)} scored{d.unscored ? `, ${int(d.unscored)} unscored` : ''}
              </span>
            </div>
          </>
        )}
      </Q>
    </Panel>
  );
}

const DIMS: { value: Dimension; label: string }[] = [
  { value: 'product_type', label: 'Product' },
  { value: 'device_type', label: 'Device' },
  { value: 'email_domain', label: 'Email domain' },
  { value: 'channel', label: 'Channel' },
];

function Breakdowns() {
  const { scope } = useScope();
  const dims = DIMS.filter((d) => d.value !== 'channel' || scope.source === 'live');
  const [dim, setDim] = useState<Dimension>('product_type');
  const active = dims.some((d) => d.value === dim) ? dim : 'product_type';
  const q = useBreakdown(active);
  const labelled = useIsLabelled();
  return (
    <Panel
      title="Segments"
      description={labelled ? 'Volume per segment, with the labelled fraud rate and the share the engine flagged.' : 'Volume per segment and the share the engine flagged.'}
      actions={
        <label className="flex items-center gap-2 text-sm">
          <span className="sr-only">Segment by</span>
          <select className="field h-8 w-auto" value={active} onChange={(e) => setDim(e.target.value as Dimension)}>
            {dims.map((d) => (
              <option key={d.value} value={d.value}>
                {d.label}
              </option>
            ))}
          </select>
        </label>
      }
    >
      <Q q={q} isEmpty={(d) => d.items.length === 0}>
        {(d) => {
          const rows = d.items.slice(0, 10);
          const max = Math.max(...rows.map((r) => r.count), 1);
          return (
            <table className="table">
              <thead>
                <tr>
                  <th className="pl-0">Segment</th>
                  <th>Volume</th>
                  <th className="text-right">Flagged</th>
                  {labelled && <th className="pr-0 text-right">Fraud rate</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.value}>
                    <td className="pl-0 font-medium">{r.value}</td>
                    <td className="w-[40%]">
                      <span className="flex items-center gap-2">
                        <span aria-hidden className="h-2 rounded-sm bg-ink-2" style={{ width: `${Math.max(2, (r.count / max) * 100)}%`, opacity: 0.6 }} />
                        <span className="num text-xs text-ink-2">{int(r.count)}</span>
                      </span>
                    </td>
                    <td className="num text-right" style={{ color: r.flagged ? 'var(--review)' : undefined }}>
                      {pct(r.count ? r.flagged / r.count : null)}
                    </td>
                    {labelled && <td className="num pr-0 text-right font-semibold">{pct(r.fraud_rate)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          );
        }}
      </Q>
    </Panel>
  );
}

const ENTS: { value: EntityKind; label: string }[] = [
  { value: 'card', label: 'Cards' },
  { value: 'uid', label: 'Identities' },
  { value: 'email_domain', label: 'Email domains' },
  { value: 'device', label: 'Devices' },
];

function Entities() {
  const [ent, setEnt] = useState<EntityKind>('card');
  const q = useTopEntities(ent, 12);
  const labelled = useIsLabelled();
  const masked = ent === 'card' || ent === 'uid';
  return (
    <Panel
      title="Repeat offenders"
      description="Entities ranked by how often they were flagged. Card and identity tokens are masked."
      actions={
        <label className="flex items-center gap-2 text-sm">
          <span className="sr-only">Entity type</span>
          <select className="field h-8 w-auto" value={ent} onChange={(e) => setEnt(e.target.value as EntityKind)}>
            {ENTS.map((d) => (
              <option key={d.value} value={d.value}>
                {d.label}
              </option>
            ))}
          </select>
        </label>
      }
    >
      <Q q={q} isEmpty={(d) => d.items.length === 0}>
        {(d) => (
          <table className="table">
            <thead>
              <tr>
                <th className="pl-0">{ENTS.find((e) => e.value === ent)?.label.replace(/s$/, '')}</th>
                <th className="text-right">Txns</th>
                <th className="text-right">Flagged</th>
                {labelled && <th className="text-right">Fraud</th>}
                <th className="pr-0 text-right">Value</th>
              </tr>
            </thead>
            <tbody>
              {d.items.map((r) => (
                <tr key={r.entity}>
                  <td className="pl-0">{masked ? <Token value={r.entity} label={ent === 'card' ? 'Card token' : 'Identity token'} /> : r.entity}</td>
                  <td className="num text-right">{int(r.count)}</td>
                  <td className="num text-right font-semibold" style={{ color: r.flagged ? 'var(--review)' : undefined }}>
                    {int(r.flagged)}
                  </td>
                  {labelled && <td className="num text-right">{int(r.fraud)}</td>}
                  <td className="num pr-0 text-right">{money(r.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Q>
    </Panel>
  );
}

function Rules() {
  const q = useRuleHits();
  return (
    <Panel
      title="Rule performance"
      description="How often each deterministic rule fired, and how often it could not run because an input was missing (unknown). Shadow rules are logged but do not affect decisions."
    >
      <Q q={q} isEmpty={(d) => d.active.length + d.shadow.length === 0} empty={<Empty title="No rule fired in this scope." />}>
        {(d) => (
          <div className="grid gap-8 lg:grid-cols-2">
            <RuleList title="Active rules" rows={d.active} total={d.total} />
            <RuleList title="Shadow rules" rows={d.shadow} total={d.total} emptyText="No shadow rules are configured or none fired." />
          </div>
        )}
      </Q>
    </Panel>
  );
}

function RuleList({ title, rows, total, emptyText }: { title: string; rows: RuleHitRow[]; total: number; emptyText?: string }) {
  const max = Math.max(...rows.map((r) => r.hits + r.unknown), 1);
  return (
    <div>
      <h3 className="mb-2 text-sm font-semibold text-ink-2">{title}</h3>
      {rows.length === 0 ? (
        <p className="text-sm text-ink-3">{emptyText}</p>
      ) : (
        <ul className="space-y-3">
          {rows.map((r) => (
            <li key={`${r.rule_id}-${r.ruleset_version}`}>
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <span className="font-medium" title={reasonText(`RULE_${r.rule_id}`)}>
                  {r.rule_id.replaceAll('_', ' ').toLowerCase()}
                </span>
                <span className="num text-xs text-ink-2">
                  {int(r.hits)} fired ({pct(total ? r.hits / total : null, 2)}), {int(r.unknown)} unknown
                </span>
              </div>
              <div className="mt-1 flex h-2 overflow-hidden rounded-sm bg-sunken" aria-hidden>
                <span style={{ width: `${(r.hits / max) * 100}%`, background: 'var(--review)' }} />
                <span style={{ width: `${(r.unknown / max) * 100}%`, background: 'var(--step)', opacity: 0.45 }} />
              </div>
            </li>
          ))}
        </ul>
      )}
      {rows.length > 0 && (
        <div className="mt-3">
          <Legend
            items={[
              { label: 'Fired', color: 'var(--review)' },
              { label: 'Unknown (input missing)', color: 'color-mix(in srgb, var(--step) 45%, transparent)' },
            ]}
          />
        </div>
      )}
    </div>
  );
}
