"""C5: job table + batch-worker INGEST / SCORE against real Postgres."""
import json
import os

import pandas as pd
import psycopg
import pytest
from psycopg.types.json import Jsonb
from psycopg_pool import ConnectionPool

from batch_worker import worker
from tests.conftest import IEEE, ieee_available
from vajra.adapter_ieee import flat_to_event
from vajra.db import register_model
from vajra.decide import DecisionEngine
from vajra.schema import CanonicalEvent

pytestmark = pytest.mark.skipif(not ieee_available(), reason="IEEE data not present")
N = 1500


@pytest.fixture(scope="module")
def data_dir(tmp_path_factory):
    d = tmp_path_factory.mktemp("datain")
    tx = pd.read_csv(IEEE / "train_transaction.csv", nrows=N)
    tx.to_csv(d / "tx.csv", index=False)
    idf = pd.read_csv(IEEE / "train_identity.csv")
    idf[idf.TransactionID.isin(tx.TransactionID)].to_csv(d / "id.csv", index=False)
    bad = tx.copy()
    bad.loc[5, "TransactionAmt"] = -1
    bad.loc[9, "TransactionDT"] = None
    bad.loc[11, "TransactionID"] = None
    bad.to_csv(d / "bad3.csv", index=False)
    worse = tx.copy()
    worse.loc[: int(N * 0.1), "TransactionAmt"] = -1
    worse.to_csv(d / "worse.csv", index=False)
    (d / "notes.txt").write_text("x")
    return d


@pytest.fixture
def env(data_dir, tmp_path, db_url):
    return {"DATABASE_URL": db_url, "TOKEN_KEY": os.environ["TOKEN_KEY"], "DATA_DIR": str(data_dir),
            "WORK_DIR": str(tmp_path / "work"), "SCORE_THREADS": "2"}


def enqueue(conn, typ, params):
    return conn.execute("INSERT INTO jobs (type, params) VALUES (%s, %s) RETURNING id", (typ, Jsonb(params))).fetchone()[0]


def job(conn, jid):
    r = conn.execute("SELECT status, result, error, progress FROM jobs WHERE id = %s", (jid,)).fetchone()
    return {"status": r[0], "result": r[1], "error": r[2], "progress": r[3]}


def run(env, conn, typ, params):
    jid = enqueue(conn, typ, params)
    assert worker.process_one(env["DATABASE_URL"], env, "test-worker") == jid
    return jid, job(conn, jid)


def test_ingest_with_identity_and_rejected_report(conn, env):
    seq0 = conn.execute("SELECT coalesce(max(seq), 0) FROM audit_log").fetchone()[0]
    jid, j = run(env, conn, "INGEST", {"dataset_name": "s", "transaction_file": "bad3.csv", "identity_file": "id.csv"})
    assert j["status"] == "SUCCEEDED", j
    ds = j["result"]["dataset_id"]
    rows, rej_count, rej, labels = conn.execute("SELECT row_count, rejected_count, rejected_rows, has_labels FROM datasets WHERE id=%s", (ds,)).fetchone()
    assert rows == N - 3 and rej_count == 3 and labels is True
    assert sorted(r["row"] for r in rej) == [5 + 2, 9 + 2, 11 + 2]
    assert conn.execute("SELECT count(*) FROM transactions WHERE dataset_id=%s", (ds,)).fetchone()[0] == N - 3
    ids = set(pd.read_csv(env["DATA_DIR"] + "/id.csv").TransactionID)
    accepted = [int(t) for (t,) in conn.execute("SELECT transaction_id FROM transactions WHERE dataset_id=%s", (ds,)).fetchall()]
    assert j["result"]["identity_populated_share"] == pytest.approx(sum(t in ids for t in accepted) / len(accepted), abs=1e-6)
    assert conn.execute("SELECT count(*) FROM audit_log WHERE action='dataset.ingested' AND seq > %s", (seq0,)).fetchone()[0] == 1


def test_duplicate_import_rejected_unless_forced(conn, env):
    p = {"dataset_name": "dup", "transaction_file": "tx.csv"}
    assert run(env, conn, "INGEST", p)[1]["status"] == "SUCCEEDED"
    j = run(env, conn, "INGEST", p)[1]
    assert j["status"] == "FAILED" and "DUPLICATE_DATASET" in j["error"]
    assert run(env, conn, "INGEST", {**p, "force": True})[1]["status"] == "SUCCEEDED"


def test_too_many_bad_rows_fails(conn, env):
    j = run(env, conn, "INGEST", {"dataset_name": "w", "transaction_file": "worse.csv"})[1]
    assert j["status"] == "FAILED" and "rejected" in j["error"]


@pytest.mark.parametrize("path", ["../../etc/passwd", "/etc/passwd", "notes.txt", "missing.csv", "../x.csv"])
def test_path_safety(conn, env, path):
    j = run(env, conn, "INGEST", {"dataset_name": "p", "transaction_file": path})[1]
    assert j["status"] == "FAILED"


def _ingest(conn, env):
    j = run(env, conn, "INGEST", {"dataset_name": "base", "transaction_file": "tx.csv", "identity_file": "id.csv"})[1]
    return j["result"]["dataset_id"]


def test_score_atomic_flip_and_no_global_delete(conn, env, syn_model_dir):
    register_model(conn, syn_model_dir, champion=True)
    ds = _ingest(conn, env)
    j1 = run(env, conn, "SCORE", {"dataset_id": ds})[1]
    assert j1["status"] == "SUCCEEDED", j1
    ps1 = j1["result"]["prediction_set_id"]
    assert conn.execute("SELECT count(*) FROM predictions WHERE prediction_set_id=%s", (ps1,)).fetchone()[0] == N
    j2 = run(env, conn, "SCORE", {"dataset_id": ds})[1]
    ps2 = j2["result"]["prediction_set_id"]
    sets = dict(conn.execute("SELECT id, status FROM prediction_sets").fetchall())
    assert sets == {ps1: "SUPERSEDED", ps2: "ACTIVE"}
    assert conn.execute("SELECT count(*) FROM predictions").fetchone()[0] == 2 * N  # old rows kept


def test_failure_mid_write_keeps_previous_active_and_retry_is_exact(conn, env, syn_model_dir, monkeypatch):
    register_model(conn, syn_model_dir, champion=True)
    ds = _ingest(conn, env)
    ps1 = run(env, conn, "SCORE", {"dataset_id": ds})[1]["result"]["prediction_set_id"]
    real_audit = worker.audit

    def boom(c, actor, action, *a, **k):
        if action == "predictions.activated":
            raise RuntimeError("worker killed")
        return real_audit(c, actor, action, *a, **k)

    monkeypatch.setattr(worker, "audit", boom)
    jid, j = run(env, conn, "SCORE", {"dataset_id": ds})
    assert j["status"] == "FAILED"
    assert conn.execute("SELECT id FROM prediction_sets WHERE active").fetchone()[0] == ps1
    assert conn.execute("SELECT count(*) FROM predictions").fetchone()[0] == N
    monkeypatch.setattr(worker, "audit", real_audit)
    conn.execute("UPDATE jobs SET status='QUEUED' WHERE id=%s", (jid,))
    assert worker.process_one(env["DATABASE_URL"], env, "w2") == jid
    ps_new = conn.execute("SELECT id FROM prediction_sets WHERE active").fetchone()[0]
    assert ps_new != ps1
    assert conn.execute("SELECT count(*) FROM predictions WHERE prediction_set_id=%s", (ps_new,)).fetchone()[0] == N


def test_cancel_keeps_previous_set(conn, env, syn_model_dir):
    register_model(conn, syn_model_dir, champion=True)
    ds = _ingest(conn, env)
    ps1 = run(env, conn, "SCORE", {"dataset_id": ds})[1]["result"]["prediction_set_id"]
    jid = enqueue(conn, "SCORE", {"dataset_id": ds})
    conn.execute("UPDATE jobs SET cancel_requested = true WHERE id = %s", (jid,))
    worker.process_one(env["DATABASE_URL"], env, "w")
    assert job(conn, jid)["status"] == "CANCELLED"
    assert conn.execute("SELECT id FROM prediction_sets WHERE active").fetchone()[0] == ps1


def test_two_workers_never_claim_one_job(conn, db_url):
    jid = enqueue(conn, "SCORE", {"dataset_id": 1})
    with psycopg.connect(db_url) as c1, psycopg.connect(db_url) as c2:
        a = worker.claim(c1, "w1")  # c1's transaction still open: row locked
        b = worker.claim(c2, "w2")
        c2.commit()
        c1.commit()
    assert a["id"] == jid and b is None


def test_stale_job_requeued_then_failed(conn):
    j1 = enqueue(conn, "SCORE", {"dataset_id": 1})
    conn.execute("UPDATE jobs SET status='RUNNING', attempts=1, heartbeat_at=now()-interval '10 minutes' WHERE id=%s", (j1,))
    j2 = enqueue(conn, "SCORE", {"dataset_id": 1})
    conn.execute("UPDATE jobs SET status='RUNNING', attempts=3, heartbeat_at=now()-interval '10 minutes' WHERE id=%s", (j2,))
    worker.requeue_stale(conn)
    assert job(conn, j1)["status"] == "QUEUED" and job(conn, j2)["status"] == "FAILED"


def test_batch_equals_online(conn, env, db_url, syn_model_dir):
    """Same events: batch SCORE (offline features) == online decisions (Postgres features) for every row."""
    register_model(conn, syn_model_dir, champion=True)
    ds = _ingest(conn, env)
    ps = run(env, conn, "SCORE", {"dataset_id": ds})[1]["result"]["prediction_set_id"]
    norm = lambda hs: sorted((h["rule_id"], h["result"], h["mode"]) for h in hs)
    batch = {t: (s, d, rl, norm(rh)) for t, s, d, rl, rh in conn.execute(
        "SELECT transaction_id, score, decision, risk_level, rule_hits FROM predictions WHERE prediction_set_id=%s", (ps,)).fetchall()}
    df = pd.read_parquet(f"{env['WORK_DIR']}/datasets/{ds}.parquet")
    pool = ConnectionPool(db_url, min_size=1, max_size=2, kwargs={"autocommit": True}, open=True)
    eng = DecisionEngine(pool, budget_ms=10_000)
    eng.refresh()
    mismatches = 0
    for rec in df.drop(columns=["is_fraud"]).to_dict("records"):
        st, body, _ = eng.decide(CanonicalEvent.model_validate(flat_to_event(rec)), None)
        s, d, rl, rh = batch[rec["transaction_id"]]
        online_hits = norm(body["rule_hits"])
        if abs(body["score"] - s) > 1e-6 or body["decision"] != d or body["risk_level"] != rl or online_hits != rh:
            mismatches += 1
    pool.close()
    assert mismatches == 0
