import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Check, MessageSquare, ShieldAlert } from 'lucide-react';
import { api, describeError } from '../api/client';
import { useAction, useCase } from '../api/hooks';
import type { CaseDetail as CD, CaseStatus } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { CaseStatusTag, DecisionStamp, ScoreBar, Token } from '../components/Badges';
import { Dialog } from '../components/Dialog';
import { PageHeader, Panel } from '../components/Panel';
import { Q } from '../components/States';
import { useToast } from '../components/Toast';
import { CASE_META, CASE_TRANSITIONS, TRANSITION_VERB } from '../lib/decision';
import { dateTime, money } from '../lib/format';

export default function CaseDetail() {
  const { id = '' } = useParams();
  const q = useCase(id);
  return (
    <>
      <Link to="/cases" className="mb-3 inline-flex items-center gap-1.5 text-sm text-ink-2 hover:text-ink">
        <ArrowLeft aria-hidden className="size-4" /> All cases
      </Link>
      <Q q={q} rows={10}>
        {(c) => <Detail c={c} />}
      </Q>
    </>
  );
}

const PATH: CaseStatus[] = ['OPEN', 'INVESTIGATING', 'PENDING_APPROVAL', 'CONFIRMED_FRAUD'];

function Detail({ c }: { c: CD }) {
  const { user } = useAuth();
  const [target, setTarget] = useState<CaseStatus | null>(null);
  const me = user?.id;
  const who = (id: unknown) => (Number(id) === me ? 'You' : `User ${id}`);
  const isMaker = c.proposed_by != null && Number(c.proposed_by) === me;
  const nexts = CASE_TRANSITIONS[c.status];

  // where the case sits on the main path; side exits end it early
  const sideExit = c.status === 'FALSE_POSITIVE' || c.status === 'CLOSED_NO_ACTION';
  const idx = sideExit ? 1 : PATH.indexOf(c.status);

  return (
    <>
      <PageHeader title={c.title} actions={<CaseStatusTag s={c.status} />}>
        Case {String(c.id)}, opened {dateTime(c.created_at)} by {who(c.created_by).toLowerCase() === 'you' ? 'you' : who(c.created_by)}.{' '}
        <span className="num font-semibold text-ink">{money(c.amount_at_risk)}</span> at risk across {c.alerts.length} alert{c.alerts.length === 1 ? '' : 's'}.
      </PageHeader>

      <Panel title="Progress" className="mb-6">
        <ol className="grid gap-3 sm:grid-cols-4">
          {PATH.map((s, i) => {
            const done = i < idx || (i === idx && CASE_META[c.status].terminal);
            const current = i === idx && !CASE_META[c.status].terminal;
            return (
              <li key={s} className="flex items-center gap-2.5" aria-current={current ? 'step' : undefined}>
                <span
                  className="num grid size-7 shrink-0 place-items-center rounded-full border text-sm font-semibold"
                  style={{
                    borderColor: done || current ? CASE_META[s].color : 'var(--rule)',
                    background: done ? CASE_META[s].color : current ? 'var(--surface)' : 'var(--sunken)',
                    color: done ? 'var(--surface)' : current ? CASE_META[s].color : 'var(--ink-3)',
                  }}
                >
                  {done ? <Check aria-hidden className="size-4" /> : i + 1}
                </span>
                <span className={`text-sm ${current ? 'font-semibold' : done ? '' : 'text-ink-3'}`}>{CASE_META[s].label}</span>
              </li>
            );
          })}
        </ol>
        {sideExit && <p className="mt-3 text-sm text-ink-2">Closed from investigation as {CASE_META[c.status].label.toLowerCase()}.</p>}
      </Panel>

      <div className="grid gap-6 xl:grid-cols-[1fr_22rem]">
        <div className="min-w-0 space-y-6">
          <Panel title="Linked alerts" flush>
            <div className="overflow-x-auto">
              <table className="table">
                <thead>
                  <tr>
                    <th className="pl-4">Alert</th>
                    <th>Decision</th>
                    <th>Score</th>
                    <th>Card</th>
                    <th className="pr-4 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {c.alerts.map((a) => (
                    <tr key={String(a.id)}>
                      <td className="pl-4">
                        <Link className="num underline decoration-rule underline-offset-4 hover:decoration-ink" to={`/decisions/${a.decision_id}`}>
                          {String(a.id)}
                        </Link>
                        <span className="block text-xs text-ink-3 num">txn #{a.transaction_id}</span>
                      </td>
                      <td><DecisionStamp d={a.decision} /></td>
                      <td><ScoreBar v={a.score} d={a.decision} /></td>
                      <td><Token value={a.card_token} /></td>
                      <td className="num pr-4 text-right">{money(a.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>

          <Panel title="Timeline" description="Append-only: entries cannot be edited or removed.">
            <ol className="relative space-y-4 border-l border-rule pl-5">
              {c.events.map((e) => (
                <li key={String(e.id)} className="relative">
                  <span aria-hidden className="absolute -left-[25px] top-1.5 size-2.5 rounded-full border-2 border-surface" style={{ background: e.event_type === 'TRANSITION' ? 'var(--review)' : e.event_type === 'COMMENT' ? 'var(--ink-3)' : 'var(--ink)' }} />
                  <p className="text-sm">
                    <span className="font-semibold">{who(e.actor)}</span> <EventText e={e} />
                  </p>
                  {typeof e.details.reason === 'string' && <p className="mt-0.5 text-sm text-ink-2">“{e.details.reason}”</p>}
                  {typeof e.details.text === 'string' && <p className="mt-0.5 whitespace-pre-wrap text-sm text-ink-2">{e.details.text}</p>}
                  <p className="text-xs text-ink-3">{dateTime(e.created_at)}</p>
                </li>
              ))}
            </ol>
            <CommentForm caseId={String(c.id)} />
          </Panel>
        </div>

        <div className="space-y-6">
          {c.status === 'PENDING_APPROVAL' && (
            <section aria-label="Maker-checker" className="rounded-lg border p-4" style={{ borderColor: 'var(--review)', background: 'var(--review-wash)' }}>
              <p className="flex items-center gap-2 font-semibold text-review">
                <ShieldAlert aria-hidden className="size-4" /> Awaiting a checker
              </p>
              <p className="mt-1 text-sm">
                {who(c.proposed_by)} proposed confirmed fraud: <q>{c.proposed_reason}</q>
              </p>
              <p className="mt-2 text-sm text-ink-2">
                {isMaker ? 'You made this proposal, so a different analyst has to approve it.' : 'You can approve it, or send it back to investigation.'}
              </p>
            </section>
          )}

          <Panel title="Actions">
            {nexts.length === 0 ? (
              <p className="text-sm text-ink-2">This case is closed. Its record stays in the audit trail.</p>
            ) : (
              <div className="flex flex-col gap-2">
                {nexts
                  .filter((s) => !(s === 'CONFIRMED_FRAUD' && isMaker))
                  .map((s) => (
                    <button
                      key={s}
                      type="button"
                      className={`btn justify-start ${s === 'CONFIRMED_FRAUD' || s === 'PENDING_APPROVAL' ? 'btn-ink' : ''}`}
                      onClick={() => setTarget(s)}
                    >
                      {c.status === 'PENDING_APPROVAL' && s === 'INVESTIGATING' ? 'Send back to investigation' : TRANSITION_VERB[s]}
                    </button>
                  ))}
              </div>
            )}
          </Panel>

          <Panel title="Details">
            <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-2 text-sm">
              <dt className="text-ink-3">Assignee</dt>
              <dd>{c.assignee ? who(c.assignee) : 'Unassigned'}</dd>
              <dt className="text-ink-3">Classified by</dt>
              <dd>{c.classified_by ? `${who(c.classified_by)}, ${dateTime(c.classified_at)}` : '–'}</dd>
              <dt className="text-ink-3">Updated</dt>
              <dd>{dateTime(c.updated_at)}</dd>
            </dl>
          </Panel>
        </div>
      </div>

      <TransitionDialog c={c} to={target} onClose={() => setTarget(null)} />
    </>
  );
}

function EventText({ e }: { e: CD['events'][number] }) {
  if (e.event_type === 'CREATED') return <>opened the case from {Array.isArray(e.details.alert_ids) ? e.details.alert_ids.length : ''} alert(s).</>;
  if (e.event_type === 'COMMENT') return <>commented.</>;
  if (e.event_type === 'TRANSITION') {
    const to = e.details.to as CaseStatus;
    const from = e.details.from as CaseStatus;
    return (
      <>
        moved it from {CASE_META[from]?.label.toLowerCase() ?? from} to <span className="font-semibold">{CASE_META[to]?.label.toLowerCase() ?? to}</span>.
      </>
    );
  }
  return <>{e.event_type.toLowerCase()}</>;
}

function CommentForm({ caseId }: { caseId: string }) {
  const [text, setText] = useState('');
  const toast = useToast();
  const m = useAction((t: string) => api(`/cases/${caseId}/comments`, { method: 'POST', body: { text: t } }), ['case']);
  return (
    <form
      className="mt-5 border-t border-rule pt-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!text.trim()) return;
        m.mutate(text.trim(), { onSuccess: () => setText(''), onError: (err) => toast(describeError(err), 'error') });
      }}
    >
      <label>
        <span className="label">Add a note</span>
        <textarea className="field" rows={3} value={text} onChange={(e) => setText(e.target.value)} maxLength={5000} placeholder="What you checked and what you found" />
      </label>
      <button type="submit" className="btn mt-2" disabled={!text.trim() || m.isPending}>
        <MessageSquare aria-hidden className="size-3.5" /> {m.isPending ? 'Adding…' : 'Add note'}
      </button>
    </form>
  );
}

function TransitionDialog({ c, to, onClose }: { c: CD; to: CaseStatus | null; onClose: () => void }) {
  const [reason, setReason] = useState('');
  const toast = useToast();
  const m = useAction((v: { to: CaseStatus; reason: string }) => api(`/cases/${c.id}/transition`, { method: 'POST', body: v }), ['case', 'cases', 'overview']);
  const valid = reason.trim().length >= 3;
  const verb = to ? (c.status === 'PENDING_APPROVAL' && to === 'INVESTIGATING' ? 'Send back to investigation' : TRANSITION_VERB[to]) : '';
  const help: Partial<Record<CaseStatus, string>> = {
    PENDING_APPROVAL: 'A different analyst must approve before the case is confirmed as fraud.',
    CONFIRMED_FRAUD: 'This closes the case as confirmed fraud. It cannot be undone.',
    FALSE_POSITIVE: 'This closes the case. The label feeds back into model training.',
    CLOSED_NO_ACTION: 'This closes the case without a fraud finding.',
  };
  return (
    <Dialog open={!!to} onClose={onClose} title={verb}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!to || !valid) return;
          m.mutate(
            { to, reason: reason.trim() },
            {
              onSuccess: () => {
                toast(`Case ${c.id}: ${CASE_META[to].label.toLowerCase()}.`);
                setReason('');
                onClose();
              },
              onError: (err) => toast(describeError(err), 'error'),
            },
          );
        }}
      >
        {to && help[to] && <p className="text-sm text-ink-2">{help[to]}</p>}
        <label className="mt-3 block">
          <span className="label">Reason</span>
          <textarea className="field" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} required minLength={3} maxLength={2000} />
        </label>
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-ink" disabled={!valid || m.isPending}>
            {m.isPending ? 'Saving…' : verb}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
