import type { ReactNode } from 'react';
import { AlertTriangle, RotateCw } from 'lucide-react';
import { describeError } from '../api/client';

export function Loading({ rows = 4, label = 'Loading' }: { rows?: number; label?: string }) {
  return (
    <div role="status" aria-live="polite" className="space-y-2 py-2">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="h-3.5 rounded bg-sunken animate-pulse motion-reduce:animate-none" style={{ width: `${92 - ((i * 17) % 40)}%` }} />
      ))}
    </div>
  );
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="py-8 px-2 max-w-prose">
      <p className="font-semibold text-ink">{title}</p>
      {children && <p className="mt-1 text-sm text-ink-2">{children}</p>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

export function ErrorState({ error, retry }: { error: unknown; retry?: () => void }) {
  return (
    <div role="alert" className="flex items-start gap-3 py-5 px-1">
      <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-block" />
      <div className="text-sm">
        <p className="font-semibold text-ink">This view could not load.</p>
        <p className="text-ink-2">{describeError(error)}</p>
        {retry && (
          <button type="button" onClick={retry} className="btn mt-2">
            <RotateCw aria-hidden className="size-3.5" /> Try again
          </button>
        )}
      </div>
    </div>
  );
}

// Wraps a query: loading, error, empty, or content.
export function Q<T>({
  q,
  empty,
  isEmpty,
  rows,
  children,
}: {
  q: { data: T | undefined; isLoading: boolean; error: unknown; refetch: () => unknown };
  empty?: ReactNode;
  isEmpty?: (d: T) => boolean;
  rows?: number;
  children: (d: T) => ReactNode;
}) {
  if (q.isLoading) return <Loading rows={rows} />;
  if (q.error && !q.data) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  if (!q.data) return null;
  if (isEmpty?.(q.data)) return <>{empty ?? <Empty title="Nothing here yet." />}</>;
  return <>{children(q.data)}</>;
}
