"""Prepare the ULB credit-card dataset (OpenML 1597, creditcard.arff) for Vajra.

Writes (1) ulb.parquet, sorted by Time, for compare_models_ulb and replay tests, and
(2) a minimal IEEE-format CSV (TransactionID, isFraud, TransactionDT, TransactionAmt, card1) that the
console's "Import a dataset" accepts. ULB has no card id, so each row gets its own card1: no invented history.

Usage: .venv/bin/python -m benchmarks.ulb_prepare ../data/ulb/creditcard.arff ../data/ulb
"""
import sys
from pathlib import Path

import pandas as pd


def main():
    src, out = sys.argv[1], Path(sys.argv[2])
    cols, rows, data = [], [], False
    with open(src) as f:
        for line in f:
            s = line.strip()
            if not s or s.startswith("%"):
                continue
            if not data:
                if s.lower().startswith("@attribute"):
                    cols.append(s.split()[1].strip("'\""))
                elif s.lower().startswith("@data"):
                    data = True
                continue
            rows.append(s.replace("'", "").replace('"', "").split(","))
    df = pd.DataFrame(rows, columns=cols).astype(float)
    df["Class"] = df["Class"].astype(int)
    df = df.sort_values("Time", kind="stable").reset_index(drop=True)
    out.mkdir(parents=True, exist_ok=True)
    df.to_parquet(out / "ulb.parquet")
    pd.DataFrame({"TransactionID": 4_000_000 + df.index, "isFraud": df.Class, "TransactionDT": df.Time.astype(int),
                  "TransactionAmt": df.Amount, "card1": 900_000 + df.index}).to_csv(out / "ulb_ieee_format.csv", index=False)
    print(f"rows {len(df)} fraud {int(df.Class.sum())} -> {out}")


if __name__ == "__main__":
    main()
