"""C3 parity: features computed online (Postgres buckets/profile, through the real decision path)
equal features computed offline for the same events. Online state is seeded only with events
BEFORE the replay window (ARCH R3-03); the replay window is then decided event by event."""
import numpy as np
import pandas as pd
import pytest
from psycopg_pool import ConnectionPool

from tests.conftest import IEEE, ieee_available, synthetic_events
from vajra.adapter_ieee import flat_to_event, load_canonical
from vajra.db import register_model
from vajra.decide import DecisionEngine
from vajra.features import STATE_FEATURES, columns_from_df, offline_state_features, offline_velocity_exact, offline_profile
from vajra.model import ModelBundle
from vajra.online import seed_state
from vajra.schema import CanonicalEvent
from vajra.tokenize import Tokenizer


def _replay(conn, db_url, df, seed_frac, model_dir=None):
    if model_dir:
        register_model(conn, model_dir, champion=True)
    n_seed = int(len(df) * seed_frac)
    seed_state(conn, df.iloc[:n_seed])
    pool = ConnectionPool(db_url, min_size=1, max_size=2, kwargs={"autocommit": True})
    eng = DecisionEngine(pool, budget_ms=10_000)
    eng.refresh()
    try:
        for rec in df.iloc[n_seed:].drop(columns=[c for c in ("is_fraud",) if c in df]).to_dict("records"):
            ev = CanonicalEvent.model_validate(flat_to_event(rec))
            status, body, _ = eng.decide(ev, None)
            assert status == 200 and body["persisted"], body
    finally:
        pool.close()
    rows = conn.execute("SELECT transaction_id, features, score FROM decisions").fetchall()
    online = pd.DataFrame([{**f, "transaction_id": t, "_score": s} for t, f, s in rows]).set_index("transaction_id")
    return n_seed, online


def _compare(df, n_seed, online, offline):
    replay = df.iloc[n_seed:]
    off = offline.loc[replay.index].copy()
    off.index = replay.transaction_id.values
    on = online.loc[off.index, STATE_FEATURES].astype(float)
    assert len(on) == len(replay)
    np.testing.assert_allclose(on.to_numpy(), off.to_numpy(), atol=1e-5, rtol=0, equal_nan=True)
    return off


def test_parity_synthetic_with_seed(conn, db_url, syn_model_dir):
    df = synthetic_events(1200, seed=31, cards=25, span_days=4, label=False)
    n_seed, online = _replay(conn, db_url, df, 0.5, syn_model_dir)
    _compare(df, n_seed, online, offline_state_features(df))
    # model score parity: offline batch scoring of the same rows equals online scores
    b = ModelBundle.from_dir(syn_model_dir)
    X = b.encoder.transform(columns_from_df(df, offline_state_features(df)), len(df))
    off_scores = pd.Series(b.score(X, num_threads=4), index=df.transaction_id.values).iloc[n_seed:]
    np.testing.assert_allclose(online.loc[off_scores.index, "_score"].to_numpy(), off_scores.to_numpy(), atol=1e-6)


def test_parity_out_of_order_events(conn, db_url):
    df = synthetic_events(500, seed=32, cards=6, span_days=1, monotone=False, label=False)
    assert (np.diff(df.event_ts.to_numpy()) < 0).any()
    n_seed, online = _replay(conn, db_url, df, 0.3)
    offline = pd.concat([offline_velocity_exact(df), offline_profile(df)], axis=1)[STATE_FEATURES]
    _compare(df, n_seed, online, offline)


@pytest.mark.skipif(not ieee_available(), reason="IEEE data not present")
def test_parity_ieee_rows(conn, db_url):
    df, _, _ = load_canonical(str(IEEE / "train_transaction.csv"), str(IEEE / "train_identity.csv"),
                              Tokenizer("test-token-key-0123456789abcdef0123456789"), nrows=4000)
    n_seed, online = _replay(conn, db_url, df, 0.75)
    _compare(df, n_seed, online, offline_state_features(df))


def test_replayed_request_changes_no_counts(conn, db_url):
    df = synthetic_events(50, seed=33, cards=3, label=False)
    pool = ConnectionPool(db_url, min_size=1, max_size=2, kwargs={"autocommit": True})
    eng = DecisionEngine(pool, budget_ms=10_000)
    eng.refresh()
    evs = [CanonicalEvent.model_validate(flat_to_event(r)) for r in df.to_dict("records")]
    for ev in evs:
        eng.decide(ev, None)
    before = conn.execute("SELECT sum(count), sum(amount_sum) FROM entity_buckets").fetchone()
    for ev in evs:
        assert eng.decide(ev, None)[2].get("replayed")
    assert conn.execute("SELECT sum(count), sum(amount_sum) FROM entity_buckets").fetchone() == before
    pool.close()
