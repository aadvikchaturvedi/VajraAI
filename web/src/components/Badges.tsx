import type { CaseStatus, Decision, RiskLevel } from '../api/types';
import { CASE_META, DECISION_META, RISK_META } from '../lib/decision';
import { mask } from '../lib/format';
import { reasonText } from '../lib/reasons';

// Decisions read like rubber stamps: inked border, washed fill.
export function DecisionStamp({ d, size = 'sm' }: { d: Decision; size?: 'sm' | 'lg' }) {
  const m = DECISION_META[d];
  return (
    <span
      className={`inline-flex items-center rounded-[4px] border font-semibold whitespace-nowrap ${
        size === 'lg' ? 'px-3 py-1 text-lg display tracking-wide' : 'px-1.5 py-px text-xs'
      }`}
      style={{ color: m.color, borderColor: m.color, background: m.wash }}
    >
      {m.label}
    </span>
  );
}

export function RiskTag({ r }: { r: RiskLevel | 'UNSCORED' | null }) {
  if (!r) return <span className="text-ink-3">–</span>;
  const m = RISK_META[r];
  return (
    <span className="inline-flex items-center gap-1.5 text-sm whitespace-nowrap">
      <span aria-hidden className="size-2 rounded-full" style={{ background: m.color }} />
      {m.label}
    </span>
  );
}

export function CaseStatusTag({ s }: { s: CaseStatus }) {
  const m = CASE_META[s];
  return (
    <span className="inline-flex items-center gap-1.5 text-sm font-medium whitespace-nowrap" style={{ color: m.color }}>
      <span aria-hidden className="size-2 rotate-45" style={{ background: m.color }} />
      {m.label}
    </span>
  );
}

export function Token({ value, label = 'Card token' }: { value: string | null | undefined; label?: string }) {
  return (
    <span className="num text-ink-2" title={`${label} (masked)`} aria-label={`${label} ending ${value?.slice(-4) ?? 'unknown'}`}>
      {mask(value)}
    </span>
  );
}

export function ReasonChips({ codes, max = 3 }: { codes: string[] | null | undefined; max?: number }) {
  if (!codes?.length) return <span className="text-ink-3">–</span>;
  const shown = codes.slice(0, max);
  return (
    <span className="flex flex-wrap gap-1">
      {shown.map((c) => (
        <span key={c} title={reasonText(c)} className="rounded bg-sunken px-1.5 py-px text-xs text-ink-2 whitespace-nowrap">
          {c.replaceAll('_', ' ').toLowerCase()}
        </span>
      ))}
      {codes.length > max && <span className="text-xs text-ink-3">+{codes.length - max}</span>}
    </span>
  );
}

// Bar coloured by the decision the row actually got, so it never disagrees with the stamp.
export function ScoreBar({ v, d }: { v: number | null; d?: Decision }) {
  if (v == null) return <span className="text-ink-3">–</span>;
  const color = d ? DECISION_META[d].color : 'var(--ink-2)';
  return (
    <span className="inline-flex items-center gap-2">
      <span aria-hidden className="h-1.5 w-14 rounded-full bg-sunken overflow-hidden">
        <span className="block h-full rounded-full" style={{ width: `${Math.max(2, v * 100)}%`, background: color }} />
      </span>
      <span className="num text-sm">{v.toFixed(3)}</span>
    </span>
  );
}
