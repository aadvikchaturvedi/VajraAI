"""C3/C4: bucketed velocity windows, profile, offline fast path == reference semantics."""
import numpy as np
import pandas as pd

from tests.conftest import synthetic_events
from vajra.features import (STATE_FEATURES, VELOCITY_FEATURES, aggregate_buckets, bucket_updates, entity_keys,
                            offline_profile, offline_velocity, offline_velocity_exact, profile_features,
                            profile_update, windows_from_buckets)

T0 = 1_512_086_400  # aligned to minute and 15-minute boundaries


def _df(rows):
    return pd.DataFrame([{"card_token": "cardAAAAtok", "billing_region": "1:2", "email_domain": "g.com",
                          "device_token": None, **r} for r in rows])


def test_1h_window_bucket_boundaries():
    # current event at T0+3600+30 (bucket T0+3600); 1h window buckets T0+60 .. T0+3600
    df = _df([{"event_ts": T0 + 59, "amount": 1.0},      # bucket T0 -> excluded
              {"event_ts": T0 + 60, "amount": 2.0},      # bucket T0+60 -> included
              {"event_ts": T0 + 3600 + 10, "amount": 4.0},  # same minute, ingested before -> included
              {"event_ts": T0 + 3600 + 30, "amount": 8.0}])
    v = offline_velocity(df)
    assert v.loc[3, "card_cnt_1h"] == 2 and v.loc[3, "card_amt_1h"] == 6.0
    assert v.loc[3, "card_cnt_6h"] == 3  # 15-min buckets T0 .. covers all prior
    assert v.loc[0, "card_cnt_1h"] == 0, "current event is excluded"
    pd.testing.assert_frame_equal(v, offline_velocity_exact(df))


def test_24h_window_excludes_older_buckets():
    df = _df([{"event_ts": T0, "amount": 1.0}, {"event_ts": T0 + 899, "amount": 1.0},
              {"event_ts": T0 + 86400 + 900, "amount": 1.0}])
    v = offline_velocity(df)
    # window buckets: cur=T0+87300; lo = cur-86400+900 = T0+1800 -> both earlier (bucket T0) excluded
    assert v.loc[2, "card_cnt_24h"] == 0
    df2 = _df([{"event_ts": T0 + 900, "amount": 1.0}, {"event_ts": T0 + 86400 + 900, "amount": 1.0}])
    assert offline_velocity(df2).loc[1, "card_cnt_24h"] == 0
    df3 = _df([{"event_ts": T0 + 1800, "amount": 1.0}, {"event_ts": T0 + 86400 + 900, "amount": 1.0}])
    assert offline_velocity(df3).loc[1, "card_cnt_24h"] == 1


def test_missing_keys_give_nan():
    df = _df([{"event_ts": T0, "amount": 1.0, "billing_region": None}, {"event_ts": T0 + 5, "amount": 1.0, "billing_region": None}])
    v = offline_velocity(df)
    assert v.loc[1, "card_cnt_1h"] == 1
    assert np.isnan(v.loc[1, "card_region_cnt_1h"]) and np.isnan(v.loc[1, "uid_cnt_1h"])
    assert entity_keys("c" * 10, "r", None) == {"card": "c" * 10, "card_region": "c" * 10 + "|r", "uid": None}


def test_vectorised_equals_reference_monotone():
    df = synthetic_events(2000, seed=3, cards=15, span_days=3)
    a, b = offline_velocity(df), offline_velocity_exact(df)
    np.testing.assert_allclose(a.to_numpy(), b.to_numpy(), atol=1e-6, equal_nan=True)
    assert a["card_cnt_24h"].max() > 5  # windows are actually populated


def test_out_of_order_events_use_exact_semantics():
    df = synthetic_events(1500, seed=4, cards=10, span_days=2, monotone=False)
    a, b = offline_velocity(df), offline_velocity_exact(df)
    np.testing.assert_allclose(a.to_numpy(), b.to_numpy(), atol=1e-6, equal_nan=True)


def test_aggregate_buckets_equals_sequential_updates():
    df = synthetic_events(800, seed=5, cards=8, span_days=1)
    store = {}
    for r in df.itertuples():
        for kt, k, g, b, c, amt in bucket_updates(r.event_ts, r.amount, entity_keys(r.card_token, r.billing_region, r.email_domain)):
            v = store.setdefault((kt, k, g, b), [0, 0.0]); v[0] += c; v[1] += amt
    agg = aggregate_buckets(df)
    assert len(agg) == len(store)
    for r in agg.itertuples():
        c, s = store[(r.key_type, r.key, r.granularity, r.bucket_start)]
        assert r.count == c and abs(r.amount_sum - s) < 1e-6


def test_profile_semantics():
    st = None
    f = profile_features(st, T0, 10.0, "d1", "g.com", "1:2")
    assert f["card_prior_n"] == 0 and np.isnan(f["card_new_device"])
    st = profile_update(st, T0, 10.0, "d1", "g.com", "1:2")
    st = profile_update(st, T0 + 60, 12.0, "d1", "g.com", "1:2")
    f = profile_features(st, T0 + 120, 100.0, "d2", "g.com", "3:2")
    assert f["card_prior_n"] == 2 and f["card_new_device"] == 1 and f["card_new_email"] == 0
    assert f["card_region_changed"] == 1 and f["card_secs_since_first"] == 120 and f["card_secs_since_last"] == 60
    assert 8 < f["card_amt_median"] < 16 and f["card_amt_to_median"] > 5
    for i in range(25):
        st = profile_update(st, T0 + 200 + i, 5.0, f"dev{i}", None, None)
    assert len(st["devices"]) == 20 and "d1" not in st["devices"]
    assert st["last_region"] == "1:2"


def test_windows_from_buckets_is_definition():
    keys = entity_keys("cardXXXXtok", "1:2", "g.com")
    rows = {kt: [(60, T0, 2, 5.0), (60, T0 - 3600, 9, 9.0), (900, T0, 3, 7.0)] for kt in ("card", "card_region", "uid")}
    out = windows_from_buckets(rows, T0 + 30, keys)
    assert out["card_cnt_1h"] == 2 and out["card_amt_1h"] == 5.0 and out["uid_cnt_24h"] == 3
    assert set(out) == set(VELOCITY_FEATURES)


def test_offline_profile_states_match_features():
    df = synthetic_events(500, seed=6, cards=5)
    feats, states = offline_profile(df, return_states=True)
    assert sum(s["n"] for s in states.values()) == len(df)
    assert list(feats.columns) + VELOCITY_FEATURES and set(STATE_FEATURES) >= set(feats.columns)
