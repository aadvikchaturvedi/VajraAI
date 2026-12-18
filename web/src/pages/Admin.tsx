import { useState } from 'react';
import { Copy, KeyRound, Plus, UserPlus } from 'lucide-react';
import { api, describeError } from '../api/client';
import { useAction, useApiClients, useUsers } from '../api/hooks';
import type { Role } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { Dialog } from '../components/Dialog';
import { PageHeader, Panel } from '../components/Panel';
import { Q } from '../components/States';
import { useToast } from '../components/Toast';
import { date } from '../lib/format';

const ROLE_HELP: Record<Role, string> = {
  ADMIN: 'Everything, including users, API keys, jobs and the audit trail',
  ANALYST: 'Decisions, alerts, cases, lists and analytics',
  VIEWER: 'Analytics and model pages only',
};

export default function Admin() {
  return (
    <>
      <PageHeader title="Users and API keys">
        People sign in to this console; systems call the decision service with an API key. Role changes apply on the user’s next request.
      </PageHeader>
      <div className="space-y-6">
        <Users />
        <Clients />
      </div>
    </>
  );
}

function Users() {
  const q = useUsers();
  const { user: me } = useAuth();
  const toast = useToast();
  const [adding, setAdding] = useState(false);
  const setRole = useAction((v: { id: number; role: Role }) => api(`/users/${v.id}/role`, { method: 'PATCH', body: { role: v.role } }), ['users']);
  return (
    <Panel
      title="Users"
      actions={
        <button type="button" className="btn" onClick={() => setAdding(true)}>
          <UserPlus aria-hidden className="size-3.5" /> Add a user
        </button>
      }
      flush
    >
      <Q q={q}>
        {(d) => (
          <div className="overflow-x-auto">
            <table className="table">
              <thead>
                <tr>
                  <th className="pl-4">Name</th>
                  <th>Email</th>
                  <th>Role</th>
                  <th>Status</th>
                  <th className="pr-4">Added</th>
                </tr>
              </thead>
              <tbody>
                {d.items.map((u) => (
                  <tr key={u.id}>
                    <td className="pl-4 font-medium">
                      {u.name}
                      {u.id === me?.id && <span className="ml-2 text-xs text-ink-3">you</span>}
                    </td>
                    <td className="text-ink-2">{u.email}</td>
                    <td>
                      {u.id === me?.id ? (
                        <span title="You cannot change your own role">{u.role.toLowerCase()}</span>
                      ) : (
                        <select
                          aria-label={`Role for ${u.name}`}
                          className="field h-8 w-32"
                          value={u.role}
                          disabled={setRole.isPending}
                          onChange={(e) =>
                            setRole.mutate(
                              { id: u.id, role: e.target.value as Role },
                              { onSuccess: () => toast(`${u.name} is now ${e.target.value.toLowerCase()}.`), onError: (err) => toast(describeError(err), 'error') },
                            )
                          }
                        >
                          {(['ADMIN', 'ANALYST', 'VIEWER'] as Role[]).map((r) => (
                            <option key={r} value={r}>{r.toLowerCase()}</option>
                          ))}
                        </select>
                      )}
                    </td>
                    <td>{u.active ? 'Active' : <span className="text-ink-3">Deactivated</span>}</td>
                    <td className="pr-4 whitespace-nowrap text-ink-2">{date(u.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Q>
      <AddUser open={adding} onClose={() => setAdding(false)} />
    </Panel>
  );
}

function AddUser({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [f, setF] = useState({ name: '', email: '', password: '', role: 'ANALYST' as Role });
  const toast = useToast();
  const m = useAction((b: typeof f) => api('/users', { method: 'POST', body: b }), ['users']);
  const valid = f.name && f.email.includes('@') && f.password.length >= 12;
  return (
    <Dialog open={open} onClose={onClose} title="Add a user">
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!valid) return;
          m.mutate(f, {
            onSuccess: () => {
              toast(`${f.name} added as ${f.role.toLowerCase()}.`);
              setF({ name: '', email: '', password: '', role: 'ANALYST' });
              onClose();
            },
            onError: (err) => toast(describeError(err), 'error'),
          });
        }}
      >
        <label className="block">
          <span className="label">Name</span>
          <input className="field" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required maxLength={100} autoComplete="off" />
        </label>
        <label className="block">
          <span className="label">Email</span>
          <input type="email" className="field" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} required autoComplete="off" />
        </label>
        <label className="block">
          <span className="label">Temporary password</span>
          <input type="password" className="field" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} required minLength={12} autoComplete="new-password" />
          <span className="mt-1 block text-xs text-ink-3">At least 12 characters. Share it with the person securely.</span>
        </label>
        <fieldset>
          <legend className="label">Role</legend>
          <div className="space-y-1.5">
            {(['ANALYST', 'VIEWER', 'ADMIN'] as Role[]).map((r) => (
              <label key={r} className="flex items-start gap-2 text-sm">
                <input type="radio" name="role" className="mt-1 accent-[var(--ink)]" checked={f.role === r} onChange={() => setF({ ...f, role: r })} />
                <span>
                  <span className="font-medium">{r.charAt(0) + r.slice(1).toLowerCase()}</span>
                  <span className="block text-xs text-ink-3">{ROLE_HELP[r]}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-ink" disabled={!valid || m.isPending}>{m.isPending ? 'Adding…' : 'Add user'}</button>
        </div>
      </form>
    </Dialog>
  );
}

function Clients() {
  const q = useApiClients();
  const toast = useToast();
  const [creating, setCreating] = useState(false);
  const [secret, setSecret] = useState<{ name: string; key: string } | null>(null);
  const rotate = useAction((id: string) => api<{ api_key: string }>(`/api-clients/${id}/keys`, { method: 'POST' }), ['api-clients']);
  const revoke = useAction((id: string) => api(`/api-clients/${id}/revoke`, { method: 'POST' }), ['api-clients']);
  return (
    <Panel
      title="API clients"
      description="Systems that call POST /decisions. Keys are shown once; Vajra keeps only a keyed hash. Rotating keeps the previous key valid so callers can switch over."
      actions={
        <button type="button" className="btn" onClick={() => setCreating(true)}>
          <Plus aria-hidden className="size-3.5" /> Add a client
        </button>
      }
      flush
    >
      <Q q={q} isEmpty={(d) => d.items.length === 0}>
        {(d) => (
          <div className="overflow-x-auto">
            <table className="table">
              <thead>
                <tr>
                  <th className="pl-4">Client</th>
                  <th>Active keys</th>
                  <th>Status</th>
                  <th>Created</th>
                  <th className="pr-4"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {d.items.map((c) => (
                  <tr key={String(c.id)} className={c.active ? '' : 'text-ink-3'}>
                    <td className="pl-4 font-medium">
                      {c.name}
                      <span className="block text-xs text-ink-3">{c.scopes.join(', ')}</span>
                    </td>
                    <td className="num text-sm">
                      {c.keys.filter((k) => k.active).map((k) => `${k.prefix}…`).join(', ') || '–'}
                    </td>
                    <td>{c.active ? 'Active' : 'Revoked'}</td>
                    <td className="whitespace-nowrap">{date(c.created_at)}</td>
                    <td className="pr-4">
                      {c.active && (
                        <span className="flex justify-end gap-2">
                          <button
                            type="button"
                            className="btn h-8"
                            onClick={() =>
                              rotate.mutate(String(c.id), {
                                onSuccess: (r) => setSecret({ name: c.name, key: r.api_key }),
                                onError: (e) => toast(describeError(e), 'error'),
                              })
                            }
                          >
                            <KeyRound aria-hidden className="size-3.5" /> Rotate key
                          </button>
                          <button
                            type="button"
                            className="btn btn-danger h-8"
                            onClick={() =>
                              revoke.mutate(String(c.id), {
                                onSuccess: () => toast(`${c.name} revoked. Its keys stop working within 30 seconds.`),
                                onError: (e) => toast(describeError(e), 'error'),
                              })
                            }
                          >
                            Revoke
                          </button>
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Q>
      <CreateClient open={creating} onClose={() => setCreating(false)} onCreated={(name, key) => setSecret({ name, key })} />
      <Dialog open={!!secret} onClose={() => setSecret(null)} title={`Key for ${secret?.name ?? ''}`}>
        <p className="text-sm text-ink-2">Copy this key now. It will not be shown again.</p>
        <div className="mt-3 flex gap-2">
          <code className="num flex-1 break-all rounded-md border border-rule bg-paper px-3 py-2 text-sm">{secret?.key}</code>
          <button
            type="button"
            className="btn h-auto"
            aria-label="Copy key"
            onClick={() => {
              if (secret) navigator.clipboard?.writeText(secret.key).then(() => toast('Key copied.'), () => toast('Copy failed; select the key and copy it.', 'error'));
            }}
          >
            <Copy aria-hidden className="size-4" />
          </button>
        </div>
        <div className="mt-4 flex justify-end">
          <button type="button" className="btn btn-ink" onClick={() => setSecret(null)}>I have stored the key</button>
        </div>
      </Dialog>
    </Panel>
  );
}

function CreateClient({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (name: string, key: string) => void }) {
  const [name, setName] = useState('');
  const toast = useToast();
  const m = useAction((n: string) => api<{ api_key: string; name: string }>('/api-clients', { method: 'POST', body: { name: n } }), ['api-clients']);
  return (
    <Dialog open={open} onClose={onClose} title="Add an API client">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          m.mutate(name.trim(), {
            onSuccess: (r) => {
              setName('');
              onClose();
              onCreated(r.name, r.api_key);
            },
            onError: (err) => toast(describeError(err), 'error'),
          });
        }}
      >
        <label className="block">
          <span className="label">Client name</span>
          <input className="field" value={name} onChange={(e) => setName(e.target.value)} required pattern="[A-Za-z0-9 ._\-]{1,100}" placeholder="For example: card-switch-prod" />
        </label>
        <p className="mt-2 text-xs text-ink-3">The client can call POST /decisions only.</p>
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-ink" disabled={!name.trim() || m.isPending}>{m.isPending ? 'Creating…' : 'Create client'}</button>
        </div>
      </form>
    </Dialog>
  );
}
