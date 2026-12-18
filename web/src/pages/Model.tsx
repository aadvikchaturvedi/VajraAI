import { useState } from 'react';
import { CartesianGrid, Line, LineChart, ReferenceDot, ResponsiveContainer, Scatter, ScatterChart, Tooltip, XAxis, YAxis, ZAxis } from 'recharts';
import { useEvaluation, useModels } from '../api/hooks';
import type { Confusion, Evaluation } from '../api/types';
import { PageHeader, Panel, Segmented } from '../components/Panel';
import { Q } from '../components/States';
import { ChartTip, axis, grid } from '../components/charts';
import { DECISION_META } from '../lib/decision';
import { date, int, pct } from '../lib/format';

type Op = 'step_up' | 'review' | 'block';
const OPS: { k: Op; d: 'STEP_UP' | 'REVIEW' | 'BLOCK'; label: string }[] = [
  { k: 'step_up', d: 'STEP_UP', label: 'Step-up' },
  { k: 'review', d: 'REVIEW', label: 'Review' },
  { k: 'block', d: 'BLOCK', label: 'Block' },
];

export default function Model() {
  const models = useModels();
  const [id, setId] = useState<string>('champion');
  const ev = useEvaluation(id);
  return (
    <>
      <PageHeader
        title="Model"
        actions={
          models.data && models.data.items.length > 1 ? (
            <label className="flex items-center gap-2 text-sm">
              <span className="text-ink-3">Model</span>
              <select className="field w-auto" value={id} onChange={(e) => setId(e.target.value)}>
                <option value="champion">Current champion</option>
                {models.data.items.map((m) => (
                  <option key={String(m.id)} value={String(m.id)}>
                    {m.version}
                  </option>
                ))}
              </select>
            </label>
          ) : undefined
        }
      >
        Honest numbers from an untouched holdout: the model never saw these transactions, and its cut-offs were set on a separate validation period.
      </PageHeader>
      <Q q={ev} rows={10}>
        {(d) => <Body e={d.evaluation} version={d.version} champion={d.is_champion} />}
      </Q>
      <Registry />
    </>
  );
}

function Body({ e, version, champion }: { e: Evaluation; version: string; champion: boolean }) {
  const [op, setOp] = useState<Op>('review');
  const c = e.confusion[op];
  return (
    <div className="space-y-6">
      <dl className="grid grid-cols-2 overflow-hidden rounded-lg border border-rule bg-surface md:grid-cols-4">
        {[
          { k: 'ROC-AUC', v: e.roc_auc.toFixed(3), n: 'chance of ranking a fraud above a legitimate transaction' },
          { k: 'PR-AUC', v: e.pr_auc.toFixed(3), n: `against a ${pct(e.prevalence, 2)} baseline for random ranking` },
          { k: 'Calibration error', v: e.ece.toFixed(4), n: 'gap between predicted and observed fraud rate' },
          { k: 'Holdout', v: int(e.rows), n: `${int(e.positives)} fraud, ${pct(e.prevalence, 2)} prevalence` },
        ].map((x) => (
          <div key={x.k} className="border-b border-r border-rule px-4 py-3.5 md:border-b-0 [&:nth-child(4)]:border-r-0">
            <dt className="text-sm text-ink-3">{x.k}</dt>
            <dd className="display num mt-1 text-3xl font-semibold">{x.v}</dd>
            <dd className="mt-0.5 text-xs text-ink-3">{x.n}</dd>
          </div>
        ))}
      </dl>
      <p className="text-sm text-ink-3">
        {version}, {e.variant} feature set{champion ? ', current champion' : ''}.
      </p>

      <Panel
        title="Operating points"
        description="Each decision band is a cut-off on the score. Pick one to see its trade-off on the curves and its confusion matrix."
        actions={<Segmented label="Operating point" value={op} onChange={setOp} options={OPS.map((o) => ({ value: o.k, label: o.label }))} />}
      >
        <div className="grid gap-6 lg:grid-cols-[1fr_17rem]">
          <div className="overflow-x-auto">
            <table className="table">
              <thead>
                <tr>
                  <th className="pl-0">Band</th>
                  <th className="text-right">Cut-off</th>
                  <th className="text-right">Precision</th>
                  <th className="text-right">Recall</th>
                  <th className="text-right">Alert rate</th>
                  <th className="text-right">False-positive rate</th>
                  <th className="text-right">Value caught</th>
                  <th className="pr-0 text-right">FP per TP</th>
                </tr>
              </thead>
              <tbody>
                {OPS.map((o) => {
                  const x = e.confusion[o.k];
                  const sel = o.k === op;
                  return (
                    <tr key={o.k} className={sel ? 'bg-sunken' : ''} aria-selected={sel}>
                      <td className="pl-0">
                        <button type="button" onClick={() => setOp(o.k)} className="inline-flex items-center gap-2 font-semibold" style={{ color: DECISION_META[o.d].color }}>
                          <span aria-hidden className="size-2.5 rounded-sm" style={{ background: DECISION_META[o.d].color }} />
                          {o.label}
                        </button>
                      </td>
                      <td className="num text-right">{x.threshold.toFixed(3)}</td>
                      <td className="num text-right">{pct(x.precision)}</td>
                      <td className="num text-right">{pct(x.recall)}</td>
                      <td className="num text-right">{pct(x.alert_rate, 2)}</td>
                      <td className="num text-right">{pct(x.fpr, 2)}</td>
                      <td className="num text-right">{pct(x.value_detection_rate)}</td>
                      <td className="num pr-0 text-right">{x.fp_to_tp.toFixed(2)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p className="mt-3 text-xs text-ink-3">
              How the cut-offs were chosen (on validation only): block, {e.thresholds.basis.block}; review, {e.thresholds.basis.review}; step-up, {e.thresholds.basis.step_up}.
            </p>
          </div>
          <ConfusionMatrix c={c} label={OPS.find((o) => o.k === op)!.label} />
        </div>
      </Panel>

      <div className="grid gap-6 xl:grid-cols-2">
        <Curve
          title="ROC curve"
          description="True-positive rate against false-positive rate. The diagonal is random guessing."
          points={e.roc_points}
          xLabel="False-positive rate"
          yLabel="Recall"
          diagonal
          op={OPS.map((o) => ({ ...o, x: e.confusion[o.k].fpr, y: e.confusion[o.k].recall }))}
          selected={op}
        />
        <Curve
          title="Precision-recall curve"
          description="The honest view for rare events: how clean the alerts are as you catch more fraud."
          points={e.pr_points}
          xLabel="Recall"
          yLabel="Precision"
          baseline={e.prevalence}
          op={OPS.map((o) => ({ ...o, x: e.confusion[o.k].recall, y: e.confusion[o.k].precision }))}
          selected={op}
        />
      </div>

      <div className="grid gap-6 xl:grid-cols-2">
        <Calibration e={e} />
        <Importance e={e} />
      </div>

      <div className="grid gap-6 xl:grid-cols-3">
        <PrecisionAtK e={e} />
        <Segments e={e} />
        <Variants e={e} />
      </div>

      <Contract e={e} />
    </div>
  );
}

function ConfusionMatrix({ c, label }: { c: Confusion; label: string }) {
  const cells = [
    { k: 'Caught fraud', v: c.tp, tone: 'var(--allow)', note: 'true positives' },
    { k: 'Missed fraud', v: c.fn, tone: 'var(--block)', note: 'false negatives' },
    { k: 'Wrongly flagged', v: c.fp, tone: 'var(--step)', note: 'false positives' },
    { k: 'Correctly passed', v: c.tn, tone: 'var(--ink-3)', note: 'true negatives' },
  ];
  return (
    <figure>
      <figcaption className="mb-2 text-sm font-semibold">{label} cut-off on the holdout</figcaption>
      <div className="grid grid-cols-2 gap-1.5" role="table" aria-label={`Confusion matrix at the ${label} cut-off`}>
        {cells.map((x) => (
          <div key={x.k} role="cell" className="rounded-md border border-rule bg-paper px-3 py-2.5">
            <p className="display num text-2xl font-semibold" style={{ color: x.tone }}>
              {int(x.v)}
            </p>
            <p className="text-xs font-medium">{x.k}</p>
            <p className="text-[11px] text-ink-3">{x.note}</p>
          </div>
        ))}
      </div>
    </figure>
  );
}

function Curve({
  title,
  description,
  points,
  xLabel,
  yLabel,
  op,
  selected,
  diagonal,
  baseline,
}: {
  title: string;
  description: string;
  points: [number, number][];
  xLabel: string;
  yLabel: string;
  op: { k: Op; d: 'STEP_UP' | 'REVIEW' | 'BLOCK'; label: string; x: number; y: number }[];
  selected: Op;
  diagonal?: boolean;
  baseline?: number;
}) {
  const data = points.map(([x, y]) => ({ x, y }));
  return (
    <Panel
      title={title}
      description={description}
      table={
        <table className="table">
          <thead>
            <tr>
              <th>Operating point</th>
              <th className="text-right">{xLabel}</th>
              <th className="text-right">{yLabel}</th>
            </tr>
          </thead>
          <tbody>
            {op.map((o) => (
              <tr key={o.k}>
                <td>{o.label}</td>
                <td className="num text-right">{pct(o.x, 2)}</td>
                <td className="num text-right">{pct(o.y, 2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      }
    >
      <div className="h-72">
        <ResponsiveContainer>
          <LineChart data={data} margin={{ top: 8, right: 12, bottom: 18, left: -4 }}>
            <CartesianGrid {...grid} vertical />
            <XAxis dataKey="x" type="number" domain={[0, 1]} ticks={[0, 0.25, 0.5, 0.75, 1]} {...axis} label={{ value: xLabel, position: 'insideBottom', offset: -10, fill: 'var(--ink-3)', fontSize: 12 }} />
            <YAxis type="number" domain={[0, 1]} ticks={[0, 0.25, 0.5, 0.75, 1]} {...axis} />
            <Tooltip
              content={({ active, payload }) => {
                const p = payload?.[0]?.payload as { x: number; y: number } | undefined;
                return <ChartTip active={active} rows={p ? [{ name: xLabel, value: pct(p.x, 1) }, { name: yLabel, value: pct(p.y, 1) }] : []} />;
              }}
            />
            {diagonal && <Line data={[{ x: 0, y: 0 }, { x: 1, y: 1 }]} dataKey="y" stroke="var(--rule)" strokeDasharray="4 4" dot={false} isAnimationActive={false} />}
            {baseline != null && <Line data={[{ x: 0, y: baseline }, { x: 1, y: baseline }]} dataKey="y" stroke="var(--rule)" strokeDasharray="4 4" dot={false} isAnimationActive={false} />}
            <Line dataKey="y" stroke="var(--ink)" strokeWidth={2} dot={false} isAnimationActive={false} />
            {op.map((o) => (
              <ReferenceDot
                key={o.k}
                x={o.x}
                y={o.y}
                r={o.k === selected ? 7 : 4.5}
                fill={DECISION_META[o.d].color}
                stroke="var(--surface)"
                strokeWidth={2}
                label={o.k === selected ? { value: o.label, position: 'right', fill: DECISION_META[o.d].color, fontSize: 12, fontWeight: 600 } : undefined}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </Panel>
  );
}

function Calibration({ e }: { e: Evaluation }) {
  const data = e.calibration_bins.filter((b) => b.count > 0).map((b) => ({ x: b.mean_pred, y: b.observed, n: b.count }));
  return (
    <Panel
      title="Calibration"
      description="Predicted fraud rate against what actually happened, per score bin. Points on the diagonal mean a score of 0.3 really is a 30% chance."
      table={
        <table className="table">
          <thead>
            <tr>
              <th>Score bin</th>
              <th className="text-right">Transactions</th>
              <th className="text-right">Predicted</th>
              <th className="text-right">Observed</th>
            </tr>
          </thead>
          <tbody>
            {e.calibration_bins.map((b) => (
              <tr key={b.lo}>
                <td className="num">
                  {b.lo.toFixed(2)}–{b.hi.toFixed(2)}
                </td>
                <td className="num text-right">{int(b.count)}</td>
                <td className="num text-right">{pct(b.mean_pred, 2)}</td>
                <td className="num text-right">{pct(b.observed, 2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      }
    >
      <div className="h-72">
        <ResponsiveContainer>
          <ScatterChart margin={{ top: 8, right: 12, bottom: 18, left: -4 }}>
            <CartesianGrid {...grid} vertical />
            <XAxis dataKey="x" type="number" domain={[0, 1]} ticks={[0, 0.25, 0.5, 0.75, 1]} {...axis} label={{ value: 'Predicted', position: 'insideBottom', offset: -10, fill: 'var(--ink-3)', fontSize: 12 }} />
            <YAxis dataKey="y" type="number" domain={[0, 1]} ticks={[0, 0.25, 0.5, 0.75, 1]} {...axis} />
            <ZAxis dataKey="n" range={[40, 400]} scale="log" />
            <Tooltip
              content={({ active, payload }) => {
                const p = payload?.[0]?.payload as { x: number; y: number; n: number } | undefined;
                return (
                  <ChartTip
                    active={active}
                    rows={p ? [{ name: 'Predicted', value: pct(p.x, 2) }, { name: 'Observed', value: pct(p.y, 2) }, { name: 'Transactions', value: int(p.n) }] : []}
                  />
                );
              }}
            />
            <Scatter data={[{ x: 0, y: 0 }, { x: 1, y: 1 }]} line={{ stroke: 'var(--rule)', strokeDasharray: '4 4' }} shape={() => <g />} isAnimationActive={false} />
            <Scatter data={data} fill="var(--review)" isAnimationActive={false} />
          </ScatterChart>
        </ResponsiveContainer>
      </div>
      <p className="text-xs text-ink-3">Dot size shows how many transactions fall in the bin.</p>
    </Panel>
  );
}

function Importance({ e }: { e: Evaluation }) {
  const rows = e.feature_importance.slice(0, 14);
  const max = Math.max(...rows.map((r) => r.gain), 1);
  const vendorShare = e.feature_importance.filter((f) => f.feature.startsWith('x_')).reduce((s, f) => s + f.gain, 0) / e.feature_importance.reduce((s, f) => s + f.gain, 0);
  return (
    <Panel
      title="What the model relies on"
      description={`Top features by split gain. Features starting with x_ are IEEE-CIS vendor signals a bank would not have; they carry ${pct(vendorShare, 0)} of total gain.`}
    >
      <ul className="space-y-1.5">
        {rows.map((r) => (
          <li key={r.feature} className="grid grid-cols-[minmax(8rem,13rem)_1fr] items-center gap-3 text-sm">
            <span className="truncate">{r.feature}</span>
            <span className="flex items-center gap-2">
              <span aria-hidden className="h-3 rounded-sm" style={{ width: `${(r.gain / max) * 100}%`, background: r.feature.startsWith('x_') ? 'var(--guilloche)' : 'var(--ink-2)' }} />
              <span className="num text-xs text-ink-3">{int(r.gain)}</span>
            </span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function PrecisionAtK({ e }: { e: Evaluation }) {
  return (
    <Panel title="Precision at k" description="If analysts work only the top k scores, how many are real fraud.">
      <table className="table">
        <thead>
          <tr>
            <th className="pl-0">Top k</th>
            <th className="text-right">Precision</th>
            <th className="pr-0 text-right">Recall</th>
          </tr>
        </thead>
        <tbody>
          {e.precision_at_k.map((r) => (
            <tr key={r.k}>
              <td className="num pl-0">{int(r.k)}</td>
              <td className="num text-right font-semibold">{pct(r.precision)}</td>
              <td className="num pr-0 text-right">{pct(r.recall)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Panel>
  );
}

function Segments({ e }: { e: Evaluation }) {
  const s = e.segments;
  const rows = [
    { k: 'Card seen in training', v: s.card_seen_in_train },
    { k: 'Card never seen', v: s.card_unseen_in_train },
  ].filter((r) => r.v);
  return (
    <Panel title="New versus known cards" description="Does the model still work on cards it has never seen?">
      <table className="table">
        <thead>
          <tr>
            <th className="pl-0">Segment</th>
            <th className="text-right">Rows</th>
            <th className="text-right">ROC-AUC</th>
            <th className="pr-0 text-right">PR-AUC</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.k}>
              <td className="pl-0">{r.k}</td>
              <td className="num text-right">{int(r.v.rows)}</td>
              <td className="num text-right">{r.v.roc_auc.toFixed(3)}</td>
              <td className="num pr-0 text-right">{r.v.pr_auc.toFixed(3)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2 text-xs text-ink-3">The unseen segment is small ({int(s.card_unseen_in_train?.positives)} fraud), so treat its numbers with care.</p>
    </Panel>
  );
}

function Variants({ e }: { e: Evaluation }) {
  const v = e.variant_comparison;
  if (!v) return null;
  const full = v.full;
  const can = v.canonical;
  return (
    <Panel title="What a bank would actually get" description="The same model trained only on fields a bank sends, without IEEE vendor signals.">
      <table className="table">
        <thead>
          <tr>
            <th className="pl-0">Feature set</th>
            <th className="text-right">ROC-AUC</th>
            <th className="pr-0 text-right">PR-AUC</th>
          </tr>
        </thead>
        <tbody>
          {full && (
            <tr>
              <td className="pl-0">Full (demonstrator)</td>
              <td className="num text-right">{full.roc_auc.toFixed(3)}</td>
              <td className="num pr-0 text-right">{full.pr_auc.toFixed(3)}</td>
            </tr>
          )}
          {can && (
            <tr>
              <td className="pl-0">Bank fields only</td>
              <td className="num text-right">{can.roc_auc.toFixed(3)}</td>
              <td className="num pr-0 text-right">{can.pr_auc.toFixed(3)}</td>
            </tr>
          )}
        </tbody>
      </table>
      {full && can && (
        <p className="mt-2 text-sm text-ink-2">
          PR-AUC drops by <span className="font-semibold text-block">{pct(1 - can.pr_auc / full.pr_auc, 0)}</span> without vendor signals. Production needs a model trained on the bank’s own history.
        </p>
      )}
    </Panel>
  );
}

function Contract({ e }: { e: Evaluation }) {
  const dc = e.data_contract;
  const b = e.split?.boundaries;
  return (
    <Panel title="Training data and split" description="Where the numbers come from.">
      {b && (
        <figure className="mb-6">
          <figcaption className="mb-2 text-sm font-semibold">Time-ordered split with {e.split?.gap_days}-day gaps, so no future data leaks into training</figcaption>
          <SplitBar b={b} />
        </figure>
      )}
      {dc && (
        <div className="grid gap-6 lg:grid-cols-2">
          <div>
            <dl className="grid grid-cols-[11rem_1fr] gap-y-1.5 text-sm">
              <dt className="text-ink-3">Labelled rows</dt>
              <dd className="num">{int(dc.rows)}</dd>
              <dt className="text-ink-3">Fraud rows</dt>
              <dd className="num">{int(dc.positives)}</dd>
              <dt className="text-ink-3">Measured fraud rate</dt>
              <dd className="num font-semibold">{pct(dc.prevalence, 3)}</dd>
              <dt className="text-ink-3">Previously reported rate</dt>
              <dd className="num">{pct(dc.legacy_reported_prevalence, 2)}</dd>
              <dt className="text-ink-3">Rows rejected</dt>
              <dd className="num">{int(dc.rejected_rows)}</dd>
              <dt className="text-ink-3">Identity data present</dt>
              <dd className="num">{pct(dc.identity_populated_share)}</dd>
            </dl>
            <p className="mt-3 max-w-prose text-sm text-ink-2">{dc.legacy_discrepancy_explanation}</p>
          </div>
          <div>
            <h3 className="mb-2 text-sm font-semibold text-ink-2">Missing values per field</h3>
            <ul className="space-y-1.5">
              {Object.entries(dc.null_rates)
                .sort((a, b) => b[1] - a[1])
                .map(([k, v]) => (
                  <li key={k} className="grid grid-cols-[8.5rem_1fr_3.5rem] items-center gap-3 text-sm">
                    <span>{k}</span>
                    <span className="h-2 rounded-sm bg-sunken" aria-hidden>
                      <span className="block h-full rounded-sm bg-step" style={{ width: `${v * 100}%`, opacity: 0.7 }} />
                    </span>
                    <span className="num text-right text-ink-2">{pct(v, 0)}</span>
                  </li>
                ))}
            </ul>
          </div>
        </div>
      )}
    </Panel>
  );
}

function SplitBar({ b }: { b: Record<string, number> }) {
  // Segments sized by row share (60/20/20); each gap sized against the validation period's duration.
  const valDur = Math.max(1, b.val_end - b.val_start);
  const g1 = ((b.val_start - b.train_end) / valDur) * 20;
  const g2 = ((b.holdout_start - b.val_end) / valDur) * 20;
  const total = 100 + g1 + g2;
  const segs = [
    { label: 'Train, 60% of rows', size: 60, bg: 'var(--ink-2)' },
    { label: `${Math.round((b.val_start - b.train_end) / 86400)}-day gap`, size: g1, bg: '' },
    { label: 'Validation, 20%', size: 20, bg: 'var(--review)' },
    { label: `${Math.round((b.holdout_start - b.val_end) / 86400)}-day gap`, size: g2, bg: '' },
    { label: 'Holdout, 20%', size: 20, bg: 'var(--allow)' },
  ];
  return (
    <>
      <ol className="flex h-9 overflow-hidden rounded-md border border-rule text-xs font-semibold">
        {segs.map((s, i) => (
          <li
            key={i}
            className="flex items-center justify-center overflow-hidden whitespace-nowrap"
            style={{
              width: `${(s.size / total) * 100}%`,
              background: s.bg || 'repeating-linear-gradient(135deg, var(--sunken) 0 4px, transparent 4px 8px)',
              color: s.bg ? 'var(--surface)' : 'var(--ink-3)',
            }}
            title={s.label}
          >
            <span className={s.bg ? '' : 'sr-only'}>{s.label}</span>
          </li>
        ))}
      </ol>
      <p className="mt-1.5 text-xs text-ink-3">Training fits the model, validation sets calibration and cut-offs, and every metric on this page comes from the holdout alone.</p>
    </>
  );
}

function Registry() {
  const q = useModels();
  return (
    <Panel title="Registered models" className="mt-6" flush>
      <Q q={q} isEmpty={(d) => d.items.length === 0}>
        {(d) => (
          <div className="overflow-x-auto">
            <table className="table">
              <thead>
                <tr>
                  <th className="pl-4">Version</th>
                  <th>Feature set</th>
                  <th className="text-right">ROC-AUC</th>
                  <th className="text-right">PR-AUC</th>
                  <th>Registered</th>
                  <th className="pr-4">Integrity hash</th>
                </tr>
              </thead>
              <tbody>
                {d.items.map((m) => (
                  <tr key={String(m.id)}>
                    <td className="pl-4 font-medium">
                      {m.version}
                      {m.is_champion && <span className="ml-2 rounded border border-allow px-1.5 text-xs font-semibold text-allow">Champion</span>}
                    </td>
                    <td>{m.variant}</td>
                    <td className="num text-right">{m.roc_auc?.toFixed(3) ?? '–'}</td>
                    <td className="num text-right">{m.pr_auc?.toFixed(3) ?? '–'}</td>
                    <td className="whitespace-nowrap">{date(m.registered_at)}</td>
                    <td className="num pr-4 text-xs text-ink-3" title={m.model_sha256}>
                      sha256 {m.model_sha256.slice(0, 12)}…
                    </td>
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
