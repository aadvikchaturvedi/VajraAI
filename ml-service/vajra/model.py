"""Model bundle: LightGBM native text model + JSON metadata (encoder specs, calibrator,
thresholds). sha256 verified at load. No pickle/joblib anywhere (CORE C2)."""
from __future__ import annotations

import hashlib
import json
import math
import os
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Optional

import lightgbm as lgb
import numpy as np

from .config import load_yaml
from .features import FeatureEncoder

RISK_LEVELS = ["LOW", "MEDIUM", "HIGH", "CRITICAL"]


class ModelIntegrityError(RuntimeError):
    pass


def sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


class ReasonCatalogue:
    def __init__(self, cfg: dict, sha: str = "inline"):
        self.version = f"{cfg['version']}@{sha}"
        self.codes = cfg["codes"]
        self._prefixes = sorted(((p, code) for code, c in self.codes.items() for p in c.get("features", [])),
                                key=lambda t: -len(t[0]))

    @classmethod
    def load(cls) -> "ReasonCatalogue":
        cfg, sha = load_yaml("reason_codes.yaml")
        return cls(cfg, sha)

    def code_for_feature(self, name: str) -> str:
        for p, code in self._prefixes:
            if name == p or name.startswith(p):
                return code
        return "VENDOR_SIGNALS" if name.startswith("x_") else "AMOUNT_PATTERN"

    def customer_text(self, code: str) -> str:
        return self.codes[code]["customer"]

    def internal_text(self, code: str) -> str:
        return self.codes[code]["internal"]


class ModelBundle:
    def __init__(self, model_text: str, metadata: dict, expected_sha256: Optional[str] = None):
        actual = sha256_text(model_text)
        if metadata.get("model_sha256") != actual or (expected_sha256 is not None and expected_sha256 != actual):
            raise ModelIntegrityError("model sha256 mismatch")
        self.model_text = model_text
        self.meta = metadata
        self.version = metadata["version"]
        self._load(model_text)
        self.encoder = FeatureEncoder(metadata["features"])
        if self.booster.num_feature() != len(self.encoder.names):
            raise ModelIntegrityError("feature count mismatch between model and metadata")
        cal = metadata["calibrator"]
        self._a, self._b = float(cal["a"]), float(cal["b"])
        self.thresholds = metadata["thresholds"]

    # --- persistence
    @classmethod
    def from_dir(cls, d: str | Path) -> "ModelBundle":
        d = Path(d)
        return cls((d / "model.txt").read_text(), json.loads((d / "metadata.json").read_text()))

    @staticmethod
    def write_dir(d: str | Path, model_text: str, metadata: dict, evaluation: dict) -> None:
        d = Path(d)
        d.mkdir(parents=True, exist_ok=True)
        (d / "model.txt").write_text(model_text)
        (d / "metadata.json").write_text(json.dumps(metadata, indent=1, sort_keys=True, default=_json_default))
        (d / "evaluation.json").write_text(json.dumps(evaluation, indent=1, sort_keys=True, default=_json_default))

    # --- scoring
    def _load(self, model_text: str) -> None:
        """A LightGBM Booster is not safe for concurrent predict calls (any mix of raw_score and
        pred_contrib aborts the process with heap corruption under the decision threadpool). Each
        call borrows a Booster no other thread is using; the pool grows lazily to
        VAJRA_PREDICT_POOL (default 4), so a single-threaded caller only ever holds one."""
        self.booster = lgb.Booster(model_str=model_text)
        self._text_for_pool = model_text
        self._idle = [self.booster]
        self._created = 1
        self._pool_max = max(1, int(os.environ.get("VAJRA_PREDICT_POOL", "4")))
        self._pool_cv = threading.Condition()

    @contextmanager
    def _borrow(self):
        b = None
        with self._pool_cv:
            while not self._idle and self._created >= self._pool_max:
                self._pool_cv.wait()
            if self._idle:
                b = self._idle.pop()
            else:
                self._created += 1
        if b is None:
            try:
                b = lgb.Booster(model_str=self._text_for_pool)
            except BaseException:
                with self._pool_cv:
                    self._created -= 1
                    self._pool_cv.notify()
                raise
        try:
            yield b
        finally:
            with self._pool_cv:
                self._idle.append(b)
                self._pool_cv.notify()

    def margin(self, X: np.ndarray, num_threads: int = 1) -> np.ndarray:
        with self._borrow() as b:
            return b.predict(X, raw_score=True, num_threads=num_threads)

    def calibrate(self, margin: np.ndarray) -> np.ndarray:
        z = np.clip(self._a * np.asarray(margin, dtype=np.float64) + self._b, -35, 35)
        return 1.0 / (1.0 + np.exp(-z))

    def score(self, X: np.ndarray, num_threads: int = 1) -> np.ndarray:
        return self.calibrate(self.margin(X, num_threads))

    def risk_level(self, score: float) -> str:
        t = self.thresholds
        if score >= t["block"]:
            return "CRITICAL"
        if score >= t["review"]:
            return "HIGH"
        if score >= t["step_up"]:
            return "MEDIUM"
        return "LOW"

    def risk_levels(self, scores: np.ndarray) -> np.ndarray:
        t = self.thresholds
        out = np.full(len(scores), "LOW", dtype=object)
        out[scores >= t["step_up"]] = "MEDIUM"
        out[scores >= t["review"]] = "HIGH"
        out[scores >= t["block"]] = "CRITICAL"
        return out

    def contributions(self, X: np.ndarray, num_threads: int = 1) -> np.ndarray:
        """TreeSHAP (LightGBM pred_contrib), log-odds; last column is the base value."""
        with self._borrow() as b:
            return b.predict(X, pred_contrib=True, num_threads=num_threads)

    def top_reasons(self, contrib_row: np.ndarray, catalogue: ReasonCatalogue, k: int = 10) -> list[dict]:
        names = self.encoder.names
        vals = contrib_row[:-1]
        order = np.argsort(-vals)[:k]
        return [{"feature": names[i], "contribution": round(float(vals[i]), 6), "code": catalogue.code_for_feature(names[i])}
                for i in order if vals[i] > 0]


def reason_codes_from(contribs: list[dict], rule_results: list[dict], policy_codes: list[str], max_codes: int = 4) -> list[str]:
    codes: list[str] = []
    for c in policy_codes:
        if c not in codes:
            codes.append(c)
    for r in rule_results:
        if r["mode"] == "ACTIVE" and r["result"] == "HIT" and r["reason_code"] not in codes:
            codes.append(r["reason_code"])
    for c in contribs:
        if c["code"] not in codes:
            codes.append(c["code"])
    return codes[:max_codes]


def _json_default(o):
    if isinstance(o, (np.integer,)):
        return int(o)
    if isinstance(o, (np.floating,)):
        f = float(o)
        return None if math.isnan(f) else f
    if isinstance(o, np.ndarray):
        return o.tolist()
    raise TypeError(type(o))
