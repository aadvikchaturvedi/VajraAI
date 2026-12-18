import { useState } from 'react';
import { Plus } from 'lucide-react';
import { api, describeError } from '../api/client';
import { useAction, useLists } from '../api/hooks';
import type { ListEntry } from '../api/types';
import { Token } from '../components/Badges';
import { Dialog } from '../components/Dialog';
import { PageHeader, Panel, Segmented } from '../components/Panel';
import { Empty, Q } from '../components/States';
import { useToast } from '../components/Toast';
import { date } from '../lib/format';

const ENTITY_LABEL: Record<ListEntry['entity_type'], string> = { card: 'Card token', uid: 'Identity token', email_domain: 'Email domain', device: 'Device type' };

export default function Lists() {
  const [show, setShow] = useState<'active' | 'all'>('active');
  const [adding, setAdding] = useState(false);
  const q = useLists();
  const toast = useToast();
  const deactivate = useAction((id: string) => api(`/lists/${id}/deactivate`, { method: 'POST' }), ['lists']);

  const items = (q.data?.items ?? []).filter((x) => show === 'all' || (x.active && (!x.expires_at || new Date(x.expires_at) > new Date())));

  return (
    <>
      <PageHeader
        title="Allow and block lists"
        actions={
          <button type="button" className="btn btn-ink" onClick={() => setAdding(true)}>
            <Plus aria-hidden className="size-4" /> Add an entry
          </button>
        }
      >
        Lists are checked before the model. A block-list match declines the transaction; an allow-list match approves it. Changes reach the decision service within 30 seconds.
      </PageHeader>
      <div className="mb-4">
        <Segmented
          label="Show"
          value={show}
          onChange={setShow}
          options={[
            { value: 'active', label: 'In force' },
            { value: 'all', label: 'Including removed and expired' },
          ]}
        />
      </div>
      <Panel title={`${items.length} entr${items.length === 1 ? 'y' : 'ies'}`} flush>
        <Q q={q} isEmpty={() => items.length === 0} empty={<div className="px-4"><Empty title="No list entries in force." /></div>}>
          {() => (
            <div className="overflow-x-auto">
              <table className="table">
                <thead>
                  <tr>
                    <th className="pl-4">List</th>
                    <th>Entity</th>
                    <th>Value</th>
                    <th>Reason</th>
                    <th>Expires</th>
                    <th>Added</th>
                    <th className="pr-4"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((x) => (
                    <tr key={String(x.id)} className={x.active ? '' : 'text-ink-3'}>
                      <td className="pl-4">
                        <span className="font-semibold" style={{ color: x.list_type === 'BLOCK' ? 'var(--block)' : 'var(--allow)' }}>
                          {x.list_type === 'BLOCK' ? 'Block' : 'Allow'}
                        </span>
                      </td>
                      <td>{ENTITY_LABEL[x.entity_type]}</td>
                      <td>{x.entity_type === 'card' || x.entity_type === 'uid' ? <Token value={x.entity_value} label={ENTITY_LABEL[x.entity_type]} /> : x.entity_value}</td>
                      <td className="max-w-xs">{x.reason}</td>
                      <td className="whitespace-nowrap">{x.expires_at ? date(x.expires_at) : 'Never'}</td>
                      <td className="whitespace-nowrap">{date(x.created_at)}</td>
                      <td className="pr-4 text-right">
                        {x.active ? (
                          <button
                            type="button"
                            className="btn btn-danger h-8"
                            disabled={deactivate.isPending}
                            onClick={() =>
                              deactivate.mutate(String(x.id), {
                                onSuccess: () => toast('Entry removed from the list.'),
                                onError: (e) => toast(describeError(e), 'error'),
                              })
                            }
                          >
                            Remove
                          </button>
                        ) : (
                          <span className="text-xs">Removed</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Q>
      </Panel>
      <AddDialog open={adding} onClose={() => setAdding(false)} />
    </>
  );
}

function AddDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [f, setF] = useState({ list_type: 'BLOCK', entity_type: 'card', entity_value: '', reason: '', expires: '' });
  const toast = useToast();
  const m = useAction((b: Record<string, string>) => api('/lists', { method: 'POST', body: b }), ['lists']);
  const valid = f.entity_value.trim() && f.reason.trim().length >= 3;
  return (
    <Dialog open={open} onClose={onClose} title="Add a list entry">
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!valid) return;
          const body: Record<string, string> = { list_type: f.list_type, entity_type: f.entity_type, entity_value: f.entity_value.trim(), reason: f.reason.trim() };
          if (f.expires) body.expires_at = new Date(`${f.expires}T23:59:59`).toISOString();
          m.mutate(body, {
            onSuccess: () => {
              toast(`Added to the ${f.list_type.toLowerCase()} list.`);
              setF({ ...f, entity_value: '', reason: '', expires: '' });
              onClose();
            },
            onError: (err) => toast(describeError(err), 'error'),
          });
        }}
      >
        <div className="grid grid-cols-2 gap-3">
          <label>
            <span className="label">List</span>
            <select className="field" value={f.list_type} onChange={(e) => setF({ ...f, list_type: e.target.value })}>
              <option value="BLOCK">Block</option>
              <option value="ALLOW">Allow</option>
            </select>
          </label>
          <label>
            <span className="label">Entity</span>
            <select className="field" value={f.entity_type} onChange={(e) => setF({ ...f, entity_type: e.target.value })}>
              {Object.entries(ENTITY_LABEL).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
          </label>
        </div>
        <label className="block">
          <span className="label">Value</span>
          <input className="field" value={f.entity_value} onChange={(e) => setF({ ...f, entity_value: e.target.value })} required maxLength={300} placeholder={f.entity_type === 'email_domain' ? 'example.com' : 'Paste the token exactly'} />
        </label>
        <label className="block">
          <span className="label">Reason</span>
          <input className="field" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} required minLength={3} maxLength={500} placeholder="For example: confirmed card testing, case 12" />
        </label>
        <label className="block">
          <span className="label">Expires (optional)</span>
          <input type="date" className="field" value={f.expires} onChange={(e) => setF({ ...f, expires: e.target.value })} min={new Date().toISOString().slice(0, 10)} />
        </label>
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-ink" disabled={!valid || m.isPending}>{m.isPending ? 'Adding…' : 'Add entry'}</button>
        </div>
      </form>
    </Dialog>
  );
}
