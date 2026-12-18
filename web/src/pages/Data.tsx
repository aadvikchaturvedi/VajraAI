import { useState } from 'react';
import { Play, Upload } from 'lucide-react';
import { api, describeError } from '../api/client';
import { useAction, useDatasets, useJobs } from '../api/hooks';
import type { Job } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { canRunJobs } from '../auth/permissions';
import { Dialog } from '../components/Dialog';
import { PageHeader, Panel } from '../components/Panel';
import { Empty, Q } from '../components/States';
import { useToast } from '../components/Toast';
import { useScope } from '../scope/ScopeContext';
import { useNavigate } from 'react-router-dom';
import { ago, int } from '../lib/format';

const STATUS_COLOR: Record<Job['status'], string> = {
  QUEUED: 'var(--ink-3)',
  RUNNING: 'var(--step)',
  SUCCEEDED: 'var(--allow)',
  FAILED: 'var(--block)',
  CANCELLED: 'var(--ink-3)',
};

export default function Data() {
  const { user } = useAuth();
  const admin = canRunJobs(user?.role);
  const ds = useDatasets();
  const jobs = useJobs();
  const [importing, setImporting] = useState(false);
  const toast = useToast();
  const { setScope } = useScope();
  const nav = useNavigate();
  const score = useAction((dataset_id: number) => api('/jobs', { method: 'POST', body: { type: 'SCORE', params: { dataset_id } } }), ['jobs']);
  const cancel = useAction((id: string) => api(`/jobs/${id}/cancel`, { method: 'POST' }), ['jobs']);

  return (
    <>
      <PageHeader
        title="Datasets and jobs"
        actions={
          admin && (
            <button type="button" className="btn btn-ink" onClick={() => setImporting(true)}>
              <Upload aria-hidden className="size-4" /> Import a dataset
            </button>
          )
        }
      >
        Historical transactions are imported from the data folder, then scored in batch by the champion model. Scoring a dataset again replaces its predictions atomically.
      </PageHeader>

      <div className="space-y-6">
        <Panel title="Datasets" flush>
          <Q q={ds} isEmpty={(d) => d.items.length === 0} empty={<div className="px-4"><Empty title="No datasets yet.">{admin ? 'Import the IEEE-CIS sample to get started.' : 'An admin needs to import one.'}</Empty></div>}>
            {(d) => (
              <div className="overflow-x-auto">
                <table className="table">
                  <thead>
                    <tr>
                      <th className="pl-4">Dataset</th>
                      <th className="text-right">Rows</th>
                      <th className="text-right">Rejected</th>
                      <th>Labels</th>
                      <th>Scored</th>
                      <th>Imported</th>
                      <th className="pr-4"><span className="sr-only">Actions</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.items.map((x) => (
                      <tr key={String(x.id)}>
                        <td className="pl-4 font-medium">{x.name}</td>
                        <td className="num text-right">{int(x.row_count)}</td>
                        <td className="num text-right">{int(x.rejected_count)}</td>
                        <td>{x.has_labels ? 'Labelled' : 'Unlabelled'}</td>
                        <td>{x.active_prediction_set_id ? <span className="text-allow font-medium">Yes</span> : <span className="text-ink-3">Not yet</span>}</td>
                        <td className="whitespace-nowrap text-ink-2">{ago(x.created_at)}</td>
                        <td className="pr-4">
                          <span className="flex justify-end gap-2">
                            {x.active_prediction_set_id && (
                              <button
                                type="button"
                                className="btn h-8"
                                onClick={() => {
                                  setScope({ source: 'dataset', datasetId: Number(x.id) });
                                  nav('/');
                                }}
                              >
                                View analytics
                              </button>
                            )}
                            {admin && (
                              <button
                                type="button"
                                className="btn h-8"
                                disabled={score.isPending}
                                onClick={() =>
                                  score.mutate(Number(x.id), {
                                    onSuccess: () => toast(`Scoring ${x.name} queued.`),
                                    onError: (e) => toast(describeError(e), 'error'),
                                  })
                                }
                              >
                                <Play aria-hidden className="size-3.5" /> {x.active_prediction_set_id ? 'Score again' : 'Score'}
                              </button>
                            )}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Q>
        </Panel>

        <Panel title="Jobs" description="Progress updates every 2 seconds while a job runs." flush>
          <Q q={jobs} isEmpty={(d) => d.items.length === 0} empty={<div className="px-4"><Empty title="No jobs have run yet." /></div>}>
            {(d) => (
              <div className="overflow-x-auto">
                <table className="table">
                  <thead>
                    <tr>
                      <th className="pl-4">Job</th>
                      <th>Status</th>
                      <th className="w-56">Progress</th>
                      <th>Result</th>
                      <th>Started</th>
                      <th className="pr-4"><span className="sr-only">Actions</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.items.map((j) => {
                      const p = Math.round((j.progress ?? (j.status === 'SUCCEEDED' ? 1 : 0)) * 100);
                      const r = j.result as Record<string, unknown> | null;
                      return (
                        <tr key={String(j.id)}>
                          <td className="pl-4">
                            <span className="font-medium">{j.type === 'INGEST' ? 'Import' : 'Score'}</span>
                            <span className="block text-xs text-ink-3 num">
                              Job {String(j.id)}
                              {j.type === 'INGEST' ? `, ${String(j.params.dataset_name ?? '')}` : `, dataset ${String(j.params.dataset_id ?? '')}`}
                            </span>
                          </td>
                          <td>
                            <span className="text-sm font-semibold" style={{ color: STATUS_COLOR[j.status] }}>
                              {j.status.charAt(0) + j.status.slice(1).toLowerCase()}
                            </span>
                          </td>
                          <td>
                            <span className="flex items-center gap-2">
                              <span
                                className="h-1.5 flex-1 overflow-hidden rounded-full bg-sunken"
                                role="progressbar"
                                aria-valuenow={p}
                                aria-valuemin={0}
                                aria-valuemax={100}
                                aria-label={`Job ${j.id} progress`}
                              >
                                <span className="block h-full rounded-full transition-[width] duration-500" style={{ width: `${p}%`, background: STATUS_COLOR[j.status] }} />
                              </span>
                              <span className="num w-9 text-right text-xs text-ink-2">{p}%</span>
                            </span>
                          </td>
                          <td className="text-sm text-ink-2">
                            {j.error ? (
                              <span className="text-block">{j.error}</span>
                            ) : r ? (
                              j.type === 'INGEST' ? (
                                `${int(r.rows as number)} rows, ${int(r.rejected as number)} rejected`
                              ) : (
                                `${int(r.rows as number)} scored by ${String(r.model_version ?? '')}`
                              )
                            ) : (
                              '–'
                            )}
                          </td>
                          <td className="whitespace-nowrap text-ink-2">{ago(j.started_at ?? j.created_at)}</td>
                          <td className="pr-4 text-right">
                            {admin && (j.status === 'QUEUED' || j.status === 'RUNNING') && (
                              <button
                                type="button"
                                className="btn btn-danger h-8"
                                onClick={() => cancel.mutate(String(j.id), { onSuccess: () => toast(`Cancel requested for job ${j.id}.`), onError: (e) => toast(describeError(e), 'error') })}
                              >
                                Cancel
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Q>
        </Panel>
      </div>
      <ImportDialog open={importing} onClose={() => setImporting(false)} />
    </>
  );
}

function ImportDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [f, setF] = useState({ dataset_name: 'ieee-sample-10k', transaction_file: 'samples/smoke_transaction.csv', identity_file: 'samples/smoke_identity.csv' });
  const toast = useToast();
  const m = useAction(
    (p: typeof f) =>
      api('/jobs', { method: 'POST', body: { type: 'INGEST', params: { ...p, identity_file: p.identity_file || undefined, force: true } } }),
    ['jobs', 'datasets'],
  );
  return (
    <Dialog open={open} onClose={onClose} title="Import a dataset">
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          m.mutate(f, {
            onSuccess: () => {
              toast(`Import of ${f.dataset_name} queued.`);
              onClose();
            },
            onError: (err) => toast(describeError(err), 'error'),
          });
        }}
      >
        <p className="text-sm text-ink-2">Files are read from the batch worker’s data folder; browser upload is turned off. Paths are relative to that folder.</p>
        <label className="block">
          <span className="label">Dataset name</span>
          <input className="field" value={f.dataset_name} onChange={(e) => setF({ ...f, dataset_name: e.target.value })} required pattern="[A-Za-z0-9 ._\-]{1,100}" />
        </label>
        <label className="block">
          <span className="label">Transaction file</span>
          <input className="field" value={f.transaction_file} onChange={(e) => setF({ ...f, transaction_file: e.target.value })} required />
        </label>
        <label className="block">
          <span className="label">Identity file (optional)</span>
          <input className="field" value={f.identity_file} onChange={(e) => setF({ ...f, identity_file: e.target.value })} />
        </label>
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-ink" disabled={m.isPending}>{m.isPending ? 'Queuing…' : 'Import dataset'}</button>
        </div>
      </form>
    </Dialog>
  );
}
