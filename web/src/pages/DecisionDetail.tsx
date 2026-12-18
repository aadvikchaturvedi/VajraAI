import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, TriangleAlert } from 'lucide-react';
import { useDecision, useEvaluation } from '../api/hooks';
import type { Contribution, DecisionDetail as DD, RuleHit } from '../api/types';
import { DecisionStamp, RiskTag, Token } from '../components/Badges';
import { PageHeader, Panel } from '../components/Panel';
import { Q } from '../components/States';
import { DECISION_META } from '../lib/decision';
import { dateTime, money, score } from '../lib/format';
import { DEGRADED_TEXT, reasonText } from '../lib/reasons';

export default function DecisionDetail() {
  const { id = '' } = useParams();
  const q = useDecision(id);
  return (
    <>
      <Link to="/decisions" className="mb-3 inline-flex items-center gap-1.5 text-sm text-ink-2 hover:text-ink">
        <ArrowLeft aria-hidden className="size-4" /> All decisions
      </Link>
      <Q q={q} rows={10}>
        {(d) => <Detail d={d} />}
      </Q>
    </>
  );
}

function Detail({ d }: { d: DD }) {
  const champ = useEvaluation('champion');
  const sameModel = champ.data?.version === d.model_version;
  const th = sameModel ? champ.data?.evaluation.thresholds : undefined;

  return (
    <>
      <PageHeader title={`Transaction #${d.transaction_id}`} actions={<DecisionStamp d={d.decision} size="lg" />}>
        Decided {dateTime(d.decided_at)} for {d.source_system}. The customer is told: <q className="font-medium text-ink">{d.customer_reason_code ?? 'no message'}</q>.
      </PageHeader>

      {d.degraded && (
        <div role="note" className="mb-6 flex gap-3 rounded-lg border px-4 py-3" style={{ borderColor: 'var(--step)', background: 'var(--step-wash)' }}>
          <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-step" />
          <p className="text-sm">
            <span className="font-semibold">Degraded decision. </span>
            {DEGRADED_TEXT[d.degraded_reason ?? ''] ?? d.degraded_reason}
          </p>
        </div>
      )}

      <div className="grid gap-6 xl:grid-cols-[1fr_22rem]">
        <div className="min-w-0 space-y-6">
          <Panel title="Score" description="Calibrated probability of fraud, against the champion model’s cut-offs.">
            <ScoreScale value={d.score} thresholds={th} />
            {!sameModel && champ.data && (
              <p className="mt-2 text-xs text-ink-3">This decision was made by {d.model_version}; cut-offs shown only for the current champion.</p>
            )}
          </Panel>

          <Panel
            title="What pushed the score"
            description="TreeSHAP contributions in log-odds. Bars to the right pushed toward fraud, bars to the left toward legitimate."
            table={<ContribTable c={d.contributions ?? []} />}
          >
            <Waterfall c={d.contributions ?? []} status={d.explanation_status} />
          </Panel>

          <Panel title="Rules" description="Every rule in the active ruleset. Unknown means an input the rule needs was missing, so it neither fired nor cleared." flush>
            <RulesTable hits={d.rule_hits ?? []} />
          </Panel>
        </div>

        <div className="space-y-6">
          <Panel title="Reason codes">
            <ol className="space-y-2">
              {(d.reason_codes ?? []).map((c, i) => (
                <li key={c} className="grid grid-cols-[1.25rem_1fr] gap-2 text-sm">
                  <span className="num text-ink-3">{i + 1}</span>
                  <span>
                    <span className="font-semibold">{reasonText(c)}</span>
                    <span className="block text-xs text-ink-3">{c}</span>
                  </span>
                </li>
              ))}
              {!d.reason_codes?.length && <li className="text-sm text-ink-3">None recorded.</li>}
            </ol>
          </Panel>

          <Panel title="Transaction">
            <Facts
              rows={[
                ['Amount', <span className="num">{money(d.amount)} {d.currency}</span>],
                ['Risk level', <RiskTag r={d.risk_level} />],
                ['Card', <Token value={d.card_token} />],
                ['Email domain', d.email_domain ?? '–'],
                ['Device', d.device_type ?? '–'],
                ['Product type', d.product_type ?? '–'],
                ['Channel', d.channel ?? '–'],
                ['Event time', dateTime(d.event_ts)],
                ['List match', d.list_hit ? `${d.list_hit.list_type.toLowerCase()} list, ${d.list_hit.entity_type}` : 'None'],
              ]}
            />
          </Panel>

          <Panel title="Follow-up">
            {d.alert ? (
              <p className="text-sm">
                Alert {String(d.alert.id)} is <span className="font-semibold">{d.alert.status.replace('_', ' ').toLowerCase()}</span>.{' '}
                {d.alert.case_id ? (
                  <Link className="underline" to={`/cases/${d.alert.case_id}`}>Open case {String(d.alert.case_id)}</Link>
                ) : d.alert.status === 'OPEN' ? (
                  <Link className="underline" to="/alerts">Go to the alert queue</Link>
                ) : null}
              </p>
            ) : (
              <p className="text-sm text-ink-2">{d.decision === 'REVIEW' || d.decision === 'BLOCK' ? 'No alert recorded.' : 'No alert: only Review and Block decisions raise one.'}</p>
            )}
          </Panel>

          <Panel title="Versions" description="Exactly what produced this decision, for audit and disputes.">
            <Facts
              rows={[
                ['Model', d.model_version ?? '–'],
                ['Ruleset', d.ruleset_version ?? '–'],
                ['Policy', d.policy_version ?? '–'],
                ['Explanation', (d.explanation_status ?? '–').toLowerCase()],
                ['Decision id', <span className="break-all">{d.id}</span>],
              ]}
            />
          </Panel>
        </div>
      </div>

      {d.features && (
        <details className="mt-6 rounded-lg border border-rule bg-surface">
          <summary className="cursor-pointer px-4 py-3 font-semibold">Feature values used ({Object.keys(d.features).length})</summary>
          <div className="max-h-96 overflow-auto px-4 pb-4">
            <table className="table">
              <tbody>
                {Object.entries(d.features).map(([k, v]) => (
                  <tr key={k}>
                    <td className="text-ink-2">{k}</td>
                    <td className="num text-right">{v == null ? '–' : typeof v === 'number' ? +v.toFixed(4) : String(v)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </>
  );
}

function Facts({ rows }: { rows: [string, React.ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[7.5rem_1fr] gap-x-3 gap-y-2 text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-ink-3">{k}</dt>
          <dd className="min-w-0">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function ScoreScale({ value, thresholds }: { value: number | null; thresholds?: { step_up: number; review: number; block: number } }) {
  // sqrt scale so the low-score region (where most traffic sits) is readable
  const x = (v: number) => Math.sqrt(Math.max(0, Math.min(1, v))) * 100;
  const bands = thresholds
    ? [
        { from: 0, to: thresholds.step_up, d: 'ALLOW' as const },
        { from: thresholds.step_up, to: thresholds.review, d: 'STEP_UP' as const },
        { from: thresholds.review, to: thresholds.block, d: 'REVIEW' as const },
        { from: thresholds.block, to: 1, d: 'BLOCK' as const },
      ]
    : [];
  return (
    <div>
      <div className="flex items-baseline gap-3">
        <span className="display num text-4xl font-semibold">{score(value)}</span>
        <span className="text-sm text-ink-3">{value != null ? `${(value * 100).toFixed(1)}% estimated chance of fraud` : 'not scored'}</span>
      </div>
      <div className="relative mt-4 h-9" role="img" aria-label={`Score ${score(value)}${thresholds ? `; step-up from ${score(thresholds.step_up)}, review from ${score(thresholds.review)}, block from ${score(thresholds.block)}` : ''}`}>
        <div className="absolute inset-x-0 top-2 flex h-3 overflow-hidden rounded-sm bg-sunken">
          {bands.map((b) => (
            <span key={b.d} style={{ width: `${x(b.to) - x(b.from)}%`, background: DECISION_META[b.d].wash, borderRight: '1px solid var(--surface)' }} />
          ))}
        </div>
        {bands.slice(1).map((b) => (
          <span key={b.d} className="absolute top-6 -translate-x-1/2 text-[11px] text-ink-3 num" style={{ left: `${x(b.from)}%` }}>
            {b.from.toFixed(2)}
          </span>
        ))}
        {value != null && (
          <span className="absolute top-0 h-7 w-[3px] -translate-x-1/2 rounded bg-ink" style={{ left: `${x(value)}%` }} aria-hidden />
        )}
      </div>
      {thresholds && (
        <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-2">
          {bands.map((b) => (
            <li key={b.d} className="inline-flex items-center gap-1.5">
              <span aria-hidden className="size-2.5 rounded-sm border" style={{ background: DECISION_META[b.d].wash, borderColor: DECISION_META[b.d].color }} />
              {DECISION_META[b.d].label}
            </li>
          ))}
          <li className="text-ink-3">Scale is square-root so low scores stay legible.</li>
        </ul>
      )}
    </div>
  );
}

function Waterfall({ c, status }: { c: Contribution[]; status: string | null }) {
  if (!c.length) return <p className="text-sm text-ink-2">No contributions recorded ({(status ?? 'not computed').toLowerCase()}).</p>;
  const rows = [...c].sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution)).slice(0, 12);
  const max = Math.max(...rows.map((r) => Math.abs(r.contribution)), 0.01);
  return (
    <ul className="space-y-1.5">
      {rows.map((r) => {
        const w = (Math.abs(r.contribution) / max) * 50;
        const pos = r.contribution > 0;
        return (
          <li key={r.feature} className="grid grid-cols-[minmax(7rem,12rem)_1fr_4rem] items-center gap-3 text-sm">
            <span className="truncate" title={`${r.feature}: ${reasonText(r.code)}`}>
              {r.feature}
              <span className="block truncate text-xs text-ink-3">{r.code.replaceAll('_', ' ').toLowerCase()}</span>
            </span>
            <span className="relative h-4" aria-hidden>
              <span className="absolute inset-y-0 left-1/2 w-px bg-rule" />
              <span
                className="absolute inset-y-0.5 rounded-sm"
                style={{
                  left: pos ? '50%' : `${50 - w}%`,
                  width: `${w}%`,
                  background: pos ? 'var(--block)' : 'var(--allow)',
                  opacity: 0.85,
                }}
              />
            </span>
            <span className="num text-right" style={{ color: pos ? 'var(--block)' : 'var(--allow)' }}>
              {pos ? '+' : '−'}
              {Math.abs(r.contribution).toFixed(2)}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function ContribTable({ c }: { c: Contribution[] }) {
  return (
    <table className="table">
      <thead>
        <tr>
          <th>Feature</th>
          <th>Reason code</th>
          <th className="text-right">Contribution (log-odds)</th>
        </tr>
      </thead>
      <tbody>
        {c.map((r) => (
          <tr key={r.feature}>
            <td>{r.feature}</td>
            <td>{r.code}</td>
            <td className="num text-right">{r.contribution.toFixed(4)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function RulesTable({ hits }: { hits: RuleHit[] }) {
  if (!hits.length) return <p className="px-4 pb-4 text-sm text-ink-2">No rules were evaluated.</p>;
  const order = { HIT: 0, UNKNOWN: 1, NO_HIT: 2 } as const;
  const rows = [...hits].sort((a, b) => order[a.result] - order[b.result]);
  return (
    <div className="overflow-x-auto">
      <table className="table">
        <thead>
          <tr>
            <th className="pl-4">Rule</th>
            <th>Result</th>
            <th>Severity</th>
            <th className="pr-4">Mode</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((h) => (
            <tr key={h.rule_id}>
              <td className="pl-4">
                {h.rule_id.replaceAll('_', ' ').toLowerCase()}
                {h.reason_code && <span className="block text-xs text-ink-3">{reasonText(h.reason_code)}</span>}
              </td>
              <td>
                <span
                  className="font-semibold"
                  style={{ color: h.result === 'HIT' ? 'var(--review)' : h.result === 'UNKNOWN' ? 'var(--step)' : 'var(--ink-3)' }}
                >
                  {h.result === 'HIT' ? 'Fired' : h.result === 'UNKNOWN' ? 'Unknown' : 'Clear'}
                </span>
              </td>
              <td className="text-ink-2">{h.severity?.toLowerCase() ?? '–'}</td>
              <td className="pr-4 text-ink-2">{h.mode === 'SHADOW' ? 'Shadow (logged only)' : 'Active'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
