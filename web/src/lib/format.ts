import type { Num } from '../api/types';

const n0 = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
const n2 = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2, minimumFractionDigits: 2 });
const compact = new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 });

export const toNum = (v: Num | null | undefined): number | null => (v == null || v === '' ? null : Number(v));
export const int = (v: Num | null | undefined) => (toNum(v) == null ? '–' : n0.format(toNum(v)!));
export const money = (v: Num | null | undefined) => (toNum(v) == null ? '–' : n2.format(toNum(v)!));
export const short = (v: Num | null | undefined) => (toNum(v) == null ? '–' : compact.format(toNum(v)!));
export const pct = (v: number | null | undefined, digits = 1) => (v == null ? '–' : `${(v * 100).toFixed(digits)}%`);
export const score = (v: number | null | undefined) => (v == null ? '–' : v.toFixed(3));

export const dateTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '–';
export const date = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '–';

export function ago(iso: string | null | undefined): string {
  if (!iso) return '–';
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

// Tokenised identifiers are shown masked (P2-APP-8): first 4 and last 4 characters.
export const mask = (t: string | null | undefined) => (!t ? '–' : t.length <= 10 ? t : `${t.slice(0, 4)}…${t.slice(-4)}`);

// IEEE timelines are relative (offset unknown): label buckets by ordinal, never by calendar date.
export function bucketLabel(iso: string, interval: 'hour' | 'day' | 'week', relative: boolean, origin: string | undefined) {
  const d = new Date(iso);
  if (relative && origin) {
    const unit = interval === 'hour' ? 3600e3 : interval === 'day' ? 86400e3 : 7 * 86400e3;
    const idx = Math.round((d.getTime() - new Date(origin).getTime()) / unit) + 1;
    return `${interval === 'hour' ? 'Hour' : interval === 'day' ? 'Day' : 'Week'} ${idx}`;
  }
  if (interval === 'hour') return d.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}
