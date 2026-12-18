import type { Role } from '../api/types';

// Mirrors requireRole() in server/src/routes. The server still enforces every check; this only
// decides what the navigation shows. Replace with GET /me/permissions when it exists (P2-APP-4).
export type Area = 'overview' | 'decisions' | 'alerts' | 'cases' | 'explorer' | 'model' | 'lists' | 'data' | 'admin' | 'audit';

const MATRIX: Record<Area, Role[]> = {
  overview: ['ADMIN', 'ANALYST', 'VIEWER'],
  explorer: ['ADMIN', 'ANALYST', 'VIEWER'],
  model: ['ADMIN', 'ANALYST', 'VIEWER'],
  decisions: ['ADMIN', 'ANALYST'],
  alerts: ['ADMIN', 'ANALYST'],
  cases: ['ADMIN', 'ANALYST'],
  lists: ['ADMIN', 'ANALYST'],
  data: ['ADMIN', 'ANALYST'],
  admin: ['ADMIN'],
  audit: ['ADMIN'],
};

export const can = (role: Role | undefined, area: Area) => !!role && MATRIX[area].includes(role);
export const canRunJobs = (role: Role | undefined) => role === 'ADMIN';
