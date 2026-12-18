// Response shapes of platform-api (server/src/routes). NUMERIC and BIGINT columns arrive as strings.

export type Role = 'ADMIN' | 'ANALYST' | 'VIEWER';
export type Decision = 'ALLOW' | 'STEP_UP' | 'REVIEW' | 'BLOCK';
export type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
export type Num = number | string;

export interface User {
  id: number;
  email: string;
  name: string;
  role: Role;
}

export interface ScopeMeta {
  source: 'live' | 'dataset';
  dataset_id?: number;
  prediction_set_id?: number;
  model_version?: string;
  ruleset_version?: string;
  time_basis: 'relative' | 'decided_at' | 'absolute';
  as_of: string;
}

export interface Overview extends ScopeMeta {
  volume: number;
  amount: number;
  decision_mix: Record<Decision, number>;
  flagged_count: number;
  flagged_amount: number;
  fraud_rate: number | null;
  labelled_rows: number;
  degraded_rate: number | null;
  open_alerts: number;
  open_cases: number;
}

export interface RiskDistribution extends ScopeMeta {
  items: { risk_level: RiskLevel | 'UNSCORED'; count: number; amount: number; fraud: number | null }[];
}

export interface HistogramBin {
  lo: number;
  hi: number;
  count: number;
  fraud: number | null;
  legit: number | null;
}
export interface ScoreHistogram extends ScopeMeta {
  bins: number;
  total: number;
  unscored: number;
  items: HistogramBin[];
}

export interface TimeBucket {
  bucket: string;
  volume: number;
  allow: number;
  step_up: number;
  review: number;
  block: number;
  flagged_amount: number;
  fraud: number | null;
}
export interface Timeseries extends ScopeMeta {
  interval: 'hour' | 'day' | 'week';
  items: TimeBucket[];
}

export type Dimension = 'product_type' | 'device_type' | 'email_domain' | 'risk_level' | 'decision' | 'channel';
export interface Breakdown extends ScopeMeta {
  dimension: Dimension;
  items: { value: string; count: number; amount: number; flagged: number; avg_score: number | null; fraud_rate: number | null }[];
}

export type EntityKind = 'card' | 'uid' | 'email_domain' | 'device';
export interface TopEntities extends ScopeMeta {
  entity: EntityKind;
  items: { entity: string; count: number; amount: number; flagged: number; max_score: number | null; fraud: number | null }[];
}

export interface RuleHitRow {
  ruleset_version: string;
  rule_id: string;
  mode: 'ACTIVE' | 'SHADOW';
  hits: number;
  unknown: number;
}
export interface RuleHits extends ScopeMeta {
  total: number;
  active: RuleHitRow[];
  shadow: RuleHitRow[];
}

export interface DecisionRow {
  id: string;
  source_system: string;
  transaction_id: string;
  decided_at: string;
  event_ts: string | null;
  amount: Num | null;
  decision: Decision;
  risk_level: RiskLevel | null;
  score: number | null;
  reason_codes: string[] | null;
  degraded: boolean;
  degraded_reason: string | null;
  model_version: string | null;
}
export interface Page<T> {
  items: T[];
  next_cursor: string | null;
}

export interface RuleHit {
  rule_id: string;
  result: 'HIT' | 'NO_HIT' | 'UNKNOWN';
  mode: 'ACTIVE' | 'SHADOW';
  severity?: string;
  reason_code?: string;
}
export interface Contribution {
  code: string;
  feature: string;
  contribution: number;
}
export interface DecisionDetail {
  id: string;
  source_system: string;
  transaction_id: string;
  event_ts: string | null;
  decided_at: string;
  amount: Num | null;
  currency: string | null;
  channel: string | null;
  product_type: string | null;
  card_token: string | null;
  email_domain: string | null;
  device_type: string | null;
  score: number | null;
  risk_level: RiskLevel | null;
  decision: Decision;
  reason_codes: string[] | null;
  customer_reason_code: string | null;
  contributions: Contribution[] | null;
  rule_hits: RuleHit[] | null;
  list_hit: { list_type: string; entity_type: string; entry_id?: number } | null;
  features: Record<string, number | string | null> | null;
  model_version: string | null;
  ruleset_version: string | null;
  policy_version: string | null;
  degraded: boolean;
  degraded_reason: string | null;
  explanation_status: string | null;
  alert: { id: Num; status: string; case_id: Num | null } | null;
}

export interface PredictionRow {
  prediction_set_id: Num;
  transaction_id: string;
  event_ts: string;
  amount: Num | null;
  score: number | null;
  risk_level: RiskLevel | null;
  decision: Decision;
  reason_codes: string[] | null;
  rule_hits: RuleHit[] | null;
  is_fraud: number | null;
}

export interface Confusion {
  tp: number;
  fp: number;
  tn: number;
  fn: number;
  fpr: number;
  recall: number;
  precision: number;
  threshold: number;
  alert_rate: number;
  fp_to_tp: number;
  value_detection_rate: number;
}
export interface Evaluation {
  model_version: string;
  variant: string;
  rows: number;
  positives: number;
  prevalence: number;
  roc_auc: number;
  pr_auc: number;
  ece: number;
  roc_points: [number, number][];
  pr_points: [number, number][];
  confusion: Record<'block' | 'review' | 'step_up', Confusion>;
  thresholds: { block: number; review: number; step_up: number; basis: Record<string, string> };
  calibration_bins: { lo: number; hi: number; count: number; observed: number; mean_pred: number }[];
  precision_at_k: { k: number; recall: number; precision: number }[];
  feature_importance: { feature: string; gain: number }[];
  segments: Record<string, { rows: number; pr_auc: number; roc_auc: number; positives: number }>;
  variant_comparison?: Record<string, { ece: number; pr_auc: number; roc_auc: number }>;
  validation_reference?: { ece: number; rows: number; pr_auc: number; roc_auc: number; prevalence: number };
  holdout_risk_level_mix?: Record<RiskLevel, number>;
  split?: { gap_days: number; boundaries: Record<string, number> };
  data_contract?: {
    rows: number;
    positives: number;
    prevalence: number;
    rejected_rows: number;
    null_rates: Record<string, number>;
    identity_populated_share: number;
    legacy_reported_prevalence: number;
    legacy_discrepancy_explanation: string;
    prefix_rows_matching_legacy_rate: number;
  };
}
export interface ModelEvaluation {
  model_id: number;
  version: string;
  variant: string;
  is_champion: boolean;
  evaluation: Evaluation;
}
export interface ModelRow {
  id: Num;
  version: string;
  variant: string;
  model_sha256: string;
  is_champion: boolean;
  trained_at: string | null;
  registered_at: string;
  roc_auc: number | null;
  pr_auc: number | null;
}

export type AlertStatus = 'OPEN' | 'IN_CASE' | 'DISMISSED';
export interface Alert {
  id: Num;
  decision_id: string;
  transaction_id: string;
  card_token: string | null;
  amount: Num | null;
  score: number | null;
  risk_level: RiskLevel | null;
  decision: 'REVIEW' | 'BLOCK';
  reason_codes: string[];
  status: AlertStatus;
  case_id: Num | null;
  dismiss_reason: string | null;
  created_at: string;
}

export type CaseStatus = 'OPEN' | 'INVESTIGATING' | 'PENDING_APPROVAL' | 'CONFIRMED_FRAUD' | 'FALSE_POSITIVE' | 'CLOSED_NO_ACTION';
export interface Case {
  id: Num;
  title: string;
  status: CaseStatus;
  created_by: Num;
  assignee: Num | null;
  amount_at_risk: Num;
  proposed_outcome: string | null;
  proposed_by: Num | null;
  proposed_reason: string | null;
  classified_by: Num | null;
  classified_at: string | null;
  created_at: string;
  updated_at: string;
}
export interface CaseEvent {
  id: Num;
  case_id: Num;
  actor: Num;
  event_type: 'CREATED' | 'COMMENT' | 'TRANSITION' | string;
  details: Record<string, unknown>;
  created_at: string;
}
export interface CaseDetail extends Case {
  alerts: Alert[];
  events: CaseEvent[];
}

export interface Job {
  id: Num;
  type: 'INGEST' | 'SCORE';
  status: 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED';
  progress: number | null;
  params: Record<string, unknown>;
  result: Record<string, unknown> | null;
  error: string | null;
  attempts: number;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}
export interface Dataset {
  id: Num;
  name: string;
  source_files: unknown;
  has_labels: boolean;
  row_count: number | null;
  rejected_count: number | null;
  created_at: string;
  active_prediction_set_id: Num | null;
}

export interface ListEntry {
  id: Num;
  list_type: 'ALLOW' | 'BLOCK';
  entity_type: 'card' | 'uid' | 'email_domain' | 'device';
  entity_value: string;
  reason: string;
  expires_at: string | null;
  active: boolean;
  created_by: Num;
  created_at: string;
}

export interface UserRow extends User {
  active: boolean;
  created_at: string;
}
export interface ApiClient {
  id: Num;
  name: string;
  scopes: string[];
  active: boolean;
  created_at: string;
  keys: { id: Num; prefix: string; active: boolean; created_at: string }[];
}

export interface AuditRow {
  seq: Num;
  ts: string;
  actor: string;
  action: string;
  target: string | null;
  details: Record<string, unknown>;
  prev_hash: string;
  hash: string;
}
export interface AuditVerify {
  ok: boolean;
  rows: number;
  last_seq?: number | null;
  last_hash?: string;
  first_broken_seq?: number;
  problem?: string;
}
