import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { api } from './client';
import { useScope } from '../scope/ScopeContext';
import type * as T from './types';

const LIVE_REFRESH = 15_000;

function useScoped<R>(name: string, path: string, extra: Record<string, string | number | undefined> = {}, enabled = true) {
  const { query, key, scope } = useScope();
  return useQuery({
    queryKey: [name, key, extra],
    queryFn: ({ signal }) => api<R>(path, { query: { ...query, ...extra }, signal }),
    refetchInterval: scope.source === 'live' ? LIVE_REFRESH : false,
    placeholderData: keepPreviousData,
    enabled,
  });
}

export const useOverview = () => useScoped<T.Overview>('overview', '/analytics/overview');
// True only for a dataset that actually has fraud labels (the IEEE test file does not).
export function useIsLabelled() {
  const ov = useOverview();
  return ov.data?.source === 'dataset' && (ov.data.labelled_rows ?? 0) > 0;
}
export const useRiskDistribution = () => useScoped<T.RiskDistribution>('risk', '/analytics/risk-distribution');
export const useScoreHistogram = (bins = 20) => useScoped<T.ScoreHistogram>('hist', '/analytics/score-histogram', { bins });
export const useTimeseries = (interval: 'hour' | 'day' | 'week') =>
  useScoped<T.Timeseries>('ts', '/analytics/timeseries', { interval });
export const useBreakdown = (dimension: T.Dimension, enabled = true) =>
  useScoped<T.Breakdown>('breakdown', '/analytics/breakdown', { dimension }, enabled);
export const useTopEntities = (entity: T.EntityKind, limit = 10) =>
  useScoped<T.TopEntities>('entities', '/analytics/top-entities', { entity, limit });
export const useRuleHits = () => useScoped<T.RuleHits>('rules', '/analytics/rule-hits');

// Recent rows for the decision tape: live decisions, or the first rows of the dataset's predictions.
export function useTapeRows(enabled: boolean) {
  const { scope, key } = useScope();
  return useQuery({
    queryKey: ['tape', key],
    enabled,
    refetchInterval: scope.source === 'live' ? LIVE_REFRESH : false,
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) => {
      if (scope.source === 'live') {
        const p = await api<T.Page<T.DecisionRow>>('/decisions', { query: { limit: 200 }, signal });
        return p.items
          .slice()
          .reverse()
          .map((d) => ({ key: d.id, id: d.id, txn: d.transaction_id, decision: d.decision, score: d.score, amount: d.amount, degraded: d.degraded, fraud: null as number | null }));
      }
      const p = await api<T.Page<T.PredictionRow>>('/predictions', { query: { dataset_id: scope.datasetId, limit: 200, sort: 'event_ts' }, signal });
      return p.items.map((d) => ({ key: d.transaction_id, id: null as string | null, txn: d.transaction_id, decision: d.decision, score: d.score, amount: d.amount, degraded: false, fraud: d.is_fraud }));
    },
  });
}
export type TapeRow = NonNullable<ReturnType<typeof useTapeRows>['data']>[number];

export function useDecisionPages(filters: { decision?: string; risk_level?: string }) {
  return useInfiniteQuery({
    queryKey: ['decisions', filters],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => api<T.Page<T.DecisionRow>>('/decisions', { query: { limit: 50, ...filters, cursor: pageParam }, signal }),
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
}
export function usePredictionPages(datasetId: number | undefined, filters: { decision?: string; risk_level?: string; sort: 'score' | 'event_ts' }) {
  return useInfiniteQuery({
    queryKey: ['predictions', datasetId, filters],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      api<T.Page<T.PredictionRow>>('/predictions', { query: { limit: 50, dataset_id: datasetId, ...filters, cursor: pageParam }, signal }),
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
}
export const useDecision = (id: string) =>
  useQuery({ queryKey: ['decision', id], queryFn: ({ signal }) => api<T.DecisionDetail>(`/decisions/${id}`, { signal }) });

export const useModels = () => useQuery({ queryKey: ['models'], queryFn: ({ signal }) => api<{ items: T.ModelRow[] }>('/models', { signal }) });
export const useEvaluation = (id: string | number = 'champion') =>
  useQuery({ queryKey: ['evaluation', id], queryFn: ({ signal }) => api<T.ModelEvaluation>(`/models/${id}/evaluation`, { signal }), staleTime: 5 * 60_000 });

export const useAlerts = (status?: T.AlertStatus) =>
  useQuery({
    queryKey: ['alerts', status],
    queryFn: ({ signal }) => api<{ items: T.Alert[] }>('/alerts', { query: { status, limit: 200 }, signal }),
    refetchInterval: LIVE_REFRESH,
  });
export const useCases = (status?: T.CaseStatus) =>
  useQuery({ queryKey: ['cases', status], queryFn: ({ signal }) => api<{ items: T.Case[] }>('/cases', { query: { status }, signal }) });
export const useCase = (id: string) => useQuery({ queryKey: ['case', id], queryFn: ({ signal }) => api<T.CaseDetail>(`/cases/${id}`, { signal }) });

export const useDatasets = (enabled = true) =>
  useQuery({ queryKey: ['datasets'], enabled, queryFn: ({ signal }) => api<{ items: T.Dataset[] }>('/datasets', { signal }), staleTime: 30_000 });
export function useJobs() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['jobs'],
    queryFn: ({ signal }) => api<{ items: T.Job[] }>('/jobs', { signal }),
    // poll while anything is in flight
    refetchInterval: (q) => (q.state.data?.items.some((j) => j.status === 'QUEUED' || j.status === 'RUNNING') ? 2000 : 15_000),
  });
  // A job finishing changes datasets and every dataset analytic: refresh them when the set of
  // finished job ids grows, so a new import or score shows without leaving the page.
  const finished = q.data?.items.filter((j) => j.status !== 'QUEUED' && j.status !== 'RUNNING').map((j) => j.id).join(',');
  const seen = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (finished === undefined) return;
    if (seen.current !== undefined && seen.current !== finished) {
      void qc.invalidateQueries({ predicate: (query) => query.queryKey[0] !== 'jobs' });
    }
    seen.current = finished;
  }, [finished, qc]);
  return q;
}
export const useLists = () => useQuery({ queryKey: ['lists'], queryFn: ({ signal }) => api<{ items: T.ListEntry[] }>('/lists', { signal }) });
export const useUsers = () => useQuery({ queryKey: ['users'], queryFn: ({ signal }) => api<{ items: T.UserRow[] }>('/users', { signal }) });
export const useApiClients = () => useQuery({ queryKey: ['api-clients'], queryFn: ({ signal }) => api<{ items: T.ApiClient[] }>('/api-clients', { signal }) });
export const useAudit = (action?: string) =>
  useInfiniteQuery({
    queryKey: ['audit', action],
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam, signal }) => api<{ items: T.AuditRow[] }>('/audit', { query: { limit: 100, action, before_seq: pageParam }, signal }),
    getNextPageParam: (last) => (last.items.length === 100 ? Number(last.items[last.items.length - 1].seq) : undefined),
  });

// Generic mutation that invalidates the given query keys on success.
export function useAction<V, R = unknown>(fn: (v: V) => Promise<R>, invalidate: string[]) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => Promise.all(invalidate.map((k) => qc.invalidateQueries({ queryKey: [k] }))),
  });
}
