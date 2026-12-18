"""Feature definitions, defined once and used by training, batch scoring and the decision API.

Three layers:
1. Velocity windows over time-bucketed aggregates (P1-FS-1). Keys: card, card+region, uid
   (card+region+email). 1h window = 60 one-minute buckets, 6h / 24h = 15-minute buckets.
   A window for an event sums the buckets b with  floor(ts/g)*g - span + g <= b <= floor(ts/g)*g
   over events ingested BEFORE the current one (the current event is excluded).
   `windows_from_buckets` is the semantic definition; the online store (Postgres) feeds it
   bucket rows. Offline, `offline_velocity` reproduces it exactly: a vectorised path when
   ingestion order is time-ordered per key, and an exact in-memory bucket store otherwise.
2. Card profile (P1-FS-3, light): prior count, first/last seen, amount histogram (median),
   last 20 devices / email domains, last billing region. `profile_features` + `profile_update`
   operate on a JSON-serialisable state, identical online (entity_profiles.state) and offline.
3. `FeatureEncoder`: canonical flat columns + (1)+(2) -> model matrix. Vocabularies are fit on
   the TRAIN split only and stored in the model metadata. One code path for 1 row or 1M rows.

No wall-clock time is used anywhere: only event_ts and ingestion order.
"""
from __future__ import annotations

import math
from typing import Iterable, Mapping, Optional

import numpy as np
import pandas as pd

WINDOWS = (("1h", 60, 3600), ("6h", 900, 21600), ("24h", 900, 86400))
GRANULARITIES = (60, 900)
KEY_TYPES = ("card", "card_region", "uid")
MAX_SPAN = {g: max(s for _, gg, s in WINDOWS if gg == g) for g in GRANULARITIES}

VELOCITY_FEATURES = [f"{k}_{m}_{w}" for k in KEY_TYPES for w, _, _ in WINDOWS for m in ("cnt", "amt")]
PROFILE_FEATURES = ["card_prior_n", "card_secs_since_first", "card_secs_since_last", "card_amt_median",
                    "card_amt_to_median", "card_new_device", "card_new_email", "card_region_changed"]
STATE_FEATURES = VELOCITY_FEATURES + PROFILE_FEATURES
PROFILE_SET_MAX = 20
HIST_BINS = 32


# ----------------------------------------------------------------------------- keys

def entity_keys(card_token, billing_region, email_domain) -> dict[str, Optional[str]]:
    def ok(x):
        return x is not None and not (isinstance(x, float) and math.isnan(x)) and x != ""
    keys = {"card": card_token if ok(card_token) else None, "card_region": None, "uid": None}
    if keys["card"] and ok(billing_region):
        keys["card_region"] = f"{card_token}|{billing_region}"
        if ok(email_domain):
            keys["uid"] = f"{card_token}|{billing_region}|{email_domain}"
    return keys


def bucket_start(ts: float, gran: int) -> int:
    return int(math.floor(ts / gran)) * gran


def window_lo(ts: float, gran: int, span: int) -> tuple[int, int]:
    cur = bucket_start(ts, gran)
    return cur - span + gran, cur


# ----------------------------------------------------------------------------- velocity (semantic definition)

def windows_from_buckets(buckets: Mapping[str, Iterable[tuple]], ts: float, keys: Mapping[str, Optional[str]]) -> dict[str, float]:
    """buckets[key_type] = iterable of (granularity, bucket_start, count, amount_sum) for that
    key, read BEFORE the current event is applied. Missing key -> NaN features."""
    out: dict[str, float] = {}
    for kt in KEY_TYPES:
        rows = list(buckets.get(kt, ())) if keys.get(kt) else None
        for w, g, span in WINDOWS:
            if rows is None:
                out[f"{kt}_cnt_{w}"] = np.nan
                out[f"{kt}_amt_{w}"] = np.nan
                continue
            lo, cur = window_lo(ts, g, span)
            c = 0
            s = 0.0
            for gg, b, cnt, amt in rows:
                if gg == g and lo <= b <= cur:
                    c += cnt
                    s += amt
            out[f"{kt}_cnt_{w}"] = float(c)
            out[f"{kt}_amt_{w}"] = float(s)
    return out


def bucket_updates(ts: float, amount: float, keys: Mapping[str, Optional[str]]) -> list[tuple]:
    """(key_type, key, granularity, bucket_start, 1, amount) rows to add for one event."""
    out = []
    for kt in KEY_TYPES:
        k = keys.get(kt)
        if k:
            for g in GRANULARITIES:
                out.append((kt, k, g, bucket_start(ts, g), 1, float(amount)))
    return out


def read_bounds(ts: float) -> dict[int, tuple[int, int]]:
    """Per granularity, the [lo, cur] bucket_start range an online read must fetch."""
    return {g: window_lo(ts, g, MAX_SPAN[g]) for g in GRANULARITIES}


# ----------------------------------------------------------------------------- velocity (offline)

def _keys_arrays(df: pd.DataFrame) -> dict[str, np.ndarray]:
    card = df["card_token"].to_numpy(dtype=object)
    region = df["billing_region"].to_numpy(dtype=object) if "billing_region" in df else np.full(len(df), None, dtype=object)
    email = df["email_domain"].to_numpy(dtype=object) if "email_domain" in df else np.full(len(df), None, dtype=object)
    out = {k: np.empty(len(df), dtype=object) for k in KEY_TYPES}
    for i, (c, r, e) in enumerate(zip(card, region, email)):
        ks = entity_keys(c, r, e)
        out["card"][i] = ks["card"]
        out["card_region"][i] = ks["card_region"]
        out["uid"][i] = ks["uid"]
    return out


def _vectorised_window(keys: np.ndarray, ts: np.ndarray, amt: np.ndarray, gran: int, span: int):
    n = len(keys)
    cnt = np.full(n, np.nan)
    tot = np.full(n, np.nan)
    valid = np.array([k is not None for k in keys], dtype=bool)
    idx = np.flatnonzero(valid)
    if len(idx) == 0:
        return cnt, tot, True
    codes, _ = pd.factorize(keys[idx])
    b = (np.floor(ts[idx] / gran) * gran).astype(np.int64)
    order = np.lexsort((np.arange(len(idx)), codes))
    c_s, b_s, a_s = codes[order], b[order], amt[idx][order]
    # ingestion order must be time-ordered within each key for the fast path
    same = c_s[1:] == c_s[:-1]
    if np.any(same & (b_s[1:] < b_s[:-1])):
        return cnt, tot, False
    bmin = b_s.min()
    big = np.int64(b_s.max() - bmin + 2 * span + 1)
    comp = c_s.astype(np.int64) * big + (b_s - bmin)
    lo_comp = c_s.astype(np.int64) * big + (b_s - span + gran - bmin)
    start = np.searchsorted(comp, lo_comp, side="left")
    pos = np.arange(len(idx))
    gstart = np.searchsorted(c_s, c_s, side="left")
    start = np.maximum(start, gstart)
    cs = np.concatenate([[0.0], np.cumsum(a_s)])
    c_val = (pos - start).astype(float)
    s_val = cs[pos] - cs[start]
    out_c = np.empty(len(idx))
    out_s = np.empty(len(idx))
    out_c[order] = c_val
    out_s[order] = s_val
    cnt[idx] = out_c
    tot[idx] = out_s
    return cnt, tot, True


def offline_velocity_exact(df: pd.DataFrame) -> pd.DataFrame:
    """Reference implementation: an in-memory bucket store fed in ingestion order, read with
    the same `windows_from_buckets` as the online path. O(n * buckets); used for out-of-order data."""
    store: dict[tuple, list] = {}
    keys_arr = _keys_arrays(df)
    ts = df["event_ts"].to_numpy(dtype=float)
    amt = df["amount"].to_numpy(dtype=float)
    rows = []
    for i in range(len(df)):
        keys = {kt: keys_arr[kt][i] for kt in KEY_TYPES}
        buckets = {}
        for kt, k in keys.items():
            if not k:
                continue
            lst = []
            for g, (lo, cur) in read_bounds(ts[i]).items():
                for b in range(lo, cur + 1, g):
                    v = store.get((kt, k, g, b))
                    if v:
                        lst.append((g, b, v[0], v[1]))
            buckets[kt] = lst
        rows.append(windows_from_buckets(buckets, ts[i], keys))
        for kt, k, g, b, c, a in bucket_updates(ts[i], amt[i], keys):
            v = store.setdefault((kt, k, g, b), [0, 0.0])
            v[0] += c
            v[1] += a
    return pd.DataFrame(rows, columns=VELOCITY_FEATURES, index=df.index)


def offline_velocity(df: pd.DataFrame) -> pd.DataFrame:
    """Velocity features for every row of df, df being in ingestion order."""
    keys_arr = _keys_arrays(df)
    ts = df["event_ts"].to_numpy(dtype=float)
    amt = df["amount"].to_numpy(dtype=float)
    out = {}
    for kt in KEY_TYPES:
        for w, g, span in WINDOWS:
            c, s, ok = _vectorised_window(keys_arr[kt], ts, amt, g, span)
            if not ok:
                return offline_velocity_exact(df)
            out[f"{kt}_cnt_{w}"] = c
            out[f"{kt}_amt_{w}"] = s
    return pd.DataFrame(out, index=df.index)[VELOCITY_FEATURES]


def aggregate_buckets(df: pd.DataFrame) -> pd.DataFrame:
    """Bulk bucket state after applying every row of df (used to seed the online store)."""
    keys_arr = _keys_arrays(df)
    ts = df["event_ts"].to_numpy(dtype=float)
    amt = df["amount"].to_numpy(dtype=float)
    parts = []
    for kt in KEY_TYPES:
        k = keys_arr[kt]
        valid = np.array([x is not None for x in k], dtype=bool)
        for g in GRANULARITIES:
            b = (np.floor(ts[valid] / g) * g).astype(np.int64)
            parts.append(pd.DataFrame({"key_type": kt, "key": k[valid], "granularity": g, "bucket_start": b, "amount": amt[valid]}))
    allp = pd.concat(parts, ignore_index=True)
    agg = allp.groupby(["key_type", "key", "granularity", "bucket_start"], sort=False).agg(count=("amount", "size"), amount_sum=("amount", "sum")).reset_index()
    return agg


# ----------------------------------------------------------------------------- profile

def _hist_bin(amount: float) -> int:
    return int(min(HIST_BINS - 1, max(0, math.floor(math.log2(max(amount, 0.0) + 1.0) * 2))))


def _hist_median(hist: list[int], n: int) -> float:
    half = n / 2.0
    acc = 0
    for i, c in enumerate(hist):
        acc += c
        if acc >= half:
            lo = 2 ** (i / 2) - 1
            hi = 2 ** ((i + 1) / 2) - 1
            return (lo + hi) / 2.0
    return float("nan")


def _present(x) -> bool:
    return x is not None and not (isinstance(x, float) and math.isnan(x)) and x != ""


def profile_features(state: Optional[dict], ts: float, amount: float, device_token, email_domain, billing_region) -> dict[str, float]:
    nan = float("nan")
    if not state or state.get("n", 0) == 0:
        return {"card_prior_n": 0.0, "card_secs_since_first": nan, "card_secs_since_last": nan,
                "card_amt_median": nan, "card_amt_to_median": nan, "card_new_device": nan,
                "card_new_email": nan, "card_region_changed": nan}
    n = state["n"]
    med = _hist_median(state["hist"], n)
    return {
        "card_prior_n": float(n),
        "card_secs_since_first": float(ts - state["first_ts"]),
        "card_secs_since_last": float(ts - state["last_ts"]),
        "card_amt_median": med,
        "card_amt_to_median": float(amount / med) if med > 0 else nan,
        "card_new_device": (0.0 if device_token in state["devices"] else 1.0) if _present(device_token) else nan,
        "card_new_email": (0.0 if email_domain in state["emails"] else 1.0) if _present(email_domain) else nan,
        "card_region_changed": (1.0 if billing_region != state["last_region"] else 0.0)
        if (_present(billing_region) and state.get("last_region") is not None) else nan,
    }


def _push_lru(lst: list, v, cap: int) -> list:
    if not _present(v):
        return lst
    if v in lst:
        lst = [x for x in lst if x != v]
    lst = lst + [v]
    return lst[-cap:]


def profile_update(state: Optional[dict], ts: float, amount: float, device_token, email_domain, billing_region) -> dict:
    if not state or state.get("n", 0) == 0:
        state = {"n": 0, "first_ts": ts, "last_ts": ts, "hist": [0] * HIST_BINS, "devices": [], "emails": [], "last_region": None}
    else:
        state = {**state, "hist": list(state["hist"])}
    state["n"] += 1
    state["first_ts"] = min(state["first_ts"], ts)
    state["last_ts"] = ts
    state["hist"][_hist_bin(amount)] += 1
    state["devices"] = _push_lru(list(state["devices"]), device_token, PROFILE_SET_MAX)
    state["emails"] = _push_lru(list(state["emails"]), email_domain, PROFILE_SET_MAX)
    if _present(billing_region):
        state["last_region"] = billing_region
    return state


def offline_profile(df: pd.DataFrame, return_states: bool = False):
    states: dict[str, dict] = {}
    cols = [df[c].to_numpy(dtype=object) if c in df else np.full(len(df), None, dtype=object)
            for c in ("card_token", "device_token", "email_domain", "billing_region")]
    ts = df["event_ts"].to_numpy(dtype=float)
    amt = df["amount"].to_numpy(dtype=float)
    rows = []
    for i in range(len(df)):
        card, dev, em, reg = cols[0][i], cols[1][i], cols[2][i], cols[3][i]
        st = states.get(card)
        rows.append(profile_features(st, ts[i], amt[i], dev, em, reg))
        states[card] = profile_update(st, ts[i], amt[i], dev, em, reg)
    feats = pd.DataFrame(rows, columns=PROFILE_FEATURES, index=df.index)
    return (feats, states) if return_states else feats


def offline_state_features(df: pd.DataFrame) -> pd.DataFrame:
    """All stateful (velocity + profile) features for df in ingestion order."""
    return pd.concat([offline_velocity(df), offline_profile(df)], axis=1)[STATE_FEATURES]


# ----------------------------------------------------------------------------- encoder

BASE_NUM = ["amount", "log_amount", "cents", "hour", "distance", "ca_card2", "ca_card3", "ca_card5"] + STATE_FEATURES
BASE_CAT = ["product_type", "channel", "ca_card4", "ca_card6", "billing_region", "email_domain", "device_type", "device_token"]
DERIVED = {"log_amount", "cents", "hour"}
VOCAB_MIN_COUNT = 20
VOCAB_MAX = 250


def _f(x) -> float:
    if x is None:
        return np.nan
    if isinstance(x, (bool, np.bool_)):
        return float(x)
    if isinstance(x, (int, float, np.integer, np.floating)):
        return float(x)
    try:
        return float(x)
    except (TypeError, ValueError):
        return np.nan


def to_float_array(arr) -> np.ndarray:
    a = np.asarray(arr)
    if a.dtype.kind in "fiub":
        return a.astype(np.float64)
    return np.array([_f(x) for x in a], dtype=np.float64)


def cat_key(x) -> Optional[str]:
    if x is None:
        return None
    if isinstance(x, (float, np.floating)):
        if math.isnan(x):
            return None
        return str(int(x)) if float(x).is_integer() else repr(float(x))
    if isinstance(x, (bool, np.bool_)):
        return "T" if x else "F"
    if isinstance(x, (int, np.integer)):
        return str(int(x))
    return str(x)


def _derived(name: str, cols: Mapping, n: int) -> np.ndarray:
    amount = to_float_array(cols["amount"])
    if name == "log_amount":
        return np.log1p(np.maximum(amount, 0))
    if name == "cents":
        return np.round(amount - np.floor(amount), 3)
    if name == "hour":
        ts = to_float_array(cols["event_ts"])
        return np.floor(np.mod(ts, 86400) / 3600)  # UTC hour of the relative timeline (time_basis=relative)
    raise KeyError(name)


class FeatureEncoder:
    """Model-input transform. specs: list of {name, kind: num|cat, vocab?}."""

    def __init__(self, specs: list[dict]):
        self.specs = specs
        self.names = [s["name"] for s in specs]
        self.cat_idx = [i for i, s in enumerate(specs) if s["kind"] == "cat"]
        self._vocab = [s.get("vocab") for s in specs]

    @classmethod
    def fit(cls, train: pd.DataFrame, variant: str) -> "FeatureEncoder":
        specs = [{"name": c, "kind": "num"} for c in BASE_NUM]
        cats = list(BASE_CAT)
        if variant == "full":
            for c in sorted(c for c in train.columns if c.startswith("x_")):
                if train[c].dtype == object:
                    cats.append(c)
                else:
                    specs.append({"name": c, "kind": "num"})
        elif variant != "canonical":
            raise ValueError(variant)
        for c in cats:
            col = train[c] if c in train else pd.Series([], dtype=object)
            keys = pd.Series([cat_key(x) for x in col.to_numpy(dtype=object)], dtype=object).dropna()
            vc = keys.value_counts()
            vc = vc[vc >= VOCAB_MIN_COUNT].head(VOCAB_MAX)
            vocab = {k: i for i, k in enumerate(sorted(vc.index))}
            specs.append({"name": c, "kind": "cat", "vocab": vocab})
        return cls(specs)

    def to_json(self) -> list[dict]:
        return self.specs

    def transform(self, cols: Mapping[str, object], n: int) -> np.ndarray:
        """cols: column name -> array of length n (pandas columns offline, 1-element arrays online).
        Missing columns are NaN."""
        X = np.empty((n, len(self.specs)), dtype=np.float64)
        for j, s in enumerate(self.specs):
            name = s["name"]
            if s["kind"] == "num":
                if name in DERIVED:
                    X[:, j] = _derived(name, cols, n)
                elif name in cols:
                    X[:, j] = to_float_array(cols[name])
                else:
                    X[:, j] = np.nan
            else:
                vocab = self._vocab[j]
                if name in cols:
                    X[:, j] = [vocab.get(cat_key(x), np.nan) for x in np.asarray(cols[name], dtype=object)]
                else:
                    X[:, j] = np.nan
        return X


def columns_from_df(df: pd.DataFrame, state_feats: pd.DataFrame) -> dict:
    cols = {c: df[c].to_numpy() for c in df.columns}
    for c in state_feats.columns:
        cols[c] = state_feats[c].to_numpy(dtype=float)
    return cols


def columns_from_event(flat: dict, state_feats: Mapping[str, float]) -> dict:
    cols = {k: np.array([v], dtype=object) for k, v in flat.items()}
    for k, v in state_feats.items():
        cols[k] = np.array([v], dtype=np.float64)
    return cols
