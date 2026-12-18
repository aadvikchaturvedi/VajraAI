"""IEEE-CIS adapter: raw transaction (+ identity) CSVs -> canonical flat rows.

Mapping (PHASE1 §2 with ARCH R3-12):
  transaction_id = TransactionID; event_ts = reference + TransactionDT (relative time basis)
  amount = TransactionAmt; currency = 'XXX' (unknown); channel = 'UNKNOWN' (not invented)
  product_type = ProductCD (kept as its own feature)
  card_token = HMAC(card1..card6); card_attrs = card2..card6
  billing_region = "addr1:addr2"; distance = dist1; email_domain = P_emaildomain
  device_token = HMAC(DeviceInfo); device_type = DeviceType
  ext.* = C1-14, D1-15, M1-9, V1-339, id_01..id_38, dist2, R_emaildomain (IEEE-full model only)
The test identity file uses `id-01` column names; they are normalised to `id_01`.
"""
from __future__ import annotations

import re
from datetime import datetime, timezone
from typing import Optional

import numpy as np
import pandas as pd

from .tokenize import Tokenizer

DEFAULT_REFERENCE = datetime(2017, 12, 1, tzinfo=timezone.utc)
SOURCE_SYSTEM = "ieee-cis"

CARD_ATTR_COLS = ["card2", "card3", "card4", "card5", "card6"]
_ID_RE = re.compile(r"^id[-_](\d+)$")


def normalise_identity_columns(cols) -> list[str]:
    out = []
    for c in cols:
        m = _ID_RE.match(c)
        out.append(f"id_{int(m.group(1)):02d}" if m else c)
    return out


def _read_dtypes(path: str) -> dict:
    header = pd.read_csv(path, nrows=0).columns
    dt = {}
    for c in header:
        if re.match(r"^(V\d+|C\d+|D\d+|dist2)$", c):
            dt[c] = "float32"
        elif c in ("TransactionAmt", "TransactionDT", "dist1", "card1", "card2", "card3", "card5", "addr1", "addr2"):
            dt[c] = "float64"
        elif c in ("ProductCD", "card4", "card6", "P_emaildomain", "R_emaildomain") or re.match(r"^M\d$", c):
            dt[c] = "object"
    return dt


def read_ieee(transaction_path: str, identity_path: Optional[str] = None, nrows: Optional[int] = None) -> pd.DataFrame:
    tx = pd.read_csv(transaction_path, dtype=_read_dtypes(transaction_path), nrows=nrows)
    if identity_path:
        idf = pd.read_csv(identity_path, low_memory=False)
        idf.columns = normalise_identity_columns(idf.columns)
        tx = tx.merge(idf, on="TransactionID", how="left")
    return tx


def validate_raw(raw: pd.DataFrame) -> tuple[pd.DataFrame, list[dict]]:
    """Reject rows that cannot form a canonical event. Returns (ok_rows, rejected report)."""
    reasons = pd.Series("", index=raw.index)
    for col in ("TransactionID", "TransactionDT", "TransactionAmt"):
        if col not in raw.columns:
            raise ValueError(f"missing required column {col}")
    tid = pd.to_numeric(raw["TransactionID"], errors="coerce")
    dt = pd.to_numeric(raw["TransactionDT"], errors="coerce")
    amt = pd.to_numeric(raw["TransactionAmt"], errors="coerce")
    reasons[tid.isna()] += "bad TransactionID;"
    reasons[dt.isna() | (dt < 0)] += "bad TransactionDT;"
    reasons[amt.isna() | (amt < 0) | ~np.isfinite(amt.fillna(0))] += "bad TransactionAmt;"
    dup = tid.duplicated(keep="first") & tid.notna()
    reasons[dup] += "duplicate TransactionID;"
    bad = reasons != ""
    rejected = [
        {"row": int(i) + 2, "transaction_id": (None if pd.isna(t) else str(int(t))), "reason": r.rstrip(";")}
        for i, t, r in zip(raw.index[bad], tid[bad], reasons[bad])
    ]
    ok = raw.loc[~bad].copy()
    ok["TransactionID"] = tid[~bad].astype("int64")
    ok["TransactionDT"] = dt[~bad]
    ok["TransactionAmt"] = amt[~bad]
    return ok, rejected


def _num_str(x) -> Optional[str]:
    if x is None or (isinstance(x, float) and np.isnan(x)):
        return None
    if isinstance(x, (float, np.floating)) and float(x).is_integer():
        return str(int(x))
    return str(x)


def to_canonical(raw: pd.DataFrame, tokenizer: Tokenizer, reference: datetime = DEFAULT_REFERENCE) -> pd.DataFrame:
    """Validated raw IEEE rows -> canonical flat DataFrame sorted in ingestion order
    (event_ts, numeric transaction_id). Column `is_fraud` is kept when present."""
    raw = raw.sort_values(["TransactionDT", "TransactionID"], kind="mergesort").reset_index(drop=True)
    n = len(raw)
    out: dict[str, object] = {}
    out["source_system"] = np.full(n, SOURCE_SYSTEM, dtype=object)
    out["transaction_id"] = raw["TransactionID"].astype("int64").astype(str).to_numpy(dtype=object)
    out["event_ts"] = reference.timestamp() + raw["TransactionDT"].to_numpy(dtype="float64")
    out["amount"] = raw["TransactionAmt"].to_numpy(dtype="float64")
    out["currency"] = np.full(n, "XXX", dtype=object)
    out["channel"] = np.full(n, "UNKNOWN", dtype=object)
    out["product_type"] = raw["ProductCD"].where(raw["ProductCD"].notna(), None).to_numpy(dtype=object) if "ProductCD" in raw else np.full(n, None, dtype=object)

    card_cols = [c for c in ["card1"] + CARD_ATTR_COLS if c in raw.columns]
    card_key = raw[card_cols].astype(object).apply(lambda col: col.map(_num_str)).fillna("").astype(str).agg("|".join, axis=1)
    out["card_token"] = np.array([tokenizer.token("card", k) for k in card_key], dtype=object)
    for c in CARD_ATTR_COLS:
        if c in raw.columns:
            col = raw[c]
            out[f"ca_{c}"] = col.where(col.notna(), None).to_numpy(dtype=object) if col.dtype == object else col.to_numpy(dtype="float64")

    a1 = raw["addr1"].map(_num_str) if "addr1" in raw else pd.Series([None] * n)
    a2 = raw["addr2"].map(_num_str) if "addr2" in raw else pd.Series([None] * n)
    out["billing_region"] = np.array([None if x is None else f"{x}:{y or ''}" for x, y in zip(a1, a2)], dtype=object)
    out["distance"] = raw["dist1"].to_numpy(dtype="float64") if "dist1" in raw else np.full(n, np.nan)
    pe = raw.get("P_emaildomain")
    out["email_domain"] = pe.where(pe.notna(), None).to_numpy(dtype=object) if pe is not None else np.full(n, None, dtype=object)
    di = raw.get("DeviceInfo")
    out["device_token"] = np.array([tokenizer.token("device", v) if isinstance(v, str) else None for v in di], dtype=object) if di is not None else np.full(n, None, dtype=object)
    dtp = raw.get("DeviceType")
    out["device_type"] = dtp.where(dtp.notna(), None).to_numpy(dtype=object) if dtp is not None else np.full(n, None, dtype=object)

    ext_cols = [c for c in raw.columns if re.match(r"^(C\d+|D\d+|M\d|V\d+|id_\d\d|dist2|R_emaildomain)$", c)]
    for c in ext_cols:
        col = raw[c]
        if col.dtype == object:
            out[f"x_{c}"] = col.where(col.notna(), None).to_numpy(dtype=object)
        else:
            out[f"x_{c}"] = col.to_numpy()
    df = pd.DataFrame(out)
    if "isFraud" in raw.columns:
        df["is_fraud"] = raw["isFraud"].astype("int8").to_numpy()
    return df


CANONICAL_TOP = ["source_system", "transaction_id", "amount", "currency", "channel", "product_type", "card_token",
                 "billing_region", "distance", "email_domain", "device_token", "device_type"]


def _clean(v):
    if v is None:
        return None
    if isinstance(v, (float, np.floating)):
        return None if np.isnan(v) else float(v)
    if isinstance(v, (np.integer,)):
        return int(v)
    return v


def flat_to_event(row: dict) -> dict:
    """Canonical flat row -> canonical event JSON (for replay through POST /decisions)."""
    ev = {k: _clean(row.get(k)) for k in CANONICAL_TOP}
    ev["event_ts"] = datetime.fromtimestamp(float(row["event_ts"]), tz=timezone.utc).isoformat()
    ca = {k[3:]: _clean(v) for k, v in row.items() if k.startswith("ca_")}
    ca = {k: v for k, v in ca.items() if v is not None}
    ext = {k[2:]: _clean(v) for k, v in row.items() if k.startswith("x_")}
    ext = {k: v for k, v in ext.items() if v is not None}
    ev = {k: v for k, v in ev.items() if v is not None}
    if ca:
        ev["card_attrs"] = ca
    if ext:
        ev["ext"] = ext
    return ev


def load_canonical(transaction_path: str, identity_path: Optional[str], tokenizer: Tokenizer,
                   nrows: Optional[int] = None, reference: datetime = DEFAULT_REFERENCE) -> tuple[pd.DataFrame, list[dict], int]:
    raw = read_ieee(transaction_path, identity_path, nrows=nrows)
    total = len(raw)
    ok, rejected = validate_raw(raw)
    return to_canonical(ok, tokenizer, reference), rejected, total
