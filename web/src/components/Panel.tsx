import { useId, useState, type ReactNode } from 'react';
import { BarChart3, Table2 } from 'lucide-react';

// A titled region. When `table` is given, a toggle swaps the chart for an accessible table (P2-APP-7).
export function Panel({
  title,
  description,
  actions,
  table,
  children,
  className = '',
  flush = false,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  table?: ReactNode;
  children: ReactNode;
  className?: string;
  flush?: boolean;
}) {
  const [asTable, setAsTable] = useState(false);
  const id = useId();
  return (
    <section aria-labelledby={id} className={`rounded-lg border border-rule bg-surface ${className}`}>
      <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-4 pt-3.5 pb-2">
        <div className="min-w-0 flex-1 basis-56">
          <h2 id={id} className="font-semibold text-ink leading-snug">
            {title}
          </h2>
          {description && <p className="mt-0.5 text-sm text-ink-3 max-w-prose">{description}</p>}
        </div>
        <div className="flex items-center gap-2">
          {actions}
          {table && (
            <button
              type="button"
              className="btn h-8 px-2.5"
              aria-pressed={asTable}
              onClick={() => setAsTable((v) => !v)}
              title={asTable ? 'Show chart' : 'Show as table'}
            >
              {asTable ? <BarChart3 aria-hidden className="size-3.5" /> : <Table2 aria-hidden className="size-3.5" />}
              <span className="sr-only sm:not-sr-only">{asTable ? 'Chart' : 'Table'}</span>
            </button>
          )}
        </div>
      </header>
      <div className={flush ? '' : 'px-4 pb-4'}>{asTable && table ? <div className="overflow-x-auto">{table}</div> : children}</div>
    </section>
  );
}

export function PageHeader({ title, children, actions }: { title: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4 pb-5">
      <div className="min-w-0">
        <h1 className="display text-3xl sm:text-4xl font-semibold text-ink">{title}</h1>
        {children && <div className="mt-1.5 text-ink-2 max-w-[68ch]">{children}</div>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
  label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-md border border-rule bg-sunken p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={`h-7 rounded px-2.5 text-sm font-medium transition-colors ${
            value === o.value ? 'bg-surface text-ink shadow-[0_0_0_1px_var(--rule)]' : 'text-ink-2 hover:text-ink'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
