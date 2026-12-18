import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import type { TapeRow } from '../api/hooks';
import { DECISION_META } from '../lib/decision';
import { money, score } from '../lib/format';
import { DecisionStamp } from './Badges';
import { GuillocheBand } from './Guilloche';

const H = 150; // drawing height
const BASE = 8; // minimum stroke height so ALLOW rows stay visible
// sqrt scale: most scores sit near zero, so a linear scale would flatten the tape
const y = (s: number) => BASE + Math.sqrt(Math.max(0, s)) * (H - BASE - 6);

export function DecisionTape({
  rows,
  thresholds,
  live,
}: {
  rows: TapeRow[];
  thresholds?: { step_up: number; review: number; block: number };
  live: boolean;
}) {
  const [active, setActive] = useState<number | null>(null);
  const nav = useNavigate();
  const wrap = useRef<HTMLDivElement>(null);
  const n = rows.length;
  const W = Math.max(600, n * 6);
  const step = W / Math.max(1, n);
  const cur = active != null ? rows[active] : rows[n - 1];

  useEffect(() => {
    if (active != null && active >= n) setActive(null);
  }, [n, active]);

  const open = (r: TapeRow | undefined) => {
    if (r?.id) nav(`/decisions/${r.id}`);
  };
  const onKey = (e: KeyboardEvent) => {
    if (!n) return;
    const i = active ?? n - 1;
    if (e.key === 'ArrowLeft') setActive(Math.max(0, i - 1));
    else if (e.key === 'ArrowRight') setActive(Math.min(n - 1, i + 1));
    else if (e.key === 'Home') setActive(0);
    else if (e.key === 'End') setActive(n - 1);
    else if (e.key === 'Enter') open(rows[i]);
    else return;
    e.preventDefault();
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_15rem]">
      <div
        ref={wrap}
        tabIndex={0}
        role="group"
        aria-roledescription="decision tape"
        aria-label={`${n} most recent ${live ? 'decisions' : 'scored transactions'}. Use left and right arrows to move between them${live ? ', Enter to open one' : ''}.`}
        onKeyDown={onKey}
        onMouseLeave={() => setActive(null)}
        className="relative overflow-hidden rounded-md border border-rule bg-paper"
      >
        <GuillocheBand height={H} className="absolute inset-x-0 top-0" />
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" width="100%" height={H} className="relative block" aria-hidden="true">
          {thresholds &&
            (['step_up', 'review', 'block'] as const).map((k) => (
              <line
                key={k}
                x1={0}
                x2={W}
                y1={H - y(thresholds[k])}
                y2={H - y(thresholds[k])}
                stroke={DECISION_META[k === 'step_up' ? 'STEP_UP' : k === 'review' ? 'REVIEW' : 'BLOCK'].color}
                strokeDasharray="4 5"
                strokeWidth={1}
                vectorEffect="non-scaling-stroke"
                opacity={0.55}
              />
            ))}
          {rows.map((r, i) => {
            const h = y(r.score ?? 0);
            const isActive = active === i;
            return (
              <g key={r.key}>
                <rect
                  className="tape-stroke"
                  style={{ animationDelay: `${Math.min(i * 4, 900)}ms` }}
                  x={i * step + step * 0.18}
                  y={H - h}
                  width={Math.max(1.5, step * 0.64)}
                  height={h}
                  rx={1}
                  fill={DECISION_META[r.decision].color}
                  opacity={active == null || isActive ? (r.decision === 'ALLOW' ? 0.55 : 1) : 0.25}
                />
                {r.fraud === 1 && <circle cx={i * step + step / 2} cy={H - h - 7} r={Math.max(3, step * 0.5)} fill="var(--ink)" stroke="var(--paper)" strokeWidth={1.5} />}
                {/* wide invisible hit target */}
                <rect
                  x={i * step}
                  y={0}
                  width={step}
                  height={H}
                  fill="transparent"
                  onMouseEnter={() => setActive(i)}
                  onClick={() => open(r)}
                  style={{ cursor: r.id ? 'pointer' : 'default' }}
                />
              </g>
            );
          })}
        </svg>
        {thresholds && (
          <div aria-hidden className="pointer-events-none absolute right-2 top-1.5 flex gap-3 text-xs text-ink-3">
            <span>dashed lines mark the step-up, review and block cut-offs</span>
          </div>
        )}
      </div>

      <div aria-live="polite" className="flex flex-col justify-between rounded-md border border-rule bg-paper p-3.5 min-h-[150px]">
        {cur ? (
          <>
            <div>
              <p className="text-xs text-ink-3">{active == null ? 'Latest' : `Transaction ${active + 1} of ${n}`}</p>
              <p className="num mt-0.5 font-semibold text-ink truncate">#{cur.txn}</p>
            </div>
            <div className="flex items-end justify-between gap-2">
              <div>
                <p className="display num text-4xl font-semibold text-ink">{score(cur.score)}</p>
                <p className="text-xs text-ink-3">score, amount {money(cur.amount)}</p>
              </div>
              <DecisionStamp d={cur.decision} size="lg" />
            </div>
            <p className="text-xs text-ink-3">
              {cur.fraud === 1 ? 'Labelled fraud in the dataset. ' : cur.fraud === 0 ? 'Labelled legitimate. ' : ''}
              {cur.degraded ? 'Degraded decision. ' : ''}
              {cur.id ? 'Click or press Enter to open.' : ''}
            </p>
          </>
        ) : (
          <p className="text-sm text-ink-2">No transactions yet.</p>
        )}
      </div>
    </div>
  );
}
