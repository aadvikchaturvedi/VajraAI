"""Same contenders as compare_models.py, on the ULB credit-card dataset (real, 284,807 rows, 0.17% fraud).

Features are ULB's own Time-of-day, Amount and V1..V28 (PCA components). Split by event time 60/20/20 with
a 1-hour gap; every model fits on train only, unsupervised train scores are out-of-fold, the 2% operating
cut-off is fit on validation and all metrics are on the holdout.

Usage (from ml-service/): .venv/bin/python -m benchmarks.compare_models_ulb --parquet ulb.parquet --out out.json
"""
import argparse
import json
import pickle
import time
from pathlib import Path

import lightgbm as lgb
import numpy as np
import pandas as pd

from benchmarks.compare_models import Dense, latency, metrics, oof_unsupervised, throughput, log
from vajra.train import LGB_PARAMS


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--parquet", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--threads", type=int, default=8)
    a = ap.parse_args()

    df = pd.read_parquet(a.parquet).sort_values("Time", kind="stable").reset_index(drop=True)
    df["hour_of_day"] = (df.Time // 3600) % 24
    feats = ["hour_of_day", "Amount"] + [f"V{i}" for i in range(1, 29)]
    X = df[feats].to_numpy(np.float32)
    y = df["Class"].to_numpy().astype(int)
    t = df.Time.to_numpy()
    q60, q80 = np.quantile(t, [0.6, 0.8])
    tr, va, ho = t < q60 - 1800, (t >= q60 + 1800) & (t < q80 - 1800), t >= q80 + 1800
    tr_idx, va_idx, ho_idx = map(np.flatnonzero, (tr, va, ho))
    n_es = int(len(tr_idx) * 0.15)
    fit_idx, es_idx = tr_idx[:-n_es], tr_idx[-n_es:]
    out = {"data": {"rows": len(df), "train": len(tr_idx), "val": len(va_idx), "holdout": len(ho_idx),
                    "holdout_fraud": int(y[ho].sum()), "train_fraud": int(y[tr].sum())}, "models": {}}
    log(out["data"])

    def record(name, desc, s, secs, single, batch, size):
        assert np.isfinite(s).all()
        r = {"description": desc, **metrics(y[va], s[va_idx], y[ho], s[ho_idx]), "train_seconds": round(secs, 1),
             "single_row_latency": single, "batch_rows_per_second": batch, "model_size_mb": round(size / 1e6, 2)}
        out["models"][name] = r
        log(name, r["roc_auc"], r["pr_auc"], r["at_2pct_alert_rate"])
        Path(a.out).parent.mkdir(parents=True, exist_ok=True)
        Path(a.out).write_text(json.dumps(out, indent=2))

    params = {**LGB_PARAMS, "num_threads": a.threads, "num_leaves": 31, "min_data_in_leaf": 50}

    def fit(Xm, names):
        d = lgb.Dataset(Xm[fit_idx], y[fit_idx], feature_name=names)
        de = lgb.Dataset(Xm[es_idx], y[es_idx], reference=d)
        t0 = time.perf_counter()
        b = lgb.train(params, d, 3000, valid_sets=[de], callbacks=[lgb.early_stopping(100, verbose=False)])
        secs = time.perf_counter() - t0
        return lgb.Booster(model_str=b.model_to_string(num_iteration=b.best_iteration)), secs

    b, secs = fit(X, feats)
    record("lightgbm", f"LightGBM, 30 ULB features ({b.current_iteration()} trees)", b.predict(X, raw_score=True), secs,
           latency(lambda r: b.predict(r, raw_score=True, num_threads=1), X[ho_idx]),
           throughput(lambda A: b.predict(A, raw_score=True, num_threads=a.threads), X[ho_idx]), len(b.model_to_string()))

    dense = Dense(X[tr_idx])
    Z = dense(X)
    other = np.concatenate([va_idx, ho_idx])
    unsup = {}
    for kind, label in (("iforest", "Isolation Forest (200 trees, unsupervised)"),
                        ("ae", "MLP autoencoder 128-32-128 on legitimate rows")):
        s, models, secs, score = oof_unsupervised("ae" if kind == "ae" else "if", Z, y, tr_idx, other, 80000)
        m0 = models[0]
        if kind == "iforest":
            m0.set_params(n_jobs=1)
        unsup[kind] = (s, models, secs, score)
        record(kind, label, s, secs, latency(lambda r: score(m0, dense(r)), X[ho_idx]),
               throughput(lambda A: score(m0, dense(A)), X[ho_idx]), len(pickle.dumps(models)))

    for kind in ("iforest", "ae"):
        s_u, models, u_secs, score = unsup[kind]
        Xh = np.column_stack([X, s_u.astype(np.float32)])
        bh, secs = fit(Xh, feats + [f"{kind}_score"])
        m0 = models[0]
        one = lambda r, bh=bh, m0=m0, score=score: bh.predict(np.column_stack([r, score(m0, dense(r))]), raw_score=True, num_threads=1)
        many = lambda A, bh=bh, m0=m0, score=score: bh.predict(np.column_stack([A, score(m0, dense(A))]), raw_score=True, num_threads=a.threads)
        imp = bh.feature_importance("gain")
        rank = int((imp > imp[-1]).sum()) + 1
        record(f"lightgbm_plus_{kind}", f"LightGBM + {kind} score as a feature (ranks #{rank} of 31 by gain)",
               bh.predict(Xh, raw_score=True), secs + u_secs, latency(one, X[ho_idx]), throughput(many, X[ho_idx]),
               len(bh.model_to_string()) + len(pickle.dumps(models)))
    log("done ->", a.out)


if __name__ == "__main__":
    main()
