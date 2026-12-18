"""Honest LightGBM training on IEEE-CIS (CORE C3).

- Time-based split 60/20/20 by event_ts with >= gap_days gaps (gap rows dropped).
- Encoder vocabularies fit on TRAIN only. Early stopping on an internal time-ordered tail of TRAIN.
- Platt calibration and operating thresholds fit on VALIDATION only.
- Every reported metric comes from the untouched HOLDOUT.
- Stateful features (velocity / profile) are point-in-time over the full event stream in
  ingestion order and never use labels, so computing them across split boundaries does not leak.
"""
from __future__ import annotations

import json
import math
import os
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

import lightgbm as lgb
import numpy as np
import pandas as pd
from sklearn.metrics import average_precision_score, precision_recall_curve, roc_auc_score, roc_curve

from .config import load_yaml
from .features import FeatureEncoder, columns_from_df, offline_state_features
from .model import ModelBundle, sha256_text

PUBLIC_IEEE_PREVALENCE = 0.03499
LEGACY_REPORTED_PREVALENCE = 0.0281


# ----------------------------------------------------------------------------- split

def time_split(ts: np.ndarray, gap_days: float = 7.0, fractions=(0.6, 0.2, 0.2)) -> dict:
    assert abs(sum(fractions) - 1) < 1e-9
    q1 = float(np.quantile(ts, fractions[0]))
    q2 = float(np.quantile(ts, fractions[0] + fractions[1]))
    gap = gap_days * 86400.0
    train = ts < q1
    val = (ts >= q1 + gap) & (ts < q2)
    hold = ts >= q2 + gap
    return {"train": train, "val": val, "holdout": hold,
            "boundaries": {"train_end": q1, "val_start": q1 + gap, "val_end": q2, "holdout_start": q2 + gap},
            "gap_days": gap_days}


def _range(df: pd.DataFrame, mask: np.ndarray) -> dict:
    sub = df.loc[mask]
    return {"rows": int(mask.sum()), "event_ts_min": float(sub.event_ts.min()) if len(sub) else None,
            "event_ts_max": float(sub.event_ts.max()) if len(sub) else None,
            "transaction_id_first": str(sub.transaction_id.iloc[0]) if len(sub) else None,
            "transaction_id_last": str(sub.transaction_id.iloc[-1]) if len(sub) else None}


# ----------------------------------------------------------------------------- data contract

def data_contract(df: pd.DataFrame, total_raw_rows: int, rejected: int) -> dict:
    y = df["is_fraud"].to_numpy()
    prev = float(y.mean())
    # Explain the legacy 0.0281: prevalence rises over time, so a file-order prefix has a lower rate.
    cum = np.cumsum(y) / np.arange(1, len(y) + 1)
    idx = np.flatnonzero(np.abs(cum - LEGACY_REPORTED_PREVALENCE) < 0.00005)
    prefix_n = int(idx[len(idx) // 2] + 1) if len(idx) else None
    tx_cols = [c for c in df.columns if c in ("amount", "product_type", "billing_region", "distance", "email_domain", "device_type", "device_token")]
    return {
        "rows": int(len(df)), "raw_rows": int(total_raw_rows), "rejected_rows": int(rejected),
        "positives": int(y.sum()), "prevalence": round(prev, 6),
        "legacy_reported_prevalence": LEGACY_REPORTED_PREVALENCE,
        "public_reported_prevalence": PUBLIC_IEEE_PREVALENCE,
        "legacy_discrepancy_explanation": (
            f"Measured prevalence on these {len(df)} labelled rows is {prev:.5f}. The legacy training_metrics.txt "
            f"value 0.0281 (labelled 'full dataset') is not the full-data rate. Fraud prevalence rises over "
            f"TransactionDT (first 20% of rows: {float(y[: len(y) // 5].mean()):.4f}; last 20%: "
            f"{float(y[-len(y) // 5:].mean()):.4f}), and the cumulative rate of the first N rows in file order "
            f"equals 0.0281 at about N={prefix_n}. That is consistent with a --subset/nrows run being "
            f"reported as full data. All metrics here use the measured rate."),
        "prefix_rows_matching_legacy_rate": prefix_n,
        "null_rates": {c: round(float(df[c].isna().mean()), 4) for c in tx_cols},
        "identity_populated_share": round(float(df["device_type"].notna().mean()), 4) if "device_type" in df else None,
    }


# ----------------------------------------------------------------------------- metrics

def _downsample(xs, ys, n=200):
    xs, ys = np.asarray(xs), np.asarray(ys)
    if len(xs) <= n:
        idx = np.arange(len(xs))
    else:
        idx = np.unique(np.linspace(0, len(xs) - 1, n).astype(int))
    return [[round(float(xs[i]), 5), round(float(ys[i]), 5)] for i in idx]


def confusion(y: np.ndarray, p: np.ndarray, t: float, amount: Optional[np.ndarray] = None) -> dict:
    pred = p >= t
    tp = int(np.sum(pred & (y == 1))); fp = int(np.sum(pred & (y == 0)))
    fn = int(np.sum(~pred & (y == 1))); tn = int(np.sum(~pred & (y == 0)))
    out = {"threshold": round(float(t), 6), "tp": tp, "fp": fp, "fn": fn, "tn": tn,
           "precision": round(tp / (tp + fp), 4) if tp + fp else None,
           "recall": round(tp / (tp + fn), 4) if tp + fn else None,
           "fpr": round(fp / (fp + tn), 5) if fp + tn else None,
           "alert_rate": round(float(pred.mean()), 5),
           "fp_to_tp": round(fp / tp, 3) if tp else None}
    if amount is not None:
        fraud_amt = float(amount[y == 1].sum())
        out["value_detection_rate"] = round(float(amount[pred & (y == 1)].sum()) / fraud_amt, 4) if fraud_amt else None
    return out


CAL_EDGES = [0, 0.01, 0.02, 0.05, 0.1, 0.2, 0.3, 0.5, 0.7, 1.0000001]


def calibration_bins(y, p) -> tuple[list[dict], float]:
    bins, ece = [], 0.0
    for lo, hi in zip(CAL_EDGES[:-1], CAL_EDGES[1:]):
        m = (p >= lo) & (p < hi)
        n = int(m.sum())
        if n == 0:
            bins.append({"lo": lo, "hi": min(hi, 1.0), "count": 0, "mean_pred": None, "observed": None})
            continue
        mp, ob = float(p[m].mean()), float(y[m].mean())
        ece += n / len(p) * abs(mp - ob)
        bins.append({"lo": lo, "hi": min(hi, 1.0), "count": n, "mean_pred": round(mp, 5), "observed": round(ob, 5)})
    return bins, round(ece, 5)


def precision_at_k(y, p, ks=(100, 500, 1000, 2000, 5000)) -> list[dict]:
    order = np.argsort(-p, kind="mergesort")
    out = []
    for k in ks:
        if k > len(p):
            continue
        hits = int(y[order[:k]].sum())
        out.append({"k": k, "precision": round(hits / k, 4), "recall": round(hits / max(1, int(y.sum())), 4)})
    return out


def evaluate(y: np.ndarray, p: np.ndarray, thresholds: dict, amount: np.ndarray) -> dict:
    fpr, tpr, _ = roc_curve(y, p)
    prec, rec, _ = precision_recall_curve(y, p)
    bins, ece = calibration_bins(y, p)
    return {
        "rows": int(len(y)), "positives": int(y.sum()), "prevalence": round(float(y.mean()), 6),
        "roc_auc": round(float(roc_auc_score(y, p)), 5),
        "pr_auc": round(float(average_precision_score(y, p)), 5),
        "roc_points": _downsample(fpr, tpr),
        "pr_points": _downsample(rec[::-1], prec[::-1]),
        "confusion": {name: confusion(y, p, t, amount) for name, t in thresholds.items()},
        "calibration_bins": bins, "ece": ece,
        "precision_at_k": precision_at_k(y, p),
    }


# ----------------------------------------------------------------------------- calibration

def fit_platt(margin: np.ndarray, y: np.ndarray, iters: int = 100) -> tuple[float, float]:
    """Platt scaling p = sigmoid(a*m + b): damped Newton with backtracking on the log-loss."""
    m = np.asarray(margin, dtype=np.float64)
    y = np.asarray(y, dtype=np.float64)
    prev = min(max(y.mean(), 1e-6), 1 - 1e-6)

    def loss(w):
        z = w[0] * m + w[1]
        return float(np.sum(np.logaddexp(0, z) - y * z)) + 0.5e-6 * float(w @ w)

    w = np.array([1.0, float(np.log(prev / (1 - prev)) - np.mean(m))])
    cur = loss(w)
    for _ in range(iters):
        z = np.clip(w[0] * m + w[1], -35, 35)
        p = 1 / (1 + np.exp(-z))
        r, v = p - y, p * (1 - p)
        g = np.array([np.sum(r * m), np.sum(r)]) + 1e-6 * w
        H = np.array([[np.sum(v * m * m), np.sum(v * m)], [np.sum(v * m), np.sum(v)]]) + 1e-6 * np.eye(2)
        step = np.linalg.solve(H, g)
        t = 1.0
        while t > 1e-8:
            cand = w - t * step
            new = loss(cand)
            if new <= cur:
                break
            t /= 2
        if t <= 1e-8:
            break
        w, prev_loss, cur = cand, cur, new
        if abs(prev_loss - cur) < 1e-10 * max(1.0, abs(cur)):
            break
    if w[0] <= 0:
        raise RuntimeError("Platt calibration produced a non-increasing map; refusing to save model")
    return float(w[0]), float(w[1])


# ----------------------------------------------------------------------------- thresholds

def fit_thresholds(y_val: np.ndarray, p_val: np.ndarray, cfg: dict) -> dict:
    order = np.argsort(-p_val, kind="mergesort")
    ps, ys = p_val[order], y_val[order]
    cum_prec = np.cumsum(ys) / np.arange(1, len(ys) + 1)
    min_alerts = 30
    ok = np.flatnonzero((cum_prec >= cfg["block_min_precision"]) & (np.arange(1, len(ys) + 1) >= min_alerts))
    if len(ok):
        block = float(ps[ok.max()])
        block_basis = f"lowest validation score with cumulative precision >= {cfg['block_min_precision']}"
    else:
        block = float(np.quantile(p_val, 1 - cfg["block_fallback_rate"]))
        block_basis = f"fallback: top {cfg['block_fallback_rate']:.3%} of validation scores"
    cap = cfg.get("block_max_alert_rate")
    if cap is not None:
        cap_t = float(np.quantile(p_val, 1 - cap))
        if block < cap_t:
            block = cap_t
            block_basis += f"; raised to cap validation alert rate at {cap}"
    review = float(np.quantile(p_val, 1 - cfg["review_alert_rate"]))
    step_up = float(np.quantile(p_val, 1 - cfg["step_up_alert_rate"]))
    review = min(review, block)
    step_up = min(step_up, review)
    return {"step_up": step_up, "review": review, "block": block,
            "basis": {"block": block_basis, "review": f"validation alert rate {cfg['review_alert_rate']}",
                      "step_up": f"validation alert rate {cfg['step_up_alert_rate']}", "fit_on": "validation"}}


# ----------------------------------------------------------------------------- training

LGB_PARAMS = dict(objective="binary", learning_rate=0.05, num_leaves=128, min_data_in_leaf=100,
                  feature_fraction=0.5, bagging_fraction=0.8, bagging_freq=1, lambda_l2=1.0, max_bin=255,
                  max_cat_to_onehot=4, cat_smooth=10, min_data_per_group=50, seed=42, deterministic=True,
                  force_row_wise=True, metric="average_precision", verbose=-1)


def prepare(df: pd.DataFrame) -> tuple[pd.DataFrame, pd.DataFrame]:
    """df: canonical flat rows in ingestion order. Returns (df, stateful features)."""
    t0 = time.time()
    st = offline_state_features(df)
    print(f"[train] stateful features for {len(df)} rows in {time.time() - t0:.1f}s", flush=True)
    return df, st


def train_variant(df: pd.DataFrame, st: pd.DataFrame, split: dict, variant: str, threads: int,
                  max_rounds: int = 3000, contract: Optional[dict] = None) -> tuple[str, dict, dict]:
    tr, va, ho = split["train"], split["val"], split["holdout"]
    enc = FeatureEncoder.fit(df.loc[tr], variant)
    t0 = time.time()
    X = enc.transform(columns_from_df(df, st), len(df))
    print(f"[train:{variant}] matrix {X.shape} in {time.time() - t0:.1f}s", flush=True)
    y = df["is_fraud"].to_numpy().astype(int)

    tr_idx = np.flatnonzero(tr)
    n_es = max(1, int(len(tr_idx) * 0.15))
    fit_idx, es_idx = tr_idx[:-n_es], tr_idx[-n_es:]
    params = {**LGB_PARAMS, "num_threads": threads}
    dfit = lgb.Dataset(X[fit_idx], y[fit_idx], feature_name=enc.names, categorical_feature=enc.cat_idx, free_raw_data=True)
    des = lgb.Dataset(X[es_idx], y[es_idx], reference=dfit)
    t0 = time.time()
    booster = lgb.train(params, dfit, num_boost_round=max_rounds, valid_sets=[des], valid_names=["train_tail"],
                        callbacks=[lgb.early_stopping(100, verbose=False), lgb.log_evaluation(200)])
    print(f"[train:{variant}] best_iteration={booster.best_iteration} in {time.time() - t0:.1f}s", flush=True)
    model_text = booster.model_to_string(num_iteration=booster.best_iteration)
    booster = lgb.Booster(model_str=model_text)

    m_val = booster.predict(X[va], raw_score=True, num_threads=threads)
    a_, b_ = fit_platt(m_val, y[va])
    cal = {"method": "platt", "a": a_, "b": b_, "fit_on": "validation"}
    p_val = 1 / (1 + np.exp(-np.clip(cal["a"] * m_val + cal["b"], -35, 35)))
    th_cfg, _ = load_yaml("thresholds.yaml")
    thresholds = fit_thresholds(y[va], p_val, th_cfg)
    th_vals = {k: thresholds[k] for k in ("step_up", "review", "block")}

    m_ho = booster.predict(X[ho], raw_score=True, num_threads=threads)
    p_ho = 1 / (1 + np.exp(-np.clip(cal["a"] * m_ho + cal["b"], -35, 35)))
    amount = df["amount"].to_numpy()
    ev = evaluate(y[ho], p_ho, th_vals, amount[ho])
    ev_val = evaluate(y[va], p_val, th_vals, amount[va])
    ev["validation_reference"] = {k: ev_val[k] for k in ("rows", "prevalence", "roc_auc", "pr_auc", "ece", "confusion")}
    ev["raw_uncalibrated_holdout"] = {"roc_auc": round(float(roc_auc_score(y[ho], m_ho)), 5),
                                     "pr_auc": round(float(average_precision_score(y[ho], m_ho)), 5)}
    seen_cards = set(df.loc[tr, "card_token"])
    seen = df.loc[ho, "card_token"].isin(seen_cards).to_numpy()
    seg = {}
    for name, m in (("card_seen_in_train", seen), ("card_unseen_in_train", ~seen)):
        yy, pp = y[ho][m], p_ho[m]
        seg[name] = {"rows": int(m.sum()), "positives": int(yy.sum()),
                     "roc_auc": round(float(roc_auc_score(yy, pp)), 5) if 0 < yy.sum() < len(yy) else None,
                     "pr_auc": round(float(average_precision_score(yy, pp)), 5) if yy.sum() > 0 else None}
    ev["segments"] = seg
    imp = booster.feature_importance("gain")
    order = np.argsort(-imp)[:40]
    ev["feature_importance"] = [{"feature": enc.names[i], "gain": round(float(imp[i]), 2)} for i in order if imp[i] > 0]
    levels = np.select([p_ho >= th_vals["block"], p_ho >= th_vals["review"], p_ho >= th_vals["step_up"]], ["CRITICAL", "HIGH", "MEDIUM"], "LOW")
    ev["holdout_risk_level_mix"] = {lv: int((levels == lv).sum()) for lv in ("LOW", "MEDIUM", "HIGH", "CRITICAL")}

    version = f"lgbm-{variant}-{datetime.now(timezone.utc).strftime('%Y%m%d%H%M%S')}"
    meta = {
        "version": version, "variant": variant, "model_sha256": sha256_text(model_text),
        "features": enc.to_json(), "feature_count": len(enc.names),
        "calibrator": cal, "thresholds": thresholds,
        "lgb_params": params, "best_iteration": int(booster.current_iteration()),
        "split": {"gap_days": split["gap_days"], "boundaries": split["boundaries"],
                  "fit_row_ranges": {"encoder": _range(df, tr), "lightgbm_fit": _range(df, np.isin(np.arange(len(df)), fit_idx)),
                                     "early_stopping": _range(df, np.isin(np.arange(len(df)), es_idx)),
                                     "calibrator": _range(df, va), "thresholds": _range(df, va), "holdout": _range(df, ho)}},
        "data_contract": contract, "trained_at": datetime.now(timezone.utc).isoformat(),
        "time_basis": "relative",
    }
    ev["model_version"] = version
    ev["variant"] = variant
    ev["thresholds"] = thresholds
    ev["data_contract"] = contract
    ev["split"] = meta["split"]
    return model_text, meta, ev


def run_training(df: pd.DataFrame, contract: dict, variants: list[str], out_root: str, threads: int,
                 gap_days: float = 7.0, max_rounds: int = 3000) -> dict[str, str]:
    df, st = prepare(df)
    split = time_split(df["event_ts"].to_numpy(), gap_days)
    for k in ("train", "val", "holdout"):
        m = split[k]
        print(f"[split] {k}: rows={int(m.sum())} prevalence={df['is_fraud'].to_numpy()[m].mean():.5f}", flush=True)
    results, dirs = {}, {}
    for v in variants:
        model_text, meta, ev = train_variant(df, st, split, v, threads, max_rounds, contract)
        results[v] = (model_text, meta, ev)
    summary = {v: {k: results[v][2][k] for k in ("roc_auc", "pr_auc", "ece")} for v in variants}
    for v, (model_text, meta, ev) in results.items():
        ev["variant_comparison"] = summary
        d = Path(out_root) / meta["version"]
        ModelBundle.write_dir(d, model_text, meta, ev)
        dirs[v] = str(d)
        print(f"[train:{v}] holdout ROC-AUC={ev['roc_auc']} PR-AUC={ev['pr_auc']} ECE={ev['ece']} -> {d}", flush=True)
        for name, c in ev["confusion"].items():
            print(f"   {name:8s} t={c['threshold']:.4f} precision={c['precision']} recall={c['recall']} alert_rate={c['alert_rate']}", flush=True)
    return dirs
