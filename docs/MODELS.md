# Models

What scores transactions in Vajra, how it was trained and evaluated, how alternatives compared on accuracy and runtime, and what it takes to use Vajra on a bank's own data.

## Contents

- [What runs on every decision](#what-runs-on-every-decision)
- [The two LightGBM variants](#the-two-lightgbm-variants)
- [Features](#features)
- [Training and evaluation method](#training-and-evaluation-method)
- [Holdout results](#holdout-results)
- [Benchmark: accuracy against runtime](#benchmark-accuracy-against-runtime)
- [Does it transfer to other data?](#does-it-transfer-to-other-data)
- [Using Vajra with a bank's own data](#using-vajra-with-a-banks-own-data)
- [Commands](#commands)

## What runs on every decision

| Layer | What it is | Where |
|---|---|---|
| Lists | Allow and block lists on card, identity, email domain or device | console, `entity_lists` table |
| Model | LightGBM gradient-boosted trees | `artifacts/models/<version>/model.txt` |
| Calibration | Platt scaling, so the score is a probability | in the model metadata |
| Explanation | TreeSHAP contributions (LightGBM `pred_contrib`), mapped to reason codes | `vajra/model.py`, `config/reason_codes.yaml` |
| Rules | A small safe rule language with three-valued results (HIT / NO_HIT / UNKNOWN) | `config/rules.yaml` |
| Policy | Combines lists, risk level and rule hits into the decision | `config/policy.yaml` |

Models are stored as LightGBM text plus JSON metadata and checked against a sha256 at load. Nothing is pickled.

Not on the decision path: the older PyTorch TabularTransformer (`ml-service/train_ieee.py`, `ml-service/ml_transformer_service.py`) from the previous prototype. It is a supervised classifier, reached ROC-AUC 0.81 on a 20K-row subset, and is kept only as legacy.

## The two LightGBM variants

Both are trained in the same run on the same split.

| | **full** (current champion) | **canonical** |
|---|---|---|
| Features | 459 | 42 |
| Includes | everything in canonical, plus 417 IEEE-CIS vendor aggregates (`x_V*`, `x_C*`, `x_D*`, `x_M*`, `x_id_*`) | only fields a bank sends, plus Vajra's own velocity and history features |
| Trees | 1,074 | 341 |
| File size | 15 MB | 4.6 MB |
| Purpose | Shows what the pipeline achieves with rich signals; a demonstrator | The honest estimate of what a bank's own fields support |

The vendor aggregates are Vesta's proprietary features. No bank sends them, which is why the canonical variant exists and why a production model must be trained on bank data.

## Features

One implementation (`vajra/features.py`) serves training, batch scoring and the live API. A parity test checks that features computed online equal those computed offline for the same events.

| Group | Features |
|---|---|
| Amount | `amount`, `log_amount`, `cents` |
| Time | `hour` (relative for IEEE data, whose time offset is unknown) |
| Card velocity | count and amount in the last 1 h, 6 h and 24 h for the card, the card + billing region, and the identity (card + region + email domain) |
| Card history | prior transaction count, seconds since first and last seen, median amount, amount ÷ median |
| Novelty | new device for the card, new email domain for the card, billing region changed |
| Categorical | channel, product type, billing region, email domain, device type, device token, card attributes |

Live velocity comes from time-bucketed aggregates in Postgres, updated in the same transaction as the decision.

Most important features (gain): canonical, card attribute `card2`, seconds since the card was first seen, billing region, device token, amount. Full, vendor aggregate `V258` first, then billing region and card age.

## Training and evaluation method

- **Data:** IEEE-CIS `train_transaction.csv` + `train_identity.csv`, 590,540 rows, 20,663 fraud (3.50%). Prevalence rises over time: 2.39% in the first fifth, 3.44% in the last. The old prototype's "2.81%" came from a file-order prefix, not the full data.
- **Split by event time:** 60% train, 20% validation, 20% holdout, with 7-day gaps between them so no card's near-duplicate transactions straddle a boundary.
- **Fit on train only:** encoders and category maps. The last 15% of train is used for early stopping.
- **Fit on validation only:** Platt calibration and the three cut-offs (step-up: 5% validation alert rate; review: 2%; block: precision ≥ 0.8, capped at 0.5% alert rate).
- **Measured on the holdout only:** 99,547 transactions, 3,424 fraud (3.44%), never seen by any fitting step.

## Holdout results

| | full | canonical |
|---|---|---|
| ROC-AUC | **0.887** | 0.806 |
| PR-AUC (random = 0.034) | **0.510** | 0.199 |
| Calibration error (ECE) | 0.004 | 0.005 |
| Precision in top 100 / 1,000 / 5,000 | 1.00 / 0.89 / 0.39 | 0.59 / 0.39 / 0.23 |
| Cards never seen in training: ROC-AUC / PR-AUC | 0.919 / 0.666 | 0.743 / 0.130 |

Operating points of the champion on the holdout:

| Band | Cut-off | Alert rate | Precision | Recall |
|---|---|---|---|---|
| Step-up and above | 0.127 | 5.13% | 38.0% | 56.7% |
| Review and above | 0.438 | 1.81% | 70.7% | 37.1% |
| Block | 0.973 | 0.41% | 95.9% | 11.5% |

The full evaluation (ROC and PR curves, calibration bins, confusion matrices, feature importance) is in each model's `evaluation.json` and on the console's **Model** page.

## Benchmark: accuracy against runtime

Six approaches on the same data, split and holdout. Unsupervised models are trained only on training rows, and the autoencoder only on legitimate ones. When their scores are used as a feature, training rows get out-of-fold scores, so labels cannot leak. The 2% alert-rate cut-off is set on validation. Latency is for one transaction on one thread; batch is rows per second on 8 threads. Code: `ml-service/benchmarks/`.

### IEEE-CIS (590,540 rows; holdout 99,547 with 3,424 fraud)

| Model | ROC-AUC | PR-AUC | Recall at 2% alerts | Precision | Train | Latency p50 | Batch rows/s | Size |
|---|---|---|---|---|---|---|---|---|
| **LightGBM full** (current) | 0.887 | 0.510 | 37.2% | 70.7% | 57 s | 0.17 ms | 48,686 | 15 MB |
| LightGBM canonical | 0.806 | 0.199 | 17.2% | 34.1% | 12 s | 0.05 ms | 226,121 | 5 MB |
| Isolation Forest (unsupervised) | 0.773 | 0.114 | 19.2% | 17.7% | 0.5 s | 2.77 ms | 185,010 | 4 MB |
| Autoencoder (unsupervised) | 0.769 | 0.126 | 21.0% | 19.6% | 5 s | 0.05 ms | 225,849 | 4 MB |
| LightGBM full + Isolation Forest score | 0.886 | 0.511 | 37.2% | 70.2% | 101 s | 3.11 ms | 20,884 | 32 MB |
| LightGBM full + autoencoder score | 0.889 | 0.514 | 36.7% | 70.2% | 78 s | 0.30 ms | 29,255 | 24 MB |

### ULB credit card (284,807 real European transactions, 492 fraud; holdout 52,699 with 70 fraud)

Same method, using ULB's own 30 features (PCA components V1–V28, amount, hour).

| Model | ROC-AUC | PR-AUC | Recall at 2% alerts | Train | Latency p50 | Size |
|---|---|---|---|---|---|---|
| **LightGBM** | 0.975 | 0.769 | 82.9% | 2.6 s | 0.02 ms | 1.0 MB |
| Isolation Forest | 0.940 | 0.036 | 52.9% | 0.3 s | 2.75 ms | 3.6 MB |
| Autoencoder | 0.921 | 0.610 | 81.4% | 2.8 s | 0.04 ms | 0.5 MB |
| LightGBM + Isolation Forest score | 0.976 | 0.778 | 85.7% | 2.4 s | 2.77 ms | 4.3 MB |
| LightGBM + autoencoder score | 0.977 | 0.782 | 85.7% | 5.0 s | 0.07 ms | 1.3 MB |

ULB's holdout has only 70 frauds, so a recall difference of 82.9% versus 85.7% is two transactions and not significant.

### Conclusions

- **Supervised LightGBM wins whenever labels exist.** On their own, the unsupervised models catch real fraud (5–20× better than random) but rank it far worse.
- **Adding an anomaly score barely moves accuracy.** It ranks as a top feature, but adds less than one point of PR-AUC on either dataset. The autoencoder version costs about 0.1 ms more per decision. The Isolation Forest version costs about 3 ms, because of how scikit-learn scores one row at a time.
- **Decision: keep plain LightGBM.** Re-test an anomaly feature on a bank's own data, where it might catch fraud patterns the labels miss.
- **The real latency cost is the explanation, not the model.** The model takes 0.6 ms in the live service, TreeSHAP about 29.5 ms of the ~32 ms total.

Raw results: [benchmarks/ieee.json](benchmarks/ieee.json), [benchmarks/ulb.json](benchmarks/ulb.json). Re-running writes new copies to `artifacts/benchmarks/`.

## Does it transfer to other data?

| Test | Result |
|---|---|
| Unseen IEEE test file (20,000 rows, no labels) | Imported and scored cleanly. Review rate 5.2% against 1.4% on the training sample: the velocity rules fire more on consecutive real traffic than on a thinned sample. |
| Bank-shaped transactions (canonical fields only, amounts in INR) | Rules caught a card-testing pattern (eight tiny payments, then ₹49,999 from a new device: REVIEW on six rules). But ordinary payments were over-flagged: champion STEP_UP at 0.13–0.18; canonical model BLOCK on an ₹850 purchase. |
| ULB, scored by the IEEE champion (amount and time only, no card history) | ROC-AUC 0.56; the 2% it flags hold 2.2% of the fraud. **No better than chance.** |
| ULB, scored by a model trained on ULB | ROC-AUC 0.975 |

The pipeline (lists, rules, explanations, idempotency, persistence, alerts, batch scoring) works on new data. The **IEEE-trained model does not**: it learned IEEE's amounts, currency and vendor signals.

## Using Vajra with a bank's own data

1. **Export labelled history.** At least several months of transactions with confirmed-fraud and chargeback outcomes, mapped to the canonical fields in [INTEGRATION.md](INTEGRATION.md#fields). Card, device and customer identifiers must be tokenised with the same key the live system uses.
2. **Write an adapter** like `vajra/adapter_ieee.py` that turns the export into canonical rows.
3. **Train** with the canonical feature set and the same time-based split. Check the holdout on the **Model** page: calibration, operating points, the precision your analysts can handle at the Review cut-off.
4. **Set the policy for your currency:** the degraded-mode amount bands and the very-high-amount rule in `config/`.
5. **Shadow first.** Score live traffic without acting on it, and compare decisions with confirmed outcomes for several weeks.
6. **Promote** with `register --champion`; roll back the same way.

Not built yet: an endpoint for receiving chargebacks and confirmed fraud from other systems, and automated retraining. Labels currently come only from cases closed in the console.

## Commands

```bash
cd ml-service
set -a && . ../.env && set +a                     # TOKEN_KEY must match the running system

# train both variants (writes artifacts/models/lgbm-{full,canonical}-<timestamp>/)
.venv/bin/python -m vajra.cli train --tx ../ieee-fraud-detection/train_transaction.csv \
    --identity ../ieee-fraud-detection/train_identity.csv [--variants canonical] [--nrows 50000]

# make it the champion (live within 30 s)
DATABASE_URL=postgresql://vajra:$POSTGRES_PASSWORD@localhost:5433/vajra \
    .venv/bin/python -m vajra.cli register --dir ../artifacts/models/<dir> --champion

# a small sample for quick experiments
.venv/bin/python -m vajra.cli make-sample --tx … --identity … --rows 10000 --out ../data/samples

# benchmarks
.venv/bin/python -m benchmarks.compare_models --tx … --identity … --out ../artifacts/benchmarks/compare_models.json
# ULB: download creditcard.arff from https://www.openml.org/d/1597 into data/ulb/, then
.venv/bin/python -m benchmarks.ulb_prepare ../data/ulb/creditcard.arff ../data/ulb
.venv/bin/python -m benchmarks.compare_models_ulb --parquet ../data/ulb/ulb.parquet --out ../artifacts/benchmarks/compare_models_ulb.json
```
