"""C3: honest split, train-only fitting, validation-only calibration/thresholds, holdout metrics,
model bundle integrity and single-vs-batch score equality."""
import json

import numpy as np
import pandas as pd
import pytest

from tests.conftest import synthetic_events
from vajra.features import FeatureEncoder, columns_from_df, offline_state_features
from vajra.model import ModelBundle, ModelIntegrityError, ReasonCatalogue
from vajra.train import data_contract, fit_platt, fit_thresholds, run_training, time_split


def test_time_split_gaps_and_order():
    ts = np.sort(np.random.default_rng(0).uniform(0, 180 * 86400, 20000))
    s = time_split(ts, 7)
    tr, va, ho = s["train"], s["val"], s["holdout"]
    assert not (tr & va).any() and not (va & ho).any() and not (tr & ho).any()
    assert ts[va].min() - ts[tr].max() >= 7 * 86400
    assert ts[ho].min() - ts[va].max() >= 7 * 86400
    assert abs(tr.mean() - 0.6) < 0.01
    assert 0.14 < va.mean() < 0.2 and 0.14 < ho.mean() < 0.2


def test_encoder_vocab_fit_on_train_only():
    df = synthetic_events(1000)
    df.loc[df.index[-50:], "product_type"] = "ZZZ_ONLY_IN_HOLDOUT"
    s = time_split(df.event_ts.to_numpy(), 1)
    enc = FeatureEncoder.fit(df.loc[s["train"]], "canonical")
    vocab = next(sp for sp in enc.specs if sp["name"] == "product_type")["vocab"]
    assert "ZZZ_ONLY_IN_HOLDOUT" not in vocab
    X = enc.transform(columns_from_df(df, offline_state_features(df)), len(df))
    assert np.isnan(X[-1, enc.names.index("product_type")])


def test_thresholds_monotone_and_from_given_split():
    rng = np.random.default_rng(1)
    y = (rng.random(20000) < 0.035).astype(int)
    p = np.clip(0.02 + 0.6 * y * rng.random(20000) + 0.05 * rng.random(20000), 0, 1)
    t = fit_thresholds(y, p, {"block_min_precision": 0.8, "block_fallback_rate": 0.002, "review_alert_rate": 0.02, "step_up_alert_rate": 0.05})
    assert t["step_up"] <= t["review"] <= t["block"]
    sel = p >= t["block"]
    assert y[sel].mean() >= 0.8
    assert t["basis"]["fit_on"] == "validation"
    capped = fit_thresholds(y, p, {"block_min_precision": 0.5, "block_max_alert_rate": 0.005, "block_fallback_rate": 0.002,
                                   "review_alert_rate": 0.02, "step_up_alert_rate": 0.05})
    assert (p >= capped["block"]).mean() <= 0.0051
    assert capped["step_up"] <= capped["review"] <= capped["block"]


def test_platt_recovers_parameters():
    rng = np.random.default_rng(2)
    m = rng.normal(0, 2, 50000)
    y = (rng.random(50000) < 1 / (1 + np.exp(-(0.7 * m - 1.0)))).astype(int)
    a, b = fit_platt(m, y)
    assert abs(a - 0.7) < 0.05 and abs(b + 1.0) < 0.06


@pytest.fixture(scope="module")
def trained(tmp_path_factory):
    df = synthetic_events(6000, seed=11, cards=150, span_days=120)
    out = tmp_path_factory.mktemp("models")
    contract = data_contract(df, len(df), 0)
    dirs = run_training(df, contract, ["canonical"], str(out), threads=2, gap_days=7, max_rounds=60)
    return df, dirs["canonical"]


def test_training_artifacts_and_fit_ranges(trained):
    df, d = trained
    meta = json.load(open(f"{d}/metadata.json"))
    ev = json.load(open(f"{d}/evaluation.json"))
    r = meta["split"]["fit_row_ranges"]
    b = meta["split"]["boundaries"]
    assert r["encoder"]["event_ts_max"] < b["train_end"]
    assert r["lightgbm_fit"]["event_ts_max"] < r["early_stopping"]["event_ts_min"] <= r["early_stopping"]["event_ts_max"] < b["train_end"]
    assert r["calibrator"]["event_ts_min"] >= b["val_start"] and r["calibrator"]["event_ts_max"] < b["val_end"]
    assert r["calibrator"] == r["thresholds"]
    assert r["holdout"]["event_ts_min"] >= b["holdout_start"]
    assert ev["rows"] == r["holdout"]["rows"]
    for k in ("roc_auc", "pr_auc", "roc_points", "pr_points", "confusion", "calibration_bins", "ece",
              "precision_at_k", "feature_importance", "data_contract"):
        assert k in ev, k
    assert set(ev["confusion"]) == {"step_up", "review", "block"}
    assert meta["calibrator"]["fit_on"] == "validation"
    assert not list(__import__("pathlib").Path(d).glob("*.pkl"))


def test_single_vs_batch_scores_identical(trained):
    df, d = trained
    b = ModelBundle.from_dir(d)
    st = offline_state_features(df)
    X = b.encoder.transform(columns_from_df(df, st), len(df))
    Xb = np.vstack([X] * 2)[:10000]
    batch = b.score(Xb, num_threads=4)
    for i in (0, 17, 4999, 9999):
        assert b.score(Xb[i:i + 1])[0] == batch[i]


def test_contributions_sum_to_margin(trained):
    df, d = trained
    b = ModelBundle.from_dir(d)
    X = b.encoder.transform(columns_from_df(df, offline_state_features(df)), len(df))[:200]
    c = b.contributions(X)
    np.testing.assert_allclose(c.sum(axis=1), b.margin(X), atol=1e-4)
    reasons = b.top_reasons(c[0], ReasonCatalogue.load())
    assert all(r["contribution"] > 0 for r in reasons)
    cat = ReasonCatalogue.load()
    assert all(r["code"] in cat.codes for r in reasons)


def test_tampered_model_rejected(trained):
    _, d = trained
    text = open(f"{d}/model.txt").read()
    meta = json.load(open(f"{d}/metadata.json"))
    with pytest.raises(ModelIntegrityError):
        ModelBundle(text.replace("leaf_value=", "leaf_value=1", 1), meta)
    with pytest.raises(ModelIntegrityError):
        ModelBundle(text, meta, expected_sha256="0" * 64)


def test_data_contract_prevalence():
    df = synthetic_events(2000, seed=12)
    c = data_contract(df, 2005, 5)
    assert c["rows"] == 2000 and c["rejected_rows"] == 5
    assert abs(c["prevalence"] - df.is_fraud.mean()) < 1e-6
    assert "0.0281" in c["legacy_discrepancy_explanation"]
