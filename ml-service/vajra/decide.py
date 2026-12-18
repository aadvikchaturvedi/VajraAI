"""Decision pipeline (CORE C4): lists -> idempotency claim -> per-card lock -> features ->
model + explanation -> rules -> policy -> persist (decision + feature state + alert) in ONE
transaction.

ARCH R3-06: idempotency, lists, rules and persistence are never skipped. Only the model and the
explanation can be skipped (deadline, missing/failed model); the response then carries
degraded=true and degraded_reason, and explanation_status says NOT_COMPUTED.
ARCH R3-07: the claim is INSERT ... ON CONFLICT DO NOTHING inside the decision transaction.
A concurrent duplicate blocks on the uncommitted unique row and then gets the stored decision
(or 409 IN_PROGRESS once its lock_timeout, derived from the remaining budget, expires).
"""
from __future__ import annotations

import hashlib
import json
import logging
import math
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Callable, Optional

import psycopg
from psycopg.types.json import Jsonb

from .features import columns_from_event, entity_keys
from .model import ModelBundle, ReasonCatalogue, reason_codes_from
from .online import apply_event, lock_entity, read_state
from .policy import Policy
from .rules import RuleSet
from .schema import CanonicalEvent, event_to_flat

log = logging.getLogger("vajra.decide")


def request_hash(ev: CanonicalEvent) -> str:
    body = json.dumps(ev.model_dump(mode="json"), sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(body.encode()).hexdigest()


def _clean_num(v):
    if v is None:
        return None
    f = float(v)
    return None if math.isnan(f) else f


@dataclass
class ListCache:
    entries: dict = field(default_factory=dict)  # (entity_type, value) -> list of entries

    def refresh(self, conn: psycopg.Connection) -> None:
        rows = conn.execute("SELECT id, list_type, entity_type, entity_value, reason, expires_at FROM entity_lists WHERE active").fetchall()
        e: dict = {}
        for i, lt, et, val, reason, exp in rows:
            e.setdefault((et, val), []).append({"id": i, "list_type": lt, "entity_type": et, "reason": reason, "expires_at": exp})
        self.entries = e

    def check(self, flat: dict, keys: dict, now: datetime) -> Optional[dict]:
        cand = [("card", keys.get("card")), ("uid", keys.get("uid")), ("email_domain", flat.get("email_domain")), ("device", flat.get("device_token"))]
        hits = []
        for et, v in cand:
            if not v:
                continue
            for ent in self.entries.get((et, v), []):
                if ent["expires_at"] is None or ent["expires_at"] > now:
                    hits.append(ent)
        if not hits:
            return None
        hits.sort(key=lambda h: 0 if h["list_type"] == "BLOCK" else 1)  # BLOCK wins over ALLOW
        h = hits[0]
        return {"list_type": h["list_type"], "entity_type": h["entity_type"], "entry_id": h["id"], "reason": h["reason"]}


class ModelHolder:
    def __init__(self):
        self.model_id: Optional[int] = None
        self.sha: Optional[str] = None
        self.bundle: Optional[ModelBundle] = None
        self.error: Optional[str] = None

    def refresh(self, conn: psycopg.Connection) -> None:
        row = conn.execute("SELECT id, model_sha256 FROM models WHERE is_champion").fetchone()
        if not row:
            self.model_id, self.sha, self.bundle, self.error = None, None, None, "no champion model"
            return
        if row[0] == self.model_id and row[1] == self.sha and self.bundle is not None:
            return
        full = conn.execute("SELECT model_text, metadata, model_sha256 FROM models WHERE id = %s", (row[0],)).fetchone()
        try:
            self.bundle = ModelBundle(full[0], full[1], expected_sha256=full[2])
            self.model_id, self.sha, self.error = row[0], row[1], None
            log.info(json.dumps({"event": "model_loaded", "model_version": self.bundle.version}))
        except Exception as e:  # integrity failure: serve degraded, never a tampered model
            self.bundle, self.model_id, self.sha, self.error = None, row[0], row[1], f"model load failed: {type(e).__name__}"
            log.error(json.dumps({"event": "model_load_failed", "model_id": row[0], "error": type(e).__name__}))


class DecisionEngine:
    def __init__(self, pool, ruleset: Optional[RuleSet] = None, policy: Optional[Policy] = None,
                 catalogue: Optional[ReasonCatalogue] = None, budget_ms: float = 50.0,
                 model_min_ms: float = 10.0, explain_min_ms: float = 5.0):
        self.pool = pool
        self.ruleset = ruleset or RuleSet.load()
        self.policy = policy or Policy.load()
        self.catalogue = catalogue or ReasonCatalogue.load()
        self.lists = ListCache()
        self.model = ModelHolder()
        self.budget_ms = budget_ms
        self.model_min_ms = model_min_ms
        self.explain_min_ms = explain_min_ms
        self.claim_wait_ms = 1000  # a concurrent duplicate waits this long for the first to commit (R3-07)
        self.fault_hook: Optional[Callable[[str], None]] = None  # tests: raise inside a named stage
        self._lock = threading.Lock()

    def refresh(self) -> None:
        with self.pool.connection() as conn:
            self.lists.refresh(conn)
            self.model.refresh(conn)

    def _fault(self, stage: str) -> None:
        if self.fault_hook:
            self.fault_hook(stage)

    # ------------------------------------------------------------------ main entry
    def decide(self, ev: CanonicalEvent, client_id: Optional[int], deadline_ms: Optional[float] = None) -> tuple[int, dict, dict]:
        """Returns (http_status, body, meta). meta has stage timings and replay flag."""
        t0 = time.perf_counter()
        budget = min(self.budget_ms, deadline_ms) if deadline_ms else self.budget_ms
        remaining = lambda: budget - (time.perf_counter() - t0) * 1000.0
        timings: dict[str, float] = {}

        def mark(stage, ts):
            timings[stage] = round((time.perf_counter() - ts) * 1000.0, 3)

        flat = event_to_flat(ev.model_dump())
        rhash = request_hash(ev)
        keys = entity_keys(flat.get("card_token"), flat.get("billing_region"), flat.get("email_domain"))
        s = time.perf_counter()
        list_hit = self.lists.check(flat, keys, datetime.now(timezone.utc))
        mark("lists", s)
        bundle = self.model.bundle
        try:
            with self.pool.connection(timeout=max(1.0, budget / 1000.0 * 4)) as conn:
                with conn.transaction():
                    s = time.perf_counter()
                    lt = max(self.claim_wait_ms, int(remaining()))
                    conn.execute("SELECT set_config('lock_timeout', %s, true)", (f"{lt}ms",))
                    try:
                        row = conn.execute(
                            "INSERT INTO decisions (source_system, transaction_id, request_hash, api_client_id) VALUES (%s, %s, %s, %s) "
                            "ON CONFLICT (source_system, transaction_id) DO NOTHING RETURNING id",
                            (ev.source_system, ev.transaction_id, rhash, client_id)).fetchone()
                    except psycopg.errors.LockNotAvailable:
                        raise _InProgress() from None
                    mark("claim", s)
                    if row is None:
                        prev = conn.execute("SELECT request_hash, response FROM decisions WHERE source_system = %s AND transaction_id = %s",
                                            (ev.source_system, ev.transaction_id)).fetchone()
                        if prev[0] != rhash:
                            return 409, _err("IDEMPOTENCY_CONFLICT", "transaction_id reused with a different payload"), {"timings": timings}
                        if prev[1] is None:
                            return 409, _err("IN_PROGRESS", "a decision for this transaction is in progress"), {"timings": timings}
                        return 200, prev[1], {"timings": timings, "replayed": True}
                    decision_id = row[0]
                    conn.execute("SELECT set_config('lock_timeout', '2000ms', true)")
                    s = time.perf_counter()
                    lock_entity(conn, keys["card"])
                    mark("entity_lock", s)

                    # features (savepoint so a read failure does not abort the decision)
                    feats, prof, features_ok = None, None, True
                    s = time.perf_counter()
                    try:
                        with conn.transaction():
                            self._fault("features")
                            feats, _, prof = read_state(conn, flat)
                    except Exception as e:
                        features_ok = False
                        log.warning(json.dumps({"event": "features_unavailable", "error": type(e).__name__}))
                    mark("features", s)

                    result = self._score_and_decide(ev, flat, feats, features_ok, list_hit, bundle, remaining, timings)

                    s = time.perf_counter()
                    resp = {
                        "decision_id": str(decision_id), "source_system": ev.source_system, "transaction_id": ev.transaction_id,
                        **result["response"], "persisted": True,
                    }
                    conn.execute(
                        """UPDATE decisions SET event_ts = %s, amount = %s, currency = %s, channel = %s, product_type = %s,
                           card_token = %s, uid = %s, email_domain = %s, device_type = %s, score = %s, risk_level = %s,
                           decision = %s, reason_codes = %s, customer_reason_code = %s, contributions = %s, rule_hits = %s,
                           list_hit = %s, features = %s, model_version = %s, ruleset_version = %s, policy_version = %s,
                           degraded = %s, degraded_reason = %s, explanation_status = %s, response = %s WHERE id = %s""",
                        (ev.event_ts, ev.amount, ev.currency, ev.channel, ev.product_type, ev.card_token, keys["uid"],
                         ev.email_domain, ev.device_type, resp["score"], resp["risk_level"], resp["decision"],
                         Jsonb(resp["reason_codes"]), resp["customer_reason_code"], Jsonb(result["contributions"]),
                         Jsonb(result["rule_hits"]), Jsonb(list_hit, dumps=_dumps) if list_hit else None,
                         Jsonb({k: _clean_num(v) for k, v in (feats or {}).items()}) if feats else None,
                         resp["model_version"], resp["ruleset_version"], resp["policy_version"], resp["degraded"],
                         resp["degraded_reason"], resp["explanation_status"], Jsonb(resp), decision_id))
                    if features_ok:
                        apply_event(conn, flat, keys, prof)
                    if resp["decision"] in self.policy.alert_on:
                        conn.execute(
                            "INSERT INTO alerts (decision_id, transaction_id, card_token, amount, score, risk_level, decision, reason_codes) "
                            "VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
                            (decision_id, ev.transaction_id, ev.card_token, ev.amount, resp["score"], resp["risk_level"],
                             resp["decision"], Jsonb(resp["reason_codes"])))
                    self._fault("commit")
                    mark("persist", s)
            timings["total"] = round((time.perf_counter() - t0) * 1000.0, 3)
            return 200, resp, {"timings": timings}
        except _InProgress:
            return 409, _err("IN_PROGRESS", "a decision for this transaction is in progress"), {"timings": timings}
        except (psycopg.OperationalError, psycopg.errors.QueryCanceled, psycopg.InterfaceError, _PoolTimeout(), _InjectedDbFault) as e:
            # DB_UNAVAILABLE: decide from request + lists only; not persisted; reconciliation log line.
            result = self._score_and_decide(ev, flat, None, False, list_hit, None, remaining, timings, db_down=True)
            resp = {"decision_id": None, "source_system": ev.source_system, "transaction_id": ev.transaction_id,
                    **result["response"], "persisted": False}
            log.error(json.dumps({"event": "decision_not_persisted", "reconcile": True, "source_system": ev.source_system,
                                  "transaction_id": ev.transaction_id, "decision": resp["decision"], "error": type(e).__name__}))
            timings["total"] = round((time.perf_counter() - t0) * 1000.0, 3)
            return 200, resp, {"timings": timings}

    # ------------------------------------------------------------------ scoring
    def _score_and_decide(self, ev, flat, feats, features_ok, list_hit, bundle, remaining, timings, db_down=False) -> dict:
        degraded_reason = None
        score = None
        risk_level = None
        contributions: list = []
        explanation_status = "NOT_COMPUTED"
        model_version = bundle.version if bundle else None
        if db_down:
            degraded_reason = "DB_UNAVAILABLE"
        elif not features_ok:
            degraded_reason = "FEATURES_UNAVAILABLE"
        elif list_hit is None:
            s = time.perf_counter()
            if bundle is None or remaining() < self.model_min_ms:
                degraded_reason = "MODEL_SKIPPED"
            else:
                try:
                    self._fault("model")
                    X = bundle.encoder.transform(columns_from_event(flat, feats), 1)
                    score = float(bundle.score(X)[0])
                    risk_level = bundle.risk_level(score)
                    timings["model"] = round((time.perf_counter() - s) * 1000.0, 3)
                    if remaining() >= self.explain_min_ms:
                        s2 = time.perf_counter()
                        try:
                            self._fault("explain")
                            contributions = bundle.top_reasons(bundle.contributions(X)[0], self.catalogue, k=10)
                            explanation_status = "COMPUTED"
                        except Exception:
                            explanation_status = "NOT_COMPUTED"
                        timings["explain"] = round((time.perf_counter() - s2) * 1000.0, 3)
                except Exception as e:
                    log.warning(json.dumps({"event": "model_failed", "error": type(e).__name__}))
                    score, risk_level, degraded_reason = None, None, "MODEL_SKIPPED"
        else:
            explanation_status = "NOT_REQUIRED_LIST_HIT"
        s = time.perf_counter()
        available = {"request"} | ({"features", "profile"} if feats is not None else set())
        ctx = {**flat, **(feats or {})}
        rule_hits = self.ruleset.run(ctx, available)
        decision, policy_codes = self.policy.decide(risk_level, rule_hits, list_hit, float(ev.amount))
        if list_hit is None and degraded_reason and "DEGRADED_POLICY" not in policy_codes:
            policy_codes = ["DEGRADED_POLICY"] + policy_codes
        codes = reason_codes_from(contributions, rule_hits, policy_codes)
        timings["rules_policy"] = round((time.perf_counter() - s) * 1000.0, 3)
        customer = self.catalogue.customer_text(codes[0]) if codes else None
        return {
            "contributions": contributions, "rule_hits": rule_hits,
            "response": {
                "decision": decision, "score": None if score is None else round(score, 6), "risk_level": risk_level,
                "reason_codes": codes, "customer_reason_code": customer,
                "step_up_hint": self.policy.step_up_hint if decision == "STEP_UP" else None,
                "model_version": model_version, "ruleset_version": self.ruleset.version, "policy_version": self.policy.version,
                "reason_catalogue_version": self.catalogue.version,
                "degraded": degraded_reason is not None, "degraded_reason": degraded_reason,
                "explanation_status": explanation_status,
                "rule_hits": [{"rule_id": r["rule_id"], "result": r["result"], "mode": r["mode"]} for r in rule_hits if r["result"] in ("HIT", "UNKNOWN")],
                "list_hit": {"list_type": list_hit["list_type"], "entity_type": list_hit["entity_type"]} if list_hit else None,
                "time_basis": "relative" if ev.source_system == "ieee-cis" else "absolute",
            },
        }


class _InProgress(Exception):
    pass


class _InjectedDbFault(Exception):
    """Raised by tests to simulate a database outage."""


def _PoolTimeout():
    try:
        from psycopg_pool import PoolTimeout
        return PoolTimeout
    except Exception:  # pragma: no cover
        return _InjectedDbFault


def _dumps(o):
    return json.dumps(o, default=str)


def _err(code: str, msg: str) -> dict:
    return {"error": {"code": code, "message": msg}}


InjectedDbFault = _InjectedDbFault
