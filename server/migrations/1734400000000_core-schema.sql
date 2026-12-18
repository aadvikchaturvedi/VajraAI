-- Up Migration
-- VajraAI core schema (CORE_SCOPE C1-C7). Enum values mirror contracts/enums.json
-- (checked by server/tests/contract.test.js). All FKs ON DELETE RESTRICT.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE users (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE CHECK (email = lower(email)),
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('ADMIN','ANALYST','VIEWER')),
  active        BOOLEAN NOT NULL DEFAULT true,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE api_clients (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE,
  scopes      TEXT[] NOT NULL DEFAULT ARRAY['decisions:write'],
  active      BOOLEAN NOT NULL DEFAULT true,
  created_by  BIGINT REFERENCES users(id) ON DELETE RESTRICT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Keys are high-entropy random secrets; stored as HMAC-SHA256(pepper, key) (ARCH R3-02).
CREATE TABLE api_client_keys (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  client_id   BIGINT NOT NULL REFERENCES api_clients(id) ON DELETE RESTRICT,
  key_prefix  TEXT NOT NULL,
  key_hmac    TEXT NOT NULL UNIQUE,
  active      BOOLEAN NOT NULL DEFAULT true,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at  TIMESTAMPTZ
);

CREATE TABLE datasets (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name          TEXT NOT NULL,
  source_files  JSONB NOT NULL,
  file_hash     TEXT,
  has_labels    BOOLEAN,
  row_count     INTEGER,
  rejected_count INTEGER,
  rejected_rows JSONB,
  job_id        BIGINT,
  created_by    BIGINT REFERENCES users(id) ON DELETE RESTRICT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at    TIMESTAMPTZ
);

CREATE TABLE transactions (
  dataset_id     BIGINT NOT NULL REFERENCES datasets(id) ON DELETE RESTRICT,
  transaction_id TEXT NOT NULL,
  source_system  TEXT NOT NULL,
  event_ts       TIMESTAMPTZ NOT NULL,
  amount         NUMERIC(14,3) NOT NULL,
  currency       TEXT NOT NULL,
  channel        TEXT NOT NULL,
  product_type   TEXT,
  card_token     TEXT NOT NULL,
  billing_region TEXT,
  email_domain   TEXT,
  device_type    TEXT,
  is_fraud       SMALLINT CHECK (is_fraud IN (0,1)),
  ingested_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at     TIMESTAMPTZ,
  PRIMARY KEY (dataset_id, transaction_id)
);

CREATE TABLE models (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  version       TEXT NOT NULL UNIQUE,
  variant       TEXT NOT NULL,
  model_text    TEXT NOT NULL,
  model_sha256  TEXT NOT NULL,
  metadata      JSONB NOT NULL,
  evaluation    JSONB NOT NULL,
  is_champion   BOOLEAN NOT NULL DEFAULT false,
  trained_at    TIMESTAMPTZ,
  registered_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX models_one_champion ON models (is_champion) WHERE is_champion;

CREATE TABLE jobs (
  id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  type             TEXT NOT NULL CHECK (type IN ('INGEST','SCORE')),
  status           TEXT NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED','RUNNING','SUCCEEDED','FAILED','CANCELLED')),
  params           JSONB NOT NULL DEFAULT '{}'::jsonb,
  progress         REAL NOT NULL DEFAULT 0,
  result           JSONB,
  error            TEXT,
  attempts         INTEGER NOT NULL DEFAULT 0,
  cancel_requested BOOLEAN NOT NULL DEFAULT false,
  worker_id        TEXT,
  created_by       BIGINT REFERENCES users(id) ON DELETE RESTRICT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at       TIMESTAMPTZ,
  heartbeat_at     TIMESTAMPTZ,
  finished_at      TIMESTAMPTZ
);
CREATE INDEX jobs_queue ON jobs (status, created_at);

CREATE TABLE prediction_sets (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  dataset_id      BIGINT NOT NULL REFERENCES datasets(id) ON DELETE RESTRICT,
  model_id        BIGINT NOT NULL REFERENCES models(id) ON DELETE RESTRICT,
  job_id          BIGINT REFERENCES jobs(id) ON DELETE RESTRICT,
  model_version   TEXT NOT NULL,
  ruleset_version TEXT NOT NULL,
  policy_version  TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'BUILDING' CHECK (status IN ('BUILDING','ACTIVE','SUPERSEDED','FAILED')),
  active          BOOLEAN NOT NULL DEFAULT false,
  row_count       INTEGER,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  activated_at    TIMESTAMPTZ
);
CREATE UNIQUE INDEX prediction_sets_one_active ON prediction_sets (dataset_id) WHERE active;

CREATE TABLE predictions (
  prediction_set_id BIGINT NOT NULL REFERENCES prediction_sets(id) ON DELETE RESTRICT,
  transaction_id    TEXT NOT NULL,
  event_ts          TIMESTAMPTZ NOT NULL,
  amount            NUMERIC(14,3) NOT NULL,
  card_token        TEXT NOT NULL,
  uid               TEXT,
  email_domain      TEXT,
  device_type       TEXT,
  product_type      TEXT,
  score             REAL NOT NULL,
  risk_level        TEXT NOT NULL CHECK (risk_level IN ('LOW','MEDIUM','HIGH','CRITICAL')),
  decision          TEXT NOT NULL CHECK (decision IN ('ALLOW','STEP_UP','REVIEW','BLOCK')),
  reason_codes      JSONB NOT NULL DEFAULT '[]'::jsonb,
  rule_hits         JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_fraud          SMALLINT CHECK (is_fraud IN (0,1)),
  PRIMARY KEY (prediction_set_id, transaction_id)
);
CREATE INDEX predictions_set_ts ON predictions (prediction_set_id, event_ts, transaction_id);
CREATE INDEX predictions_set_score ON predictions (prediction_set_id, score DESC, transaction_id);

CREATE TABLE decisions (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_system        TEXT NOT NULL,
  transaction_id       TEXT NOT NULL,
  request_hash         TEXT NOT NULL,
  api_client_id        BIGINT REFERENCES api_clients(id) ON DELETE RESTRICT,
  event_ts             TIMESTAMPTZ,
  amount               NUMERIC(14,3),
  currency             TEXT,
  channel              TEXT,
  product_type         TEXT,
  card_token           TEXT,
  uid                  TEXT,
  email_domain         TEXT,
  device_type          TEXT,
  score                REAL,
  risk_level           TEXT CHECK (risk_level IN ('LOW','MEDIUM','HIGH','CRITICAL')),
  decision             TEXT CHECK (decision IN ('ALLOW','STEP_UP','REVIEW','BLOCK')),
  reason_codes         JSONB,
  customer_reason_code TEXT,
  contributions        JSONB,
  rule_hits            JSONB,
  list_hit             JSONB,
  features             JSONB,
  model_version        TEXT,
  ruleset_version      TEXT,
  policy_version       TEXT,
  degraded             BOOLEAN NOT NULL DEFAULT false,
  degraded_reason      TEXT CHECK (degraded_reason IN ('MODEL_SKIPPED','FEATURES_UNAVAILABLE','DB_UNAVAILABLE')),
  explanation_status   TEXT,
  response             JSONB,
  decided_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (source_system, transaction_id)
);
CREATE INDEX decisions_decided ON decisions (decided_at DESC, id DESC);
CREATE INDEX decisions_card ON decisions (card_token);

-- Online feature state (C4): time-bucketed aggregates + light per-card profile.
CREATE TABLE entity_buckets (
  key_type     TEXT NOT NULL,
  key          TEXT NOT NULL,
  granularity  INTEGER NOT NULL,
  bucket_start BIGINT NOT NULL,
  count        INTEGER NOT NULL,
  amount_sum   DOUBLE PRECISION NOT NULL,
  PRIMARY KEY (key_type, key, granularity, bucket_start)
);

CREATE TABLE entity_profiles (
  key_type   TEXT NOT NULL,
  key        TEXT NOT NULL,
  state      JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (key_type, key)
);

CREATE TABLE entity_lists (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  list_type    TEXT NOT NULL CHECK (list_type IN ('ALLOW','BLOCK')),
  entity_type  TEXT NOT NULL CHECK (entity_type IN ('card','uid','email_domain','device')),
  entity_value TEXT NOT NULL,
  reason       TEXT NOT NULL,
  expires_at   TIMESTAMPTZ,
  active       BOOLEAN NOT NULL DEFAULT true,
  created_by   BIGINT REFERENCES users(id) ON DELETE RESTRICT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- C7: alerts, cases, append-only case events.
CREATE TABLE cases (
  id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  title            TEXT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','INVESTIGATING','PENDING_APPROVAL','CONFIRMED_FRAUD','FALSE_POSITIVE','CLOSED_NO_ACTION')),
  created_by       BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  assignee         BIGINT REFERENCES users(id) ON DELETE RESTRICT,
  amount_at_risk   NUMERIC(14,3) NOT NULL DEFAULT 0,
  proposed_outcome TEXT,
  proposed_by      BIGINT REFERENCES users(id) ON DELETE RESTRICT,
  proposed_reason  TEXT,
  classified_by    BIGINT REFERENCES users(id) ON DELETE RESTRICT,
  classified_at    TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE alerts (
  id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  decision_id    UUID NOT NULL UNIQUE REFERENCES decisions(id) ON DELETE RESTRICT,
  transaction_id TEXT NOT NULL,
  card_token     TEXT,
  amount         NUMERIC(14,3),
  score          REAL,
  risk_level     TEXT,
  decision       TEXT NOT NULL CHECK (decision IN ('REVIEW','BLOCK')),
  reason_codes   JSONB NOT NULL DEFAULT '[]'::jsonb,
  status         TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','IN_CASE','DISMISSED')),
  case_id        BIGINT REFERENCES cases(id) ON DELETE RESTRICT,
  dismiss_reason TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX alerts_status ON alerts (status, id DESC);

CREATE TABLE case_events (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  case_id    BIGINT NOT NULL REFERENCES cases(id) ON DELETE RESTRICT,
  actor      BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL,
  details    JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE FUNCTION forbid_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END $$;

CREATE TRIGGER case_events_no_update BEFORE UPDATE OR DELETE ON case_events
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER case_events_no_truncate BEFORE TRUNCATE ON case_events
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- C7: append-only audit log with a SHA-256 hash chain.
-- seq and hash are assigned inside the trigger under a transaction-level advisory lock,
-- so the chain order is the commit-serialised order even with concurrent writers.
CREATE TABLE audit_log (
  seq       BIGINT PRIMARY KEY,
  ts        TIMESTAMPTZ NOT NULL,
  actor     TEXT NOT NULL,
  action    TEXT NOT NULL,
  target    TEXT,
  details   JSONB NOT NULL DEFAULT '{}'::jsonb,
  prev_hash TEXT NOT NULL,
  hash      TEXT NOT NULL
);

CREATE FUNCTION audit_canonical(p_seq BIGINT, p_ts TIMESTAMPTZ, p_actor TEXT, p_action TEXT, p_target TEXT, p_details JSONB)
RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT p_seq::text || '|' || to_char(p_ts AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') || '|' ||
         p_actor || '|' || p_action || '|' || coalesce(p_target, '') || '|' || p_details::text
$$;

CREATE FUNCTION audit_hash(p_prev TEXT, p_seq BIGINT, p_ts TIMESTAMPTZ, p_actor TEXT, p_action TEXT, p_target TEXT, p_details JSONB)
RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT encode(sha256(convert_to(p_prev || '|' || audit_canonical(p_seq, p_ts, p_actor, p_action, p_target, p_details), 'UTF8')), 'hex')
$$;

CREATE FUNCTION audit_chain() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  last_seq BIGINT;
  last_hash TEXT;
BEGIN
  PERFORM pg_advisory_xact_lock(7272741);
  SELECT seq, hash INTO last_seq, last_hash FROM audit_log ORDER BY seq DESC LIMIT 1;
  NEW.seq := coalesce(last_seq, 0) + 1;
  NEW.ts := date_trunc('microseconds', clock_timestamp());
  NEW.details := coalesce(NEW.details, '{}'::jsonb);
  NEW.prev_hash := coalesce(last_hash, repeat('0', 64));
  NEW.hash := audit_hash(NEW.prev_hash, NEW.seq, NEW.ts, NEW.actor, NEW.action, NEW.target, NEW.details);
  RETURN NEW;
END $$;

CREATE TRIGGER audit_log_chain BEFORE INSERT ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_chain();
CREATE TRIGGER audit_log_no_update BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- Down Migration
DROP TABLE IF EXISTS audit_log;
DROP FUNCTION IF EXISTS audit_chain();
DROP FUNCTION IF EXISTS audit_hash(TEXT, BIGINT, TIMESTAMPTZ, TEXT, TEXT, TEXT, JSONB);
DROP FUNCTION IF EXISTS audit_canonical(BIGINT, TIMESTAMPTZ, TEXT, TEXT, TEXT, JSONB);
DROP TABLE IF EXISTS case_events;
DROP TABLE IF EXISTS alerts;
DROP TABLE IF EXISTS cases;
DROP FUNCTION IF EXISTS forbid_mutation();
DROP TABLE IF EXISTS entity_lists;
DROP TABLE IF EXISTS entity_profiles;
DROP TABLE IF EXISTS entity_buckets;
DROP TABLE IF EXISTS decisions;
DROP TABLE IF EXISTS predictions;
DROP TABLE IF EXISTS prediction_sets;
DROP TABLE IF EXISTS jobs;
DROP TABLE IF EXISTS models;
DROP TABLE IF EXISTS transactions;
DROP TABLE IF EXISTS datasets;
DROP TABLE IF EXISTS api_client_keys;
DROP TABLE IF EXISTS api_clients;
DROP TABLE IF EXISTS users;
