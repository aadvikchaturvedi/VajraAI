import type { ReactNode } from 'react';

// Shared Recharts styling, all from CSS tokens so both themes work.
export const axis = {
  stroke: 'var(--rule)',
  tick: { fill: 'var(--ink-3)', fontSize: 12 },
  tickLine: false,
  axisLine: { stroke: 'var(--rule)' },
} as const;

export const grid = { stroke: 'var(--rule)', strokeDasharray: '2 4', vertical: false } as const;

export function ChartTip({
  active,
  label,
  rows,
}: {
  active?: boolean;
  label?: ReactNode;
  rows: { name: string; value: ReactNode; color?: string }[];
}) {
  if (!active) return null;
  return (
    <div className="rounded-md border border-rule bg-surface px-3 py-2 text-xs text-ink">
      {label != null && <p className="mb-1 font-semibold">{label}</p>}
      {rows.map((r) => (
        <p key={r.name} className="flex items-center gap-2">
          {r.color && <span aria-hidden className="size-2 rounded-sm" style={{ background: r.color }} />}
          <span className="text-ink-2">{r.name}</span>
          <span className="num ml-auto pl-3 font-medium">{r.value}</span>
        </p>
      ))}
    </div>
  );
}

export function Legend({ items }: { items: { label: string; color: string; dashed?: boolean }[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-2" aria-label="Legend">
      {items.map((i) => (
        <li key={i.label} className="inline-flex items-center gap-1.5">
          <span
            aria-hidden
            className="inline-block h-2 w-3 rounded-sm"
            style={i.dashed ? { borderTop: `2px dashed ${i.color}`, height: 0 } : { background: i.color }}
          />
          {i.label}
        </li>
      ))}
    </ul>
  );
}
