import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useCases } from '../api/hooks';
import type { CaseStatus } from '../api/types';
import { CaseStatusTag } from '../components/Badges';
import { PageHeader, Panel } from '../components/Panel';
import { Empty, Q } from '../components/States';
import { CASE_META } from '../lib/decision';
import { ago, money } from '../lib/format';

const STATUSES = Object.keys(CASE_META) as CaseStatus[];

export default function Cases() {
  const [status, setStatus] = useState<CaseStatus | ''>('');
  const q = useCases(status || undefined);
  const all = useCases();
  const counts = STATUSES.map((s) => ({ s, n: (all.data?.items ?? []).filter((c) => c.status === s).length }));

  return (
    <>
      <PageHeader title="Cases">
        A case groups alerts for investigation. Confirming fraud needs two people: one proposes, a different analyst approves.
      </PageHeader>

      {/* status counts double as the filter */}
      <div role="radiogroup" aria-label="Filter by status" className="mb-5 flex flex-wrap gap-2">
        <button type="button" role="radio" aria-checked={status === ''} onClick={() => setStatus('')} className={`btn ${status === '' ? 'btn-ink' : ''}`}>
          All <span className="num opacity-70">{all.data?.items.length ?? ''}</span>
        </button>
        {counts.map(({ s, n }) => (
          <button key={s} type="button" role="radio" aria-checked={status === s} onClick={() => setStatus(s)} className={`btn ${status === s ? 'btn-ink' : ''}`}>
            {CASE_META[s].label} <span className="num opacity-70">{n}</span>
          </button>
        ))}
      </div>

      <Panel title="Case list" flush>
        <Q
          q={q}
          isEmpty={(d) => d.items.length === 0}
          empty={
            <div className="px-4">
              <Empty title="No cases yet." action={<Link to="/alerts" className="btn">Go to the alert queue</Link>}>
                Select alerts in the queue and open a case from them.
              </Empty>
            </div>
          }
        >
          {(d) => (
            <div className="overflow-x-auto">
              <table className="table">
                <thead>
                  <tr>
                    <th className="pl-4">Case</th>
                    <th>Status</th>
                    <th className="text-right">At risk</th>
                    <th>Opened</th>
                    <th className="pr-4">Last change</th>
                  </tr>
                </thead>
                <tbody>
                  {d.items.map((c) => (
                    <tr key={String(c.id)}>
                      <td className="pl-4">
                        <Link to={`/cases/${c.id}`} className="font-medium underline decoration-rule underline-offset-4 hover:decoration-ink">
                          {c.title}
                        </Link>
                        <span className="block text-xs text-ink-3 num">Case {String(c.id)}</span>
                      </td>
                      <td><CaseStatusTag s={c.status} /></td>
                      <td className="num text-right">{money(c.amount_at_risk)}</td>
                      <td className="text-ink-2 whitespace-nowrap">{ago(c.created_at)}</td>
                      <td className="pr-4 text-ink-2 whitespace-nowrap">{ago(c.updated_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Q>
      </Panel>
    </>
  );
}
