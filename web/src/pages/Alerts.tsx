import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { FolderPlus } from 'lucide-react';
import { api, describeError } from '../api/client';
import { useAction, useAlerts } from '../api/hooks';
import type { Alert, AlertStatus, Case } from '../api/types';
import { DecisionStamp, ReasonChips, RiskTag, ScoreBar, Token } from '../components/Badges';
import { Dialog } from '../components/Dialog';
import { PageHeader, Panel, Segmented } from '../components/Panel';
import { Empty, Q } from '../components/States';
import { useToast } from '../components/Toast';
import { ago, money, toNum } from '../lib/format';

export default function Alerts() {
  const [status, setStatus] = useState<AlertStatus>('OPEN');
  const [sort, setSort] = useState<'priority' | 'newest'>('priority');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [dismissing, setDismissing] = useState<Alert | null>(null);
  const [creating, setCreating] = useState(false);
  const q = useAlerts(status);

  const rows = useMemo(() => {
    const items = q.data?.items ?? [];
    if (sort === 'newest') return items;
    // Block before Review, then highest score, then oldest first
    return [...items].sort(
      (a, b) =>
        (a.decision === 'BLOCK' ? 0 : 1) - (b.decision === 'BLOCK' ? 0 : 1) ||
        (b.score ?? 0) - (a.score ?? 0) ||
        Number(a.id) - Number(b.id),
    );
  }, [q.data, sort]);

  const toggle = (id: string) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const allPicked = rows.length > 0 && rows.every((r) => picked.has(String(r.id)));
  const pickedRows = rows.filter((r) => picked.has(String(r.id)));

  return (
    <>
      <PageHeader
        title="Alert queue"
        actions={
          status === 'OPEN' && (
            <button type="button" className="btn btn-ink" disabled={picked.size === 0} onClick={() => setCreating(true)}>
              <FolderPlus aria-hidden className="size-4" /> Open a case{picked.size ? ` from ${picked.size}` : ''}
            </button>
          )
        }
      >
        Every Review or Block decision lands here. Group related alerts into a case to investigate, or dismiss one with a reason.
      </PageHeader>

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Segmented
          label="Alert status"
          value={status}
          onChange={(v) => {
            setStatus(v);
            setPicked(new Set());
          }}
          options={[
            { value: 'OPEN', label: 'Open' },
            { value: 'IN_CASE', label: 'In a case' },
            { value: 'DISMISSED', label: 'Dismissed' },
          ]}
        />
        {status === 'OPEN' && (
          <Segmented
            label="Order"
            value={sort}
            onChange={setSort}
            options={[
              { value: 'priority', label: 'Priority' },
              { value: 'newest', label: 'Newest' },
            ]}
          />
        )}
        {sort === 'priority' && status === 'OPEN' && <span className="text-xs text-ink-3">Blocks first, then highest score.</span>}
      </div>

      <Panel title={`${rows.length}${rows.length === 200 ? '+' : ''} ${status === 'OPEN' ? 'open' : status === 'IN_CASE' ? 'in a case' : 'dismissed'}`} flush>
        <Q
          q={q}
          rows={8}
          isEmpty={(d) => d.items.length === 0}
          empty={
            <div className="px-4">
              <Empty title={status === 'OPEN' ? 'The queue is clear.' : 'Nothing here.'}>
                {status === 'OPEN' ? 'New Review and Block decisions will appear here within 15 seconds.' : undefined}
              </Empty>
            </div>
          }
        >
          {() => (
            <div className="overflow-x-auto">
              <table className="table">
                <thead>
                  <tr>
                    {status === 'OPEN' && (
                      <th className="w-10 pl-4">
                        <input
                          type="checkbox"
                          aria-label="Select all alerts"
                          checked={allPicked}
                          onChange={() => setPicked(allPicked ? new Set() : new Set(rows.map((r) => String(r.id))))}
                          className="size-4 accent-[var(--ink)]"
                        />
                      </th>
                    )}
                    <th className={status === 'OPEN' ? '' : 'pl-4'}>Alert</th>
                    <th>Decision</th>
                    <th>Risk</th>
                    <th>Score</th>
                    <th>Card</th>
                    <th className="text-right">Amount</th>
                    <th>Reasons</th>
                    <th>Raised</th>
                    <th className="pr-4">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((a) => (
                    <tr key={String(a.id)} className={picked.has(String(a.id)) ? 'bg-review-wash/60' : ''}>
                      {status === 'OPEN' && (
                        <td className="pl-4">
                          <input
                            type="checkbox"
                            aria-label={`Select alert ${a.id}`}
                            checked={picked.has(String(a.id))}
                            onChange={() => toggle(String(a.id))}
                            className="size-4 accent-[var(--ink)]"
                          />
                        </td>
                      )}
                      <td className={status === 'OPEN' ? '' : 'pl-4'}>
                        <Link to={`/decisions/${a.decision_id}`} className="num font-medium underline decoration-rule underline-offset-4 hover:decoration-ink">
                          {String(a.id)}
                        </Link>
                        <span className="block text-xs text-ink-3 num">txn #{a.transaction_id}</span>
                      </td>
                      <td><DecisionStamp d={a.decision} /></td>
                      <td><RiskTag r={a.risk_level} /></td>
                      <td><ScoreBar v={a.score} d={a.decision} /></td>
                      <td><Token value={a.card_token} /></td>
                      <td className="num text-right">{money(a.amount)}</td>
                      <td><ReasonChips codes={a.reason_codes} max={2} /></td>
                      <td className="whitespace-nowrap text-ink-2">{ago(a.created_at)}</td>
                      <td className="pr-4 text-right">
                        {a.status === 'OPEN' && (
                          <button type="button" className="btn h-8" onClick={() => setDismissing(a)}>
                            Dismiss
                          </button>
                        )}
                        {a.status === 'IN_CASE' && a.case_id && (
                          <Link className="btn h-8" to={`/cases/${a.case_id}`}>
                            Case {String(a.case_id)}
                          </Link>
                        )}
                        {a.status === 'DISMISSED' && <span className="text-xs text-ink-3">{a.dismiss_reason}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Q>
      </Panel>

      <DismissDialog alert={dismissing} onClose={() => setDismissing(null)} />
      <CreateCaseDialog
        open={creating}
        alerts={pickedRows}
        onClose={() => setCreating(false)}
        onDone={() => {
          setCreating(false);
          setPicked(new Set());
        }}
      />
    </>
  );
}

function DismissDialog({ alert, onClose }: { alert: Alert | null; onClose: () => void }) {
  const [reason, setReason] = useState('');
  const toast = useToast();
  const m = useAction((v: { id: string; reason: string }) => api(`/alerts/${v.id}/dismiss`, { method: 'POST', body: { reason: v.reason } }), ['alerts', 'overview']);
  const valid = reason.trim().length >= 3;
  return (
    <Dialog open={!!alert} onClose={onClose} title={`Dismiss alert ${alert?.id ?? ''}`}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!alert || !valid) return;
          m.mutate(
            { id: String(alert.id), reason: reason.trim() },
            {
              onSuccess: () => {
                toast(`Alert ${alert.id} dismissed.`);
                setReason('');
                onClose();
              },
              onError: (err) => toast(describeError(err), 'error'),
            },
          );
        }}
      >
        <p className="text-sm text-ink-2">The reason is kept in the audit trail. Dismissed alerts cannot be reopened.</p>
        <label className="mt-3 block">
          <span className="label">Reason</span>
          <textarea className="field" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} required minLength={3} maxLength={500} placeholder="For example: customer confirmed the purchase by phone" />
        </label>
        {!valid && reason.length > 0 && <p className="mt-1 text-xs text-block">Write at least 3 characters.</p>}
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-ink" disabled={!valid || m.isPending}>
            {m.isPending ? 'Dismissing…' : 'Dismiss alert'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function CreateCaseDialog({ open, alerts, onClose, onDone }: { open: boolean; alerts: Alert[]; onClose: () => void; onDone: () => void }) {
  const [title, setTitle] = useState('');
  const nav = useNavigate();
  const toast = useToast();
  const m = useAction((v: { title: string; alert_ids: number[] }) => api<Case>('/cases', { method: 'POST', body: v }), ['alerts', 'cases', 'overview']);
  const total = alerts.reduce((s, a) => s + (toNum(a.amount) ?? 0), 0);
  const valid = title.trim().length >= 3;
  return (
    <Dialog open={open} onClose={onClose} title="Open a case">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!valid) return;
          m.mutate(
            { title: title.trim(), alert_ids: alerts.map((a) => Number(a.id)) },
            {
              onSuccess: (c) => {
                toast(`Case ${c.id} opened.`);
                setTitle('');
                onDone();
                nav(`/cases/${c.id}`);
              },
              onError: (err) => toast(describeError(err), 'error'),
            },
          );
        }}
      >
        <p className="text-sm text-ink-2">
          {alerts.length} alert{alerts.length === 1 ? '' : 's'}, <span className="num">{money(total)}</span> at risk. The case is assigned to you.
        </p>
        <label className="mt-3 block">
          <span className="label">Case title</span>
          <input className="field" value={title} onChange={(e) => setTitle(e.target.value)} required minLength={3} maxLength={200} placeholder="For example: card testing burst on one card" />
        </label>
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-ink" disabled={!valid || m.isPending}>
            {m.isPending ? 'Opening…' : 'Open case'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
