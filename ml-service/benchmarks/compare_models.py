"""Accuracy vs runtime benchmark on the real IEEE-CIS data, same split as the champion.

Contenders: LightGBM (full, canonical), Isolation Forest, MLP autoencoder, and LightGBM full with the
IF / AE anomaly score added as one extra feature.

Leakage rules:
- one event-time split (60/20/20, 7-day gaps) from vajra.train.time_split; every model fits on train only
- unsupervised scores for train rows are out-of-fold (2 folds); val/holdout use the average of both fold models
- the AE fits on legitimate rows of its fold only; OOF scoring keeps those labels out of the hybrid's train rows
- cut-offs for the operating point are fit on validation; every metric is on the holdout

Usage (from ml-service/, TOKEN_KEY in env):
  .venv/bin/python -m benchmarks.compare_models --tx ../ieee-fraud-detection/train_transaction.csv \
      --identity ../ieee-fraud-detection/train_identity.csv --out ../artifacts/benchmarks/compare_models.json
"""
import argparse
import json
import os
import pickle
import time
from pathlib import Path

import lightgbm as lgb
import numpy as np
from sklearn.ensemble import IsolationForest
from sklearn.metrics import average_precision_score, roc_auc_score
from sklearn.neural_network import MLPRegressor

from vajra.adapter_ieee import load_canonical
from vajra.features import FeatureEncoder, columns_from_df
from vajra.tokenize import Tokenizer
from vajra.train import LGB_PARAMS, prepare, time_split

ALERT_RATE = 0.02  # the REVIEW operating point: flag 2% of validation traffic
LAT_ROWS = 1000
RNG = np.random.default_rng(42)


def log(*a):
    print(f"[{time.strftime('%H:%M:%S')}]", *a, flush=True)


def latency(fn, X, n=LAT_ROWS):
    """Single-row scoring latency, one thread, ms."""
    idx = RNG.choice(len(X), size=min(n, len(X)), replace=False)
    for i in idx[:20]:
        fn(X[i:i + 1])  # warm up
    ts = []
    for i in idx:
        t = time.perf_counter()
        fn(X[i:i + 1])
        ts.append((time.perf_counter() - t) * 1000)
    ts = np.array(ts)
    return {"p50_ms": round(float(np.percentile(ts, 50)), 3), "p99_ms": round(float(np.percentile(ts, 99)), 3)}


def throughput(fn, X):
    t = time.perf_counter()
    fn(X)
    return round(len(X) / (time.perf_counter() - t))


def metrics(y_val, s_val, y_ho, s_ho):
    cut = float(np.quantile(s_val, 1 - ALERT_RATE))
    flag = s_ho >= cut
    tp = int((flag & (y_ho == 1)).sum())
    return {
        "roc_auc": round(float(roc_auc_score(y_ho, s_ho)), 4),
        "pr_auc": round(float(average_precision_score(y_ho, s_ho)), 4),
        "at_2pct_alert_rate": {
            "recall": round(tp / max(1, int(y_ho.sum())), 4),
            "precision": round(tp / max(1, int(flag.sum())), 4),
            "holdout_alert_rate": round(float(flag.mean()), 4),
        },
    }


def fit_lgb(X, y, fit_idx, es_idx, names, cat_idx, threads):
    p = {**LGB_PARAMS, "num_threads": threads}
    d = lgb.Dataset(X[fit_idx], y[fit_idx], feature_name=names, categorical_feature=cat_idx, free_raw_data=True)
    de = lgb.Dataset(X[es_idx], y[es_idx], reference=d)
    t = time.perf_counter()
    b = lgb.train(p, d, num_boost_round=3000, valid_sets=[de], callbacks=[lgb.early_stopping(100, verbose=False)])
    secs = time.perf_counter() - t
    b = lgb.Booster(model_str=b.model_to_string(num_iteration=b.best_iteration))
    return b, secs


class Dense:
    """Numeric view for the unsupervised models: train-median imputation, robust scaling, clipping."""

    def __init__(self, X_tr):
        self.med = np.nanmedian(X_tr, axis=0)
        self.med = np.where(np.isnan(self.med), 0.0, self.med)
        q1, q3 = np.nanpercentile(X_tr, [25, 75], axis=0)
        iqr = np.where(np.isnan(q3 - q1) | (q3 - q1 == 0), 1.0, q3 - q1)
        self.scale = iqr
        keep = np.nanstd(X_tr, axis=0) > 0
        self.keep = np.where(np.isnan(keep), False, keep)

    def __call__(self, X):
        Z = np.where(np.isnan(X), self.med, X)
        Z = (Z - self.med) / self.scale
        return np.clip(Z, -10, 10)[:, self.keep].astype(np.float32)


def make_ae():
    return MLPRegressor(hidden_layer_sizes=(128, 32, 128), activation="relu", batch_size=512, learning_rate_init=1e-3,
                        max_iter=15, early_stopping=False, random_state=42)


def ae_score(model, Z):
    return ((model.predict(Z) - Z) ** 2).mean(axis=1)


def oof_unsupervised(kind, Z, y, tr_idx, other_idx, ae_rows_per_fold):
    """Out-of-fold scores for train rows; averaged fold-model scores for val+holdout rows."""
    folds = np.array_split(tr_idx, 2)  # contiguous halves in event order
    s = np.zeros(len(Z), dtype=np.float64)
    models, secs = [], 0.0
    for k in range(2):
        fit_rows = folds[k]
        if kind == "ae":
            fit_rows = fit_rows[y[fit_rows] == 0]
            if len(fit_rows) > ae_rows_per_fold:
                fit_rows = np.sort(RNG.choice(fit_rows, ae_rows_per_fold, replace=False))
            m = make_ae()
            t = time.perf_counter()
            m.fit(Z[fit_rows], Z[fit_rows])
        else:
            m = IsolationForest(n_estimators=200, max_samples=256, random_state=42, n_jobs=-1)
            t = time.perf_counter()
            m.fit(Z[fit_rows])
        secs += time.perf_counter() - t
        models.append(m)
        score = (lambda mm, A: ae_score(mm, A)) if kind == "ae" else (lambda mm, A: -mm.score_samples(A))
        s[folds[1 - k]] = score(m, Z[folds[1 - k]])
    score = (lambda mm, A: ae_score(mm, A)) if kind == "ae" else (lambda mm, A: -mm.score_samples(A))
    s[other_idx] = np.mean([score(m, Z[other_idx]) for m in models], axis=0)
    return s, models, secs, score


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--tx", required=True)
    ap.add_argument("--identity")
    ap.add_argument("--out", required=True)
    ap.add_argument("--threads", type=int, default=8)
    ap.add_argument("--ae-rows-per-fold", type=int, default=60000)
    a = ap.parse_args()

    log("loading and building features")
    df, _, _ = load_canonical(a.tx, a.identity, Tokenizer(os.environ["TOKEN_KEY"]))
    df, st = prepare(df)
    split = time_split(df["event_ts"].to_numpy(), 7.0)
    tr, va, ho = split["train"], split["val"], split["holdout"]
    y = df["is_fraud"].to_numpy().astype(int)
    tr_idx, va_idx, ho_idx = np.flatnonzero(tr), np.flatnonzero(va), np.flatnonzero(ho)
    n_es = int(len(tr_idx) * 0.15)
    fit_idx, es_idx = tr_idx[:-n_es], tr_idx[-n_es:]
    cols = columns_from_df(df, st)
    enc = {v: FeatureEncoder.fit(df.loc[tr], v) for v in ("full", "canonical")}
    X = {v: enc[v].transform(cols, len(df)) for v in enc}
    log("matrices", {v: X[v].shape for v in X}, "holdout fraud", int(y[ho].sum()))

    out = {"data": {"rows": len(df), "train": len(tr_idx), "val": len(va_idx), "holdout": len(ho_idx),
                    "holdout_fraud": int(y[ho].sum()), "holdout_prevalence": round(float(y[ho].mean()), 5)},
           "machine": {"cpus": os.cpu_count(), "train_threads": a.threads, "latency_threads": 1},
           "models": {}}

    def record(name, desc, s, train_s, single, batch, size_bytes, n_features):
        # macOS Accelerate BLAS emits spurious matmul RuntimeWarnings; refuse any genuinely bad score
        assert np.isfinite(s).all(), f"{name}: non-finite scores"
        r = {"description": desc, **metrics(y[va], s[va_idx], y[ho], s[ho_idx]), "train_seconds": round(train_s, 1),
             "single_row_latency": single, "batch_rows_per_second": batch, "model_size_mb": round(size_bytes / 1e6, 2),
             "features": n_features}
        out["models"][name] = r
        log(name, json.dumps({k: r[k] for k in ("roc_auc", "pr_auc", "train_seconds", "single_row_latency")}))
        Path(a.out).parent.mkdir(parents=True, exist_ok=True)
        Path(a.out).write_text(json.dumps(out, indent=2))

    # 1-2. LightGBM baselines
    boosters = {}
    for v in ("full", "canonical"):
        b, secs = fit_lgb(X[v], y, fit_idx, es_idx, enc[v].names, enc[v].cat_idx, a.threads)
        boosters[v] = b
        s = b.predict(X[v], raw_score=True, num_threads=a.threads)
        record(f"lightgbm_{v}", f"LightGBM, {v} feature set ({b.current_iteration()} trees)", s, secs,
               latency(lambda r: b.predict(r, raw_score=True, num_threads=1), X[v][ho_idx]),
               throughput(lambda A: b.predict(A, raw_score=True, num_threads=a.threads), X[v][ho_idx]),
               len(b.model_to_string()), len(enc[v].names))

    # unsupervised views fit on train rows only
    dense = Dense(X["full"][tr_idx])
    Z = dense(X["full"])
    other = np.concatenate([va_idx, ho_idx])

    unsup = {}
    for kind, label in (("iforest", "Isolation Forest (200 trees, unsupervised)"),
                        ("ae", "MLP autoencoder 128-32-128 on legitimate rows (reconstruction error)")):
        s, models, secs, score = oof_unsupervised("ae" if kind == "ae" else "if", Z, y, tr_idx, other, a.ae_rows_per_fold)
        unsup[kind] = (s, models, secs, score)
        m0 = models[0]
        if kind == "iforest":
            m0.set_params(n_jobs=1)  # single-row scoring must not pay joblib start-up on every call
        record(kind, label, s, secs,
               latency(lambda r: score(m0, dense(r)), X["full"][ho_idx]),
               throughput(lambda A: score(m0, dense(A)), X["full"][ho_idx]),
               len(pickle.dumps(models)), Z.shape[1])

    # 5-6. hybrids: LightGBM full + one anomaly-score column
    for kind in ("iforest", "ae"):
        s_u, models, u_secs, score = unsup[kind]
        Xh = np.column_stack([X["full"], s_u.astype(np.float32)])
        names = enc["full"].names + [f"{kind}_score"]
        b, secs = fit_lgb(Xh, y, fit_idx, es_idx, names, enc["full"].cat_idx, a.threads)
        s = b.predict(Xh, raw_score=True, num_threads=a.threads)
        m0 = models[0]
        if kind == "iforest":
            m0.set_params(n_jobs=1)

        def one(r, b=b, m0=m0, score=score):
            return b.predict(np.column_stack([r, score(m0, dense(r))]).astype(np.float32), raw_score=True, num_threads=1)

        def many(A, b=b, m0=m0, score=score):
            return b.predict(np.column_stack([A, score(m0, dense(A))]).astype(np.float32), raw_score=True, num_threads=a.threads)

        imp = b.feature_importance("gain")
        rank = int((imp > imp[-1]).sum()) + 1
        record(f"lightgbm_full_plus_{kind}", f"LightGBM full + {kind} score as a feature (score ranks #{rank} of {len(names)} by gain)",
               s, secs + u_secs, latency(one, X["full"][ho_idx]), throughput(many, X["full"][ho_idx]),
               len(b.model_to_string()) + len(pickle.dumps(models)), len(names))

    log("done ->", a.out)


if __name__ == "__main__":
    main()
