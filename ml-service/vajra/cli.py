"""vajra CLI: train | register | make-sample | seed-online | replay."""
from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

import numpy as np
import pandas as pd

from .config import require_env

REPO = Path(__file__).resolve().parents[2]


def cmd_train(a):
    from .adapter_ieee import load_canonical
    from .tokenize import Tokenizer
    from .train import data_contract, run_training
    key = require_env("TOKEN_KEY")["TOKEN_KEY"]
    df, rejected, total = load_canonical(a.tx, a.identity, Tokenizer(key), nrows=a.nrows)
    if "is_fraud" not in df:
        raise SystemExit("training needs a labelled file (isFraud)")
    contract = data_contract(df, total, len(rejected))
    if a.expect_rows is not None and len(df) != a.expect_rows:
        raise SystemExit(f"data contract: expected {a.expect_rows} rows, got {len(df)}")
    if a.expect_prevalence is not None and abs(contract["prevalence"] - a.expect_prevalence) > 0.002:
        raise SystemExit(f"data contract: prevalence {contract['prevalence']} deviates > 0.2pp from {a.expect_prevalence}")
    print(f"[contract] rows={contract['rows']} prevalence={contract['prevalence']}", flush=True)
    dirs = run_training(df, contract, a.variants.split(","), a.out, a.threads, a.gap_days, a.max_rounds)
    for v, d in dirs.items():
        print(f"MODEL_DIR[{v}]={d}")


def cmd_register(a):
    from .db import connect, register_model
    with connect() as conn:
        mid = register_model(conn, a.dir, champion=a.champion)
    print(f"registered model id={mid} champion={a.champion}")


def cmd_make_sample(a):
    """Time-spread sample: every k-th row (the IEEE file is in TransactionDT order), streamed in
    chunks so it fits in a small container."""
    with open(a.tx, "rb") as f:
        total = sum(1 for _ in f) - 1
    step = max(1, total // a.rows)
    parts, offset = [], 0
    for chunk in pd.read_csv(a.tx, chunksize=50_000, low_memory=False):
        idx = (offset + np.arange(len(chunk))) % step == 0
        parts.append(chunk[idx])
        offset += len(chunk)
    s = pd.concat(parts).head(a.rows)
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    s.to_csv(out / a.tx_name, index=False)
    if a.identity:
        ids = set(s.TransactionID)
        idp = [c[c.TransactionID.isin(ids)] for c in pd.read_csv(a.identity, chunksize=50_000, low_memory=False)]
        pd.concat(idp).to_csv(out / a.id_name, index=False)
    print(f"wrote {len(s)} rows (every {step}th of {total}) to {out}")


def main(argv=None):
    p = argparse.ArgumentParser(prog="vajra")
    sub = p.add_subparsers(dest="cmd", required=True)
    t = sub.add_parser("train")
    t.add_argument("--tx", required=True)
    t.add_argument("--identity")
    t.add_argument("--nrows", type=int)
    t.add_argument("--variants", default="full,canonical")
    t.add_argument("--out", default=os.environ.get("ARTIFACT_DIR", str(REPO / "artifacts")) + "/models")
    t.add_argument("--threads", type=int, default=os.cpu_count() or 4)
    t.add_argument("--gap-days", type=float, default=7.0)
    t.add_argument("--max-rounds", type=int, default=3000)
    t.add_argument("--expect-rows", type=int)
    t.add_argument("--expect-prevalence", type=float)
    t.set_defaults(fn=cmd_train)
    r = sub.add_parser("register")
    r.add_argument("--dir", required=True)
    r.add_argument("--champion", action="store_true")
    r.set_defaults(fn=cmd_register)
    s = sub.add_parser("make-sample")
    s.add_argument("--tx", required=True)
    s.add_argument("--identity")
    s.add_argument("--rows", type=int, default=10000)
    s.add_argument("--out", required=True)
    s.add_argument("--tx-name", default="sample_transaction.csv")
    s.add_argument("--id-name", default="sample_identity.csv")
    s.set_defaults(fn=cmd_make_sample)
    from . import online_cli
    online_cli.add_commands(sub)
    a = p.parse_args(argv)
    a.fn(a)


if __name__ == "__main__":
    main()
