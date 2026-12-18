import type { CaseStatus, Decision, RiskLevel } from '../api/types';

export const DECISIONS: Decision[] = ['ALLOW', 'STEP_UP', 'REVIEW', 'BLOCK'];
export const RISK_LEVELS: RiskLevel[] = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];

export const DECISION_META: Record<Decision, { label: string; color: string; wash: string; text: string; help: string }> = {
  ALLOW: { label: 'Allow', color: 'var(--allow)', wash: 'var(--allow-wash)', text: 'text-allow', help: 'Approved without friction' },
  STEP_UP: { label: 'Step-up', color: 'var(--step)', wash: 'var(--step-wash)', text: 'text-step', help: 'Ask for 2FA or out-of-band confirmation' },
  REVIEW: { label: 'Review', color: 'var(--review)', wash: 'var(--review-wash)', text: 'text-review', help: 'Held for an analyst; creates an alert' },
  BLOCK: { label: 'Block', color: 'var(--block)', wash: 'var(--block-wash)', text: 'text-block', help: 'Declined; creates an alert' },
};

export const RISK_META: Record<RiskLevel | 'UNSCORED', { label: string; color: string }> = {
  LOW: { label: 'Low', color: 'var(--allow)' },
  MEDIUM: { label: 'Medium', color: 'var(--step)' },
  HIGH: { label: 'High', color: 'var(--review)' },
  CRITICAL: { label: 'Critical', color: 'var(--block)' },
  UNSCORED: { label: 'Unscored', color: 'var(--ink-3)' },
};

export const CASE_META: Record<CaseStatus, { label: string; color: string; terminal: boolean }> = {
  OPEN: { label: 'Open', color: 'var(--ink-2)', terminal: false },
  INVESTIGATING: { label: 'Investigating', color: 'var(--step)', terminal: false },
  PENDING_APPROVAL: { label: 'Awaiting checker', color: 'var(--review)', terminal: false },
  CONFIRMED_FRAUD: { label: 'Confirmed fraud', color: 'var(--block)', terminal: true },
  FALSE_POSITIVE: { label: 'False positive', color: 'var(--allow)', terminal: true },
  CLOSED_NO_ACTION: { label: 'Closed, no action', color: 'var(--ink-3)', terminal: true },
};

// Same table as server/src/routes/cases.js TRANSITIONS.
export const CASE_TRANSITIONS: Record<CaseStatus, CaseStatus[]> = {
  OPEN: ['INVESTIGATING'],
  INVESTIGATING: ['PENDING_APPROVAL', 'FALSE_POSITIVE', 'CLOSED_NO_ACTION'],
  PENDING_APPROVAL: ['CONFIRMED_FRAUD', 'INVESTIGATING'],
  CONFIRMED_FRAUD: [],
  FALSE_POSITIVE: [],
  CLOSED_NO_ACTION: [],
};

export const TRANSITION_VERB: Record<CaseStatus, string> = {
  OPEN: 'Reopen',
  INVESTIGATING: 'Start investigating',
  PENDING_APPROVAL: 'Propose confirmed fraud',
  CONFIRMED_FRAUD: 'Approve as confirmed fraud',
  FALSE_POSITIVE: 'Close as false positive',
  CLOSED_NO_ACTION: 'Close with no action',
};
