"""batch-worker (CORE C5): Postgres job queue for INGEST and SCORE.

- Claim: UPDATE ... WHERE id = (SELECT ... FOR UPDATE SKIP LOCKED) -> two workers never run one job.
- Heartbeat every 15 s; RUNNING jobs with a heartbeat older than 2 min are re-queued (max 3 attempts).
- Cancel: cancel_requested is checked at every chunk boundary -> CANCELLED, nothing written.
- INGEST: IEEE CSV (+identity) -> validate (rejected-rows report, fail > 5% bad) -> canonical ->
  tokenised -> parquet in WORK_DIR -> transactions (staging + INSERT ON CONFLICT DO NOTHING).
- SCORE: parquet -> point-in-time features -> champion model -> rules -> policy -> one transaction
  writes a new prediction_set with all rows and flips it active (previous set stays active until
  the flip; no global delete).
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import socket
import threading
import time
import traceback
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable, Optional

import numpy as np
import pandas as pd
import psycopg
from psycopg.types.json import Jsonb

from vajra.adapter_ieee import load_canonical
from vajra.config import require_env
from vajra.db import audit, load_model
from vajra.decide import ListCache
from vajra.features import columns_from_df, entity_keys, offline_state_features
from vajra.model import ReasonCatalogue, reason_codes_from
from vajra.policy import Policy
from vajra.rules import RuleSet
from vajra.tokenize import Tokenizer

logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"), format="%(message)s")
log = logging.getLogger("batch-worker")

CHUNK = int(os.environ.get("SCORE_CHUNK", "4096"))
MAX_BAD_SHARE = float(os.environ.get("INGEST_MAX_BAD_SHARE", "0.05"))
STALE_SECONDS = 120
MAX_ATTEMPTS = 3


class JobCancelled(Exception):
    pass


class JobFailed(Exception):
    pass


def _log(**kw):
    log.info(json.dumps(kw, default=str))


# ----------------------------------------------------------------------------- queue

def requeue_stale(conn: psycopg.Connection) -> int:
    n1 = conn.execute(
        "UPDATE jobs SET status = 'QUEUED', worker_id = NULL WHERE status = 'RUNNING' "
        "AND heartbeat_at < now() - make_interval(secs => %s) AND attempts < %s", (STALE_SECONDS, MAX_ATTEMPTS)).rowcount
    conn.execute(
        "UPDATE jobs SET status = 'FAILED', error = 'stale: max attempts reached', finished_at = now() WHERE status = 'RUNNING' "
        "AND heartbeat_at < now() - make_interval(secs => %s) AND attempts >= %s", (STALE_SECONDS, MAX_ATTEMPTS))
    return n1


def claim(conn: psycopg.Connection, worker_id: str) -> Optional[dict]:
    row = conn.execute(
        """UPDATE jobs SET status = 'RUNNING', attempts = attempts + 1, worker_id = %s, started_at = now(), heartbeat_at = now(),
               progress = 0, error = NULL
           WHERE id = (SELECT id FROM jobs WHERE status = 'QUEUED' ORDER BY created_at, id FOR UPDATE SKIP LOCKED LIMIT 1)
           RETURNING id, type, params, attempts""", (worker_id,)).fetchone()
    if not row:
        return None
    return {"id": row[0], "type": row[1], "params": row[2], "attempts": row[3]}


class JobContext:
    def __init__(self, url: str, job: dict, worker_id: str):
        self.url, self.job, self.worker_id = url, job, worker_id
        self.progress = 0.0
        self._stop = threading.Event()
        self._hb = threading.Thread(target=self._beat, daemon=True)

    def __enter__(self):
        self._hb.start()
        return self

    def __exit__(self, *exc):
        self._stop.set()
        self._hb.join(timeout=5)

    def _beat(self):
        while not self._stop.wait(15):
            try:
                with psycopg.connect(self.url, autocommit=True) as c:
                    c.execute("UPDATE jobs SET heartbeat_at = now(), progress = %s WHERE id = %s AND worker_id = %s",
                              (self.progress, self.job["id"], self.worker_id))
            except Exception:
                pass

    def checkpoint(self, progress: float) -> None:
        """Chunk boundary: record progress and honour cancellation."""
        self.progress = round(progress, 4)
        with psycopg.connect(self.url, autocommit=True) as c:
            row = c.execute("UPDATE jobs SET progress = %s, heartbeat_at = now() WHERE id = %s RETURNING cancel_requested",
                            (self.progress, self.job["id"])).fetchone()
        if row and row[0]:
            raise JobCancelled()


# ----------------------------------------------------------------------------- INGEST

def _safe_path(base: str, rel: str) -> Path:
    if not isinstance(rel, str) or not rel or rel.startswith("/") or "\x00" in rel:
        raise JobFailed("invalid file path")
    p = (Path(base) / rel).resolve()
    b = Path(base).resolve()
    if b not in p.parents or p.suffix.lower() != ".csv":
        raise JobFailed("file path must be a .csv inside DATA_DIR")
    if not p.is_file():
        raise JobFailed(f"file not found: {rel}")
    return p


def _sha256_files(paths) -> str:
    h = hashlib.sha256()
    for p in paths:
        with open(p, "rb") as f:
            for chunk in iter(lambda: f.read(1 << 20), b""):
                h.update(chunk)
    return h.hexdigest()


def _parquet_safe(df: pd.DataFrame) -> pd.DataFrame:
    out = df.copy()
    for c in out.columns:
        if out[c].dtype == object:
            out[c] = out[c].map(lambda v: None if v is None or (isinstance(v, float) and np.isnan(v)) else (v if isinstance(v, str) else str(v)))
    return out


def run_ingest(conn: psycopg.Connection, ctx: JobContext, env: dict) -> dict:
    p = ctx.job["params"]
    name = p.get("dataset_name")
    if not name or not isinstance(name, str) or len(name) > 100:
        raise JobFailed("dataset_name required")
    tx = _safe_path(env["DATA_DIR"], p.get("transaction_file"))
    idp = _safe_path(env["DATA_DIR"], p["identity_file"]) if p.get("identity_file") else None
    fhash = _sha256_files([tx] + ([idp] if idp else []))
    existing = conn.execute("SELECT id FROM datasets WHERE job_id = %s", (ctx.job["id"],)).fetchone()
    if existing:
        ds_id = existing[0]  # retry of this job: idempotent
    else:
        dup = conn.execute("SELECT id FROM datasets WHERE name = %s AND file_hash = %s AND deleted_at IS NULL AND row_count IS NOT NULL",
                           (name, fhash)).fetchone()
        if dup and not p.get("force"):
            raise JobFailed(f"DUPLICATE_DATASET: identical file already imported as dataset {dup[0]} (use force=true)")
        ds_id = conn.execute(
            "INSERT INTO datasets (name, source_files, file_hash, job_id, created_by) VALUES (%s, %s, %s, %s, %s) RETURNING id",
            (name, Jsonb({"transaction_file": p["transaction_file"], "identity_file": p.get("identity_file")}), fhash,
             ctx.job["id"], p.get("requested_by"))).fetchone()[0]
    ctx.checkpoint(0.05)
    df, rejected, total = load_canonical(str(tx), str(idp) if idp else None, Tokenizer(env["TOKEN_KEY"]), nrows=p.get("nrows"))
    bad_share = len(rejected) / max(1, total)
    conn.execute("UPDATE datasets SET rejected_count = %s, rejected_rows = %s WHERE id = %s",
                 (len(rejected), Jsonb(rejected[:1000]), ds_id))
    if bad_share > MAX_BAD_SHARE:
        raise JobFailed(f"{len(rejected)} of {total} rows rejected ({bad_share:.1%} > {MAX_BAD_SHARE:.0%})")
    ctx.checkpoint(0.4)
    work = Path(env["WORK_DIR"]) / "datasets"
    work.mkdir(parents=True, exist_ok=True)
    _parquet_safe(df).to_parquet(work / f"{ds_id}.parquet", index=False)
    ctx.checkpoint(0.6)
    cols = ["transaction_id", "source_system", "event_ts", "amount", "currency", "channel", "product_type", "card_token",
            "billing_region", "email_domain", "device_type"]
    has_labels = "is_fraud" in df
    ts = pd.to_datetime(df["event_ts"], unit="s", utc=True)
    vals = {c: df[c].to_numpy(dtype=object) for c in cols if c != "event_ts"}
    lab = df["is_fraud"].to_numpy() if has_labels else None
    with conn.transaction():
        conn.execute("CREATE TEMP TABLE stg_tx (LIKE transactions INCLUDING DEFAULTS) ON COMMIT DROP")
        with conn.cursor().copy(f"COPY stg_tx (dataset_id, {', '.join(cols)}, is_fraud) FROM STDIN") as cp:
            for i in range(len(df)):
                cp.write_row([ds_id] + [ts.iat[i] if c == "event_ts" else vals[c][i] for c in cols]
                             + [int(lab[i]) if has_labels else None])
        conn.execute("INSERT INTO transactions SELECT * FROM stg_tx ON CONFLICT (dataset_id, transaction_id) DO NOTHING")
        conn.execute("UPDATE datasets SET row_count = %s, has_labels = %s WHERE id = %s", (len(df), has_labels, ds_id))
        audit(conn, "system:batch-worker", "dataset.ingested", f"dataset:{ds_id}",
              {"job_id": ctx.job["id"], "rows": len(df), "rejected": len(rejected), "file_hash": fhash})
    return {"dataset_id": ds_id, "rows": len(df), "rejected": len(rejected), "has_labels": has_labels,
            "identity_populated_share": _identity_share(df)}


def _identity_share(df: pd.DataFrame) -> float:
    cols = [c for c in df.columns if c.startswith("x_id_")] + ["device_type", "device_token"]
    cols = [c for c in cols if c in df.columns]
    return round(float(df[cols].notna().any(axis=1).mean()), 6) if len(df) and cols else 0.0


# ----------------------------------------------------------------------------- SCORE

def score_frame(df: pd.DataFrame, bundle, ruleset: RuleSet, policy: Policy, catalogue: ReasonCatalogue,
                lists: Optional[ListCache] = None, checkpoint: Optional[Callable[[float], None]] = None,
                threads: int = 4) -> pd.DataFrame:
    """Score canonical rows (ingestion order). Same features, model, rules and policy as online."""
    st = offline_state_features(df)
    cols = columns_from_df(df, st)
    n = len(df)
    scores = np.empty(n)
    levels = np.empty(n, dtype=object)
    decisions = np.empty(n, dtype=object)
    reasons = np.empty(n, dtype=object)
    hits = np.empty(n, dtype=object)
    uids = np.empty(n, dtype=object)
    flat_cols = ["amount", "currency", "channel", "product_type", "billing_region", "distance", "email_domain",
                 "device_type", "device_token", "card_token"]
    st_np = {c: st[c].to_numpy() for c in st.columns}
    now = datetime.now(timezone.utc)
    for start in range(0, n, CHUNK):
        end = min(n, start + CHUNK)
        X = bundle.encoder.transform({c: v[start:end] for c, v in cols.items()}, end - start)
        sc = bundle.score(X, num_threads=threads)
        contrib = bundle.contributions(X, num_threads=threads)
        for j in range(end - start):
            i = start + j
            row = {c: (cols[c][i] if c in cols else None) for c in flat_cols}
            feats = {c: v[i] for c, v in st_np.items()}
            keys = entity_keys(row["card_token"], row["billing_region"], row["email_domain"])
            uids[i] = keys["uid"]
            list_hit = lists.check(row, keys, now) if lists else None
            rl = bundle.risk_level(float(sc[j]))
            rh = ruleset.run({**row, **feats}, {"request", "features", "profile"})
            dec, pcodes = policy.decide(rl, rh, list_hit, float(row["amount"]))
            top = bundle.top_reasons(contrib[j], catalogue, k=3) if list_hit is None else []
            scores[i], levels[i], decisions[i] = float(sc[j]), rl, dec
            reasons[i] = reason_codes_from(top, rh, pcodes)
            hits[i] = [{"rule_id": r["rule_id"], "result": r["result"], "mode": r["mode"]} for r in rh if r["result"] in ("HIT", "UNKNOWN")]
        if checkpoint:
            checkpoint(0.1 + 0.8 * end / n)
    return pd.DataFrame({"transaction_id": df["transaction_id"].values, "score": scores, "risk_level": levels,
                         "decision": decisions, "reason_codes": reasons, "rule_hits": hits, "uid": uids})


def run_score(conn: psycopg.Connection, ctx: JobContext, env: dict) -> dict:
    p = ctx.job["params"]
    ds_id = p.get("dataset_id")
    if not isinstance(ds_id, int):
        raise JobFailed("dataset_id (int) required")
    ds = conn.execute("SELECT id FROM datasets WHERE id = %s AND deleted_at IS NULL AND row_count IS NOT NULL", (ds_id,)).fetchone()
    if not ds:
        raise JobFailed(f"dataset {ds_id} not found or not ingested")
    loaded = load_model(conn, p.get("model_id"))
    if not loaded:
        raise JobFailed("no champion model registered")
    model_id, bundle = loaded
    pq = Path(env["WORK_DIR"]) / "datasets" / f"{ds_id}.parquet"
    if not pq.exists():
        raise JobFailed(f"dataset {ds_id} parquet missing; re-run INGEST")
    df = pd.read_parquet(pq)
    ruleset, policy, catalogue = RuleSet.load(), Policy.load(), ReasonCatalogue.load()
    lists = ListCache()
    lists.refresh(conn)
    ctx.checkpoint(0.1)
    res = score_frame(df, bundle, ruleset, policy, catalogue, lists, ctx.checkpoint, threads=int(env.get("SCORE_THREADS", 4)))
    ctx.checkpoint(0.92)
    ts = pd.to_datetime(df["event_ts"], unit="s", utc=True)
    label = df["is_fraud"].to_numpy() if "is_fraud" in df else None
    with conn.transaction():
        conn.execute("UPDATE prediction_sets SET status = 'FAILED' WHERE job_id = %s AND status = 'BUILDING'", (ctx.job["id"],))
        ps_id = conn.execute(
            "INSERT INTO prediction_sets (dataset_id, model_id, job_id, model_version, ruleset_version, policy_version) "
            "VALUES (%s, %s, %s, %s, %s, %s) RETURNING id",
            (ds_id, model_id, ctx.job["id"], bundle.version, ruleset.version, policy.version)).fetchone()[0]
        with conn.cursor().copy(
                "COPY predictions (prediction_set_id, transaction_id, event_ts, amount, card_token, uid, email_domain, device_type, "
                "product_type, score, risk_level, decision, reason_codes, rule_hits, is_fraud) FROM STDIN") as cp:
            for i in range(len(df)):
                cp.write_row((ps_id, res.transaction_id.iat[i], ts.iat[i], float(df.amount.iat[i]), df.card_token.iat[i],
                              res.uid.iat[i], df.email_domain.iat[i], df.device_type.iat[i], df.product_type.iat[i],
                              float(res.score.iat[i]), res.risk_level.iat[i], res.decision.iat[i],
                              json.dumps(res.reason_codes.iat[i]), json.dumps(res.rule_hits.iat[i]),
                              int(label[i]) if label is not None else None))
        conn.execute("UPDATE prediction_sets SET active = false, status = 'SUPERSEDED' WHERE dataset_id = %s AND active", (ds_id,))
        conn.execute("UPDATE prediction_sets SET active = true, status = 'ACTIVE', row_count = %s, activated_at = now() WHERE id = %s",
                     (len(df), ps_id))
        audit(conn, "system:batch-worker", "predictions.activated", f"prediction_set:{ps_id}",
              {"job_id": ctx.job["id"], "dataset_id": ds_id, "rows": len(df), "model_version": bundle.version})
    mix = {k: int(v) for k, v in res.decision.value_counts().items()}
    return {"prediction_set_id": ps_id, "dataset_id": ds_id, "rows": len(df), "model_version": bundle.version, "decision_mix": mix}


HANDLERS = {"INGEST": run_ingest, "SCORE": run_score}


# ----------------------------------------------------------------------------- loop

def process_one(url: str, env: dict, worker_id: str) -> Optional[int]:
    with psycopg.connect(url, autocommit=True) as conn:
        requeue_stale(conn)
        job = claim(conn, worker_id)
        if not job:
            return None
        audit(conn, f"system:{worker_id}", "job.started", f"job:{job['id']}", {"type": job["type"], "attempt": job["attempts"]})
        _log(event="job_started", job_id=job["id"], type=job["type"])
        status, result, error = "SUCCEEDED", None, None
        try:
            with JobContext(url, job, worker_id) as ctx:
                result = HANDLERS[job["type"]](conn, ctx, env)
        except JobCancelled:
            status, error = "CANCELLED", "cancelled by request"
        except JobFailed as e:
            status, error = "FAILED", str(e)[:2000]
        except Exception as e:
            status, error = "FAILED", f"{type(e).__name__}: {str(e)[:500]}"
            log.error(json.dumps({"event": "job_crashed", "job_id": job["id"], "trace": traceback.format_exc()[-2000:]}))
        conn.execute("UPDATE jobs SET status = %s, result = %s, error = %s, finished_at = now(), "
                     "progress = CASE WHEN %s = 'SUCCEEDED' THEN 1 ELSE progress END WHERE id = %s",
                     (status, Jsonb(result) if result else None, error, status, job["id"]))
        audit(conn, f"system:{worker_id}", f"job.{status.lower()}", f"job:{job['id']}", {"type": job["type"], "error": error})
        _log(event="job_finished", job_id=job["id"], status=status, error=error)
        return job["id"]


def main():
    env = require_env("DATABASE_URL", "TOKEN_KEY")
    env["DATA_DIR"] = os.environ.get("DATA_DIR", "/data/in")
    env["WORK_DIR"] = os.environ.get("WORK_DIR", "/data/work")
    env["SCORE_THREADS"] = os.environ.get("SCORE_THREADS", "4")
    worker_id = f"{socket.gethostname()}-{os.getpid()}"
    _log(event="worker_started", worker_id=worker_id)
    while True:
        try:
            if process_one(env["DATABASE_URL"], env, worker_id) is None:
                time.sleep(2)
        except psycopg.OperationalError as e:
            _log(event="db_unavailable", error=type(e).__name__)
            time.sleep(5)


if __name__ == "__main__":
    main()
